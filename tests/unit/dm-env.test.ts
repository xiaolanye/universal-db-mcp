import { describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { readDMEnv } from '../../src/mcp/dm-env';
import { DatabaseMCPServer } from '../../src/mcp/mcp-server';
import { resolvePermissions } from '../../src/utils/safety';

const env = {
  DAMENG_HOST: '192.0.2.1', DAMENG_PORT: '25233', DAMENG_USER: 'tester',
  DAMENG_PASSWORD: 'example', DAMENG_SCHEMA: 'BUSINESS', DAMENG_READ_ONLY: 'true',
};

describe('达梦固定连接', () => {
  it('独立传递登录用户、端口和业务模式', () => {
    expect(readDMEnv(env, 'safe')).toMatchObject({
      type: 'dm', host: env.DAMENG_HOST, port: 25233, user: 'tester', database: 'BUSINESS',
    });
  });

  it.each(['', '0', '65536', '123x'])('拒绝无效端口 %s', port => {
    expect(() => readDMEnv({ ...env, DAMENG_PORT: port }, 'safe')).toThrow('DAMENG_PORT');
  });

  it.each(['DAMENG_HOST', 'DAMENG_USER', 'DAMENG_PASSWORD', 'DAMENG_SCHEMA'])('拒绝缺失 %s', key => {
    expect(() => readDMEnv({ ...env, [key]: undefined }, 'safe')).toThrow();
  });

  it.each(['true', undefined, 'FALSE', ''])('只读开关为 %s 时禁止写入', value => {
    expect(resolvePermissions(readDMEnv({ ...env, DAMENG_READ_ONLY: value }, 'full'))).toEqual(['read']);
  });

  it('需要两个开关同时放行才能写入', () => {
    const writable = { ...env, DAMENG_READ_ONLY: 'false' };
    expect(resolvePermissions(readDMEnv(writable, 'safe'))).toEqual(['read']);
    expect(resolvePermissions(readDMEnv(writable, 'full'))).toContain('ddl');
    expect(resolvePermissions(readDMEnv(writable, 'readwrite'))).toEqual(['read', 'insert', 'update']);
  });

  it.each([true, false])('固定连接模式 %s 下的工具列表及调用权限', async fixed => {
    const server = new DatabaseMCPServer(fixed ? readDMEnv(env, 'safe') : undefined);
    const client = new Client({ name: 'unit-test', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    try {
      const names = (await client.listTools()).tools.map(t => t.name);
      expect(names).toContain('execute_query');
      for (const name of ['connect_database', 'disconnect_database']) {
        expect(names.includes(name)).toBe(!fixed);
        if (fixed) {
          const result = await client.callTool({ name, arguments: {} });
          expect(result.isError).toBe(true);
          expect(JSON.stringify(result.content)).toContain('固定连接模式');
        }
      }
    } finally {
      await client.close();
      await server.getServer().close();
    }
  });
});
