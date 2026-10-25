import z from 'zod';
import { parse } from 'path-to-regexp';

import type { HttpMethod, RouteDefinition } from './decorators';

type JsonSchema = Record<string, unknown>;

/** 与实际注册过程同步构造的 OpenAPI 文档；每个应用持有独立实例。 */
export class ApiDocumentation {
  readonly document = {
    openapi: '3.1.0',
    info: { title: 'Koa Starter API', version: '1.0.0' },
    paths: {} as Record<string, Partial<Record<HttpMethod, Record<string, unknown>>>>,
  };

  /**
   * 将单条真实路由转换成 OpenAPI operation。
   * 请求使用 Zod 的 input 表示，响应使用 output 表示，因此 transform/default 前后的
   * 类型不会混淆；转换失败直接中止应用启动，避免接口存在但契约悄悄缺失。
   */
  add(method: HttpMethod, path: string, definition: RouteDefinition) {
    const tokens = parse(path).tokens;
    if (tokens.some((token) => token.type === 'group' || token.type === 'wildcard')) {
      throw new Error(`${method.toUpperCase()} ${path} 的可选或通配路径无法表示为单条 OpenAPI 路径`);
    }
    const names = tokens.flatMap((token) => token.type === 'param' ? [token.name] : []);
    const documentPath = tokens.map((token) =>
      token.type === 'text' ? token.value : token.type === 'param' ? `{${token.name}}` : ''
    ).join('');
    const pathItem = this.document.paths[documentPath] ?? {};
    if (pathItem[method]) {
      throw new Error(`重复路由: ${method.toUpperCase()} ${documentPath}`);
    }

    const operation: Record<string, unknown> = {
      summary: definition.summary,
      ...(definition.description ? { description: definition.description } : {}),
      ...(definition.tags ? { tags: definition.tags } : {}),
      responses: Object.fromEntries(
        Object.entries(definition.responses).map(([status, response]) => [
          status,
          {
            description: response.description,
            content: {
              [response.contentType ?? 'application/json']: {
                schema: this.schema(response.schema, 'output'),
                ...(response.example !== undefined ? { example: response.example } : {}),
              },
            },
          },
        ])
      ),
    };

    const request = definition.request?.shape;
    if (request?.body) {
      operation.requestBody = {
        required: !request.body.isOptional(),
        content: {
          'application/json': {
            schema: this.schema(request.body, 'input', definition.inputOverrides),
            ...(definition.requestExample !== undefined
              ? { example: definition.requestExample }
              : {}),
          },
        },
      };
    }

    const parameters: Record<string, unknown>[] = [];
    for (const location of ['params', 'query'] as const) {
      if (!request?.[location]) continue;
      const schema = this.schema(request[location], 'input', definition.inputOverrides);
      if (schema.type !== 'object' || !schema.properties) {
        throw new Error(`${method.toUpperCase()} ${path} 的 ${location} 必须声明为对象 schema`);
      }
      const required = (schema.required ?? []) as string[];
      if (location === 'params') {
        const declared = Object.keys(schema.properties as object);
        if (names.length !== declared.length || names.some((name) => !declared.includes(name))) {
          throw new Error(`${method.toUpperCase()} ${path} 的路径参数与 request.params 不一致`);
        }
      }
      for (const [name, property] of Object.entries(
        schema.properties as Record<string, JsonSchema>
      )) {
        parameters.push({
          name,
          in: location === 'params' ? 'path' : 'query',
          required: location === 'params' || required.includes(name),
          schema: property,
          ...(property.description ? { description: property.description } : {}),
        });
      }
    }
    // 未提供 params 校验的 Controller 仍可读取原始 ctx.params，但文档不能遗漏路径参数。
    if (!request?.params) {
      for (const name of names) parameters.push({ name, in: 'path', required: true, schema: { type: 'string' } });
    }
    if (parameters.length) operation.parameters = parameters;
    pathItem[method] = operation;
    this.document.paths[documentPath] = pathItem;
  }

  /**
   * 生成兼容 OpenAPI 3.1 的 JSON Schema 2020-12。
   * inputOverrides 按 Zod 对象身份完整替换节点，不能把 coercion 输出类型误写成输入限制。
   * 不启用 unrepresentable: 'any'，日期等无法描述的类型必须由接口作者显式解决。
   */
  private schema(
    schema: z.ZodType,
    io: 'input' | 'output',
    overrides?: RouteDefinition['inputOverrides']
  ): JsonSchema {
    return z.toJSONSchema(schema, {
      target: 'draft-2020-12',
      io,
      override: ({ zodSchema, jsonSchema }) => {
        const replacement = overrides?.get(zodSchema as unknown as z.ZodType);
        if (!replacement) return;
        for (const key of Object.keys(jsonSchema)) delete (jsonSchema as JsonSchema)[key];
        Object.assign(jsonSchema, replacement);
      },
    });
  }
}
