# 运行与持续交付（方案 A）

## 边界

GitHub Actions 在 push、pull_request 和手动触发时执行冻结安装、静态检查、真实 MySQL 8.4/Chromium 完整验收。
仅仓库默认分支 push 或手动触发的成功构建自动分发 GitHub Actions artifact；PR 只做验证，不分发正式交付包。
这是持续交付，不是自动生产部署。没有预设主机、域名、镜像仓库、凭据或生产发布审批。
工作流需先提交并推送到 GitHub 才能执行；本地通过不等于远端 workflow 已通过。

## 本地验收与打包

```bash
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm lint
pnpm build
pnpm release:package
```

Docker 必须可用；测试使用独占容器和假密钥，不接触开发数据库。
`pnpm build` 最后执行全套 E2E；不得在开发期间代替定向运行。
打包命令核对完整通过报告和源码、产物、锁文件、契约摘要，任何变化或定向报告覆盖后都须重新完整构建。
输出在 `artifacts/release/`，含 `koa-ts-starter-1.0.0.tar.gz`、同名 `.sha256` 与本说明。
文件名由实际 `package.json` 的 name/version 生成，不表示已经在外部发布版本。
同一 name/version 的多个 artifact 以 GitHub run ID、commit 与验收证据区分，不依赖文件名判定版本。

`node scripts/package.mjs --stage <新的临时目录>` 只生成标为 `candidate-not-for-distribution` 的候选目录，供 E2E 实际安装/运行，不生成正式分发归档，也不代表全量通过。

## 部署前检查

1. 从所选 GitHub 成功运行下载交付 artifact 和对应 E2E 证据，核对 commit/run ID。
2. 在归档所在目录执行 `shasum -a 256 -c koa-ts-starter-1.0.0.tar.gz.sha256`（Linux 也可使用 `sha256sum -c`）。
3. 解压到新的版本目录，进入包目录，执行 `node verify-release.mjs`。包内 manifest 必须标记 `acceptance: verified`；校验和只能证明完整性，真实性依赖受信任的 GitHub 下载来源。
4. 使用满足 engines 的 Node 和 pnpm 10.16.0，执行 `pnpm install --prod --frozen-lockfile --ignore-scripts`。源码/开发依赖不随包分发；依赖由锁文件从 registry 安装，需要网络。
5. 参考 `.env.example` 设置 `DB_*`、`JWT_SECRET`、`JWT_EXPIRES_IN`、`PORT`、`ENV=production`；真实密钥由部署环境注入，不写入包或仓库。生产文档默认关闭。

## 迁移与运行

备份数据库并审阅 `drizzle/`，确保 SQL 和 `meta/` 与 `dist/` 同级。迁移会改变目标数据库，必须先完成目标环境授权与备份。

```bash
node dist/db/migrate.js
ENV=production pnpm start
```

应用不自动迁移，重复执行迁移只应用尚未完成的版本。生产应由目标环境的进程管理器启动并接收 SIGTERM，具体平台不在本次约定内。
先检查 `/health` 存活，再请求 `/` 确认 HTTP 200 HTML、`/api/todos` 的业务 `code=0` 和页面本地 JS/CSS 可加载；仅健康接口成功不能证明 MySQL 或 SSR 就绪。
共享待办没有登录隔离，发布到公开网络前须评估其适用范围；本次不擅自增加鉴权、CORS 限制、限流或 readiness 路径。

## 回滚

保留上一份已验证包、其锁文件、迁移记录和可恢复数据库备份。停止新进程后恢复上一版本目录并运行相同检查。
应用回滚仅在旧代码兼容当前数据库结构时安全；破坏性迁移不能靠切换代码回滚。
先在隔离环境验证备份恢复或编写审阅过的前向修复迁移，再由目标环境负责人执行。
不自动生成 down SQL，不删除数据卷，不把迁移失败后的部分状态当作已回滚。
