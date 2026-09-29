import bcrypt from 'bcryptjs';

/**
 * 使用 bcrypt 为密码生成单向哈希，随机盐的成本因子固定为 10。
 * @param password 待保存的明文密码；本函数不负责密码强度或长度校验。
 * @returns 包含盐和成本参数的 bcrypt 哈希；相同密码多次调用通常得到不同结果。
 * @throws 盐生成或哈希计算失败时，Promise 拒绝并保留库抛出的错误。
 */
export const hashPassword = async (password: string): Promise<string> => {
  const salt = await bcrypt.genSalt(10);
  return bcrypt.hash(password, salt);
};

/**
 * 使用已保存哈希中的盐与成本参数验证输入密码，不执行解密。
 * @param inputPassword 本次待验证的明文密码。
 * @param hash 保存的 bcrypt 哈希字符串。
 * @returns 密码匹配时为 true，否则为 false；非法哈希的处理遵循 bcryptjs 行为。
 * @throws 比较过程中的库异常会作为 Promise 拒绝向上传播。
 */
export const comparePassword = async (inputPassword: string, hash: string): Promise<boolean> => {
  return bcrypt.compare(inputPassword, hash);
};
