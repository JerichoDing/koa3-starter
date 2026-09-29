import { createServer as createHttpServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createServer as createViteServer } from 'vite';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { createApp, disposeApp } = require('../src/app/index.ts');
const { config } = require('../src/config/index.ts');
const { bootstrapLogger } = require('../src/logging/bootstrap.ts');
// 验收可传入临时复制的 React 子图；正常开发固定使用项目 src/web。
const webRoot = process.env.KOA_WEB_ROOT ?? path.join(project, 'src/web');
const server = createHttpServer();
let app;
let vite;

/** 将 Connect 完成信号接入 Koa；未被 Vite 响应的请求继续进入业务路由。 */
function connectMiddleware(middleware) {
  return async (ctx, next) => {
    const handled = await new Promise((resolve, reject) => {
      const cleanup = () => { ctx.res.off('finish', complete); ctx.res.off('close', complete); };
      const complete = () => { cleanup(); resolve(true); };
      ctx.res.once('finish', complete);
      ctx.res.once('close', complete);
      middleware(ctx.req, ctx.res, (error) => {
        cleanup();
        if (error) reject(error); else resolve(false);
      });
    });
    if (handled) ctx.respond = false;
    else await next();
  };
}

try {
  vite = await createViteServer({
    configFile: path.join(project, 'vite.config.mts'),
    root: webRoot,
    appType: 'custom',
    server: { middlewareMode: true, hmr: { server }, fs: { allow: [project, path.dirname(webRoot)] } },
  });
  const web = {
    middleware: connectMiddleware(vite.middlewares),
    async renderPage(data) {
      const source = await readFile(path.join(webRoot, 'index.html'), 'utf8');
      const template = await vite.transformIndexHtml('/', source);
      const renderer = await vite.ssrLoadModule('/entry-server.tsx');
      const { html, state } = renderer.render(data);
      return template.replace('<!--app-html-->', () => html).replace('<!--app-state-->', () => state);
    },
    async close() { await vite.close(); },
  };
  app = createApp({ web });
  server.on('request', app.callback());
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    // 配置 PORT 仍禁止 0；只有隔离 E2E 使用系统分配端口。
    server.listen(process.env.KOA_DEV_EPHEMERAL === 'true' ? 0 : config.port, '127.0.0.1', resolve);
  });
  bootstrapLogger.info(`Server is running at http://127.0.0.1:${server.address().port} [development]`);
} catch (error) {
  bootstrapLogger.error('服务启动失败:', error);
  if (app) await disposeApp(app); else await vite?.close();
  server.close();
  process.exitCode = 1;
}

let stopping = false;
/** 先停止 Vite websocket，随后关闭 HTTP 与连接池，支持 nodemon 和手动终止。 */
async function shutdown() {
  if (stopping) return;
  stopping = true;
  try {
    try {
      await vite?.close();
    } finally {
      // 不完整请求不能永久阻塞 nodemon；先给正常请求宽限期，再关闭仍占用的连接。
      const forceClose = setTimeout(() => server.closeAllConnections(), 5_000);
      forceClose.unref();
      try {
        await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      } finally {
        clearTimeout(forceClose);
        if (app) await disposeApp(app);
      }
    }
  } catch (error) {
    bootstrapLogger.error('服务关闭失败:', error);
    process.exitCode = 1;
  }
}
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
