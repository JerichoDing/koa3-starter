import jwt from 'jsonwebtoken';
import { config } from '@/config/index';

interface TokenPayload {
  id: number;
  username: string;
}

/**
 * 使用应用配置的密钥和有效期签发 JWT，供后续请求携带身份信息。
 * @param payload 用户标识与用户名；函数不查询用户状态，也不额外校验载荷字段。
 * @returns 已签名的 JWT 字符串；签名不加密载荷，不能用于隐藏敏感数据。
 * @throws 密钥、有效期或载荷不符合 jsonwebtoken 要求时同步抛出库错误。
 */
export const signToken = (payload: TokenPayload): string => {
  return jwt.sign(payload, config.jwtSecret, { expiresIn: config.jwtExpiresIn as ` ` });
};

/**
 * 使用应用密钥验证 JWT 签名及库默认的时间约束，返回解码后的载荷。
 * @param token 完整 JWT 字符串，不包含 Authorization 头中的 Bearer 前缀。
 * @returns 断言为 TokenPayload 的载荷；类型断言不代表运行时已校验 id、username 的形状。
 * @throws 格式错误、签名无效、过期或尚未生效等情况会同步抛出 jsonwebtoken 错误。
 * @remarks 本函数不检查用户是否仍存在、账号权限或令牌撤销状态。
 */
export const verifyToken = (token: string): TokenPayload => {
  return jwt.verify(token, config.jwtSecret) as TokenPayload;
};
