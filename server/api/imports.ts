// File import (Rabobank CSV / CAMT.053 / investment mutations) and import history.
import type { AppContext } from '../app.ts';
import { ImportError, type IngestResult, type ParsedImport } from '../contracts.ts';
import { all, run } from '../db/db.ts';
import { rowToImport } from '../db/mappers.ts';
import { HttpError, readBody } from '../http/router.ts';
import { parseImportFile } from '../import/index.ts';
import { createImportRecord, finishImportRecord, ingest } from '../ledger/ingest.ts';
import type { ImportRecord, ImportResponse } from '../../shared/types.ts';
import { bad, uploadFilename, type Routes } from './util.ts';

export const MAX_IMPORT_BYTES = 25 * 1024 * 1024;

/** Merge warnings from the parser and from ingest, keeping order and dropping exact duplicates. */
export function mergeWarnings(...lists: Array<readonly string[] | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const w of list ?? []) {
      if (typeof w !== 'string' || w.trim() === '' || seen.has(w)) continue;
      seen.add(w);
      out.push(w);
    }
  }
  return out;
}

export function registerImportRoutes(r: Routes, ctx: AppContext): void {
  const { db } = ctx;

  r.post('/api/import', async ({ req }): Promise<ImportResponse> => {
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > MAX_IMPORT_BYTES) throw new HttpError(413, 'Bestand is te groot (maximaal 25 MB)');
    const filename = uploadFilename(req.headers['x-filename']);
    const body = await readBody(req, MAX_IMPORT_BYTES);
    if (body.length === 0) bad('Het bestand is leeg');

    let parsed: ParsedImport;
    try {
      parsed = parseImportFile(new Uint8Array(body.buffer, body.byteOffset, body.byteLength), filename);
    } catch (err) {
      if (err instanceof ImportError) throw new HttpError(400, err.message);
      throw err;
    }
    if (parsed.accounts.length === 0) {
      const why = parsed.warnings.length > 0 ? ` ${parsed.warnings.slice(0, 3).join(' ')}` : '';
      bad(`Het bestand bevat geen transacties die geïmporteerd kunnen worden.${why}`);
    }

    const importId = createImportRecord(db, filename, parsed.format);
    let result: IngestResult;
    try {
      result = ingest(db, parsed.accounts, { source: 'csv', importId });
    } catch (err) {
      // ingest is transactional, so nothing was stored: drop the empty import record as well.
      run(db, 'DELETE FROM imports WHERE id = ?', importId);
      if (err instanceof ImportError) throw new HttpError(400, err.message);
      throw err;
    }

    const warnings = mergeWarnings(parsed.warnings, result.warnings);
    finishImportRecord(db, importId, result, parsed.warnings);
    // Make the stored record exact regardless of how finishImportRecord counts: the file's row count is what
    // the parser saw (skipped rows included), and warnings are stored once, merged.
    run(
      db,
      'UPDATE imports SET rows_total = ?, rows_new = ?, rows_duplicate = ?, warnings_json = ? WHERE id = ?',
      parsed.rowsTotal, result.rowsNew, result.rowsDuplicate, JSON.stringify(warnings), importId,
    );

    return {
      importId,
      format: parsed.format,
      rowsTotal: parsed.rowsTotal,
      rowsNew: result.rowsNew,
      rowsDuplicate: result.rowsDuplicate,
      accounts: result.accounts.map((a) => ({ accountId: a.accountId, name: a.name, created: a.created, rowsNew: a.rowsNew })),
      warnings,
    };
  });

  r.get('/api/imports', (): ImportRecord[] =>
    all(db, 'SELECT * FROM imports ORDER BY created_at DESC, id DESC LIMIT 500').map(rowToImport));
}
