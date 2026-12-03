// Enable Banking (PSD2) connection: status, linking flow, manual sync, revoke and account mapping.
import { existsSync } from 'node:fs';
import type { AppContext } from '../app.ts';
import { run } from '../db/db.ts';
import { HttpError, redirect } from '../http/router.ts';
import { psuHeadersFrom } from '../http/auth.ts';
import { handleBankCallback, startBankAuth } from '../bank/flow.ts';
import { bankStatus, mapConnectionAccount, revokeConnection } from '../bank/status.ts';
import { syncAll } from '../bank/sync.ts';
import { toHttpError } from './errors.ts';
import { has, idParam, readObject, reqInt, reqStr, requireRef, requireRow, type Routes } from './util.ts';

export const BANK_SETTINGS_ROUTE = '/#/settings/bank';

/** Throws a 400 with a Dutch explanation when the app cannot talk to Enable Banking yet. */
export function assertBankConfigured(ctx: AppContext, opts: { needPublicUrl: boolean }): void {
  const { enableBanking, publicUrl } = ctx.config;
  if (!enableBanking.appId) {
    throw new HttpError(400, 'De bankkoppeling is nog niet ingesteld: vul ENABLE_BANKING_APP_ID in .env in en herstart de app.');
  }
  if (!existsSync(enableBanking.keyPath)) {
    throw new HttpError(400, 'De privésleutel van Enable Banking is niet gevonden. Zet het .pem-bestand op de plek van ENABLE_BANKING_KEY_PATH.');
  }
  if (opts.needPublicUrl && !publicUrl) {
    throw new HttpError(400, 'PUBLIC_URL is niet ingesteld in .env. Die is nodig voor de terugkoppeling van de bank.');
  }
}

/** Redirect target for the browser after the bank callback. Messages are kept short for the URL. */
export function callbackErrorLocation(message: string): string {
  const clean = message.replace(/\s+/g, ' ').trim().slice(0, 300) || 'Koppelen is mislukt';
  return `${BANK_SETTINGS_ROUTE}?error=${encodeURIComponent(clean)}`;
}

export function registerBankRoutes(r: Routes, ctx: AppContext): void {
  const { db } = ctx;

  r.get('/api/bank/status', async () => await bankStatus(ctx));

  r.post('/api/bank/connect', async ({ req }) => {
    const o = await readObject(req);
    const aspspName = has(o, 'aspspName') ? reqStr(o, 'aspspName', 'Bank', 100) : 'Rabobank';
    assertBankConfigured(ctx, { needPublicUrl: true });
    return await startBankAuth(ctx, aspspName);
  });

  // Browser redirect from the bank (via Enable Banking). Not JSON: always answers with a 302 into the PWA.
  r.get('/eb/callback', async ({ req, res, query }) => {
    const bankError = query.get('error');
    if (bankError) {
      const detail = query.get('error_description');
      const msg = bankError === 'access_denied'
        ? 'Het koppelen is geannuleerd bij de bank.'
        : `De bank meldde een fout: ${(detail || bankError).slice(0, 200)}`;
      // The attempt is over: drop its never-completed pending connection so the state cannot be reused.
      const state = query.get('state');
      if (state && state.length <= 512) {
        run(db, "DELETE FROM bank_connections WHERE status = 'pending' AND session_id IS NULL AND auth_state = ?", state);
      }
      console.warn(`[bank] callback: bank returned error=${bankError.slice(0, 100)}`);
      redirect(res, callbackErrorLocation(msg));
      return undefined;
    }
    const code = query.get('code') ?? '';
    const state = query.get('state') ?? '';
    if (!code || !state || code.length > 4096 || state.length > 512) {
      redirect(res, callbackErrorLocation('Ongeldige terugkoppeling van de bank. Probeer opnieuw te koppelen.'));
      return undefined;
    }
    try {
      // The user is present (browser redirect), so the initial sync may use PSU headers.
      await handleBankCallback(ctx, code, state, psuHeadersFrom(req));
      redirect(res, `${BANK_SETTINGS_ROUTE}?linked=1`);
    } catch (err) {
      const mapped = toHttpError(err);
      const msg = mapped instanceof Error && mapped.message ? mapped.message : 'Koppelen is mislukt';
      // Expected failures (unknown/expired state) get a one-line warning, real errors the full stack.
      if (mapped instanceof HttpError && mapped.status < 500) console.warn(`[bank] callback rejected: ${msg}`);
      else console.error('[bank] callback failed', err);
      redirect(res, callbackErrorLocation(msg));
    }
    return undefined;
  });

  r.post('/api/bank/sync', async ({ req }) => {
    assertBankConfigured(ctx, { needPublicUrl: false });
    return await syncAll(ctx, 'manual', psuHeadersFrom(req));
  });

  r.delete('/api/bank/connections/:id', async ({ params }) => {
    const id = idParam(params);
    requireRow(db, 'bank_connections', id);
    await revokeConnection(ctx, id);
    return { ok: true };
  });

  r.patch('/api/bank/connections/:id/accounts', async ({ req, params }) => {
    const id = idParam(params);
    requireRow(db, 'bank_connections', id);
    const o = await readObject(req);
    const uid = reqStr(o, 'uid', 'Bankrekening (uid)', 200);
    const accountId = reqInt(o, 'accountId', 'Rekening', 1, Number.MAX_SAFE_INTEGER);
    requireRef(db, 'accounts', accountId, 'Rekening');
    return await mapConnectionAccount(ctx, id, uid, accountId);
  });
}
