import 'reflect-metadata';
import { formatWithOptions } from 'node:util';
import { injectable } from 'tsyringe';

const levelColors = { INFO: 32, WARN: 33, ERROR: 31 } as const;
type LogLevel = keyof typeof levelColors;

/**
 * 可通过构造函数注入的统一日志服务，应用容器负责共享同一个实例。
 * 正常信息写入 stdout，警告和错误写入 stderr；不依赖业务配置，启动失败时也可使用。
 * 日志不会过滤等级或落盘，调用方负责提供上下文并决定何时记录错误。
 */
@injectable()
export class Logger {
  /**
   * info 的兼容入口，保留原有 log 命名习惯。
   * @param message 日志正文，支持 Node.js util.format 的占位符。
   * @param details 附加数据，格式化规则与 info 相同。
   */
  log(message: string, ...details: unknown[]): void {
    this.info(message, ...details);
  }

  /**
   * 记录正常操作及请求访问日志，输出到 stdout，彩色模式使用绿色等级标签。
   * @param message 日志正文，支持 Node.js util.format 的占位符。
   * @param details 附加对象或错误；常规附加 Error 会保留堆栈，循环对象可安全展示。
   */
  info(message: string, ...details: unknown[]): void {
    this.write('INFO', process.stdout, message, details);
  }

  /**
   * 记录校验失败、预期业务失败等警告，输出到 stderr，彩色模式使用黄色等级标签。
   * @param message 描述警告的正文。
   * @param details 补充请求位置或业务上下文，避免包含密码等敏感信息。
   */
  warn(message: string, ...details: unknown[]): void {
    this.write('WARN', process.stderr, message, details);
  }

  /**
   * 记录系统异常或启动失败，输出到 stderr，彩色模式使用红色等级标签。
   * @param message 描述失败位置的正文。
   * @param details 建议传入原始 Error，以保留错误类型、消息和堆栈。
   * @remarks 本方法只负责输出，不抛出业务异常，也不安装进程级异常监听器。
   */
  error(message: string, ...details: unknown[]): void {
    this.write('ERROR', process.stderr, message, details);
  }

  /**
   * 按 ISO 时间戳、等级标签、格式化正文和换行符输出一条日志。
   * 每次输出重新读取环境变量，确保 bootstrap 创建后 dotenv 加载的设置也能生效。
   * NO_COLOR 只要存在即关闭颜色；否则 FORCE_COLOR 非空时由其是否为 0 决定，
   * 未强制指定时按当前输出流的 isTTY 判断。仅标签着色，对象正文始终关闭自动着色。
   * @param level 日志等级，同时决定标签文字及颜色。
   * @param stream 对应等级的标准输出流，不缓存 TTY 状态。
   * @param message 正文或格式模板。
   * @param details 交由 Node.js 格式化的附加数据，支持 Error 和循环引用对象。
   */
  private write(
    level: LogLevel,
    stream: NodeJS.WriteStream,
    message: string,
    details: unknown[]
  ): void {
    const forceColor = process.env.FORCE_COLOR;
    const useColor =
      process.env.NO_COLOR === undefined &&
      (forceColor ? forceColor !== '0' : Boolean(stream.isTTY));
    const label = `[${level}]`;
    const formattedLabel = useColor ? `\u001b[${levelColors[level]}m${label}\u001b[0m` : label;
    const body = formatWithOptions({ colors: false }, message, ...details);
    stream.write(`${new Date().toISOString()} ${formattedLabel} ${body}\n`);
  }
}
