// Maps errors thrown by domain modules (importers, Enable Banking client, SQLite) to HttpErrors with a
// Dutch, user-facing message, so the router never answers a predictable failure with a bare 500.
import { ImportError } from '../contracts.ts';
import { EnableBankingError, isConsentEnded, isRateLimited } from '../bank/client.ts';
import { HttpError } from '../http/router.ts';

/** Translate errors thrown by domain modules into HttpErrors with a Dutch, user-facing message. */
export function toHttpError(err: unknown): unknown {
  if (err instanceof HttpError) return err;
  if (err instanceof ImportError) return new HttpError(400, err.message);

  if (err instanceof EnableBankingError) {
    if (isRateLimited(err)) {
      return new HttpError(429, 'De bank accepteert tijdelijk geen verzoeken meer (limiet bereikt). Probeer het later opnieuw.');
    }
    if (isConsentEnded(err)) {
      return new HttpError(409, 'De toestemming voor de bankkoppeling is verlopen of ingetrokken. Koppel de rekening opnieuw.');
    }
    if (err.status === 0) {
      return new HttpError(502, 'Enable Banking is niet bereikbaar. Controleer de internetverbinding en probeer het opnieuw.');
    }
    return new HttpError(502, `Enable Banking gaf een fout (${err.code}): ${err.message}`);
  }

  if (err instanceof Error) {
    // node:sqlite constraint violations that slipped past validation (e.g. a race between two requests).
    const code = (err as { code?: unknown }).code;
    if (code === 'ERR_SQLITE_ERROR') {
      const m = err.message;
      if (/UNIQUE constraint failed/i.test(m)) return new HttpError(409, 'Dit bestaat al');
      if (/FOREIGN KEY constraint failed/i.test(m)) return new HttpError(409, 'Dit verwijst naar iets dat niet (meer) bestaat');
      if (/CHECK constraint failed/i.test(m)) return new HttpError(400, 'Ongeldige waarde');
      if (/database is (locked|busy)/i.test(m)) return new HttpError(503, 'De database is even bezet. Probeer het opnieuw.');
    }
    // Errors shaped like HttpError (status + message) from modules that define their own error class.
    const status = (err as { status?: unknown }).status;
    if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599 && err.message) {
      return new HttpError(status, err.message, (err as { details?: unknown }).details);
    }
  }
  return err;
}
