# E2E 验收用例

本目录通过真实 Koa HTTP 链路、容器和独立 Node 进程验证行为。保留已有基础回归，新增功能优先选择多个条件组合的中高难度场景；不以单元测试代替端到端验收。用例标题中的编号用于关联终端报告、JSON 报告与以下验收说明。

## 前置条件与执行顺序

1. 使用项目要求的 Node.js 与 pnpm，执行 `pnpm install --frozen-lockfile`。
2. 测试配置由 `tests/setup.ts` 提供固定测试密钥。启动子进程使用空临时工作目录和临时端口，避免读取本地 `.env` 或连接正式服务；无需手动启动开发服务。
3. 开发期间先做类型检查与定向场景。只有涉及编译产物的场景才需要提前编译：

   ```bash
   pnpm exec tsc --noEmit
   pnpm exec tsc -p tests/fixtures/tsconfig.json
   pnpm exec vitest run tests/docs.e2e.test.ts -t DOC-002
   pnpm exec vitest run tests/logging.e2e.test.ts -t LOG-001
   # 定向检查 dist 时，先准备当前编译产物；此处不运行全套 E2E
   pnpm exec tsc && pnpm exec tsc-alias
   pnpm exec vitest run tests/build.e2e.test.ts -t BUILD-001
   # 构建流程场景在各自临时项目中编译，不依赖根目录 dist
   pnpm exec vitest run tests/build-workflow.e2e.test.ts -t FLOW-002
   ```

4. 全部修改完成后执行 `pnpm build`。它依次执行 TypeScript 编译、别名改写、全套 E2E；终端打印每个用例的名称、结果、耗时和失败原因。`pnpm test` 执行相同流程，确保不会验收旧 `dist`。
5. `pnpm test:e2e` / `pnpm test:watch` 直接调用 Vitest，不刷新 `dist`；涉及 BUILD 场景时必须先手动编译。定向运行只代表选中的场景通过，不能用来宣称全量验收成功。

## HTTP 基础回归

实现：`http.test.ts`。通过 Supertest 启动真实应用 HTTP 服务。

| 编号 | 操作与输入 | 预期结果 |
| --- | --- | --- |
| HTTP-001 | 请求 `GET /health` | HTTP 200，`code=0`、`msg=success`、状态为 `ok`，时间戳为字符串。 |
| HTTP-002 | 向 `/validate` 提交 `username=ab, age=2, ids="1,2"` | HTTP 200，业务 `code=400`、`data=null`，不能误判为 HTTP 400。 |
| HTTP-003 | 提交 `username=abcd, age=2, ids="1,2,3"` | HTTP 200、业务成功；解析后 `body.ids=[1,2,3]`。复杂转换由 DOC-002 和 BUILD-001 验收。 |

## 文档、依赖注入与请求契约

实现：`docs.e2e.test.ts`。前置：显式创建开放文档的应用；需要环境隔离的用例另启进程。

| 编号 | 步骤与组合输入 | 验收断言 |
| --- | --- | --- |
| DOC-001 | 先获取 `/openapi.json`，检查 `/validate` 的输入与输出 Schema；再读取 `/docs` 并逐一请求 HTML 引用的本地资源。 | OpenAPI 3.1 原始对象没有业务信封；仅列首页、健康、校验和两个文档入口。输入 `ids` 是字符串，`age` 可省略、默认 1 且不限制为 number；输出 IDs 是数字数组，`rawBody` 可有额外字段；业务校验失败列于 HTTP 200。HTML 无外部 CDN，JS/CSS 成功返回有效内容。 |
| DOC-002 | 提交 `age="2", ids="1,,3", extra="kept"`；再省略 age 并提交空 IDs；再用 `age=true, ids="-1,2.5"`。分别提交短用户名、非法 age、非法 ID。 | `rawBody` 与原输入一致；解析结果 `age=2, ids=[1,0,3]` 且剔除 extra。默认 age 为 1，空 ID 为 0；保留布尔、负数和小数的既有转换。三类非法输入返回 HTTP 200、`code=400, data=null`。 |
| DOC-003 | 依次请求首页、健康检查、未知路径、`PUT /health`、`HEAD /health`、`OPTIONS /health`。 | 首页精确为 `Hello World！ `，包括末尾空格；未知路由保持 HTTP 200 + 业务 404；PUT 为 405；HEAD 无正文；HEAD/OPTIONS 的允许方法与现有路由一致。 |
| DOC-004 | 在两个父容器分别注册不同字符串服务，注册仅测试的 Controller；提交 `/__e2e/items/sku-42?view=full` 和 labels 字符串，再提交非法 view；读取文档。 | Controller 通过 `this` 取得各自依赖且互不污染；路径、查询与请求体转换组合正确；非法查询返回业务 400；文档使用 `{id}` 路径参数且 required 正确，query 可选，labels 输入仍为字符串。默认应用未暴露测试路由。 |
| DOC-005 | 创建带重复 `/health`、大小写重复、仅参数名不同、Swagger 资源冲突、响应 `z.date()` 的应用；关闭文档再次检查不可转换 Schema。 | 应用组装阶段立即拒绝冲突或不可表示的 Schema，不能带着错误定义监听服务。关闭页面不跳过路由定义合法性检查。 |
| DOC-006 | 独立进程依次采用 development/无开关、production/无开关、production/true、development/false；分别访问文档、定义、CSS 与健康检查。 | 前两种环境默认开/关，显式 true/false 优先；关闭时三个文档资源均沿用 HTTP 200 + 业务 404；所有组合下业务健康接口正常。 |

证据：`artifacts/e2e/openapi.json` 和 `http-contract.json` 中的请求、响应、环境、场景结果；时间戳被规范化。

## 日志与进程失败

实现：`logging.e2e.test.ts`，进程专用控制器位于 `fixtures/loggingServer.ts`。

| 编号 | 步骤与组合输入 | 验收断言 |
| --- | --- | --- |
| LOG-001 | 两个应用注入各自日志收集实例，分别请求正常路由、重复抛同一 Error、隐藏 403、500、业务 1001、字符串异常、合法/非法校验与损坏 JSON；回归未知路径和错误方法。 | 控制器、中间件共用应用日志；两应用隔离。每请求异常只记一次，500/未知异常为 ERROR，其余预期失败为 WARN；重复 Error 跨请求仍各记一次。访问日志另记 INFO，rawBody/parseBody 诊断为 INFO；前置 JSON 解析失败仍为原生 HTTP 400/plain text。响应内容不因日志改造变化。 |
| LOG-002 | `FORCE_COLOR=1` 的真实子进程接收正常与抛异常请求，同时打印循环对象。 | stdout 含绿色 INFO；stderr 含黄色 WARN、红色 ERROR；输出流不串级别；Error 含堆栈，循环对象安全打印；自动 ERROR 仅一条。 |
| LOG-003 | 分别以非 TTY 管道、`FORCE_COLOR=0`、`FORCE_COLOR=1 + NO_COLOR=""` 启动进程并完成正常和异常请求。 | 三种组合 stdout/stderr 均不含 ANSI；保留等级和正确输出流，NO_COLOR 优先，ERROR 不重复。 |
| LOG-004 | 真实入口以空 JWT_SECRET 启动。 | 退出码 1，stderr 仅一个 ERROR，错误指出配置和 JWT_SECRET；不得打印启动成功。 |
| LOG-005 | 测试先占用真实临时端口，再让真实入口绑定相同端口，结束后释放占用服务。 | 退出码 1，单条 ERROR 包含 EADDRINUSE；不得打印启动成功。 |

证据：`artifacts/e2e/logging/logging-contract.json`、原始 stdout/stderr 与 `normalized.log`；原始日志保留 ANSI，规范化日志移除颜色并替换时间、耗时、PID、端口和项目路径。

## 编译产物的完整 HTTP 链路

实现：`build.e2e.test.ts`。前置：当前源码已执行 `tsc` 和 `tsc-alias`。仅使用 Node 加载 `dist/app/index.js`，不加载 ts-node 或路径别名钩子。

| 编号 | 步骤与组合输入 | 验收断言 |
| --- | --- | --- |
| BUILD-001 | 在空临时目录启动开发环境的编译应用，读取 OpenAPI、文档和本地 JS/CSS，再发送字符串 age、带空片段 IDs、嵌套额外字段、默认值和非法输入，读取健康检查和进程日志。 | 改写后的模块路径、反射与 DI 在纯 Node 中可用；文档输入/输出与实际 HTTP 契约一致；原始值与额外字段保留，解析值转换并剔除额外字段；非法输入 HTTP 200 + 业务 400；INFO/WARN 进入正确输出流。 |
| BUILD-002 | 在独立生产进程中不配置文档开关，请求 `/docs`、`/openapi.json`、本地文档资源，再请求业务接口。 | 文档及资源全部沿用未找到响应；健康、成功转换与失败业务码保持可用。未配置开关确实采用生产默认值。 |

证据：`artifacts/e2e/build/build-contract.json`，包含实际请求、响应、进程输出与断言；其 README 提供定向重跑步骤。

## 构建及报告自身的验收

实现：`build-workflow.e2e.test.ts`。前置：为各场景创建独立临时项目，仅复制构建脚本、软链安装好的工具依赖，使用真实 TypeScript、tsc-alias、Vitest 和 HTTP 服务；不递归运行本项目完整套件。

| 编号 | 步骤与故障注入 | 验收断言 |
| --- | --- | --- |
| FLOW-001 | 临时项目含路径别名与 HTTP 转换接口，运行构建脚本并以真实请求验证合法/非法输入。 | 编译、别名改写与 HTTP 验收均通过；退出码 0，终端显示用例结果，原生 JSON 与构建阶段报告可解析、成功且属于本次运行。 |
| FLOW-002 | 预置上次成功报告，再引入 TypeScript 类型错误，重新构建。 | 编译失败返回非零，明确打印“E2E 未执行”；旧 Vitest JSON 不存在，人类报告已替换为未执行，不能把旧通过结果当本次结果。 |
| FLOW-003 | 可编译的 HTTP 服务与测试预期故意不一致。 | 测试实际执行并失败，构建非零；终端包含失败用例，JSON 记录失败位置和原因，构建报告为 E2E 失败。 |

证据：`artifacts/e2e/workflow/workflow-contract.json`，保留命令、退出码、规范化输出和断言结果。此处的预期失败属于测试输入，不代表外层最终构建失败。

## 报告与验收判定

- `artifacts/e2e/report.md`：本次构建的人类可读报告，逐项列出名称、状态、耗时，失败时给出原因。
- `artifacts/e2e/report.json`：Vitest 原生完整结果，含用例、状态、耗时、失败堆栈；保留运行时间以便定位本次执行。编译失败时不生成。
- `artifacts/e2e/build-report.json`：构建阶段、E2E 是否执行、最终退出码与结果摘要。编译或别名改写失败时 `e2e=not_run`；测试失败或报告缺失时构建失败。
- 各契约工件的 `complete` 仅表示该文件的所有场景已执行；仍须检查每项 `passed=true`，以及最终构建退出码和总体报告。它不是跨文件完整性标志。
- 每次构建先移除上述三个旧总体报告，其余证据由各测试重写。若本次未执行 E2E，已有子目录工件可能是历史结果，不可据此判定本次成功。定向 Vitest 会覆盖原生 `report.json`，但不会刷新构建报告；需要全量证明时重新执行 `pnpm build`。
- 输出目录已由 `.gitignore` 忽略。相同提交执行 `pnpm install --frozen-lockfile`、`pnpm build` 可重现；规范化契约用于比较，原始报告的时间、耗时、堆栈等动态字段不保证逐字一致。
