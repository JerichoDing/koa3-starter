/**
 * 表示可预期的业务失败，由响应中间件通过 mapError 转为失败信封。
 * 本类只保存错误信息，不直接修改 HTTP 状态或输出响应。
 */
export class AppError extends Error {
  /**
   * @param code 业务错误码，映射到响应 body.code，不自动成为 HTTP status。
   * @param message 内部错误消息；是否对客户端公开由 expose 决定。
   * @param expose 是否公开原消息，默认为 true；为 false 时 mapError 返回通用消息 error。
   */
  constructor(
    public readonly code: number,
    message: string,
    public readonly expose = true,
  ) {
    super(message);
    this.name = 'AppError';
  }
}
