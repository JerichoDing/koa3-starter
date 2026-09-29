import 'reflect-metadata';
import Router, { type RouterInstance, type RouterMiddleware } from '@koa/router';
import type { Context } from 'koa';
import { container as rootContainer, type DependencyContainer } from 'tsyringe';

import { validate } from '@/middlewares/validate';
import { getControllerMetadata, type ControllerClass } from './decorators';
import { ApiDocumentation } from './documentation';
import { documentationAssets, DocsController, mountDocumentationAssets } from './docsController';

interface RouterOptions {
  controllers: ControllerClass[];
  docsEnabled: boolean;
  container?: DependencyContainer;
}

/**
 * 从装饰器定义构建路由与文档，保证同一份声明控制接口暴露、请求校验和接口说明。
 * 每次调用创建独立子容器，控制器与 ApiDocumentation 只在当前应用注册；调用方可在
 * 父容器提供依赖替身。即使关闭文档，也会完成业务 schema 转换并检查重复路由，
 * 让无效契约在启动时暴露，而不是仅在开发环境中暴露。
 */
export function createRouter({
  controllers,
  docsEnabled,
  container = rootContainer,
}: RouterOptions): RouterInstance {
  const scope = container.createChildContainer();
  const documentation = new ApiDocumentation();
  scope.registerInstance(ApiDocumentation, documentation);
  const router = new Router();
  const registered = new Set<string>();

  /** 按路由器默认的不区分大小写规则比较，并忽略不影响匹配结果的参数名称。 */
  function reserveRoute(method: string, path: string) {
    const pattern = path.replace(/:[A-Za-z_][A-Za-z0-9_]*/g, ':parameter').toLowerCase();
    const key = `${method.toLowerCase()} ${pattern}`;
    if (registered.has(key)) throw new Error(`重复路由: ${method.toUpperCase()} ${path}`);
    registered.add(key);
  }

  if (docsEnabled) {
    for (const asset of documentationAssets) reserveRoute('get', asset.path);
  }

  for (const controller of [...controllers, ...(docsEnabled ? [DocsController] : [])]) {
    const metadata = getControllerMetadata(controller);
    scope.register(controller, { useClass: controller });
    const instance = scope.resolve(controller);

    for (const route of metadata.routes) {
      const path = `/${[metadata.prefix, route.path]
        .map((part) => part.replace(/^\/+|\/+$/g, ''))
        .filter(Boolean)
        .join('/')}`;
      reserveRoute(route.method, path);
      documentation.add(route.method, path, route.definition);

      const handler = (instance as Record<string | symbol, RouterMiddleware>)[route.propertyKey];
      const middleware: RouterMiddleware[] = [];
      if (route.definition.request) {
        const validateRequest = validate(route.definition.request);
        middleware.push((ctx, next) => validateRequest(ctx as unknown as Context, next));
      }
      middleware.push((ctx, next) => handler.call(instance, ctx, next));
      router.register(path, [route.method.toUpperCase()], middleware);
    }
  }

  if (docsEnabled) mountDocumentationAssets(router);
  return router;
}
