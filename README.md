# Koa3 React SSR Full-stack Starter

基于 **Koa 3 + React SSR + MySQL + TypeScript + pnpm** 的一体化全栈模板。Koa 在同一端口提供服务端渲染首页、API 和本地资源；Drizzle + mysql2 管理真实持久化，Vite 负责 React 开发热更新与生产构建。首页为无登录的共享待办示例，所有访问者可修改同一列表。

## ✨ 特性

- **React SSR**：首屏包含数据库内容，浏览器 hydration 后执行待办增删改查
- **MySQL 8.4**：Docker Compose 开发库、Drizzle 版本化迁移、每应用独立连接池
- **TypeScript**：`Node16` 模块解析，严格模式
- **路径别名**：`@/` 指向 `src/`（开发 `tsconfig-paths`，生产 `tsc-alias`）
- **统一响应**：`ctx.ok` / `ctx.fail`，业务语义看 `body.code`，不依赖改 HTTP status
- **错误处理**：`AppError` + 全局 `mapError`，Zod 校验失败自动映射
- **请求校验**：`validate(schema)` 中间件，校验结果写入 `ctx.state.validated`
- **接口文档**：装饰器统一注册路由与 OpenAPI，`/docs` 提供本地 Swagger UI
- **依赖注入**：使用 `tsyringe` + `reflect-metadata` 创建控制器，支持显式注入服务
- **分级日志**：可注入的 Logger，彩色等级标签、请求异常与启动失败自动记录
- **环境变量**：启动时用 Zod 校验 `.env`，配置错误直接退出
- **工程化**：ESLint + Prettier、请求日志、健康检查、Vitest + Supertest
- **常用工具**：JWT 签发/校验、bcrypt 密码、分页 Schema、扁平数组转树

## 📋 环境要求

- Node.js **24 LTS 推荐**；支持 `^20.19.0 || >=22.12.0`
- Docker Engine 与 Compose v2（开发 MySQL 与真实数据库 E2E）；浏览器验收需 Chromium
- [pnpm](https://pnpm.io/) **10.16.0**（与 `packageManager` 一致）

## 🚀 快速开始

### 1. 获取项目

```bash
git clone https://github.com/JerichoDing/koa3-starter.git
```

也可直接 Fork / 下载 ZIP，再改 `package.json` 中的 `name`。

### 2. 安装依赖

```bash
pnpm install
```

### 3. 配置环境变量

```bash
cp .env.example .env
```

按需修改 `.env`。**启动前必须配置** `JWT_SECRET`（见下方 [环境变量](#-环境变量)）。

### 4. 启动数据库与开发服务

```bash
pnpm db:up
pnpm db:migrate
pnpm dev
```

Compose 使用 `.env` 的 `DB_PORT/DB_NAME/DB_USER/DB_PASS`，端口只绑定本机，数据保存在命名卷。若本机 3306 已被占用，先将 `.env` 的 `DB_PORT` 改为可用端口。`db:down` 停止容器但保留数据；修改已有卷的用户名、密码或数据库名不会重新初始化数据库，需要自行同步数据库账户及库。应用启动不自动迁移。

默认地址：[http://127.0.0.1:3000](http://127.0.0.1:3000)

打开默认地址即可看到待办页面；React/CSS 由 Vite 热更新，后端由 nodemon 重启。项目统一使用 Node 开发与生产运行。

### 5. 生产构建与运行

```bash
pnpm exec playwright install chromium
pnpm build
# 部署环境先配置目标数据库的 DB_*，再执行迁移和启动
node dist/db/migrate.js
ENV=production pnpm start
```

生产环境需提供真实 `DB_*` 和 JWT 配置。部署目录保留 `package.json`、`pnpm-lock.yaml`、`dist/`、完整 `drizzle/`（SQL 与 `meta/`）及可选 `public/`，在该目录执行 `pnpm install --prod --frozen-lockfile` 安装运行依赖。构建不会把迁移复制到 `dist/`，`drizzle/` 必须与 `dist/` 同级；发布时在该目录执行 `node dist/db/migrate.js` 后启动。数据库故障不会阻止 HTTP 启动；首页返回可重试的 503 页面，待办 API 返回业务码 500，`/health` 继续只检查进程存活。

`pnpm build` 先清理自有 `dist/`，依次编译后端、改写别名、检查前端与全部测试类型、构建浏览器与 SSR 模块，再执行完整 E2E（需要 Docker 和 Chromium），打印逐用例结果并生成 `artifacts/e2e/report.md`。编译或 E2E 失败都会使构建以非零状态结束；编译失败会明确标记“E2E 未执行”，不会展示旧报告为本次结果。完整验收拒绝 only、skipped、todo、空报告及不完整契约，并核对 `tests/acceptance.json`。

持续交付采用已确认的方案 A：GitHub Actions 完整验收后分发可校验部署包，不自动部署生产。运行、迁移、包校验及回滚见 [交付说明](docs/deployment.md)，问题证据与整改结论见 [审计记录](docs/scaffold-audit.md)。本地通过不等于 GitHub 远端工作流已执行。

## 📜 常用脚本


| 命令                | 说明                         |
| ----------------- | -------------------------- |
| `pnpm dev`        | Node + Koa + Vite 同端口开发，React Fast Refresh |
| `pnpm compile` | 仅准备后端和前端产物，不执行 E2E，不代表完整验收 |
| `pnpm db:up` / `pnpm db:down` | 启停开发 MySQL，保留数据卷 |
| `pnpm db:generate` | 根据表定义生成待提交的版本化迁移 |
| `pnpm db:migrate` | 执行尚未应用的迁移（无需 JWT） |
| `pnpm build`      | 编译、解析别名、全套 E2E 与逐项报告；失败阻断构建 |
| `pnpm start`      | 运行编译后的 `dist/app.js`       |
| `pnpm lint`       | ESLint 检查 `src/` 并执行 web/shared AST 导入边界检查 |
| `pnpm release:package` | 复核完整 build 及文件摘要后生成归档、校验和与部署说明 |
| `pnpm format`     | Prettier 格式化 `src/**/*.{ts,tsx,css}` |
| `pnpm test`       | 与 build 相同，先刷新 `dist/` 再执行全套 E2E |
| `pnpm test:e2e`   | 直接运行 Vitest，可传文件及 `-t` 定向过滤；产物用例需最新 `dist/` |
| `pnpm test:watch` | Vitest 监听模式；产物用例需先手动编译 |


## 📁 目录结构

```text
.
├── public/                 # 静态资源（可选）
├── src/
│   ├── app.ts              # 进程入口：监听端口
│   ├── app/
│   │   ├── index.ts        # 创建 Koa、挂载中间件与路由
│   │   ├── context.ts      # ctx.ok / ctx.fail（原型扩展）
│   │   ├── responseHandler.ts  # 全局 catch、404 信封
│   │   └── mapError.ts     # 未知错误 → 统一 body
│   ├── config/             # 环境变量与配置
│   ├── db/                 # 连接池、Drizzle 表定义与迁移命令
│   ├── services/           # 待办持久化服务
│   ├── shared/             # 前后端共享 DTO，不引用 Node 模块
│   ├── ssr/                # 页面运行时、资源 manifest 与 HTML 文档
│   ├── web/                # React 页面、客户端与 SSR 入口、CSS
│   ├── errors/
│   │   └── AppError.ts     # 可抛出的业务错误
│   ├── http/
│   │   ├── decorators.ts  # Controller / Route 装饰器
│   │   └── index.ts       # 控制器注册与接口文档组装
│   ├── logging/
│   │   └── Logger.ts      # 可注入的分级日志服务
│   ├── middlewares/
│   │   ├── requestLogger.ts
│   │   └── validate.ts     # Zod 校验中间件
│   ├── routes/             # 控制器与显式注册列表
│   ├── schemas/            # 公共 Zod Schema（如分页）
│   ├── types/
│   │   ├── api.ts          # ApiBody、envelope 纯函数
│   │   └── koa.d.ts        # Context 类型扩展
│   └── utils/              # jwt、encryption、tree 等
├── drizzle/                # 提交到 Git 的 SQL 迁移及元数据
├── compose.yaml            # 本地 MySQL 8.4
├── vite.config.mts         # 独立浏览器与 SSR 构建
├── scripts/dev.mjs         # Koa + Vite 同端口开发入口
├── scripts/build.mjs       # 编译、E2E 与构建报告
├── tests/                  # HTTP、文档、日志、编译产物与构建流程 E2E
├── AGENTS.md               # 后续代码助手的项目开发约定
├── .env.example
├── eslint.config.mjs
├── nodemon.json
├── tsconfig.json
└── vitest.config.ts
```

## 📦 API 响应约定

业务 JSON 接口使用统一信封；首页返回 React HTML，`/openapi.json` 直接返回 OpenAPI 文档：

```json
{
  "code": 0,
  "msg": "success",
  "data": { }
}
```


| 字段     | 说明                                                       |
| ------ | -------------------------------------------------------- |
| `code` | **业务状态码**。`0` 表示成功，非 `0` 表示失败（如 `400`、`401`、`404`、`500`） |
| `msg`  | 提示文案                                                     |
| `data` | 业务数据；失败时为 `null`                                         |


**设计原则**：中间件与 `mapError` **不会**为了业务失败去改 `ctx.status`。客户端应以 `**body.code`** 为准判断成功/失败（多数情况下 HTTP 仍为 `200`）。

### 成功响应

```typescript
ctx.ok();                          // data: null
ctx.ok({ id: 1 });                 // 默认 msg: "success"
ctx.ok(user, '登录成功');
```

### 业务失败（就地返回）

```typescript
ctx.fail(400, '用户名不能为空');
// ctx.error(...) 与 ctx.fail 相同，为兼容别名
```

### 业务失败（抛出，推荐）

```typescript
import { AppError } from '@/errors/AppError';

throw new AppError(401, '未登录');
throw new AppError(403, '无权限', false); // expose=false 时对客户端隐藏具体 message
```

`validate` 中间件在校验失败时会 `throw new AppError(400, ...)`，由 `responseHandler` 统一转成信封。

### 纯函数（测试或无 ctx 场景）

```typescript
import { envelope } from '@/types/api';

const body = envelope.ok({ id: 1 });
const errBody = envelope.fail(500, '服务异常');
```

## 🛣️ 内置路由


| 方法     | 路径          | 说明                              |
| ------ | ----------- | ------------------------------- |
| `GET`  | `/`         | React SSR 共享待办页面；数据库故障为 HTTP 503 |
| `GET` | `/api/todos` | 全部待办，按创建时间及 ID 倒序 |
| `POST` | `/api/todos` | `{ title }` 新建待办，返回记录 |
| `PATCH` | `/api/todos/:id` | `{ title?, completed? }` 至少一项，返回更新记录 |
| `DELETE` | `/api/todos/:id` | 删除待办，成功 `data: null` |
| `GET`  | `/health`   | 健康检查，`ctx.ok` 返回状态与时间戳          |
| `POST` | `/validate` | Zod 校验示例，见 `src/routes/validation.ts` |
| `GET`  | `/docs`     | Swagger UI，页面与静态资源均由本服务提供 |
| `GET`  | `/openapi.json` | OpenAPI 3.1 原始 JSON，不包业务信封 |


待办记录字段为 `id`、`title`、`completed`、`createdAt`、`updatedAt`。标题 trim 后长度 1–200；完成状态默认 false，时间为 UTC ISO 字符串。非法输入、记录不存在、数据库异常分别返回业务码 400、404、500。页面提供新增、编辑/取消、完成切换和删除确认；写入失败保留输入。首版无登录、用户隔离、筛选和分页。

### `/validate` 示例

请求体：

```json
{
  "username": "abcd",
  "age": 2,
  "ids": "1,2,3"
}
```

成功时 `code: 0`，`data` 中含原始 `rawBody` 与校验后的 `body`（`ids` 已转为数字数组）。

## 📖 接口文档与依赖注入

开发服务启动后访问 [Swagger UI](http://127.0.0.1:3000/docs)，或直接获取 [OpenAPI JSON](http://127.0.0.1:3000/openapi.json)。Swagger 的脚本和样式从本服务加载，无需外部 CDN。

`API_DOCS_ENABLED` 显式配置时只接受字符串 `true` 或 `false`。未配置时，`ENV=production` 默认关闭，其余环境默认开启。关闭后不注册文档入口及其静态资源路由；业务接口继续使用相同的控制器和校验定义。

`@Controller` 标记控制器，`@Route` 同时声明 HTTP 路由、请求校验及文档定义。默认应用在 `src/routes/index.ts` 中显式注册 `[HealthController, HomeController, TodoController, ValidationController]`；新增业务控制器必须加入注册列表，或通过 `createApp({ additionalControllers: [...] })` 传入。仅声明装饰器而未注册的类不会暴露为接口，也不会出现在文档中。

应用统一拥有一个子容器，路由不另建 scope。先检查所有契约再实例化 Controller；关闭 HTTP 后调用 `disposeApp(app)` 幂等释放 DB、页面运行时和应用容器，不整体销毁父容器。可释放 provider 用 `async dispose()`，共享 singleton 应先在父容器构造；一般 `registerInstance` 值由调用方负责，DB/web 沿用传入即交由应用关闭的约定。详细限制见审计记录。

GET 自动占用 HEAD；相同匹配模式的重复路由启动失败。声明 `request.params` 时字段必须与路径参数一致；未声明时保留原始 `ctx.params` 并自动补充文档参数。通配/可选组不能准确表示为单条 OpenAPI 路径，须拆为显式路由。

下面是独立应用的组装示例。服务由成熟的 TSyringe 容器管理；每个构造参数均使用 `@inject(Token)`，避免依赖不同运行环境对自动类型元数据的支持。

```typescript
import 'reflect-metadata';
import type { Context } from 'koa';
import { container, inject, injectable } from 'tsyringe';
import z from 'zod';

import { createApp } from '@/app/index';
import { Controller, Route } from '@/http/decorators';

const Token = Symbol('ItemService');
const itemRequest = z.object({
  body: z.object({ name: z.string().min(1) }),
  query: z.object({ page: z.coerce.number().min(1).default(1) }),
  params: z.object({ id: z.string().min(1) }),
});
const itemData = z.object({ id: z.string(), name: z.string(), page: z.number() });

@injectable()
class ItemService {
  create(input: z.infer<typeof itemRequest>) {
    return { id: input.params.id, name: input.body.name, page: input.query.page };
  }
}

@Controller('/items')
class ItemController {
  constructor(@inject(Token) private readonly dep: ItemService) {}

  @Route('post', '/:id', {
    summary: '创建示例条目',
    request: itemRequest,
    responses: {
      200: {
        description: '成功或参数校验失败；通过 code 区分',
        schema: z.union([
          z.object({ code: z.literal(0), msg: z.string(), data: itemData }),
          z.object({ code: z.literal(400), msg: z.string(), data: z.null() }),
        ]),
      },
    },
  })
  async create(ctx: Context) {
    const input = ctx.state.validated as z.infer<typeof itemRequest>;
    ctx.ok(this.dep.create(input));
  }
}

const scope = container.createChildContainer();
scope.register(Token, { useClass: ItemService });
const itemApp = createApp({ container: scope, additionalControllers: [ItemController] });
itemApp.listen(3000);
```

`createApp` 接受可选的 `docsEnabled`、`additionalControllers`、`container`、`web`；`docsEnabled` 可覆盖本应用的环境配置，`web` 用于注入页面运行时。现有的 `app`、`server` 导出保持可用。配置 provider 时将 TSyringe 子容器传给 `container`，不要自行 `new` 控制器或在请求处理函数中创建其依赖。

`request` 复用 `validate(schema)` 执行实际校验；文档描述转换前的输入，`responses` 则显式描述完整响应信封与转换后的输出。以 `/validate` 为例，输入 `ids` 是逗号分隔字符串，输出 `body.ids` 是数字数组；`age` 使用 `z.coerce.number()`，省略时默认 1，也能将字符串或布尔值转成数字，因此输入文档不将它错误地限制为 JSON number。`rawBody` 保留额外字段，解析后的 `body` 遵循 Zod 的字段处理规则。校验失败仍使用 HTTP 200、业务 `code: 400`，不要把它标成 HTTP 400。

## ✅ 参数校验

定义 Schema 时把 `body` / `query` / `params` 包在一层对象里，与中间件约定一致。以下 schema 可传给 `@Route` 的 `request`，自动完成校验和文档注册：

```typescript
import z from 'zod';

const schema = z.object({
  body: z.object({
    name: z.string().min(1),
  }),
  query: z.object({
    page: z.coerce.number().default(1),
  }),
});

```

控制器从 `ctx.state.validated` 读取 `z.infer<typeof schema>` 类型的解析结果。公共分页字段可使用 `src/schemas/base.ts` 中的 `PageSchema`。

## 🔐 环境变量

启动时由 `src/config/index.ts` 校验，缺失或非法会打印错误并 `process.exit(1)`。


| 变量               | 必填    | 默认值           | 说明                        |
| ---------------- | ----- | ------------- | ------------------------- |
| `PORT`           | 否     | `3000`        | 监听端口                      |
| `ENV`            | 否     | `development` | 运行环境标识                    |
| `API_DOCS_ENABLED` | 否   | 随 `ENV` 决定 | 仅 `true` / `false`；production 默认关闭，其余开启 |
| `JWT_SECRET`     | **是** | —             | JWT 密钥，生产环境请使用强随机串        |
| `JWT_EXPIRES_IN` | 否     | `2h`          | JWT 过期时间（传给 jsonwebtoken） |


| 数据库变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DB_HOST` | `127.0.0.1` | MySQL 地址 |
| `DB_PORT` | `3306` | 1–65535，Compose 映射到本机 |
| `DB_USER` | `koa` | 应用数据库账户 |
| `DB_PASS` | `local-development-only` | 仅本地示例密码；生产环境必须替换 |
| `DB_NAME` | `koa_fullstack` | 数据库名，仅字母、数字和下划线，最多 64 字符 |

数据库配置由独立 Schema 校验，迁移工具无需加载应用或 JWT。每个应用通过 DI 持有独立 `Database`，首次查询才连接；组装时不查询数据库。自定义池通过父容器注册 `Database` 实例注入，HTTP 监听关闭后调用 `disposeApp(app)` 释放池与页面运行时。

## 📝 日志

`src/logging/Logger.ts` 提供 `Logger`，日志格式为 ISO 时间、`[LEVEL]` 和消息，例如 `2026-09-29T08:00:00.000Z [INFO] 服务已启动`。方法支持在消息后传入多个附加参数；`Error` 保留堆栈，循环引用对象也可安全输出。

| 方法 | 等级与颜色 | 输出流 |
| --- | --- | --- |
| `logger.log()` / `logger.info()` | 绿色 `[INFO]` | stdout |
| `logger.warn()` | 黄色 `[WARN]` | stderr |
| `logger.error()` | 红色 `[ERROR]` | stderr |

颜色默认根据对应输出流是否为 TTY 自动启用。`FORCE_COLOR=1` 强制启用，`FORCE_COLOR=0` 关闭；只要存在 `NO_COLOR` 环境变量（包括空字符串），就优先关闭颜色。未强制启用时，重定向到文件或管道的日志不包含 ANSI 颜色码。

控制器和服务通过构造参数 `@inject(Logger)` 使用同一个应用的日志实例。例如：

```typescript
import 'reflect-metadata';
import { inject, injectable } from 'tsyringe';
import { Logger } from '@/logging/Logger';

@injectable()
class ItemService {
  constructor(@inject(Logger) private readonly logger: Logger) {}

  report(id: string) {
    this.logger.info('处理条目', { id });
  }
}
```

默认每个 `createApp()` 拥有独立的 Logger。需要定制输出时，在传入的父容器中执行 `scope.registerInstance(Logger, customLogger)`，再调用 `createApp({ container: scope })`；其中 `customLogger` 是定制的 Logger 实例，该应用的控制器和中间件会共同使用它。可通过继承 Logger 并覆写 `info`、`warn`、`error` 定制输出，`log` 沿用 `info` 的行为。

请求链路会自动记录抛出的异常，分级规则如下：

- `AppError` 的业务码在 500 至 599 时记录 ERROR，其余预期业务失败记录 WARN，包括业务码 1001。
- Zod 参数校验错误记录 WARN；Koa 错误的 `status` 或 `statusCode` 为 4xx 时记录 WARN。
- 未知异常及其他错误记录 ERROR；同一次请求异常只自动记录一次，`mapError` 只负责生成响应。

HTTP 响应沿用原约定：路由业务错误使用响应信封，bodyParser 等前置中间件的错误仍由 Koa 返回原有状态和响应，同时记录异常日志。每个进入请求日志中间件的请求另有一条 INFO 访问日志，包含方法、路径、HTTP 状态与耗时；它与异常日志各有用途。`/validate` 的 `parseBody`、`rawBody` 诊断信息也使用 INFO。

启动时自动记录配置校验失败与端口监听失败，并以退出码 1 结束；成功监听记录 INFO。本功能不新增进程级 `uncaughtException` 或 `unhandledRejection` 处理策略。

## 🧰 内置工具


| 模块        | 路径                        | 用途                                 |
| --------- | ------------------------- | ---------------------------------- |
| JWT       | `src/utils/jwt.ts`        | `signToken` / `verifyToken`        |
| 密码        | `src/utils/encryption.ts` | `hashPassword` / `comparePassword` |
| 树形结构      | `src/utils/tree.ts`       | `listToTree` 扁平列表转树                |
| 分页 Schema | `src/schemas/base.ts`     | `PageSchema`（pageNo / pageSize）    |


接入鉴权时，可自行新增 `middlewares/auth.ts`，在路由上使用 `verifyToken` 并写入 `ctx.state.user`。

## 🧪 测试

详细用例见 [tests/README.md](tests/README.md)，包含每个固定编号的前置条件、步骤、组合输入、预期结果、工件与重跑命令。后续代码助手开发本项目时先阅读 [AGENTS.md](AGENTS.md)。

开发期间只运行相关场景，例如：

```bash
pnpm exec tsc --noEmit
pnpm exec tsc -p tsconfig.web.json --noEmit
pnpm exec tsc -p tests/fixtures/tsconfig.json
pnpm test:e2e tests/docs.e2e.test.ts -t DOC-002
pnpm test:e2e tests/logging.e2e.test.ts -t LOG-001
```

涉及首页、浏览器或编译产物的定向验证，先准备最新后端和前端 `dist`，再运行对应场景：

```bash
pnpm compile
pnpm test:e2e tests/build.e2e.test.ts -t BUILD-001
```

全部开发结束后再进行完整验收：

```bash
pnpm build
# pnpm test 执行相同的编译 + E2E 流程
```

E2E 的数据库用例通过 Testcontainers 创建独占 MySQL 8.4，使用测试假密钥并执行真实迁移；不连接开发库。缺少 Docker 或 Chromium 会明确失败，不跳过验收。首次运行需要下载容器镜像。

E2E 覆盖以下完整链路：

- `todos.e2e.test.ts`、`fullstack.e2e.test.ts`、`resilience.e2e.test.ts`：真实持久化、应用隔离、无 JS 首屏、浏览器 CRUD、XSS 转义、失败保留输入、开发热更新及数据库断线恢复。

- `http.test.ts`、`docs.e2e.test.ts`：现有接口、文档与本地资源、转换和默认值、依赖注入、路径/查询/请求体校验、环境开关。
- `logging.e2e.test.ts`：Logger 共享与隔离、错误单次记录、输出流与颜色、配置错误和端口占用。
- `build.e2e.test.ts`：纯 Node 加载编译产物，实际请求文档及业务接口，验证开发和生产行为，不预加载 ts-node 或路径别名工具。
- `build-workflow.e2e.test.ts`：在临时项目中运行真实编译器及 Vitest，验证成功报告、编译失败不沿用旧报告、E2E 失败阻断构建。不会递归运行本项目全套测试。

每次构建终端输出用例名、结果、耗时及失败信息，并生成以下工件（输出目录已忽略，不提交 Git）：

| 工件 | 内容 |
| --- | --- |
| `artifacts/e2e/report.md` | 本次构建的逐项报告，编译失败时说明 E2E 未执行 |
| `artifacts/e2e/report.json` | Vitest 原生用例结果、耗时、失败堆栈；编译失败时不生成 |
| `artifacts/e2e/build-report.json` | 构建阶段、E2E 状态、退出码和汇总 |
| `artifacts/e2e/openapi.json`、`http-contract.json` | 实际接口定义、请求响应与文档验收断言 |
| `artifacts/e2e/logging/logging-contract.json` | 日志链路、HTTP 响应、子进程及断言 |
| `artifacts/e2e/logging/*.stdout.log`、`*.stderr.log`、`normalized.log` | 保留 ANSI 的原始输出及规范化日志 |
| `artifacts/e2e/build/build-contract.json` | 编译产物的 HTTP 请求、响应、资源摘要与日志 |
| `artifacts/e2e/fullstack/` | SSR HTML、截图、trace、数据库状态和完整链路契约 |
| `artifacts/e2e/todos/`、`artifacts/e2e/resilience/` | CRUD、隔离及真实断线恢复契约 |
| `artifacts/e2e/workflow/workflow-contract.json` | 隔离构建进程的命令、退出码、报告和断言 |

相同代码版本执行 `pnpm install --frozen-lockfile`、`pnpm build` 可重新生成工件。契约中的动态时间、端口等会规范化；原生报告保留实际耗时。各场景工件的 README 提供重跑说明。完整验收须同时满足构建退出码为 0、总体报告成功、各契约 `complete: true` 且所有断言通过。

定向运行会覆盖原生 `report.json`，但不会刷新总体构建报告；各契约也可能仅含部分场景。每次构建清理总体报告及验收清单管理的契约，其余截图/日志可能保留历史证据，应以本次 `build-report.json` 和退出码为准。正式交付会再核对输入、产物、报告和契约 SHA-256，定向覆盖或修改任一受管文件后必须重新完整构建。

## 🔧 开发说明

- **入口**：`src/app.ts` 启动 `src/app/index.ts` 创建的 HTTP Server；应用组装在 `createApp()`，开发入口为 `scripts/dev.mjs`。
- **中间件顺序**：CORS → bodyParser → 静态文件 → 请求日志 → **responseHandler** → 页面资源运行时 → 路由。`responseHandler` 需包在路由外层，才能捕获路由内抛出的 `AppError`。
- **类型扩展**：修改 `ctx` 上的方法时，同步更新 `src/types/koa.d.ts`。
- **路径别名**：源码写 `@/xxx`；构建后由 `tsc-alias` 改写为相对路径。

## React SSR 与构建边界

后端保持 Node16/CommonJS 和装饰器编译。`tsconfig.web.json` 单独检查 React 与共享类型；Vite 分别输出 `dist/web/client` 和 `dist/web/server/entry-server.mjs`，各自只清理对应子目录。生产 runtime 从 manifest 读取哈希资源，不依赖当前工作目录。默认 `createApp()` 不启动 Vite；仅开发入口传入 Vite runtime，避免生产或 API 测试启动开发服务。

首页只在 `/` 注册，无 HTML catch-all。未知路径继续使用业务 404。React 接收服务端读取的相同初始数据进行 hydration，嵌入 JSON 转义特殊字符，浏览器 bundle 不包含数据库配置。首页渲染失败返回 HTTP 500 HTML，数据库失败返回 HTTP 503 HTML，均由现有 Logger 记录一次。
