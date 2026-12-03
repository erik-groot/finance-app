// Maintenance endpoints: on-demand backup and the full transaction export.
import type { AppContext } from '../app.ts';
import { runBackup } from '../maintenance/backup.ts';
import { exportTransactionsCsv } from '../maintenance/export.ts';
import { todayLocal } from '../../shared/dates.ts';
import type { Routes } from './util.ts';

export function registerMaintenanceRoutes(r: Routes, ctx: AppContext): void {
  const { db, config } = ctx;

  r.post('/api/backup', () => runBackup(db, config));

  // Written directly (not JSON): returning undefined tells the router the response is done.
  r.get('/api/export/transactions.csv', ({ res }) => {
    const csv = exportTransactionsCsv(db);
    const filename = `transacties-${todayLocal(config.timeZone)}.csv`;
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': Buffer.byteLength(csv),
      'Cache-Control': 'no-store',
    });
    res.end(csv);
    return undefined;
  });
}
