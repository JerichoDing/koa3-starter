import { useState, type FormEvent } from 'react';
import type { Todo, TodoPageData } from '../shared/todo';

interface ApiResponse<T> { code: number; msg: string; data: T }

/** 同源写操作仅在服务端确认成功后更新页面；业务错误与网络错误都保留当前输入。 */
async function mutate<T>(method: string, route: string, body?: unknown): Promise<T> {
  const response = await fetch(route, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json() as ApiResponse<T>;
  if (!response.ok || result.code !== 0) throw new Error(result.msg || '操作失败，请稍后重试。');
  return result.data;
}

/** 首屏和 hydration 使用相同数据；后续编辑通过持久化 API 完成，不做乐观写入。 */
export default function App({ todos: initialTodos }: TodoPageData) {
  const [todos, setTodos] = useState(initialTodos);
  const [title, setTitle] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editedTitle, setEditedTitle] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const completed = todos.filter((todo) => todo.completed).length;

  /** 一次仅提交一个写请求，防止重复点击；失败时不丢失新增或编辑草稿。 */
  async function submit(action: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    setError('');
    try { await action(); }
    catch (error) { setError(error instanceof Error ? error.message : '操作失败，请稍后重试。'); }
    finally { setPending(false); }
  }

  function add(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) { setError('请填写待办标题。'); return; }
    void submit(async () => {
      const todo = await mutate<Todo>('POST', '/api/todos', { title });
      setTodos((current) => [todo, ...current]);
      setTitle('');
    });
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!editedTitle.trim()) { setError('请填写待办标题。'); return; }
    void submit(async () => {
      const updated = await mutate<Todo>('PATCH', `/api/todos/${editingId}`, { title: editedTitle });
      setTodos((current) => current.map((todo) => todo.id === updated.id ? updated : todo));
      setEditingId(null);
    });
  }

  function toggle(todo: Todo) {
    void submit(async () => {
      const updated = await mutate<Todo>('PATCH', `/api/todos/${todo.id}`, { completed: !todo.completed });
      setTodos((current) => current.map((item) => item.id === updated.id ? updated : item));
    });
  }

  function remove(todo: Todo) {
    if (!window.confirm(`确定删除「${todo.title}」吗？`)) return;
    void submit(async () => {
      await mutate<null>('DELETE', `/api/todos/${todo.id}`);
      setTodos((current) => current.filter((item) => item.id !== todo.id));
      if (editingId === todo.id) setEditingId(null);
    });
  }

  return (
    <main className="workspace">
      <header className="masthead">
        <a className="wordmark" href="/" aria-label="待办首页"><span className="brand-mark" aria-hidden="true">✓</span> 待办 · TOGETHER</a>
        <span className="shared-badge"><span aria-hidden="true" />共同记录，一起完成</span>
      </header>
      <section className="intro" aria-labelledby="page-title">
        <p className="eyebrow">给重要的事，留一个位置</p>
        <h1 id="page-title">共享待办</h1>
        <p className="description">从一个小小的计划开始，让每一件事都有着落。</p>
      </section>
      <section className="todo-panel" aria-label="待办管理">
        <div className="panel-heading">
          <h2>我们的清单</h2>
          <span className="completion-count" aria-live="polite">{completed} / {todos.length} 已完成</span>
        </div>
        <form className="add-form" onSubmit={add}>
          <label className="sr-only" htmlFor="new-title">新待办标题</label>
          <input id="new-title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={200}
            placeholder="下一件想完成的事…" autoComplete="off" disabled={pending} />
          <button className="button-primary" type="submit" disabled={pending} aria-label="添加待办">
            <span aria-hidden="true">＋</span> {pending ? '提交中…' : '添加待办'}
          </button>
        </form>
        {error && <div className="error-message" role="alert">{error}</div>}
        <noscript><p className="noscript-message">这里展示已保存的待办。开启 JavaScript 后可以新增和编辑。</p></noscript>
        {todos.length === 0 ? (
          <div className="empty-state">
            <span className="empty-symbol" aria-hidden="true">✓</span>
            <h3>清单还空着，可能性很满</h3>
            <p>添加第一件待办，让计划往前走一步。</p>
          </div>
        ) : (
          <ul className="todo-list" aria-label="共享待办列表">
            {todos.map((todo) => (
              <li className={`todo-item${todo.completed ? ' is-complete' : ''}`} key={todo.id}>
                {editingId === todo.id ? (
                  <form className="edit-form" onSubmit={save}>
                    <label className="sr-only" htmlFor={`edit-${todo.id}`}>编辑待办标题</label>
                    <input id={`edit-${todo.id}`} value={editedTitle} onChange={(event) => setEditedTitle(event.target.value)}
                      maxLength={200} autoFocus disabled={pending} />
                    <div className="edit-actions">
                      <button type="submit" className="button-primary button-small" disabled={pending}>保存修改</button>
                      <button type="button" className="button-quiet" disabled={pending} onClick={() => { setEditingId(null); setError(''); }}>取消编辑</button>
                    </div>
                  </form>
                ) : (
                  <>
                    <label className="todo-label">
                      <input type="checkbox" checked={todo.completed} disabled={pending} onChange={() => toggle(todo)}
                        aria-label={`${todo.completed ? '标为未完成' : '标为完成'}：${todo.title}`} />
                      <span className="todo-title">{todo.title}</span>
                    </label>
                    <div className="row-actions">
                      <button type="button" className="button-quiet" disabled={pending} onClick={() => { setEditingId(todo.id); setEditedTitle(todo.title); setError(''); }}>编辑</button>
                      <button type="button" className="button-quiet button-delete" disabled={pending} onClick={() => remove(todo)}>删除</button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        <footer className="panel-footer"><span className="status-dot" aria-hidden="true" /> 已保存的更改，刷新后依然在</footer>
      </section>
      <footer className="page-footer"><span>一步一步，把想法变成完成。</span><span>所有访问者共享此清单</span></footer>
    </main>
  );
}
