import type { DependencyContainer } from 'tsyringe';
import { createRouter } from '@/http';
import type { ControllerClass } from '@/http/decorators';
import { HealthController } from './health';
import { HomeController } from './home';
import { TodoController } from './todos';
import { ValidationController } from './validation';

export interface RouteOptions {
  docsEnabled: boolean;
  additionalControllers?: ControllerClass[];
  container: DependencyContainer;
}

/** 显式列出业务 Controller；额外注册仅作用于本次应用，路由和文档共用同一列表。 */
export function createRoutes(options: RouteOptions) {
  return createRouter({
    controllers: [HealthController, HomeController, TodoController, ValidationController, ...(options.additionalControllers ?? [])],
    docsEnabled: options.docsEnabled,
    container: options.container,
  });
}
