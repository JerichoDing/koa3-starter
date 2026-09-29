import { hydrateRoot } from 'react-dom/client';
import App from './App';
import type { TodoPageData } from '../shared/todo';
import './style.css';

const root = document.getElementById('root');
const state = document.getElementById('initial-data');
if (!root || !state?.textContent) throw new Error('页面初始数据缺失，请刷新重试。');
const data = JSON.parse(state.textContent) as TodoPageData;
hydrateRoot(root, <App {...data} />);
