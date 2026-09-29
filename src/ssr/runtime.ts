import type { Middleware } from 'koa';
import serve from 'koa-static';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import type { TodoPageData } from '../shared/todo';

export const WebRuntimeToken = Symbol('WebRuntime');

export interface WebRuntime {
  middleware?: Middleware;
  renderPage(data: TodoPageData): Promise<string>;
  close?(): Promise<void>;
}

interface RenderedPage { html: string; state: string }
interface ServerModule { render(data: TodoPageData): RenderedPage }
interface ManifestEntry { file: string; css?: string[]; imports?: string[]; isEntry?: boolean }

/** 从编译目录定位资源而非 cwd；延迟加载以允许纯 API 应用及配置检查不依赖前端产物。 */
export function createProductionWebRuntime(): WebRuntime {
  // 源码 API 验收仍读取正式构建产物；编译运行时只依赖 dist 内的相对目录。
  const output = path.resolve(__dirname, __filename.endsWith('.ts') ? '../../dist/web' : '../web');
  const client = path.join(output, 'client');
  const staticAssets = serve(client, { index: false, maxage: 31_536_000_000 });
  let loaded: Promise<{ template: string; renderer: ServerModule }> | undefined;

  async function load() {
    const [source, manifestSource, renderer] = await Promise.all([
      readFile(path.join(client, 'index.html'), 'utf8'),
      readFile(path.join(client, '.vite/manifest.json'), 'utf8'),
      import(pathToFileURL(path.join(output, 'server/entry-server.mjs')).href) as Promise<ServerModule>,
    ]);
    const manifest = JSON.parse(manifestSource) as Record<string, ManifestEntry>;
    const entry = manifest['index.html'];
    if (!entry?.isEntry) throw new Error('React 客户端资源 manifest 缺少 index.html 入口');
    const styles = new Set<string>();
    const visited = new Set<string>();
    function collect(key: string) {
      if (visited.has(key)) return;
      visited.add(key);
      const item = manifest[key];
      if (!item) throw new Error(`React manifest 引用缺失：${key}`);
      for (const css of item.css ?? []) styles.add(css);
      for (const dependency of item.imports ?? []) collect(dependency);
    }
    collect('index.html');
    // manifest 来自本地构建；仍拒绝越界引用，以保证只公开 assets 子目录。
    for (const resource of [entry.file, ...styles]) {
      if (!/^assets\/[\w./-]+$/.test(resource) || resource.split('/').includes('..')) {
        throw new Error('React manifest 包含无效资源路径');
      }
    }
    const resources = [
      `<script type="module" crossorigin src="/${entry.file}"></script>`,
      ...[...styles].map((css) => `<link rel="stylesheet" crossorigin href="/${css}">`),
    ].join('\n');
    // 资源引用统一由 manifest 生成，保留 Vite 产出的文档模板和业务占位符。
    const template = source
      .replace(/<script\b[^>]*\bsrc="\/assets\/[^"]+"[^>]*><\/script>/g, '')
      .replace(/<link\b[^>]*\bhref="\/assets\/[^"]+"[^>]*>/g, '')
      .replace('</head>', `${resources}\n</head>`);
    return { template, renderer };
  }

  return {
    /** 只公开构建后的静态 assets；HTML 必须经过首页 Controller 取数与 SSR。 */
    middleware: async (ctx, next) => {
      let resourcePath: string;
      try { resourcePath = decodeURIComponent(ctx.path); }
      catch { await next(); return; }
      // koa-static 自身允许在 client 根内归一化路径；必须先拒绝逃离 assets 的编码路径。
      const insideAssets = resourcePath.startsWith('/assets/')
        && !resourcePath.includes('\\')
        && !resourcePath.split('/').some((part) => part === '..' || part === '.');
      if ((ctx.method === 'GET' || ctx.method === 'HEAD') && insideAssets) {
        await staticAssets(ctx, next);
      } else await next();
    },
    async renderPage(data) {
      loaded ??= load().catch((error: unknown) => { loaded = undefined; throw error; });
      const { template, renderer } = await loaded;
      const { html, state } = renderer.render(data);
      // 使用回调替换，避免用户标题中的 $& 等字符串被当成 replacement 指令。
      return template.replace('<!--app-html-->', () => html).replace('<!--app-state-->', () => state);
    },
  };
}
