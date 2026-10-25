type Release = () => void | Promise<void>;

/** 尝试全部释放动作；失败时保留每个原因，避免首项失败跳过监听器或临时目录。 */
export async function cleanup(...releases: Release[]): Promise<void> {
  const errors: unknown[] = [];
  // 顺序很重要：trace 写盘在 context.close 前，应用池在测试数据库容器关闭前。
  for (const release of releases) {
    try {
      await release();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, '资源清理失败');
}
