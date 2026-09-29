import 'reflect-metadata';
import { container } from 'tsyringe';

import { Logger } from './Logger';

/**
 * 配置解析及服务启动专用容器，不读取 config，避免配置失败时产生循环依赖。
 * 与各个应用的子容器分离，应用注入的日志替身不会替换启动阶段的日志实例。
 */
const bootstrapScope = container.createChildContainer();

/**
 * 在环境配置加载前即可使用的日志实例，由 DI 容器创建。
 * 颜色配置在实际打印时读取，因此稍后加载的 dotenv 设置仍然生效。
 */
export const bootstrapLogger = bootstrapScope.resolve(Logger);
