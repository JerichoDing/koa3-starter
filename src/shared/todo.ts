/** 页面和 HTTP API 共用的待办数据；不引入服务端模块，时间统一使用 UTC ISO 字符串。 */
export interface Todo {
  id: number;
  title: string;
  completed: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TodoPageData {
  todos: Todo[];
}
