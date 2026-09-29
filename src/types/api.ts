/**
 * 统一 JSON 响应信封；业务语义由 code 表达，不以 HTTP status 判断业务成功与否。
 * T 描述成功响应的数据形状；无数据或失败时 data 为 null。
 */
export interface ApiBody<T = unknown> {
  /** 业务码：成功工厂使用 0，失败工厂使用调用方传入的值。 */
  code: number;
  /** 面向调用方的消息，不承载额外结构化错误详情。 */
  msg: string;
  /** 成功数据或 null；失败工厂始终返回 null。 */
  data: T | null;
}

export const envelope = {
  /**
   * 创建成功信封，不修改传入的数据或任何请求上下文。
   * @param data 业务数据，省略时为 null；对象数据保持原引用。
   * @param msg 响应消息，默认为 success。
   * @returns code 为 0 的新信封对象。
   */
  ok<T>(data: T | null = null, msg = 'success'): ApiBody<T> {
    return { code: 0, msg, data };
  },
  /**
   * 创建失败信封，不设置 HTTP 状态，也不校验业务码的取值范围。
   * @param code 调用方提供的业务错误码。
   * @param msg 已确定可向调用方公开的错误消息。
   * @returns data 固定为 null 的新信封对象。
   */
  fail(code: number, msg: string): ApiBody<null> {
    return { code, msg, data: null };
  },
};
