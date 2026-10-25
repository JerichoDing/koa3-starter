# 全栈脚手架对抗性审视与整改记录

审计日期：2026-10-25。基线提交：`07c930c0fdb85b8cb46663f9dddae58b215120dd`，分支：`koa-react-sql`。

状态：用户已确认 CD 方案 A，已进入实施和验收。以下基线证据及实施前建议保留为历史记录；当前结论以末尾“逐项整改结果”为准。配置存在不等于远端 CI/CD 已成功运行。

## 目标与已确认约束

目标是补齐当前 Koa 3 + React SSR + MySQL + TypeScript + pnpm 脚手架，覆盖内部约定、代码组织、E2E、CI/CD、运行和交付闭环。以下内容保持：

- Koa 同端口提供 SSR 首页、API 和资源；Vite 只编译前端，生产后端保持 Node。
- 使用 Drizzle + mysql2、真实 MySQL 8.4、版本化迁移，不替换为 SQLite 或内存实现。
- 共享待办无登录；不借本次审计增加鉴权、租户、分页、筛选或其他产品功能。
- 业务 JSON 信封 `{ code, msg, data }`、业务失败通常 HTTP 200、非法 JSON 的原生 HTTP 400、首页故障的 503/500 HTML、现有方法语义保持。
- `/validate` 的宽松转换、默认值和原始字段保留规则不收紧。
- `src/app/index.ts` 保留 `createApp`、`app`、`server`，应用组装同步且不自动迁移。
- `/health` 保持存活检查；不能将其当作数据库就绪证明。
- 保留名称、端口默认值、路径、迁移文件、现有说明中的确定事实，不编造生产平台、域名、凭据、发布规则。
- 中高难度 E2E 先于实现；开发中定向验证，最后才运行完整 `pnpm build`。

## 证据边界

运行时探针通过真实 Koa HTTP、Controller 注册、DI 和应用关闭接口复现问题；构建探针在独立临时项目中执行真实 TypeScript、Vite、Vitest 和 TCP HTTP。两者均不连接数据库，不证明 MySQL、浏览器、生产进程或远端 CI 可用。

本地证据位于被 Git 忽略的 `artifacts/review/`：

| 文件 | 内容 |
| --- | --- |
| `runtime-audit.cjs` / `runtime-evidence.json` | AUD-001 至 AUD-004 的输入、输出和清理结果 |
| `build-audit.cjs` / `build-evidence.json` | AUD-005、AUD-006 的真实隔离构建结果 |
| `baseline-audit.cjs` / `baseline-evidence.json` | 源文件 SHA-256、基线提交、各检查命令及退出码、类型诊断、Docker 和依赖审计输出 |

探针是审计工具，不是新建完整测试框架；修复确认后应把对应场景并入现有 Vitest E2E。当前探针断言的是缺陷仍存在，修复后不应继续把探针退出成功当作验收目标。这些本地文件不会自动随 Git 克隆分发，最终可重复验收必须由提交的测试与说明承担。

```bash
node artifacts/review/runtime-audit.cjs
node artifacts/review/build-audit.cjs
node artifacts/review/baseline-audit.cjs
```

`baseline-audit.cjs` 的退出成功仅表示收集完毕；每项是否通过须读 `checks[].exitCode`。它不执行完整构建，也不修改已有 E2E 总体报告。

## 基线问题与原整改建议

优先级为本次整改建议，不是对事故影响的无条件断言。此前对 AUD-001/AUD-002 使用的 P0 表述过重：它们在扩展 Controller/provider 时复现，尚未证明当前默认业务因此发生生产事故，统一按 P1 处理。

| ID | 优先级/类别 | 证据与后果 | 处理结论 |
| --- | --- | --- | --- |
| AUD-001 | P1 / 错误保密性 | `src/app/mapError.ts:24` 直接公开带 `status` 的 Error 消息。隐藏的 Koa 403、默认隐藏的 503 均返回探针内部标记；`AppError(expose=false)` 对照仍隐藏。 | 待确认修复：尊重 HTTP 错误的 `expose`，5xx 默认隐藏；保留现有 AppError、Zod、可公开 4xx、业务码和日志分级。 |
| AUD-002 | P1 / 资源所有权 | `src/app/index.ts:43` 创建应用 scope，`src/http/index.ts:28` 再创建路由 scope；`disposeApp` 在 `src/app/index.ts:78` 仅关 DB/web。两应用的 DI 资源在 HTTP 关闭、两次 disposeApp 和父容器 dispose 后仍监听，dispose 次数为 0。 | 待确认修复：应用统一持有和释放自己的 scope；明确父容器及外部实例的所有权，保留 DB/web 既有释放约定。 |
| AUD-003 | P2 / 路由冲突 | `src/http/index.ts:35` 只预留显式方法。探针注册 `HEAD /health` 被接受，但请求进入 GET 的自动 HEAD，显式处理器没有执行。 | 待确认修复：把自动 HEAD 纳入冲突判断，拒绝静默遮蔽；不改变现有 GET 的 HEAD/OPTIONS 行为。 |
| AUD-004 | P2 / 契约一致性 | `src/http/documentation.ts:62` 不核对路径占位符与 params 字段。`/items/:id` 搭配 `params.otherId` 能启动，文档不一致，真实请求返回业务 400。 | 待确认修复：对当前支持的路径语法做启动期一致性校验；关闭文档也执行。不借此自创路由解析器或扩大语法支持。 |
| AUD-005 | P1 / 验收失真 | `scripts/build.mjs:108` 只检查子进程退出码和 `report.success`。探针中 1 项通过、1 项跳过，构建仍为 passed、退出 0。 | 待确认修复：完整构建拒绝 skipped/todo/空验收及 focused 测试，核对实际执行与工件完整性；定向执行继续明确标为部分证据。 |
| AUD-006 | P2 / 陈旧产物 | `scripts/build.mjs:89` 直接 tsc，没有清理后端输出。删除隔离项目源码后再 compile，旧 `dist/removed.js` 仍存在。 | 待确认修复：只清理构建所拥有的输出，并回归构建失败不复用旧报告；绝不清理迁移或开发数据卷。 |
| AUD-007 | P2 / 类型检查缺口 | `tests/fixtures/tsconfig.json` 不覆盖顶层 E2E；构建也无测试类型阶段。扩大只读类型检查后，11 个测试 TS 文件中 `tests/docs.e2e.test.ts:117` 出现 2 个 TS7053。 | 待确认修复：独立 noEmit 测试配置、统一检查入口，修复真实类型错误；测试不进入 dist。 |
| AUD-008 | P1 / CI/CD 缺失 | 跟踪文件中无 `.github/workflows`、发布流水线或可验证部署自动化；`compose.yaml` 仅定义开发 MySQL。origin 已核实为 GitHub 仓库。 | 待确认实现 GitHub Actions CI；CD 的产物分发与生产部署要分别确认和验收，不能把仅编译或打包写成完整 CD 已完成。 |
| AUD-009 | P1 / 依赖维护风险 | 本次 `pnpm audit --prod --json` 退出 1，报告 3 high、4 moderate、1 low；锁定链路涉及 Koa 3.1.1、Zod 4.2.1、qs 6.14.0、path-to-regexp 8.3.0。完整 registry 响应保留在 baseline 工件中。 | 待确认同技术栈内的兼容更新。公告命中不等于当前路由可被利用；逐项核对调用条件、可用版本、锁文件差异和回归，不能盲目 audit fix 或宣称只需补丁更新。 |
| AUD-010 | P2 / 职责交叉 | HomeController 同时处理 SSR 与无关 `/validate` 示例；应用/路由各建 scope，测试文件重复子进程启动、退出等待、规范化和工件组织逻辑。 | 待确认最小整理：拆开无共同依赖的 Controller 职责；合并真实重复的资源/进程管理逻辑。保留目录分层，不整仓迁移为新架构。 |
| AUD-011 | P2 / 失败路径测试维护 | `tests/fullstack.e2e.test.ts:234` 等顺序清理中，trace stop 或 context close 失败可能跳过 server.close；`tests/resilience.e2e.test.ts:83` 同样顺序释放多种资源。 | 静态风险，未故障注入复现。待确认后先增加清理失败组合场景，再用局部 finally/allSettled 保证其余资源也尝试释放。 |
| AUD-012 | P2 / 内部约定未机械执行 | `src/web/`、`src/shared/` 禁止服务端依赖是明确规则，但 `eslint.config.mjs` 没有对应依赖限制；当前源码未发现违反。 | 待确认添加有针对性的边界检查；不把“缺少自动检查”误报为当前已发生秘密泄露。 |
| AUD-013 | 保留 / 就绪与存活 | `src/routes/health.ts` 和 README 明确 `/health` 不查数据库，数据库故障也不阻止监听。 | 不是既有功能缺陷，保留。部署验收必须另做 SSR/数据库检查；若要新增 readiness，先确认新路径和失败语义。 |
| AUD-014 | 保留 / 产品与工具约束 | 共享待办无登录、全量列表；JWT/密码工具不是完整身份系统，树工具不检测环/重复 ID。这些均有现有文档约束。 | 不擅自改造。说明适用范围；将鉴权、分页、限流、CORS 收紧或树算法语义调整作为另行确认的需求。 |

## 实施前新旧行为对比

以下为实施前提出、现已按确认范围推进的对比：

| 修改点 | 当前 | 目标 | 保持不变 |
| --- | --- | --- | --- |
| 错误公开策略 | 忽略普通 HTTP Error 的隐藏标记 | 隐藏错误不公开内部 message | 显式业务错误、可公开 4xx、信封、日志单次记录 |
| DI 生命周期 | 应用和路由 scope 无统一释放责任 | 应用持有自身资源，重复释放幂等 | 同步 createApp、父容器不由应用整体销毁、DB 延迟连接 |
| 路由校验 | HEAD 和 params 错配可静默通过 | 错误定义在组装阶段失败 | 现有正常路由、自动方法、文档开关 |
| 构建 | 旧输出可残留，skipped 也成功 | 产物干净、完整验收不允许漏执行 | compile-only 不冒充 E2E，编译失败阻断 |
| 类型检查 | 测试代码部分未覆盖 | 独立测试 noEmit 检查 | 生产 dist 只包含生产源码 |
| 代码组织 | SSR/校验示例混在同 Controller，重复资源控制 | 按变化原因拆分，按同一生命周期合并 | 路径、名称、技术栈和业务契约 |
| CI | 本地手动命令 | CI 冻结安装、静态检查、Docker/Chromium 完整验收、失败工件 | 不连接开发/生产数据库，不自动修改迁移 |
| CD | 无自动交付/部署 | 按确认范围建立可验证交付与部署流程 | 不编造主机、registry、环境名、触发规则或权限 |

## 最小实施顺序与验证点

1. 先把 AUD-001 至 AUD-007 的反例转为现有 Vitest 中高难度 E2E。资源场景组合两应用隔离、真实监听、重复 dispose 与清理失败；路由场景组合 HEAD、参数、文档开关和已有转换兼容。
2. 修复纯错误映射与路由契约校验。先验证错误不泄露且每请求只记录一次诊断，再回归正常 4xx/业务 5xx，不重排中间件。
3. 明确 DI scope 所有权，处理成功关闭与组装失败路径。只在真实需要时抽取生命周期模块，不为一个实现增加 repository/port 层。
4. 修复构建清理、验收门禁和测试类型覆盖。隔离项目验证跳过、失败、陈旧产物、报告缺失/损坏，不能修改主工作树来制造失败。
5. 精简 Controller 职责、测试进程管理和边界检查。每次只移动对应职责，保留现有路径和对外接口；不统一格式化无关文件。
6. 按公告逐项更新兼容依赖并审阅锁文件。版本以实施时 registry 与官方公告为准，不预先声称某个版本已验证。
7. 在 GitHub Actions 接入既有 `pnpm build` 与独占 Testcontainers/Chromium，保存失败及成功证据。增加持续交付和部署脚本前解决下节的选择。
8. 所有修改结束后运行一次完整 `pnpm build`；失败则定位并定向修复，修复后重新完整验收。检查所有报告、工件和真实运行行为，再逐项关闭问题。

## CD 边界

- 方案 A：CI 验收后自动产生、分发可部署产物和校验信息，提供迁移、运行、回滚说明。无需假设外部服务器，但这只能证明持续交付，不证明自动生产部署。
- 方案 B：在方案 A 上增加真实目标的迁移、发布、健康验收和回滚自动化。需要目标平台、产物仓库、发布触发方式、审批/权限策略；目前均未提供。

已选择 A：本次交付自动验收及可部署包分发，不包含自动生产部署。不能用模板占位符或未执行 workflow 代替真实远端验证。

## 基线验证状态（实施前）

| 检查 | 结果与范围 |
| --- | --- |
| 后端 `tsc --noEmit` | 通过 |
| 前端 `tsc -p tsconfig.web.json --noEmit` | 通过 |
| fixture `tsc -p tests/fixtures/tsconfig.json --noEmit` | 通过，不覆盖全部 E2E |
| `pnpm lint` | 通过，只覆盖 src |
| 扩大至全部测试 TS 的 noEmit 检查 | 失败，2 个 TS7053，未修改现有配置 |
| 运行时反例探针 | 4 项缺陷复现；清理标记 true，不是修复验收 |
| 隔离构建反例探针 | 2 项缺陷复现；清理标记 true，不是项目全量构建 |
| Docker | 不可用，当前 OrbStack socket 不存在 |
| 生产依赖审计 | 退出 1，公告详情见 baseline 工件，不等于漏洞利用已复现 |
| 项目完整构建、真实 MySQL、浏览器 | 本次未运行，不引用历史 artifacts/e2e 作为当前结果 |
| GitHub Actions、CD、实际部署 | 尚未实现及验证 |

## 最终运行与验收要求

以下是现有 README 的运行方式，不是本次已经执行成功的声明：

```bash
pnpm install --frozen-lockfile
cp .env.example .env
# 按 README 配置本地假密钥及 DB_*，不要提交 .env。
pnpm db:up
pnpm db:migrate
pnpm dev
```

完整验收需要可用 Docker 和 Chromium：

```bash
pnpm exec playwright install chromium
pnpm build
```

部署仍需完整 `drizzle/` 与 `dist/` 同级、运行依赖及目标 DB/JWT 配置：

```bash
node dist/db/migrate.js
ENV=production pnpm start
```

最终证据必须包含本次 `artifacts/e2e/report.md`、`report.json`、`build-report.json`，以及完整契约、请求响应、日志、SSR HTML、浏览器截图/trace。构建退出 0、无漏执行、各契约 complete 且断言通过、工件可解析并属于同一验收运行，缺一不可。还需按确认范围提供真实 CI/CD 运行记录，不能仅凭 YAML 存在宣称可用。

## 逐项整改结果

所有新增场景先于相应实现；未新增事后单元测试，开发期只定向运行。原探针是缺陷复现而非修复验收，修复后的可重复依据为提交的 E2E。

| ID | 当前处理结论 | 验收入口 |
| --- | --- | --- |
| AUD-001 | 已修复 HTTP Error 的 expose=false 和默认 5xx 隐私；AppError、公开 4xx、信封和日志语义保留。 | LOG-001 |
| AUD-002 | 路由不再新建 scope；应用持有单一 scope，幂等尝试 DB/web/容器清理；路由先校验后实例化；组装失败触发清理。父容器和 registerInstance 的一般外部资源不由应用销毁。 | LIFE-001：两应用真实 TCP、重复释放、同步 web 失败、构造失败及父容器 |
| AUD-003 | GET 同时预留 HEAD；用 path-to-regexp 的实际匹配模式检查参数名/大小写等价路由。 | DOC-005/007 |
| AUD-004 | 文档层使用成熟解析器核对 params 字段；关闭文档也校验。未声明 params 校验的旧 Controller 保留 raw ctx.params，文档补 string 参数。无法表示成单条 OpenAPI 的通配/可选组明确拒绝。 | DOC-004/007 |
| AUD-005 | 禁止 only、跳过/todo/空报告；核对 tests/acceptance.json 的 ID 及契约 complete/results，记录输入、dist、报告和契约摘要；交付时复核。 | FLOW-005/008/009 |
| AUD-006 | 编译前仅清理 dist；旧总体报告和清单管理的契约在执行前删除，迁移不受影响。 | FLOW-002/004/006 |
| AUD-007 | tsconfig.tests.json 覆盖全部测试且 noEmit；build/compile 增加 test-types，修正 ProcessEnv 真实类型错误。 | FLOW-007、tsc -p tsconfig.tests.json |
| AUD-008 | 实现单条 GitHub Actions 验收/交付链：冻结安装、Docker/Chromium、lint/audit、全量 build；默认分支 push 或手动成功后分发 artifact，PR 仅验收。actionlint 静态校验通过；远端需提交推送后验证，未宣称已执行。 | REL-001、docs/deployment.md、.github/workflows/ci.yml |
| AUD-009 | 兼容更新 Koa 3.2.1、Zod 4.6.7、qs 6.16.1、path-to-regexp 8.4.2；生产 audit 当前无已知漏洞。公告命中不等于旧路由可利用，无公告也不等于无未知风险。 | pnpm audit --prod、完整 E2E |
| AUD-010 | ValidationController 从 SSR Controller 拆出，接口不变；scope 归应用；有序清理汇入一个 helper。其他源码/纯 Node/HMR 进程 harness 具有不同职责，保留，不为统一而扩大配置面。 | DOC/LOG/LIFE/CLEAN/FULL |
| AUD-011 | FULL/RES 多资源清理使用有序聚合 helper，首项失败仍执行余下释放。 | CLEAN-001 真实 TCP/目录与同步/异步故障注入；FULL/RES 回归 |
| AUD-012 | AST 跨端检查接入 lint/CI，覆盖 import/export/dynamic import/require/type import、别名和相对路径。 | BOUND-001 真实脚本隔离执行 |
| AUD-013 | 保留 liveness；部署另验首页、API 与资源，不新增 readiness。 | RES-001、部署说明 |
| AUD-014 | 保留无鉴权共享列表和工具原有限制，不扩展产品范围。 | README、部署适用范围 |

### 实际变更组织

- `src/app/` 负责资源所有权和错误映射；`src/http/` 负责路由/契约预检，不接管容器生命周期。
- `src/routes/home.ts` 仅 SSR；新增 `validation.ts` 拥有转换示例所需的 Logger，不再依赖 TodoService/web。
- `scripts/build.mjs` 负责阶段和验收；`evidence.mjs` 负责受管文件摘要；`package.mjs` 负责候选/正式包；包内 `verify-release.mjs` 独立校验。
- `tests/helpers/cleanup.ts` 保留有序释放并聚合错误，不影响 trace 先于 context、应用池先于 DB 的要求。
- `tests/acceptance.json` 是完整验收用例/契约清单，新增用例必须同步更新。

### 资源扩展限制

应用保留既有 DB/web close 责任，即使外部传入也释放；不要让多个应用共享同一个 Database 实例。
一般 registerInstance 值由调用方拥有。应用资源优先 ContainerScoped/transient；共享 singleton 应先在父容器构造并由父容器管理。
TSyringe 的 dispose 内部遍历可能被同步 throw 中断，因此扩展 provider 应实现 `async dispose()`；本次没有 patch 第三方容器或替换 DI。
构造函数须异常安全，不开启无法追踪的后台资源。同步 createApp 失败只能触发异步清理并记录清理错误，不能同步等待。
这些是扩展约定，不隐瞒为已证明任意 provider 都安全。

AST 守卫是工程约定而非恶意代码沙箱；新跨端运行时包应先审阅浏览器兼容性再扩展允许范围，不能用动态模块名或别名 require 绕过约定。

### 交付与验证边界

运行及回滚说明见 `docs/deployment.md`。候选包使用 `candidate-not-for-distribution` 标记，只有完整验收和摘要复核后生成的归档为 verified。
REL-001 已实际独立安装生产依赖、执行包内迁移、连接真实 MySQL、读取 SSR/API、重启并验证持久化，另验证篡改和无效 manifest 被拒绝。
最初缺失的 Docker socket 已通过启动已有 OrbStack 恢复；没有删除开发卷。
最终验收结果以本次 `artifacts/e2e/build-report.json` 为准，compiled/failed 均不等于完整成功。
未创建或推送 Git 提交，没有生产发布；远端 GitHub Actions 的成功记录必须在用户提交推送后核实。

## 本次最终本地验收

2026-10-25，在本机 Node v24.15.0 / pnpm 10.16.0 / OrbStack Docker / Chromium 上完成：

| 层次 | 实际结果 |
| --- | --- |
| 冻结安装 | `pnpm install --frozen-lockfile` 通过，未重新解析锁文件 |
| lint 与跨端检查 | `pnpm lint` 通过 |
| 全部编译及 E2E | `pnpm build` 退出 0；11 个文件、35 项通过，0 失败、0 skipped、0 todo |
| 完整工件 | 10 份清单内契约全部 complete=true，所有 results[].passed=true；总体 JSON 可解析，记录 79 个输入文件和 38 个 dist 文件摘要 |
| 真实运行 | MySQL CRUD/隔离/断线恢复、纯 Node dist、Chromium 桌面/移动/无 JS SSR、HMR 和停机、独立部署包首次迁移/重跑/重启全部通过 |
| CD A 本地产物 | `pnpm release:package` 成功；`artifacts/release/koa-ts-starter-1.0.0.tar.gz`；外部 SHA-256 与独立解压后的 47 个包内文件校验通过，manifest=verified |
| 依赖 | `pnpm audit --prod` 无已知漏洞 |
| 工作流静态验证 | actionlint v1.7.12 通过；不是远端运行证明 |
| 资源回收 | 验收后 docker ps 无运行容器；测试子进程及临时目录由测试清理 |

本次完整报告为 `artifacts/e2e/report.md`、`report.json`、`build-report.json`；旧的非清单目录或 build-console.log 不作为本次证据。
本节是验收后的记录，不改动生产/测试输入；正式包携带构建时的 acceptance.json 和部署说明。
