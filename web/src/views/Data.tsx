// Gegevens: backup, CSV export, import history link, app version, Tailscale login, local cache.
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { MeResponse } from '../../../shared/types.ts';
import { errorMessage, mutate, useQuery } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { Button, Card, LinkButton, Notice, PageIntro } from '../components/ui.tsx';
import { fmtBytes, fmtRelativeTime } from '../lib/format.ts';
import { Page } from '../page.tsx';
import { toast } from '../state.ts';

export function Data(): JSX.Element {
  const me = useQuery<MeResponse>('/api/me');
  const health = useQuery<{ ok: boolean; version: string }>('/api/health', { live: false });
  const [backingUp, setBackingUp] = useState(false);
  const [lastBackup, setLastBackup] = useState<{ file: string; sizeBytes: number; at: string } | null>(null);

  const backup = async () => {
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

  return (
    <Page>
      <div class="stack">
        <PageIntro>Je gegevens staan alleen op de Mac mini, in één SQLite-bestand. Er gaat niets naar de cloud.</PageIntro>

        <Card title="Back-up">
          <p class="muted small card-sub">Er wordt elke nacht automatisch een back-up gemaakt in de map <code>data/backups</code>. Maak er hier direct een, bijvoorbeeld voor een grote import.</p>
          <div class="btn-row"><Button variant="primary" icon="database" busy={backingUp} onClick={backup}>Nu back-up maken</Button></div>
          {lastBackup && (
            <Notice tone="success" title="Back-up opgeslagen">
              <span class="mono small">{fileName}</span> · {fmtBytes(lastBackup.sizeBytes)} · {fmtRelativeTime(lastBackup.at)}
            </Notice>
          )}
        </Card>

        <Card title="Exporteren">
          <p class="muted small card-sub">Alle transacties als CSV (puntkomma-gescheiden, opent in Numbers en Excel).</p>
          <div class="btn-row">
            {/* Plain `download`: the server's Content-Disposition name (with today's date) is kept. */}
            <LinkButton href="/api/export/transactions.csv" icon="download" download>Transacties downloaden</LinkButton>
            <LinkButton href="#/import" icon="folder">Importgeschiedenis</LinkButton>
          </div>
        </Card>

        <Card title="Over deze app">
          <dl class="kv kv-compact">
            <div class="kv-row"><dt>Versie</dt><dd>{health.data?.version ?? __APP_VERSION__}</dd></div>
            <div class="kv-row"><dt>Build</dt><dd class="mono">{__APP_BUILD__}</dd></div>
            <div class="kv-row"><dt>Ingelogd als</dt><dd>{me.data ? (me.data.login ? `${me.data.name ? `${me.data.name} · ` : ''}${me.data.login}` : me.data.devMode ? 'Ontwikkelmodus (geen Tailscale)' : 'Onbekend') : '…'}</dd></div>
            <div class="kv-row"><dt>Toegang</dt><dd><Icon name="link" size={14} /> Alleen via je Tailscale-netwerk</dd></div>
          </dl>
          <div class="btn-row"><Button small icon="trash" onClick={clearCache}>Offline-cache wissen</Button></div>
        </Card>
      </div>
    </Page>
  );
}
