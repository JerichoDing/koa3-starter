import { createReadStream } from 'node:fs';
import path from 'node:path';
import type { RouterInstance } from '@koa/router';
import type { Context } from 'koa';
import { inject } from 'tsyringe';
import z from 'zod';

import { Controller, Route } from './decorators';
import { ApiDocumentation } from './documentation';

/** 页面引用、冲突检查及资源注册共用同一白名单，防止资源路径声明发生漂移。 */
export const documentationAssets = [
  { path: '/docs/swagger-ui.css', filename: 'swagger-ui.css', contentType: 'text/css' },
  {
    path: '/docs/swagger-ui-bundle.js',
    filename: 'swagger-ui-bundle.js',
    contentType: 'application/javascript',
  },
] as const;

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Koa Starter API 文档</title>
  <link rel="stylesheet" href="${documentationAssets[0].path}">
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="${documentationAssets[1].path}"></script>
  <script>
    SwaggerUIBundle({ url: '/openapi.json', dom_id: '#swagger-ui', deepLinking: true, validatorUrl: null });
  </script>
</body>
</html>`;

/** 文档接口通过构造注入获取当前应用的定义，不从全局容器读取共享状态。 */
@Controller('')
export class DocsController {
  constructor(@inject(ApiDocumentation) private readonly documentation: ApiDocumentation) {}

  /** 返回本地 Swagger UI 页面；浏览器随后从同服务加载资源与 OpenAPI 定义。 */
  @Route('get', '/docs', {
    summary: '浏览接口文档',
    tags: ['文档'],
    responses: {
      200: { description: 'Swagger UI 页面', contentType: 'text/html', schema: z.string() },
    },
  })
  async show(ctx: Context) {
    ctx.type = 'html';
    ctx.body = html;
  }

  /** 直接返回注入的当前应用契约，保持 OpenAPI 标准结构，供 UI 和客户端工具读取。 */
  @Route('get', '/openapi.json', {
    summary: '获取当前服务的 OpenAPI 定义',
    tags: ['文档'],
    responses: {
      200: {
        description: 'OpenAPI 3.1 文档，直接返回标准结构，不包裹业务响应信封',
        schema: z.object({
          openapi: z.literal('3.1.0'),
          info: z.object({ title: z.string(), version: z.string() }),
          paths: z.record(z.string(), z.unknown()),
        }),
      },
    },
  })
  async specification(ctx: Context) {
    ctx.type = 'application/json';
    ctx.body = this.documentation.document;
  }
}

/**
 * 挂载 Swagger UI 的两个固定本地资源；资源文件不作为业务 API 写入 OpenAPI paths。
 * 使用包内文件并限制路径白名单，避免 CDN 依赖及任意文件读取；仅在文档开启时调用。
 */
export function mountDocumentationAssets(router: RouterInstance) {
  const assetDirectory = path.dirname(require.resolve('swagger-ui-dist/package.json'));
  for (const asset of documentationAssets) {
    router.get(asset.path, async (ctx) => {
      ctx.type = asset.contentType;
      ctx.body = createReadStream(path.join(assetDirectory, asset.filename));
    });
  }
}
