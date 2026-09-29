// 纯 Node 加载 dist：任何未改写的路径别名、装饰器或模块依赖都会在这里真实失败。
// eslint-disable-next-line @typescript-eslint/no-require-imports -- 专门验收当前 CommonJS 构建产物的原生加载。
const { app, disposeApp } = require(process.argv[2]);
const server = app.listen(0, '127.0.0.1', function () {
  process.stdout.write(`BUILD_E2E_PORT:${this.address().port}\n`);
});

// 关闭空闲 keep-alive 和监听后正常退出，父进程仍有超时强杀兜底。
process.once('SIGTERM', async () => {
  try {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
    await disposeApp(app);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
});
