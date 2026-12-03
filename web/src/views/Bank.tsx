// Bankkoppeling (Enable Banking): setup checklist, connections, connect/refresh/revoke, sync history.
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { AccountSummary, BankConnection, BankStatus, SyncRunInfo } from '../../../shared/types.ts';
import { errorMessage, mutate, request, useQuery } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { Badge, Button, Card, CopyButton, cx, EmptyState, ErrorState, Notice, PageIntro, SkeletonRows } from '../components/ui.tsx';
import { fmtDateMedium, fmtIban, fmtRelativeTime, fmtTime, plural } from '../lib/format.ts';
import { CONNECTION_STATUS_LABELS, SYNC_STATUS_LABELS, SYNC_TRIGGER_LABELS } from '../lib/labels.ts';
import { Page } from '../page.tsx';
import { confirmDialog, navigate, toast } from '../state.ts';

function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return nav.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
}

export function Bank(props: { query: Record<string, string> }): JSX.Element {
  const q = useQuery<BankStatus>('/api/bank/status');
  const s = q.data;
  const linked = props.query.linked === '1';
  const linkError = props.query.error;
  const clearBanner = () => navigate('#/settings/bank', { replace: true });

  return (
    <Page>
      <div class="stack">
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
        <PageIntro>
          Via Enable Banking haalt de app de transacties van je Rabobank-betaalrekening automatisch op, een paar keer per dag.
          Spaarrekeningen, creditcards en beleggingen zitten niet in deze koppeling; die importeer je met een CSV.
        </PageIntro>
        {!s ? (
          q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <div class="card card-flush"><SkeletonRows rows={4} /></div>
        ) : !s.configured ? (
          <SetupChecklist s={s} />
        ) : (
          <Configured s={s} loading={q.loading} />
        )}
      </div>
    </Page>
  );
}

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

function Check(props: { done: boolean; title: string; children?: JSX.Element | JSX.Element[] | string }): JSX.Element {
  return (
    <li class={cx('check-item', props.done && 'is-done')}>
      <span class="check-mark" aria-hidden="true">{props.done ? <Icon name="check" size={14} strokeWidth={2.5} /> : null}</span>
      <div class="grow">
        <div class="check-title">{props.title}<span class="sr-only">{props.done ? ' (gedaan)' : ' (nog te doen)'}</span></div>
        {props.children && <div class="check-body">{props.children}</div>}
      </div>
    </li>
  );
}

function SetupChecklist(props: { s: BankStatus }): JSX.Element {
  const { s } = props;
  return (
    <Card title="Bankkoppeling instellen">
      <p class="muted small card-sub">Eenmalig, op de Mac mini. Enable Banking is gratis voor je eigen rekeningen.</p>
      <ol class="checklist">
        <Check done={!!s.appId} title="Maak een applicatie aan bij Enable Banking">
          <p>Registreer op <a class="link" href="https://enablebanking.com/" target="_blank" rel="noopener noreferrer">enablebanking.com <Icon name="external" size={12} /></a> en maak in het Control Panel een applicatie aan voor productie (beperkte modus voor eigen rekeningen). Zet het app-ID in <code>.env</code> als <code>ENABLE_BANKING_APP_ID</code>.</p>
        </Check>
        <Check done={s.keyPresent} title="Sla de privésleutel op">
          <p>Bij het aanmaken download je een <code>.pem</code>-bestand. Zet het in <code>data/enablebanking.pem</code> (of geef het pad op met <code>ENABLE_BANKING_KEY_PATH</code>). Deze sleutel komt nooit in git.</p>
        </Check>
        <Check done={!!s.redirectUrl} title="Stel het publieke adres in">
          <p>Zet <code>PUBLIC_URL</code> in <code>.env</code> op het Tailscale-adres van de app, bijvoorbeeld <code>https://mac-mini.jouw-tailnet.ts.net:8445</code>.</p>
        </Check>
        <Check done={false} title="Registreer de redirect-URL">
          {s.redirectUrl ? (
            <>
              <p>Voeg deze URL toe als redirect-URL van je applicatie in het Enable Banking Control Panel:</p>
              <div class="copy-row"><code class="copy-value">{s.redirectUrl}</code><CopyButton text={s.redirectUrl} /></div>
            </>
          ) : (
            <p>Zodra <code>PUBLIC_URL</code> is ingesteld, verschijnt hier de URL die je moet registreren.</p>
          )}
        </Check>
        <Check done={false} title="Herstart de app">
          <p>Daarna verschijnt hier de knop <strong>Koppel Rabobank</strong>.</p>
        </Check>
      </ol>
      <p class="small"><a class="link" href="https://enablebanking.com/docs/" target="_blank" rel="noopener noreferrer">Documentatie van Enable Banking <Icon name="external" size={12} /></a></p>
    </Card>
  );
}

function Configured(props: { s: BankStatus; loading: boolean }): JSX.Element {
  const { s } = props;
  const accounts = useQuery<AccountSummary[]>('/api/accounts');
  const [connecting, setConnecting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const standalone = isStandalone();
  const connections = s.connections.filter((c) => c.status !== 'revoked');
  const active = connections.filter((c) => c.status === 'active');
  const needsLink = active.length === 0;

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
      if (failed.length > 0) toast(failed[0].message ?? 'Verversen is niet gelukt', 'error');
      else toast(added > 0 ? `${plural(added, 'nieuwe transactie', 'nieuwe transacties')} opgehaald` : 'Alles is bijgewerkt', 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <>
      {standalone && (
        <Notice tone="warning" title="Koppel in Safari of op je MacBook">
          Bij het koppelen ga je naar de Rabobank en weer terug. In de geïnstalleerde app gaat die terugweg vaak mis. Open deze pagina in Safari of op je MacBook om te koppelen; verversen kan gewoon hier.
        </Notice>
      )}
      <Card class={cx(props.loading && 'is-refreshing')}>
        <div class="bank-actions">
          <div class="grow">
            <div class="hero-label">Status</div>
            <div class="bank-state">
              {active.length > 0 ? <><Badge tone="success">Gekoppeld</Badge> <span class="muted small">Laatst ververst {fmtRelativeTime(active[0].lastSyncAt)}</span></> : <Badge tone="warning">Niet gekoppeld</Badge>}
            </div>
            {s.nextScheduledSync && active.length > 0 && (
              <p class="muted small">Volgende automatische update {fmtRelativeTime(s.nextScheduledSync)} ({fmtTime(s.nextScheduledSync)}). Elke dag om {s.scheduledTimes.join(', ')}.</p>
            )}
          </div>
          <div class="btn-row">
            {active.length > 0 && <Button variant="primary" icon="refresh" busy={syncing} onClick={sync}>Nu verversen</Button>}
            <Button variant={needsLink ? 'primary' : 'secondary'} icon="link" busy={connecting} onClick={connect}>{needsLink ? 'Koppel Rabobank' : 'Opnieuw koppelen'}</Button>
          </div>
        </div>
      </Card>

      {connections.length === 0 ? (
        <EmptyState icon="bank" title="Nog geen koppeling">
          Tik op <strong>Koppel Rabobank</strong>. Je logt in bij de Rabobank en geeft toestemming om je betaalrekening te lezen (maximaal 180 dagen, daarna opnieuw koppelen).
        </EmptyState>
      ) : (
        connections.map((c) => <ConnectionCard key={c.id} c={c} accounts={accounts.data ?? []} />)
      )}

      <Card title="Recente updates" pad={false}>
        {s.recentRuns.length === 0 ? (
          <EmptyState compact icon="refresh" title="Nog geen updates" />
        ) : (
          <ul class="run-list">
            {s.recentRuns.slice(0, 12).map((r) => (
              <li key={r.id} class="run-row">
                <span class={cx('run-dot', `is-${r.status}`)} aria-hidden="true" />
                <span class="grow">
                  <span class="block">{SYNC_TRIGGER_LABELS[r.trigger]} · {fmtRelativeTime(r.startedAt)}</span>
                  <small class="muted">{SYNC_STATUS_LABELS[r.status]}{r.message ? ` · ${r.message}` : ''}</small>
                </span>
                <span class="run-count">{r.newTransactions > 0 ? `+${r.newTransactions}` : '0'}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function ConnectionCard(props: { c: BankConnection; accounts: AccountSummary[] }): JSX.Element {
  const { c } = props;
  const tone = c.status === 'active' ? (c.daysLeft !== null && c.daysLeft <= 14 ? 'warning' : 'success') : c.status === 'pending' ? 'neutral' : 'danger';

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

  return (
    <Card
      title={<>{c.aspspName} <Badge tone={tone}>{CONNECTION_STATUS_LABELS[c.status]}</Badge></>}
      action={c.status !== 'revoked' ? <Button small variant="ghost" icon="x" onClick={revoke}>Intrekken</Button> : undefined}
    >
      <dl class="kv kv-compact">
        {c.validUntil && (
          <div class="kv-row"><dt>Toestemming tot</dt><dd>{fmtDateMedium(c.validUntil.slice(0, 10))}{c.daysLeft !== null && <> · <strong>{c.daysLeft <= 0 ? 'verlopen' : plural(c.daysLeft, 'dag', 'dagen')}</strong> over</>}</dd></div>
        )}
        <div class="kv-row"><dt>Laatst ververst</dt><dd>{fmtRelativeTime(c.lastSyncAt)}</dd></div>
      </dl>
      {c.lastError && <Notice tone="error" title="Laatste fout">{c.lastError}</Notice>}
      {c.daysLeft !== null && c.daysLeft <= 14 && c.status === 'active' && (
        <Notice tone="warning" title="Toestemming verloopt bijna">Koppel opnieuw om automatisch te blijven bijwerken. Dat duurt een minuutje.</Notice>
      )}
      {c.status === 'expired' && <Notice tone="warning" title="Toestemming verlopen">Koppel opnieuw om weer automatisch bij te werken.</Notice>}
      {c.accounts.length > 0 && (
        <ul class="conn-accounts">
          {c.accounts.map((acc) => {
            const local = props.accounts.find((a) => a.id === acc.accountId);
            return (
              <li key={acc.uid} class="conn-account">
                <Icon name="wallet" size={18} />
                <span class="grow">
                  <span class="block">{acc.name ?? 'Rekening'}</span>
                  {acc.iban && <small class="muted mono">{fmtIban(acc.iban)}</small>}
                </span>
                {local ? (
                  <a class="link" href={`#/accounts/${local.id}`}>{local.name}</a>
                ) : (
                  <select class="select select-sm" aria-label="Koppel aan rekening" value="" onChange={(e) => { const v = (e.currentTarget as HTMLSelectElement).value; if (v) void mapAccount(acc.uid, Number(v)); }}>
                    <option value="">Kies rekening…</option>
                    {props.accounts.map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
                  </select>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
