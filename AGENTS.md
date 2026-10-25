在编写端到端测试时，不要选择最简单的场景来证明它能工作，而是在使用端到端测试验证工作时，选择一个中等难度到高难度的场景。
永远不要在编写代码后编写单元测试。
强烈优先使用端到端测试作为唯一的测试机制。使用它们来验证复杂功能是否正常工作。在端到端测试结束时，生成一个可验证且可重复的工件。
如果你必须孤立地测试一个系统，首先写下它可能失败的所有方式，然后再编写代码。
开发期间不要运行全套 e2e，要在结束的时候再执行。

以上五条为置顶测试规则，优先级高于下文所有条目；与下文条目冲突时，以这五条为准。

# 项目协作指南

本文件面向在本仓库工作的代码助手。默认使用中文沟通；项目是 Koa 3 + React SSR + MySQL + TypeScript 全栈服务，使用 pnpm 管理依赖。

## 开始与交付

1. 先查看 `git status`、相关源码和调用链，再判断现状；保留已有未提交修改及其格式、文本细节。
2. 复述目标、说明关键假设、列出最小修改点和验证步骤。目标、范围、字段、交互或验收不明确时，先询问并等待确认。
3. 改造已有功能时，先提供新旧对比表，说明保持、新增、调整项，等待确认后再修改；已确认的范围直接执行，无需重复确认。
4. 用户说“先看”“检查一下”“排查一下”时只分析；说“改一下”“开始改”“按这个来”时实施。其他明确授权的新功能按最小方案直接推进。
5. 连带影响、更完整方案或大规模逻辑调整需先说明差异并询问“是否一起改”。保持范围小，不顺手重构、全局格式化或处理历史 warning；仅删除本次产生的无用代码。
6. 完成后说明实际改动、影响范围、验证结果及工件位置；评估剩余风险、边界场景和既有行为影响。可选扩展说明差异后交由用户选择，不自行扩大范围。

## 按任务读取

- 新增接口、服务注入、Schema 或响应时，先读 [README.md](README.md) 的“接口文档与依赖注入”“参数校验”“API 响应约定”，再读对应 Controller 与 `src/http/`。
- 修改日志或错误处理时，先读 README 的“日志”及 `src/logging/`、`src/app/responseHandler.ts`、`src/app/mapError.ts`。
- 新增或修改 E2E、构建及报告时，先读 [tests/README.md](tests/README.md) 的详细用例、执行方式与工件说明，再读 `package.json`、`vitest.config.ts` 和受影响测试。
- 修改配置或启动时，先读 `src/config/index.ts`、`.env.example` 和 README 的“环境变量”；数据库配置在 `src/config/database.ts`，使用 Drizzle + mysql2，迁移版本存于 `drizzle/`；应用启动不自动迁移。

## 应用结构与兼容性

- `src/app.ts` 是监听端口的进程入口；`src/app/index.ts` 的 `createApp()` 只组装应用，同时保留 `app`、`server` 导出。
- 中间件顺序为 CORS → bodyParser → 静态文件 → 请求日志 → responseHandler → 页面资源运行时 → routes / allowedMethods。修改顺序会改变异常捕获范围，须作为行为变更处理。
- `responseHandler` 仅捕获下游异常；前置 bodyParser 的非法 JSON 仍由 Koa 返回 HTTP 400 明文，并经应用错误事件记录日志。
- `ctx.ok`、`ctx.fail` 与兼容别名 `ctx.error` 在 `src/app/context.ts` 扩展；变更 Context 时同步更新 `src/types/koa.d.ts`。
- 业务 JSON 使用 `{ code, msg, data }`。业务失败通常 HTTP 200，含校验失败 `code: 400` 和未知路径 `code: 404`；不能把业务码直接当 HTTP 状态。
- 首页 `/` 是 React SSR 待办 HTML，初始数据来自真实 MySQL；数据库异常返回 HTTP 503 HTML，渲染异常返回 HTTP 500 HTML。页面错误只记录一次，其他 API 信封、健康检查、HEAD、OPTIONS 保持原约定。
- `mapError` 是纯错误映射；是否暴露消息由错误类型与 `AppError.expose` 决定，不在其中新增日志副作用。

## Controller、依赖注入与契约

- 业务 Controller 放在 `src/routes/`，通过 `src/routes/index.ts` 显式注册；仅写装饰器不会暴露接口。测试专用 Controller 通过 `additionalControllers` 注册。
- 使用 `@Controller(prefix)`、`@Route(method, path, definition)`；同一元数据驱动路由、请求校验和 OpenAPI，不再单独维护手写接口清单。
- 提前加载 `reflect-metadata`，每个构造依赖显式标注 `@inject(Token)`，兼容 Node 与 Vitest。开发和生产统一使用 Node。由容器创建 Controller，不在处理函数中自行创建依赖。
- 每个应用有独立子容器；自定义 provider 注册在传入 `createApp({ container })` 的容器中。挂载实例方法必须保留 `this`。
- 路由复用应用 scope，不再自行创建容器；`disposeApp` 幂等释放 DB/web/scope。一般 registerInstance 值由调用方拥有，DB/web 保留应用负责 close 的原约定。可释放 provider 使用 async dispose，跨应用 singleton 先在父容器构造，详见 docs/scaffold-audit.md。
- 请求 Schema 顶层包装 `body`、`query`、`params`；`validate` 使用异步解析，结果写入 `ctx.state.validated`，不替换原请求字段。
- 文档按请求输入、响应输出生成。`responses` 显式声明完整信封、内容类型及必要示例；响应 Schema 只生成契约，不执行运行时响应校验。
- 不可表示的 Schema、重复方法与路径在应用组装时失败，关闭文档也会校验业务定义；路由冲突包括大小写和仅参数名不同的等价路径。
- GET 自动占用 HEAD；params Schema 字段需与路径一致。未声明 params 校验时保留 ctx.params 并补文档参数；通配/可选组无法表示为单条 OpenAPI 路径，需拆为显式路由。
- `/validate` 的 `rawBody` 是 bodyParser 解析后的输入对象，不是原始字节；额外字段保留在 `rawBody`，默认 Zod 对象会从转换结果 `body` 剔除额外字段。
- 保持现有宽松转换：`age` 缺省为 1，接受当前 `Number` 规则允许的字符串等输入；`ids` 是逗号分隔字符串，空片段转 0，输出为数字数组。文档覆盖需如实描述输入，不能借机收紧校验。
- `/docs` 提供本地 Swagger UI，`/openapi.json` 返回原始 OpenAPI 3.1；资源、自动 HEAD/OPTIONS 不单独列为业务接口。
- `API_DOCS_ENABLED` 仅接受字符串 `true` / `false`，显式设置优先；未配置时 production 关闭，其余环境开启。关闭时入口及资源均不挂载，沿用未知路径响应。

## 日志、配置与注释

- 服务通过 `@inject(Logger)` 使用日志；一个应用的 Controller、中间件及错误事件共用实例，不同默认应用隔离。启动 Logger 使用独立容器。
- `log` / `info` 为绿色 INFO，写 stdout；`warn` 为黄色 WARN、`error` 为红色 ERROR，写 stderr。`NO_COLOR` 优先于 `FORCE_COLOR`，默认按对应输出流 TTY 决定颜色。
- 请求异常自动记录一次诊断；访问日志另记 INFO。预期业务失败和 HTTP 4xx 记 WARN，业务码 500–599 及未知异常记 ERROR；例如业务码 1001 仍为 WARN。
- 控制器抛出异常后交给现有捕获链路记录，避免重复日志。保持错误堆栈与循环对象输出能力；不顺便增加进程级未捕获异常处理策略。
- 配置新增字段同步修改 `envSchema`、`.env.example` 和 README；开发及测试使用假密钥，不写入真实密钥或本地 `.env` 内容。
- 关键函数用中文注释说明职责、参数、返回值、异常、副作用和边界；说明原因及限制，不逐行复述代码。
- 仅补注释时保持工具行为：例如 `listToTree` 不检测环或重复 ID、节点仅浅复制；若需修复这些限制，先作为额外行为变更说明。

## 开发验证与最终验收

先写与目标对应的中高难度 E2E 场景，再实现关联代码；场景组合输入转换、默认值、异常、容器隔离等实际链路，避免只证明最简单成功路径。

开发中按文件或稳定用例 ID 定向执行，例如：

```bash
pnpm exec vitest run tests/docs.e2e.test.ts -t DOC-004
pnpm exec tsc --noEmit
pnpm exec tsc -p tsconfig.web.json --noEmit
pnpm exec tsc -p tests/fixtures/tsconfig.json --noEmit
```

- API-only 源码定向 E2E 无需 `dist`；首页场景 DOC-003、故障恢复场景 RES-001、浏览器与编译产物用例须先执行 `pnpm compile` 准备最新后端、浏览器和 SSR 产物，再运行指定场景。
- 构建产物验收使用真实 Node 进程加载 `dist`，不能预加载 ts-node 或源码别名来掩盖编译问题。生产编译范围保持 `src`，fixture 不进入 `dist`。
- 子进程使用临时工作目录、假密钥和临时端口，隔离本地 `.env`；配置的 `PORT` 不接受 0，需要动态端口时对应用调用 `listen(0)`。
- 测试资源在结束时关闭并清理。请求响应与日志工件规范化时间、端口等动态数据，原始 ANSI 输出保留给颜色断言。
- `pnpm build` 与 `pnpm test` 都先编译后端、解析别名、检查前端类型、构建浏览器和 SSR，再运行全套 E2E 并打印逐用例报告；开发中不要用它们代替定向检查。全部修改完成后运行 `pnpm build` 作为最终验收。
- 编译或 E2E 失败都应返回非零；编译失败须明确报告“E2E 未执行”，不能引用旧报告证明当前构建成功。
- `pnpm test:e2e` 直接运行 Vitest，包含产物测试时需先准备最新 `dist`；详细命令与用例对应关系以 `tests/README.md` 为准。
- 构建流程本身的验收在 `tests/build-workflow.e2e.test.ts`，用隔离项目验证真实编译及 Vitest 失败，避免破坏当前工作树来制造失败。
- `pnpm lint` 只检查 `src`，源码编译也不等于全部测试文件的类型检查；报告验证范围时保持准确。
- `pnpm lint` 同时执行 web/shared AST 导入边界检查；`tsconfig.tests.json` noEmit 覆盖全部测试并进入 build/compile。新增 E2E 同步 `tests/acceptance.json`；完整门禁拒绝 only/skipped/todo/空报告及缺失契约。
- 正式打包 `pnpm release:package` 必须有当前完整 build 和未变化的输入/dist/报告/契约摘要；候选 `--stage` 不代表全量验收，不可当正式分发。CI/CD 采用方案 A，详见 docs/deployment.md；不虚构生产部署目标。

最终交付检查 `artifacts/e2e/` 的本次 `report.md`、`report.json`（用例与耗时）、`build-report.json`（构建阶段与退出码），以及请求响应、OpenAPI 与日志工件。确认 JSON 可解析、完整验收标记及断言通过，并提供重跑命令。定向运行的部分工件不能当作完整验收证据；输出目录已忽略，不提交生成文件。

## React、MySQL 与资源生命周期

- `src/web/` 仅存 React 视图/客户端代码，`src/shared/` 仅存可跨端类型；禁止导入数据库、服务端配置或 Node 专用模块。后端不经 Vite 编译。
- `createApp({ web?, container? })` 同步组装；默认 runtime 使用已编译资源，只有开发入口启动 Vite。首页不增加通配兜底。
- `Database` 通过应用子容器注入，首次查询才连接。自定义父容器可注册实例，关闭 HTTP 后显式 `disposeApp(app)`，防止测试或停机遗留连接。
- 表结构改动先生成并审阅版本化迁移；不通过自动 sync/push 修改数据库，不删除开发卷。测试仅使用 Testcontainers 独占 MySQL 8.4 与假密钥。
- 构建不复制或自动执行迁移；部署时将完整 `drizzle/`（SQL 和 `meta/`）与 `dist/` 同级保留，配置目标 DB 后执行 `node dist/db/migrate.js`。
- 标题须 trim 后 1–200 字符；待办共享且无登录。客户端只在 API 成功后更新持久化状态，失败保留用户输入。
- 新增验收使用 Playwright + Vitest，`pnpm exec playwright install chromium` 准备浏览器。完整验收需要 Docker；缺少前置条件必须失败，不允许跳过或替换 SQLite/内存数据。
- 涉及首页、浏览器或产物用例前执行 `pnpm compile`；API-only 定向场景无需前端产物。`pnpm compile` 的报告标记仅编译，不可作为全套通过证据。
