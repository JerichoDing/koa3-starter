import z from "zod";

/**
 * 通用分页输入 schema：通过 Zod 数值转换接收查询字符串等输入。
 * pageNo 最小为 1、缺省为 1；pageSize 范围为 1 至 100、缺省为 10。
 * 默认值仅用于 undefined；空字符串等已提供的值仍会参与转换和范围校验。
 * 输出为数字，但没有整数约束；对象中的未声明字段按 z.object 默认行为剔除。
 */
export const PageSchema = z.object({
  pageNo: z.coerce.number().min(1).default(1),
  pageSize: z.coerce.number().min(1).max(100).default(10)
})
