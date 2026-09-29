import { desc, eq } from 'drizzle-orm';
import { inject, injectable } from 'tsyringe';
import { Database } from '@/db/Database';
import { todos } from '@/db/schema';
import { AppError } from '@/errors/AppError';
import type { Todo } from '@/shared/todo';

type TodoRow = typeof todos.$inferSelect;

/** 在边界统一转换 UTC 时间，页面和 API 获取完全相同的数据结构。 */
function serialize(row: TodoRow): Todo {
  return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

@injectable()
export class TodoService {
  constructor(@inject(Database) private readonly database: Database) {}

  /** 返回创建时间、ID 倒序的全部共享待办；数据库故障继续向调用方抛出。 */
  async list(): Promise<Todo[]> {
    const rows = await this.database.client
      .select()
      .from(todos)
      .orderBy(desc(todos.createdAt), desc(todos.id));
    return rows.map(serialize);
  }

  /** 创建和读取处于同一事务，提交成功后才向客户端返回持久化记录。 */
  async create(input: { title: string }): Promise<Todo> {
    return this.database.client.transaction(async (transaction) => {
      const [inserted] = await transaction
        .insert(todos)
        .values({ title: input.title })
        .$returningId();
      const [row] = await transaction.select().from(todos).where(eq(todos.id, inserted.id));
      return serialize(row);
    });
  }

  /** 锁定目标后修改，保证并发删除不会让成功响应引用已不存在的记录。 */
  async update(id: number, input: { title?: string; completed?: boolean }): Promise<Todo> {
    return this.database.client.transaction(async (transaction) => {
      const [existing] = await transaction
        .select()
        .from(todos)
        .where(eq(todos.id, id))
        .for('update');
      if (!existing) throw new AppError(404, '待办不存在');
      await transaction
        .update(todos)
        .set({ ...input, updatedAt: new Date() })
        .where(eq(todos.id, id));
      const [row] = await transaction.select().from(todos).where(eq(todos.id, id));
      return serialize(row);
    });
  }

  /** 删除不存在或已被其他访问者删除的条目返回业务 404，不把重复删除伪装为成功。 */
  async remove(id: number): Promise<void> {
    const [result] = await this.database.client.delete(todos).where(eq(todos.id, id));
    if (!result.affectedRows) throw new AppError(404, '待办不存在');
  }
}
