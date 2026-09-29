import 'reflect-metadata';
import { injectable } from 'tsyringe';
import type z from 'zod';

export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete' | 'head' | 'options';
export type ControllerClass = new (...args: any[]) => object;

/** 路由的运行时校验与公开契约；schema 直接复用 Zod，不另维护一套请求字段。 */
export interface RouteDefinition {
  summary: string;
  description?: string;
  tags?: string[];
  request?: z.ZodObject;
  responses: Record<
    number,
    {
      description: string;
      schema: z.ZodType;
      contentType?: string;
      example?: unknown;
    }
  >;
  requestExample?: unknown;
  /** 仅替换请求输入节点的文档；用于描述 JSON Schema 无法准确表示的 coercion。 */
  inputOverrides?: Map<z.ZodType, Record<string, unknown>>;
}

export interface RouteMetadata {
  method: HttpMethod;
  path: string;
  propertyKey: string | symbol;
  definition: RouteDefinition;
}

const prefixes = new WeakMap<ControllerClass, string>();
const routes = new WeakMap<object, RouteMetadata[]>();

/**
 * 声明控制器路径前缀，并让 tsyringe 记录构造函数依赖。
 * 装饰器只收集定义，不创建实例或挂载路由；每次 createRouter 再在子容器中实例化，
 * 避免多个应用共享控制器状态。构造参数可通过 @inject 显式指定依赖 token。
 */
export function Controller(prefix: string): ClassDecorator {
  return (target) => {
    const controller = target as unknown as ControllerClass;
    prefixes.set(controller, prefix);
    injectable()(controller);
  };
}

/**
 * 将一个实例方法声明为 HTTP 接口，同时保存请求校验和响应文档。
 * 注册时先执行 request 的异步 Zod 校验，再以控制器实例作为 this 调用方法；
 * response schema 仅生成契约，不会改变既有响应或额外执行响应校验。
 */
export function Route(
  method: HttpMethod | Uppercase<HttpMethod>,
  path: string,
  definition: RouteDefinition
): MethodDecorator {
  return (target, propertyKey, descriptor) => {
    if (typeof target === 'function' || typeof descriptor.value !== 'function') {
      throw new Error('@Route 只能用于控制器实例方法');
    }
    const declared = routes.get(target) ?? [];
    declared.push({ method: method.toLowerCase() as HttpMethod, path, propertyKey, definition });
    routes.set(target, declared);
  };
}

/** 读取当前类自身的声明；不隐式继承路由，避免覆盖方法意外暴露旧接口。 */
export function getControllerMetadata(controller: ControllerClass) {
  const prefix = prefixes.get(controller);
  if (prefix === undefined) {
    throw new Error(`${controller.name} 缺少 @Controller 装饰器`);
  }
  return { prefix, routes: routes.get(controller.prototype) ?? [] };
}
