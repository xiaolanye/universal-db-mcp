import { describe, it, expect } from 'vitest';
import { buildDMConnectionConfig } from '../../src/adapters/dm';

describe('DMAdapter connection config', () => {
  it('should prefer connectString over host/port object fields', () => {
    const config = buildDMConnectionConfig({
      host: '192.0.2.1',
      port: 5236,
      user: 'example-user',
      password: 'example-password',
      database: 'EXAMPLE_SCHEMA',
    });

    expect(config.connectString).toBe('192.0.2.1:5236');
    expect(config.user).toBe('example-user');
    expect(config.password).toBe('example-password');
    expect(config.schema).toBe('EXAMPLE_SCHEMA');
    expect(config.loginEncrypt).toBe(true);
    expect(config.cipherPath).toBe('');
    expect(config.host).toBeUndefined();
    expect(config.port).toBeUndefined();
  });

  it('should use default DM port when port is not provided', () => {
    const config = buildDMConnectionConfig({
      host: 'db.example.com',
      user: 'u',
      password: 'p',
    });

    expect(config.connectString).toBe('db.example.com:5236');
  });
});
