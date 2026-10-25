import 'reflect-metadata';
import Router, { type RouterInstance, type RouterMiddleware } from '@koa/router';
import type { Context } from 'koa';
import type { DependencyContainer } from 'tsyringe';

import { validate } from '@/middlewares/validate';
import { getControllerMetadata, type ControllerClass } from './decorators';
import { ApiDocumentation } from './documentation';
import { documentationAssets, DocsController, mountDocumentationAssets } from './docsController';
import { pathToRegexp } from 'path-to-regexp';

interface RouterOptions {
  controllers: ControllerClass[];
  docsEnabled: boolean;
  container: DependencyContainer;
}

/**
 * 从装饰器定义构建路由与文档，保证同一份声明控制接口暴露、请求校验和接口说明。
 * 调用方提供的容器就是当前应用的资源所有者。
 * 控制器与 ApiDocumentation 只在当前应用注册；调用方可在父容器提供依赖替身。
 * 即使关闭文档，也会完成业务 schema 转换并检查重复路由，
 * 让无效契约在启动时暴露，而不是仅在开发环境中暴露。
 */
export function createRouter({
  controllers,
  docsEnabled,
  container: scope,
}: RouterOptions): RouterInstance {
  const documentation = new ApiDocumentation();
  scope.registerInstance(ApiDocumentation, documentation);
  const router = new Router();
  const registered = new Set<string>();

  /** 按路由器默认的不区分大小写规则比较，并忽略不影响匹配结果的参数名称。 */
  function reserveRoute(method: string, path: string) {
    const pattern = pathToRegexp(path).regexp.source.toLowerCase();
    const methods = method.toLowerCase() === 'get' ? ['get', 'head'] : [method.toLowerCase()];
    for (const current of methods) {
      const key = `${current} ${pattern}`;
      if (registered.has(key)) throw new Error(`重复路由或自动 HEAD 冲突: ${method.toUpperCase()} ${path}`);
    }
    for (const current of methods) registered.add(`${current} ${pattern}`);
  }

  if (docsEnabled) {
    for (const asset of documentationAssets) reserveRoute('get', asset.path);
  }

  const controllerEntries = [...controllers, ...(docsEnabled ? [DocsController] : [])].map((controller) => {
    const metadata = getControllerMetadata(controller);
    const routes = metadata.routes.map((route) => {
      const path = `/${[metadata.prefix, route.path]
        .map((part) => part.replace(/^\/+|\/+$/g, ''))
        .filter(Boolean)
        .join('/')}`;
      reserveRoute(route.method, path);
      documentation.add(route.method, path, route.definition);
      return { route, path };
    });
    return { controller, routes };
  });

  for (const { controller, routes } of controllerEntries) {
    scope.register(controller, { useClass: controller });
    const instance = scope.resolve(controller);
    for (const { route, path } of routes) {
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
