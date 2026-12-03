import { loadConfig } from './config.ts';
import { openDb } from './db/db.ts';
import { createApp } from './app.ts';
import { seedIfEmpty } from './categorize/seed.ts';
import { startScheduler } from './bank/scheduler.ts';
import { startBackupSchedule } from './maintenance/backup.ts';

const config = loadConfig();
const db = openDb(config.dbFile);
seedIfEmpty(db);

const { server } = createApp({ db, config });
const stopScheduler = startScheduler({ db, config });
const stopBackups = startBackupSchedule({ db, config });

server.listen(config.port, config.host, () => {
  console.log(`[finance] listening on http://${config.host}:${config.port} (public: ${config.publicUrl ?? 'not set'})`);
});

let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[finance] ${signal}, shutting down`);
  stopScheduler();
  stopBackups();
  server.close(() => {
    try { db.close(); } catch { /* already closed */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
