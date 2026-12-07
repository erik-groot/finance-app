// Gegevens (Meer › Gegevens), in the grouped-list language of Meer (DESIGN.md §6): backup, CSV export, import
// history, app version, Tailscale login and the offline cache. No amounts and no menu, so no toolbar capsule.
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { MeResponse } from '../../../shared/types.ts';
import { errorMessage, mutate, useQuery } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { cx, Spinner } from '../components/ui.tsx';
import { fmtBytes, fmtRelativeTime } from '../lib/format.ts';
import { Page, usePageHeader } from '../page.tsx';
import { toast } from '../state.ts';

export function Data(): JSX.Element {
  usePageHeader({ title: 'Gegevens', toolbar: false });
  const me = useQuery<MeResponse>('/api/me');
  const health = useQuery<{ ok: boolean; version: string }>('/api/health', { live: false });
  const [backingUp, setBackingUp] = useState(false);
  const [lastBackup, setLastBackup] = useState<{ file: string; sizeBytes: number; at: string } | null>(null);

  const backup = async () => {
    if (backingUp) return;
    setBackingUp(true);
    try {
      const res = await mutate<{ file: string; sizeBytes: number }>('POST', '/api/backup');
      setLastBackup({ ...res, at: new Date().toISOString() });
      toast('Back-up gemaakt', 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBackingUp(false);
    }
  };

  const clearCache = async () => {
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      reg?.active?.postMessage({ type: 'CLEAR_API_CACHE' });
      toast('Offline-cache gewist', 'success');
    } catch {
      toast('Kon de cache niet wissen', 'error');
    }
  };

  const fileName = lastBackup?.file.split(/[\\/]/).pop();
  const login = me.data
    ? me.data.login ? `${me.data.name ? `${me.data.name} · ` : ''}${me.data.login}` : me.data.devMode ? 'Ontwikkelmodus' : 'Onbekend'
    : '…';

  return (
    <Page>
      <div class="data-page">
        <h2 class="list-head">Back-up</h2>
        <section class="card list">
          <button type="button" class={cx('lrow', backingUp && 'is-busy')} onClick={() => void backup()} aria-busy={backingUp ? 'true' : undefined}>
            <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="database" size={18} /></span>
            <span class="lrow-title accent">Nu back-up maken</span>
            {backingUp && <Spinner size={16} />}
          </button>
          {lastBackup && (
            <div class="lrow">
              <span class="tile tile-pos lrow-tile" aria-hidden="true"><Icon name="check" size={16} strokeWidth={2.6} /></span>
              <span class="lrow-text">
                <span class="lrow-title one-line">{fileName}</span>
                <span class="lrow-sub">{fmtBytes(lastBackup.sizeBytes)} · {fmtRelativeTime(lastBackup.at)}</span>
              </span>
            </div>
          )}
        </section>
        <p class="list-foot">Elke nacht wordt automatisch een back-up gemaakt in de map <code>data/backups</code>. Maak er hier direct een, bijvoorbeeld voor een grote import.</p>

        <h2 class="list-head">Exporteren</h2>
        <section class="card list">
          {/* Plain `download`: the server's Content-Disposition name (with today's date) is kept. */}
          <a class="lrow" href="/api/export/transactions.csv" download>
            <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="download" size={18} /></span>
            <span class="lrow-title">Transacties downloaden</span>
            <span class="lrow-value">CSV</span>
          </a>
          <a class="lrow" href="#/import">
            <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="history" size={18} /></span>
            <span class="lrow-title">Importgeschiedenis</span>
            <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" size={18} /></span>
          </a>
        </section>
        <p class="list-foot">Puntkomma-gescheiden, opent in Numbers en Excel.</p>

        <h2 class="list-head">Over deze app</h2>
        <section class="card list no-tiles kv-list">
          <div class="lrow"><span class="lrow-title">Versie</span><span class="lrow-value">{health.data?.version ?? __APP_VERSION__}</span></div>
          <div class="lrow"><span class="lrow-title">Build</span><span class="lrow-value mono">{__APP_BUILD__}</span></div>
          <div class="lrow"><span class="lrow-title">Ingelogd als</span><span class="lrow-value">{login}</span></div>
          <div class="lrow"><span class="lrow-title">Toegang</span><span class="lrow-value">Alleen via Tailscale</span></div>
        </section>
        <p class="list-foot">Je gegevens staan alleen op de Mac mini, in één SQLite-bestand. Er gaat niets naar de cloud.</p>

        <section class="card list data-cache">
          <button type="button" class="lrow" onClick={() => void clearCache()}>
            <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="refresh" size={18} /></span>
            <span class="lrow-title">Offline-cache wissen</span>
          </button>
        </section>
        <p class="list-foot">Wist alleen de kopie op dit apparaat; de gegevens op de Mac mini blijven staan.</p>
      </div>
    </Page>
  );
}
