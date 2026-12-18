import type { DbConfig } from '../types/adapter.js';

/** 固定达梦连接。凭据只从客户端注入的环境变量读取。 */
export function readDMEnv(env: NodeJS.ProcessEnv, mode: string): DbConfig {
  const { DAMENG_HOST: host, DAMENG_PORT: port, DAMENG_USER: user,
    DAMENG_PASSWORD: password, DAMENG_SCHEMA: database } = env;
  if (!host || !/^[a-zA-Z0-9._-]+$/.test(host) || !user?.trim() || !password || !database?.trim()) {
    throw new Error('请检查 DAMENG_HOST、DAMENG_USER、DAMENG_PASSWORD 和 DAMENG_SCHEMA');
  }
  if (!port || !/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error('DAMENG_PORT 必须为 1 到 65535 之间的整数');
  }
  // 只有客户端和环境变量均明确允许时才授予写权限。
  const permissionMode = env.DAMENG_READ_ONLY === 'false' && (mode === 'full' || mode === 'readwrite')
    ? mode : 'safe';
  return {
    type: 'dm', host, port: Number(port), user, password, database,
    permissionMode, allowWrite: permissionMode !== 'safe', fixedConnection: true,
  };
}
