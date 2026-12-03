import { resolve } from 'node:path';

export interface Config {
  host: string;
  port: number;
  publicUrl: string | null;        // e.g. https://host.tailXXXX.ts.net:8445 (no trailing slash)
  allowedLogins: string[];         // empty = any tailnet user
  dataDir: string;
  dbFile: string;
  backupDir: string;
  enableBanking: { appId: string | null; keyPath: string };
  timeZone: string;
  syncTimes: string[];             // 'HH:MM' local
  devNoAuth: boolean;
  version: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = resolve(env.DATA_DIR || './data');
  const publicUrl = (env.PUBLIC_URL || '').trim().replace(/\/+$/, '') || null;
  const syncTimes = (env.SYNC_TIMES || '07:15,13:15,19:15')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s))
    .slice(0, 4); // Rabobank: max 4 unattended calls per day
  return {
    host: env.HOST || '127.0.0.1',
    port: Number(env.PORT || 4500),
    publicUrl,
    allowedLogins: (env.ALLOWED_LOGINS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    dataDir,
    dbFile: resolve(dataDir, 'finance.db'),
    backupDir: resolve(dataDir, 'backups'),
    enableBanking: {
      appId: (env.ENABLE_BANKING_APP_ID || '').trim() || null,
      keyPath: resolve(env.ENABLE_BANKING_KEY_PATH || resolve(dataDir, 'enablebanking.pem')),
    },
    timeZone: env.TZ || 'Europe/Amsterdam',
    syncTimes,
    devNoAuth: env.DEV_NO_AUTH === '1',
    version: '0.1.0',
  };
}
