// Bankkoppeling (Enable Banking), in the grouped-list language of Meer (DESIGN.md §6): the connection status with
// one sync line, the actions, per connection its consent and linked accounts, the recent updates with status glyphs
// (no coloured dots), and the one-time setup checklist. No amounts and no menu, so no toolbar capsule.
import type { ComponentChildren, JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { AccountSummary, BankConnection, BankStatus, SyncRunInfo } from '../../../shared/types.ts';
import { errorMessage, mutate, request, useQuery } from '../api.ts';
import { Icon, type IconName } from '../components/icons.tsx';
import { Button, CopyButton, cx, ErrorState, Notice, SkeletonRows } from '../components/ui.tsx';
import { statusLine } from '../lib/accounts.ts';
import { fmtDateMedium, fmtIban, fmtRelativeTime, fmtTime, plural } from '../lib/format.ts';
import { CONNECTION_STATUS_LABELS, SYNC_STATUS_LABELS, SYNC_TRIGGER_LABELS } from '../lib/labels.ts';
import { Page, usePageHeader } from '../page.tsx';
import { confirmDialog, navigate, today, toast } from '../state.ts';

function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
}

export function Bank(props: { query: Record<string, string> }): JSX.Element {
  usePageHeader({ title: 'Bankkoppeling', toolbar: false });
  const q = useQuery<BankStatus>('/api/bank/status');
  const s = q.data;
  const linked = props.query.linked === '1';
  const linkError = props.query.error;
  const clearBanner = () => navigate('#/settings/bank', { replace: true });

  return (
    <Page>
      <div class="bank-page">
        {linked && (
          <Notice tone="success" title="Rabobank gekoppeld" onClose={clearBanner}>
            Je betaalrekening is gekoppeld. De eerste keer worden zoveel mogelijk transacties opgehaald; dat kan even duren.
          </Notice>
        )}
        {linkError && (
          <Notice tone="error" title="Koppelen is niet gelukt" onClose={clearBanner}>
            {safeDecode(linkError)}
          </Notice>
        )}
        {!s ? (
          q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <section class="card"><SkeletonRows rows={4} /></section>
        ) : !s.configured ? (
          <SetupChecklist s={s} />
        ) : (
          <Configured s={s} loading={q.loading} />
        )}
        <p class="list-foot bank-foot">
          Via Enable Banking haalt de app de transacties van je Rabobank-betaalrekening automatisch op, een paar keer per dag.
          Spaarrekeningen, creditcards en beleggingen zitten niet in deze koppeling; die importeer je met een CSV.
        </p>
      </div>
    </Page>
  );
}

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

// ---------- setup ----------

function Step(props: { n: number; done: boolean; title: string; children?: ComponentChildren }): JSX.Element {
  return (
    <li class={cx('lrow step-row', props.done && 'is-done')}>
      <span class={cx('tile lrow-tile', props.done ? 'tile-pos' : 'tile-slot step-num')} aria-hidden="true">
        {props.done ? <Icon name="check" size={16} strokeWidth={2.6} /> : props.n}
      </span>
      <span class="lrow-text">
        <span class="lrow-title">{props.title}<span class="sr-only">{props.done ? ' (gedaan)' : ' (nog te doen)'}</span></span>
        {props.children && <span class="lrow-sub step-body">{props.children}</span>}
      </span>
    </li>
  );
}

function SetupChecklist(props: { s: BankStatus }): JSX.Element {
  const { s } = props;
  return (
    <>
      <h2 class="list-head">Instellen</h2>
      <ol class="card list steps-list">
        <Step n={1} done={!!s.appId} title="Maak een applicatie aan bij Enable Banking">
          Registreer op <a class="link" href="https://enablebanking.com/" target="_blank" rel="noopener noreferrer">enablebanking.com <Icon name="external" size={12} /></a> en maak in het Control Panel een applicatie aan voor productie (beperkte modus voor eigen rekeningen). Zet het app-ID in <code>.env</code> als <code>ENABLE_BANKING_APP_ID</code>.
        </Step>
        <Step n={2} done={s.keyPresent} title="Sla de privésleutel op">
          Bij het aanmaken download je een <code>.pem</code>-bestand. Zet het in <code>data/enablebanking.pem</code> (of geef het pad op met <code>ENABLE_BANKING_KEY_PATH</code>). Deze sleutel komt nooit in git.
        </Step>
        <Step n={3} done={!!s.redirectUrl} title="Stel het publieke adres in">
          Zet <code>PUBLIC_URL</code> in <code>.env</code> op het Tailscale-adres van de app, bijvoorbeeld <code>https://mac-mini.jouw-tailnet.ts.net:8445</code>.
        </Step>
        <Step n={4} done={false} title="Registreer de redirect-URL">
          {s.redirectUrl ? (
            <>
              Voeg deze URL toe als redirect-URL van je applicatie in het Enable Banking Control Panel:
              <span class="copy-row"><code class="copy-value">{s.redirectUrl}</code><CopyButton text={s.redirectUrl} /></span>
            </>
          ) : (
            <>Zodra <code>PUBLIC_URL</code> is ingesteld, verschijnt hier de URL die je moet registreren.</>
          )}
        </Step>
        <Step n={5} done={false} title="Herstart de app">
          Daarna verschijnt hier de knop <strong>Koppel Rabobank</strong>.
        </Step>
      </ol>
      <p class="list-foot">
        Eenmalig, op de Mac mini. Enable Banking is gratis voor je eigen rekeningen.{' '}
        <a class="link" href="https://enablebanking.com/docs/" target="_blank" rel="noopener noreferrer">Documentatie <Icon name="external" size={12} /></a>
      </p>
    </>
  );
}

// ---------- configured ----------

function Configured(props: { s: BankStatus; loading: boolean }): JSX.Element {
  const { s } = props;
  const accounts = useQuery<AccountSummary[]>('/api/accounts');
  const [connecting, setConnecting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const standalone = isStandalone();
  const connections = s.connections.filter((c) => c.status !== 'revoked');
  const active = connections.filter((c) => c.status === 'active');
  const needsLink = active.length === 0;
  const line = statusLine(s, null, today.value);

  const connect = async () => {
    setConnecting(true);
    try {
      const res = await request<{ url: string }>('/api/bank/connect', { method: 'POST', body: { aspspName: 'Rabobank' } });
      window.location.href = res.url;
    } catch (err) {
      toast(errorMessage(err), 'error');
      setConnecting(false);
    }
  };

  const sync = async () => {
    setSyncing(true);
    try {
      const runs = await mutate<SyncRunInfo[]>('POST', '/api/bank/sync');
      const failed = runs.filter((r) => r.status === 'error' || r.status === 'rate_limited');
      const added = runs.reduce((n, r) => n + r.newTransactions, 0);
      if (failed.length > 0) toast(failed[0].message ?? 'Bijwerken is niet gelukt', 'error');
      else toast(added > 0 ? `${plural(added, 'nieuwe transactie', 'nieuwe transacties')} opgehaald` : 'Alles is bijgewerkt', 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div class={cx(props.loading && 'is-refreshing-soft')}>
      {standalone && (
        <Notice tone="warning" title="Koppel in Safari of op je MacBook">
          Bij het koppelen ga je naar de Rabobank en weer terug. In de geïnstalleerde app gaat die terugweg vaak mis. Open deze pagina in Safari of op je MacBook om te koppelen; bijwerken kan gewoon hier.
        </Notice>
      )}
      <section class="card list bank-status">
        <div class="lrow">
          <span class={cx('tile lrow-tile', active.length > 0 ? 'tile-pos' : 'tile-warn')} aria-hidden="true"><Icon name={active.length > 0 ? 'link' : 'alert'} size={18} /></span>
          <span class="lrow-text">
            <span class="lrow-title">{active.length > 0 ? `${active[0].aspspName} gekoppeld` : 'Niet gekoppeld'}</span>
            <span class="lrow-sub">
              {active.length > 0
                ? s.nextScheduledSync ? `Volgende update ${fmtRelativeTime(s.nextScheduledSync)} (${fmtTime(s.nextScheduledSync)})` : `Elke dag om ${s.scheduledTimes.join(', ')}`
                : 'Koppel je betaalrekening om automatisch bij te werken'}
            </span>
          </span>
        </div>
      </section>
      {line && (
        <p class={cx('status-foot', line.tone === 'warn' && 'is-warn')} role="status">
          <Icon name={line.tone === 'warn' ? 'alert' : 'checkCircle'} size={15} />
          <span>{line.text}</span>
        </p>
      )}
      <div class="btn-row bank-actions">
        {active.length > 0 && <Button variant="primary" icon="refresh" busy={syncing} onClick={sync}>Nu bijwerken</Button>}
        <Button variant={needsLink ? 'primary' : 'secondary'} icon="link" busy={connecting} onClick={connect}>{needsLink ? 'Koppel Rabobank' : 'Opnieuw koppelen'}</Button>
      </div>
      {active.length > 0 && s.scheduledTimes.length > 0 && <p class="list-foot">Automatisch elke dag om {s.scheduledTimes.join(', ')}.</p>}

      {connections.length === 0 ? (
        <p class="list-foot">
          Tik op <strong>Koppel Rabobank</strong>. Je logt in bij de Rabobank en geeft toestemming om je betaalrekening te lezen (maximaal 180 dagen, daarna opnieuw koppelen).
        </p>
      ) : (
        connections.map((c) => <ConnectionCard key={c.id} c={c} accounts={accounts.data ?? []} />)
      )}

      <h2 class="list-head">Recente updates</h2>
      <section class="card list">
        {s.recentRuns.length === 0 ? (
          <div class="lrow"><span class="lrow-title ink-3">Nog geen updates</span></div>
        ) : (
          s.recentRuns.slice(0, 12).map((r) => <RunRow key={r.id} r={r} />)
        )}
      </section>
    </div>
  );
}

const RUN_GLYPH: Record<SyncRunInfo['status'], { icon: IconName; tile: string }> = {
  ok: { icon: 'checkCircle', tile: 'tile-pos' },
  running: { icon: 'clock', tile: 'tile-accent' },
  error: { icon: 'minusCircle', tile: 'tile-neg' },
  rate_limited: { icon: 'alert', tile: 'tile-warn' },
};

function RunRow(props: { r: SyncRunInfo }): JSX.Element {
  const { r } = props;
  const g = RUN_GLYPH[r.status];
  return (
    <div class="lrow run-row">
      <span class={cx('tile lrow-tile', g.tile)} aria-hidden="true"><Icon name={g.icon} size={18} /></span>
      <span class="lrow-text">
        <span class="lrow-title">{SYNC_TRIGGER_LABELS[r.trigger]} · {fmtRelativeTime(r.startedAt)}</span>
        <span class="lrow-sub">{SYNC_STATUS_LABELS[r.status]}{r.message ? ` · ${r.message}` : ''}</span>
      </span>
      <span class={cx('lrow-value run-count', r.newTransactions === 0 && 'ink-3')}>{r.newTransactions > 0 ? `+${r.newTransactions}` : '0'}</span>
    </div>
  );
}

function ConnectionCard(props: { c: BankConnection; accounts: AccountSummary[] }): JSX.Element {
  const { c } = props;

  const revoke = async () => {
    const ok = await confirmDialog({
      title: 'Koppeling intrekken?',
      message: 'De app haalt dan geen nieuwe transacties meer op voor deze rekening(en). Bestaande transacties blijven bewaard. Je kunt later opnieuw koppelen.',
      confirmLabel: 'Intrekken',
      danger: true,
    });
    if (!ok) return;
    try {
      await mutate('DELETE', `/api/bank/connections/${c.id}`);
      toast('Koppeling ingetrokken', 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  const mapAccount = async (uid: string, accountId: number) => {
    try {
      await mutate('PATCH', `/api/bank/connections/${c.id}/accounts`, { uid, accountId });
      toast('Rekening gekoppeld', 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  const expiring = c.daysLeft !== null && c.daysLeft <= 14 && c.status === 'active';
  return (
    <>
      <h2 class="list-head">{c.aspspName} · {CONNECTION_STATUS_LABELS[c.status].toLowerCase()}</h2>
      {c.lastError && <Notice tone="error" title="Laatste fout">{c.lastError}</Notice>}
      {expiring && <Notice tone="warning" title="Toestemming verloopt bijna">Koppel opnieuw om automatisch te blijven bijwerken. Dat duurt een minuutje.</Notice>}
      {c.status === 'expired' && <Notice tone="warning" title="Toestemming verlopen">Koppel opnieuw om weer automatisch bij te werken.</Notice>}
      <section class="card list">
        {c.validUntil && (
          <div class="lrow">
            <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="calendar" size={18} /></span>
            <span class="lrow-title">Toestemming tot</span>
            <span class={cx('lrow-value', expiring && 'warn')}>
              {fmtDateMedium(c.validUntil.slice(0, 10))}{c.daysLeft !== null && ` · ${c.daysLeft <= 0 ? 'verlopen' : `nog ${plural(c.daysLeft, 'dag', 'dagen')}`}`}
            </span>
          </div>
        )}
        <div class="lrow">
          <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="history" size={18} /></span>
          <span class="lrow-title">Laatst bijgewerkt</span>
          <span class="lrow-value">{fmtRelativeTime(c.lastSyncAt)}</span>
        </div>
        {c.accounts.map((acc) => {
          const local = props.accounts.find((a) => a.id === acc.accountId);
          return (
            <div key={acc.uid} class="lrow conn-account">
              <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="wallet" size={18} /></span>
              <span class="lrow-text">
                <span class="lrow-title">{acc.name ?? 'Rekening'}</span>
                {acc.iban && <span class="lrow-sub mask">{fmtIban(acc.iban)}</span>}
              </span>
              {local ? (
                <a class="lrow-value link" href={`#/accounts/${local.id}`}>{local.name}</a>
              ) : (
                <select class="select select-sm" aria-label="Koppel aan rekening" value="" onChange={(e) => { const v = (e.currentTarget as HTMLSelectElement).value; if (v) void mapAccount(acc.uid, Number(v)); }}>
                  <option value="">Kies rekening…</option>
                  {props.accounts.map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
                </select>
              )}
            </div>
          );
        })}
        {c.status !== 'revoked' && (
          <button type="button" class="lrow lrow-danger" onClick={() => void revoke()}>
            <span class="tile tile-neg lrow-tile" aria-hidden="true"><Icon name="x" size={18} /></span>
            <span class="lrow-title">Koppeling intrekken</span>
          </button>
        )}
      </section>
    </>
  );
}
