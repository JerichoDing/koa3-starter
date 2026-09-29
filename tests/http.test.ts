import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { app } from '../src/app/index';


describe('HTTP 基础契约', () => {
  it('HTTP-001 健康检查返回成功信封与时间戳', async () => {
    const res = await request(app.callback()).get('/health');

    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.msg).toBe('success');
    expect(res.body.data.status).toBe('ok');
    expect(typeof res.body.data.timestamp).toBe('string');
  });

  it('HTTP-002 非法请求保留 HTTP 200 并返回业务码 400', async () => {
    const res = await request(app.callback()).post('/validate').send({
      username: 'ab',
      age: 2,
      ids: '1,2',
    });

    expect(res.status).toBe(200);
    expect(res.body.code).toBe(400);
    expect(res.body.data).toBeNull();
  });

  it('HTTP-003 合法请求将逗号分隔的 ID 转为数组', async () => {
    const res = await request(app.callback()).post('/validate').send({
      username: 'abcd',
      age: 2,
      ids: '1,2,3',
    });

    expect(res.status).toBe(200);
    expect(res.body.code).toBe(0);
    expect(res.body.data.body.ids).toEqual([1, 2, 3]);
  });
});
