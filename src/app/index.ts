import 'reflect-metadata';
import Koa from 'koa';
import type { Context } from 'koa';
import bodyParser from 'koa-bodyparser';
import cors from '@koa/cors';
import serve from 'koa-static';
import path from 'path';
import http from 'http';
import { container as rootContainer } from 'tsyringe';

// 引入自定义模块
import { createRoutes, type RouteOptions } from '@/routes';
import { config } from '@/config';
import { extendContext } from './context';
import responseHandler from './responseHandler';
import { requestLogger } from '@/middlewares/requestLogger';
import { Logger } from '@/logging/Logger';
import { recordRequestError } from '@/logging/requestError';
import { Database } from '@/db/Database';
import { createProductionWebRuntime, WebRuntimeToken, type WebRuntime } from '@/ssr/runtime';

export interface AppOptions extends Partial<RouteOptions> {
  web?: WebRuntime;
}

const disposers = new WeakMap<Koa, () => Promise<void>>();

/** 释放应用持有的连接池、页面运行时和 DI scope；调用方先关 HTTP，可重复调用。 */
export async function disposeApp(app: Koa): Promise<void> {
  await disposers.get(app)?.();
}

/**
 * 组装一个独立 Koa 应用及其路由容器，不监听端口。
 * @param options 可覆盖文档开关、追加 Controller 或提供父容器；主要用于应用组合及 HTTP 验收。
 * @returns 已挂载完整中间件的应用。每次调用隔离路由和服务实例，保持原有中间件顺序。
 * 同一应用的控制器、中间件与 Koa 错误事件共用 Logger；父容器可注册自定义实例。
 * @throws Controller 元数据冲突、依赖无法解析或 Schema 无法生成文档时立即失败。
 */
export function createApp(options: AppOptions = {}) {
  const app = new Koa();
  extendContext(app);
  const scope = (options.container ?? rootContainer).createChildContainer();
  const logger = scope.resolve(Logger);
  // 固定本应用的实例，Controller、中间件和错误事件共用。
  scope.registerInstance(Logger, logger);
  const database = scope.isRegistered(Database, true)
    ? scope.resolve(Database)
    : new Database(config.database);
  scope.registerInstance(Database, database);
  const web = options.web ?? createProductionWebRuntime();
  scope.registerInstance(WebRuntimeToken, web);
  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= (async () => {
      // 延迟调用也捕获同步清理异常，其他独立资源仍须尝试释放。
      const results = await Promise.allSettled(
        [() => database.close(), () => web.close?.(), () => scope.dispose()]
          .map((release) => Promise.resolve().then(release))
      );
      const errors = results.filter((result) => result.status === 'rejected').map((result) => result.reason);
      if (errors.length) throw new AggregateError(errors, '应用资源释放失败');
    })();
    return closing;
  };
  let router: ReturnType<typeof createRoutes>;
  try {
    router = createRoutes({
      ...options,
      container: scope,
      docsEnabled: options.docsEnabled ?? config.apiDocsEnabled,
    });
  } catch (error) {
    // createApp 保持同步抛错；异步资源清理失败通过同一应用 Logger 单独报告。
    void close().catch((failure) => logger.error('应用组装失败后的资源释放失败', failure));
    throw error;
  }

  // 中间件
  app.use(cors()); // 允许跨域
  app.use(bodyParser()); // 解析请求体
  app.use(serve(path.join(__dirname, '../../public'))); // 静态文件服务
  app.use(requestLogger(logger)); // 访问日志与控制器共用注入实例
  app.use(responseHandler(logger)); // 全局响应处理及已捕获异常日志
  if (web.middleware) app.use(web.middleware);

  // 挂载路由
  app.use(router.routes()).use(router.allowedMethods());

  // 错误处理
  app.on('error', (err: Error, ctx?: Context) => {
    recordRequestError(logger, err, ctx);
  });
  disposers.set(app, close);
  return app;
}

const app = createApp();
const server = http.createServer(app.callback());

export { app, server };
