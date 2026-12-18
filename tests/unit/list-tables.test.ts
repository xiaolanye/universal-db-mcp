import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { DatabaseService } from '../../src/core/database-service.js';
import { DatabaseMCPServer } from '../../src/mcp/mcp-server.js';
import type { DbAdapter, SchemaInfo } from '../../src/types/adapter.js';

const config = { type: 'mysql', permissionMode: 'safe' } as const;
function fixture() {
  const schema: SchemaInfo = {
    databaseType: 'mysql', databaseName: 'demo',
    tables: [{ name: 'orders', columns: [], indexes: [], primaryKeys: [] }],
  };
  return {
    connect: vi.fn(), disconnect: vi.fn(), executeQuery: vi.fn(), isWriteOperation: vi.fn(),
    listTables: vi.fn(async () => ['orders', 'history.orders']),
    getSchema: vi.fn(async () => schema),
  } satisfies DbAdapter;
}

describe('list_tables', () => {
  it('shares concurrent calls, isolates returned arrays and handles refresh and clear', async () => {
    const a = fixture();
    const s = new DatabaseService(a, config);
    const [first, second] = await Promise.all([s.listTables(), s.listTables()]);
    first.pop();
    expect(second).toEqual(['orders', 'history.orders']);
    expect(await s.listTables()).toEqual(second);
    expect(a.listTables).toHaveBeenCalledTimes(1);
    await s.listTables(true);
    s.clearSchemaCache();
    await s.listTables();
    expect(a.listTables).toHaveBeenCalledTimes(3);
    expect(a.getSchema).not.toHaveBeenCalled();
  });

  it('does not cache failures or repopulate a cleared cache from a late response', async () => {
    const a = fixture();
    const s = new DatabaseService(a, config);
    a.listTables.mockRejectedValueOnce(new Error('offline'));
    await expect(s.listTables()).rejects.toThrow('offline');
    const late = s.listTables();
    s.clearSchemaCache();
    await late;
    await s.listTables();
    expect(a.listTables).toHaveBeenCalledTimes(3);
  });

  it.each([{ ttl: 0 }, { enabled: false }])('honours cache settings %o', async options => {
    const a = fixture();
    const s = new DatabaseService(a, config, options);
    await s.listTables();
    await s.listTables();
    expect(a.listTables).toHaveBeenCalledTimes(2);
  });

  it('reuses complete metadata and invalidates it on a forced table refresh', async () => {
    const a = fixture();
    const s = new DatabaseService(a, config);
    await s.getSchema();
    expect(await s.listTables()).toEqual(['orders']);
    expect(a.listTables).not.toHaveBeenCalled();
    await s.listTables(true);
    await s.getSchema();
    expect(a.getSchema).toHaveBeenCalledTimes(2);
  });

  it('preserves schema-based fallback for other adapters', async () => {
    const a: DbAdapter = fixture();
    delete a.listTables;
    const s = new DatabaseService(a, config);
    expect(await s.listTables()).toEqual(['orders']);
    expect(a.getSchema).toHaveBeenCalledOnce();
  });

  it('exposes compact lists through MCP and leaves get_schema available', async () => {
    const a = fixture();
    const server = new DatabaseMCPServer(config);
    server.setAdapter(a);
    const client = new Client({ name: 'unit', version: '1' });
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(left);
    await client.connect(right);
    try {
      const tools = (await client.listTools()).tools.map(t => t.name);
      expect(tools).toEqual(expect.arrayContaining(['list_tables', 'get_schema']));
      for (const forceRefresh of [false, false, true]) {
        const result = await client.callTool({ name: 'list_tables', arguments: { forceRefresh } });
        expect(result.content).toEqual([{ type: 'text', text: '{"tables":["orders","history.orders"]}' }]);
      }
      expect(a.listTables).toHaveBeenCalledTimes(2);
      expect(a.getSchema).not.toHaveBeenCalled();
      const result = await client.callTool({ name: 'get_schema', arguments: {} });
      expect(result.content).toEqual([{ type: 'text', text: JSON.stringify({
        detail: 'summary', databaseType: 'mysql', tableCount: 2,
        tables: [{ name: 'orders' }, { name: 'history.orders' }],
      }) }]);
      expect(a.getSchema).not.toHaveBeenCalled();
      const full = await client.callTool({ name: 'get_schema', arguments: { detail: 'full' } });
      expect(full.isError).toBeFalsy();
      expect(JSON.stringify(full.content)).toContain('primaryKeys');
      expect(a.getSchema).toHaveBeenCalledOnce();
    } finally {
      await client.close();
      await server.getServer().close();
    }
  });
});

describe('get_table_info', () => {
  const table = { name: 'orders', schema: 'app', columns: [], primaryKeys: ['id'] };
  const archived = { ...table, name: 'history.orders', schema: 'history' };
  function targeted() {
    const a = fixture();
    return { ...a, getTableMetadata: vi.fn(async () => [table, archived]) };
  }

  it('queries one table without loading or populating the complete schema', async () => {
    const a = targeted();
    const s = new DatabaseService(a, config);
    expect(await s.getTableInfo('history.orders')).toBe(archived);
    expect(a.getTableMetadata).toHaveBeenCalledWith({ name: 'orders', schema: 'history' });
    await s.getTableInfo('history.orders');
    expect(a.getTableMetadata).toHaveBeenCalledOnce();
    expect(s.getCacheStats().isCached).toBe(false);
    expect(await s.getTableInfo('orders')).toBe(table);
    expect(await s.getTableInfo('APP.ORDERS')).toBe(table);
    expect(a.getSchema).not.toHaveBeenCalled();
  });

  it('does not guess another owner, even when only one candidate exists', async () => {
    const a = targeted();
    a.getTableMetadata.mockResolvedValueOnce([table]);
    const s = new DatabaseService(a, config);
    await expect(s.getTableInfo('missing.orders')).rejects.toThrow('不存在');
    a.getTableMetadata.mockResolvedValueOnce([archived, { ...table, name: 'app.orders' }]);
    await expect(s.getTableInfo('orders')).rejects.toThrow('歧义');
    expect(a.getSchema).not.toHaveBeenCalled();
  });

  it('uses a warm full schema, then honours forceRefresh, expiry and clear_cache', async () => {
    const a = targeted();
    const s = new DatabaseService(a, config);
    await s.getSchema();
    await s.getTableInfo('orders');
    expect(a.getTableMetadata).not.toHaveBeenCalled();
    await s.getTableInfo('orders', true);
    await s.getTableInfo('orders');
    expect(a.getTableMetadata).toHaveBeenCalledOnce();
    s.clearSchemaCache();
    await s.getTableInfo('orders');
    expect(a.getTableMetadata).toHaveBeenCalledTimes(2);
    const expired = new DatabaseService(a, config, { ttl: 0 });
    await expired.getTableInfo('orders');
    await expired.getTableInfo('orders');
    expect(a.getTableMetadata).toHaveBeenCalledTimes(4);
  });

  it('keeps the full schema path available for legacy adapters', async () => {
    const a = fixture();
    const s = new DatabaseService(a, config);
    expect((await s.getTableInfo('orders')).name).toBe('orders');
    expect(a.getSchema).toHaveBeenCalledOnce();
  });
});

describe('metadata filters', () => {
  it('keeps quoted names in bind values, including on foreign key lookups', async () => {
    const { MySQLAdapter } = await import('../../src/adapters/mysql.js');
    const adapter = new MySQLAdapter({ host: 'localhost', port: 3306, database: 'demo' });
    const query = vi.fn(async () => [[{}], []]);
    const execute = vi.fn(async (_sql: string, _params: string[]) => [[], []]);
    Object.assign(adapter, { pool: { query, execute } });
    const name = "order's history";
    await adapter.getTableMetadata({ name });
    expect(execute).toHaveBeenCalledTimes(4);
    for (const [sql, params] of execute.mock.calls) {
      expect(sql).not.toContain(name);
      expect(sql).toContain('LOWER(?)');
      expect(params).toEqual([name]);
    }
  });

  it('binds both schema and table and does not fetch indexes for a missing table', async () => {
    const { KingbaseAdapter } = await import('../../src/adapters/kingbase.js');
    const adapter = new KingbaseAdapter({ host: 'localhost', port: 54321, database: 'demo' });
    const query = vi.fn(async (_sql: string, _params?: string[]) => ({ rows: [] }));
    Object.assign(adapter, { pool: { query } });
    const target = { name: 'orders', schema: 'history' };
    expect(await adapter.getTableMetadata(target)).toEqual([]);
    const lookups = query.mock.calls.filter(([sql]) => sql.includes('information_schema.columns'));
    expect(lookups).toHaveLength(2);
    for (const [sql, params] of lookups) {
      expect(sql).toContain('$1');
      expect(sql).toContain('$2');
      expect(params).toEqual(['orders', 'history']);
    }
    expect(query.mock.calls.some(([sql]) => sql.includes('pg_index'))).toBe(false);
  });
});
