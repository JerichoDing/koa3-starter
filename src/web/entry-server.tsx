import { renderToString } from 'react-dom/server';
import App from './App';
import type { TodoPageData } from '../shared/todo';

/** React 转义正文；JSON 额外转义 HTML 分隔字符，防止标题提前结束初始数据 script。 */
export function render(data: TodoPageData) {
  const state = JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, (character) => {
    return `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`;
  });
  return { html: renderToString(<App {...data} />), state };
}
