// Account detail: balance + chart, recent transactions, snapshots ("Saldo vastleggen"), edit/delete,
// and for investment accounts the positions table with price refresh and manual prices.
import type { JSX } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import type {
  Account, AccountSummary, BalanceSnapshot, NetWorthReport, Position, Transaction, TransactionListResponse,
} from '../../../shared/types.ts';
import { addDays } from '../../../shared/dates.ts';
import { parseEuroInput } from '../../../shared/money.ts';
import { apiPath, errorMessage, invalidate, mutate, useQuery } from '../api.ts';
import { AreaChart } from '../components/charts/AreaChart.tsx';
import { Icon } from '../components/icons.tsx';
import { TxRow, TxSheet } from '../components/tx.tsx';
import {
  Amount, Badge, Button, Card, cx, EmptyState, ErrorState, Field, IconButton, LinkButton, MoneyInput, Notice, Segmented, Sheet, Skeleton, SkeletonRows, Toggle,
} from '../components/ui.tsx';
import { useStoredState } from '../hooks.ts';
import { fmtDateMedium, fmtIban, fmtNumber, parseDecimalInput, plural, staleLabel } from '../lib/format.ts';
import { ACCOUNT_TYPE_COLORS, ACCOUNT_TYPE_LABELS, SNAPSHOT_SOURCE_LABELS } from '../lib/labels.ts';
import { buildHash } from '../lib/route.ts';
import { Page, useTitle } from '../page.tsx';
import { confirmDialog, navigate, today, toast } from '../state.ts';
import { AccountForm } from './Accounts.tsx';

type Range = '3M' | '6M' | '1J' | 'Alles';

export function AccountDetail(props: { id: number }): JSX.Element {
  const accounts = useQuery<AccountSummary[]>('/api/accounts');
  const a = accounts.data?.find((x) => x.id === props.id);
  useTitle(a?.name ?? null);

  if (!accounts.data) {
    return <Page>{accounts.error ? <ErrorState message={accounts.error} onRetry={accounts.reload} /> : <div class="card"><Skeleton w="40%" h="1em" /><Skeleton w="60%" h="2.4em" class="mt-1" /><Skeleton h="180px" class="mt-2" radius="12px" /></div>}</Page>;
  }
  if (!a) {
    return (
      <Page>
        <EmptyState icon="wallet" title="Rekening niet gevonden" actions={<LinkButton href="#/accounts">Naar rekeningen</LinkButton>}>
          Deze rekening bestaat niet (meer).
        </EmptyState>
      </Page>
    );
  }
  return <AccountView a={a} />;
}

function AccountView(props: { a: AccountSummary }): JSX.Element {
  const { a } = props;
  const [editing, setEditingState] = useState(false);
  const [onBudget, setOnBudget] = useState(a.onBudget);
  const setEditing = (v: boolean) => { if (v) setOnBudget(a.onBudget); setEditingState(v); };
  const [snapOpen, setSnapOpen] = useState(false);
  const [openTx, setOpenTx] = useState<Transaction | null>(null);
  const stale = staleLabel(a.staleDays, 7);
  const isCard = a.type === 'credit_card';
  const isInvestment = a.type === 'investment';

  const remove = async () => {
    const ok = await confirmDialog({
      title: `${a.name} verwijderen?`,
      message: `Dit verwijdert de rekening met ${plural(a.transactionCount, 'transactie', 'transacties')} en alle vastgelegde saldi. Dit kan niet ongedaan worden gemaakt. Wil je de historie bewaren, archiveer de rekening dan.`,
      confirmLabel: 'Verwijderen',
      danger: true,
    });
    if (!ok) return;
    try {
      await mutate('DELETE', `/api/accounts/${a.id}`);
      toast(`${a.name} verwijderd`, 'success');
      navigate('#/accounts');
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <Page>
      <div class="stack">
        <Card class="acct-hero">
          <div class="acct-hero-top">
            <span class="acct-color acct-color-lg" style={{ background: a.color || ACCOUNT_TYPE_COLORS[a.type] }} aria-hidden="true" />
            <div class="grow">
              <div class="hero-label">
                {ACCOUNT_TYPE_LABELS[a.type]}
                {a.iban && <> · <span class="mono">{fmtIban(a.iban)}</span></>}
                {a.cardLast4 && <> · •••• {a.cardLast4}</>}
                {a.portfolioNumber && <> · {a.portfolioNumber}</>}
              </div>
              <div class="hero-value"><Amount cents={a.balanceCents} variant="balance" proportional /></div>
              <div class="acct-flags acct-flags-left">
                {a.balanceDate && <span class="muted small">per {fmtDateMedium(a.balanceDate)}{a.balanceSource ? ` · ${SNAPSHOT_SOURCE_LABELS[a.balanceSource]}` : ''}</span>}
                {a.balanceEstimated && <Badge tone="warning" title="Berekend uit overboekingen van je andere rekeningen">geschat</Badge>}
                {stale && <Badge>{stale}</Badge>}
                {a.bankLinked && <Badge tone="accent">Bankkoppeling</Badge>}
                {!a.includeInNetWorth && <Badge>niet in vermogen</Badge>}
                {!a.onBudget && <Badge title="Transacties op deze rekening tellen niet mee in het budget">buiten budget</Badge>}
                {a.isArchived && <Badge>gearchiveerd</Badge>}
              </div>
            </div>
          </div>
          {a.balanceEstimated && (
            <Notice tone="info" title="Dit saldo is een schatting">
              {a.type === 'savings'
                ? 'Spaarrekeningen zitten niet in de bankkoppeling. Het saldo wordt bijgehouden met de overboekingen vanaf je betaalrekening. Leg af en toe het echte saldo vast of importeer een CSV van deze rekening.'
                : 'Leg het actuele saldo vast of importeer een recente CSV voor een exact saldo.'}
            </Notice>
          )}
          <div class="btn-row">
            <Button variant="primary" icon="plus" onClick={() => setSnapOpen(true)}>{isCard ? 'Openstaand bedrag vastleggen' : isInvestment ? 'Waarde vastleggen' : 'Saldo vastleggen'}</Button>
            <Button icon="edit" onClick={() => setEditing(true)}>Bewerken</Button>
          </div>
        </Card>

        <BalanceChartCard a={a} />

        {isInvestment && <PositionsCard account={a} />}

        <RecentTxCard a={a} onOpen={setOpenTx} />

        <SnapshotsCard a={a} onAdd={() => setSnapOpen(true)} />

        <Card title="Gevarenzone">
          <p class="muted small">Verwijderen haalt de rekening en al haar transacties en saldi weg. Archiveren bewaart de historie.</p>
          <div class="btn-row"><Button variant="danger" icon="trash" onClick={remove}>Rekening verwijderen</Button></div>
        </Card>
      </div>

      <Sheet open={editing} onClose={() => setEditing(false)} title="Rekening bewerken">
        {editing && <OnBudgetToggle key={a.id} a={a} value={onBudget} onChange={setOnBudget} />}
        <AccountForm
          initial={a}
          submitLabel="Opslaan"
          onSubmit={async (input) => {
            await mutate<Account>('PATCH', `/api/accounts/${a.id}`, { ...input, onBudget });
            setEditing(false);
            toast('Rekening opgeslagen', 'success');
          }}
        />
      </Sheet>
      <SnapshotSheet open={snapOpen} onClose={() => setSnapOpen(false)} a={a} />
      <TxSheet tx={openTx} onClose={() => setOpenTx(null)} onUpdated={() => invalidate()} />
    </Page>
  );
}

/** "In budget" switch for the edit sheet (AccountForm itself has no budget field). */
function OnBudgetToggle(props: { a: AccountSummary; value: boolean; onChange: (v: boolean) => void }): JSX.Element {
  return (
    <div class="onbudget-toggle">
      <Toggle
        checked={props.value}
        onChange={props.onChange}
        label="In budget"
        hint={props.value
          ? 'Budgetrekening: het geld op deze rekening verdeel je over je potjes'
          : 'Alleen bijhouden: transacties op deze rekening tellen niet mee in het budget'}
      />
      {props.value !== props.a.onBudget && (
        <p class="hint">Je budget wordt opnieuw berekend vanaf de startmaand. Overboekingen naar en van deze rekening gaan {props.value ? 'niet meer' : 'wel'} mee als uitgave of inkomen.</p>
      )}
    </div>
  );
}

// ---------- balance chart ----------

function BalanceChartCard(props: { a: AccountSummary }): JSX.Element {
  const { a } = props;
  const [range, setRange] = useStoredState<Range>('fin.acctRange', '1J');
  const t = today.value;
  const from = range === '3M' ? addDays(t, -91) : range === '6M' ? addDays(t, -182) : range === '1J' ? addDays(t, -365) : addDays(t, -3650);
  const interval = range === 'Alles' ? 'week' : 'day';
  // Net worth only covers accounts that count towards it; otherwise derive a step line from snapshots.
  const nw = useQuery<NetWorthReport>(a.includeInNetWorth ? apiPath('/api/reports/networth', { from, to: t, interval }) : null);
  const snaps = useQuery<BalanceSnapshot[]>(a.includeInNetWorth ? null : `/api/accounts/${a.id}/snapshots`);

  const series = useMemo(() => {
    if (a.includeInNetWorth) {
      if (!nw.data) return null;
      const key = String(a.id);
      let pts = nw.data.points.map((p) => ({ date: p.date, v: p.byAccount[key] }));
      if (pts.every((p) => p.v === undefined)) return { dates: [], values: [] };
      const firstData = pts.findIndex((p) => (p.v ?? 0) !== 0);
      if (firstData > 0) pts = pts.slice(firstData);
      return { dates: pts.map((p) => p.date), values: pts.map((p) => p.v ?? 0) };
    }
    if (!snaps.data) return null;
    const sorted = [...snaps.data].filter((s) => s.date >= from).sort((x, y) => x.date.localeCompare(y.date));
    const dates = sorted.map((s) => s.date);
    const values = sorted.map((s) => s.balanceCents);
    if (dates.length > 0 && dates[dates.length - 1] < t) { dates.push(t); values.push(values[values.length - 1]); }
    return { dates, values };
  }, [nw.data, snaps.data, a.id, a.includeInNetWorth, from, t]);

  const error = nw.error ?? snaps.error;
  return (
    <Card title="Verloop" action={<Segmented<Range> small label="Periode" value={range} onChange={setRange} options={[{ value: '3M', label: '3M' }, { value: '6M', label: '6M' }, { value: '1J', label: '1J' }, { value: 'Alles', label: 'Alles' }]} />}>
      {!series ? (
        error ? <ErrorState compact message={error} onRetry={() => { nw.reload(); snaps.reload(); }} /> : <Skeleton h="200px" radius="12px" />
      ) : series.dates.length < 2 ? (
        <EmptyState compact icon="trend" title="Nog geen verloop">Na een import of een paar vastgelegde saldi zie je hier het verloop.</EmptyState>
      ) : (
        <div class={cx((nw.loading || snaps.loading) && 'is-refreshing')}>
          <AreaChart dates={series.dates} values={series.values} label={`Saldo ${a.name}`} color={a.color || 'var(--accent)'} height={200} showChange />
        </div>
      )}
    </Card>
  );
}

// ---------- recent transactions ----------

function RecentTxCard(props: { a: AccountSummary; onOpen: (tx: Transaction) => void }): JSX.Element | null {
  const { a } = props;
  const q = useQuery<TransactionListResponse>(apiPath('/api/transactions', { accountId: a.id, limit: 8 }));
  if (a.type === 'investment' && (q.data?.total ?? 0) === 0) return null;
  return (
    <Card
      title="Transacties"
      action={q.data && q.data.total > 0 ? <a class="link" href={buildHash('/transactions', { accountId: a.id })}>Alle {q.data.total.toLocaleString('nl-NL')} <Icon name="chevronRight" size={14} /></a> : undefined}
      pad={false}
    >
      {!q.data ? (
        q.error ? <ErrorState compact message={q.error} onRetry={q.reload} /> : <SkeletonRows rows={4} />
      ) : q.data.items.length === 0 ? (
        <EmptyState compact icon="list" title="Nog geen transacties" actions={<LinkButton href="#/import" small icon="upload">Importeren</LinkButton>} />
      ) : (
        <div class="tx-list">{q.data.items.map((tx) => <TxRow key={tx.id} tx={tx} onOpen={props.onOpen} showDate />)}</div>
      )}
    </Card>
  );
}

// ---------- snapshots ----------

function SnapshotsCard(props: { a: AccountSummary; onAdd: () => void }): JSX.Element {
  const { a } = props;
  const q = useQuery<BalanceSnapshot[]>(`/api/accounts/${a.id}/snapshots`);
  const [showAll, setShowAll] = useState(false);
  const snaps = q.data ? [...q.data].sort((x, y) => y.date.localeCompare(x.date)) : [];
  const shown = showAll ? snaps : snaps.slice(0, 6);
  const isCard = a.type === 'credit_card';

  const remove = async (s: BalanceSnapshot) => {
    const ok = await confirmDialog({ title: 'Saldo verwijderen?', message: `Het saldo van ${fmtDateMedium(s.date)} wordt verwijderd.`, confirmLabel: 'Verwijderen', danger: true });
    if (!ok) return;
    try {
      await mutate('DELETE', `/api/snapshots/${s.id}`);
      toast('Saldo verwijderd', 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <Card title="Vastgelegde saldi" action={<Button small icon="plus" onClick={props.onAdd}>Toevoegen</Button>} pad={false}>
      {!q.data ? (
        q.error ? <ErrorState compact message={q.error} onRetry={q.reload} /> : <SkeletonRows rows={3} />
      ) : snaps.length === 0 ? (
        <EmptyState compact icon="calendar" title="Nog geen saldi vastgelegd">
          {a.type === 'savings' ? 'Leg het saldo van je spaarrekening vast, dan rekent de app vanaf daar verder.' : 'Saldi uit imports en de bankkoppeling verschijnen hier ook.'}
        </EmptyState>
      ) : (
        <>
          <ul class="snap-list">
            {shown.map((s) => (
              <li key={s.id} class="snap-row">
                <span class="grow">
                  <span class="block">{fmtDateMedium(s.date)}</span>
                  <small class="muted">{SNAPSHOT_SOURCE_LABELS[s.source]}{s.note ? ` · ${s.note}` : ''}</small>
                </span>
                <span class="snap-amount">
                  <Amount cents={s.balanceCents} variant="balance" />
                  {isCard && s.balanceCents < 0 && <small class="muted block">openstaand</small>}
                </span>
                <IconButton icon="trash" label={`Saldo van ${fmtDateMedium(s.date)} verwijderen`} onClick={() => void remove(s)} />
              </li>
            ))}
          </ul>
          {snaps.length > 6 && <div class="card-foot"><button type="button" class="link" onClick={() => setShowAll(!showAll)}>{showAll ? 'Minder tonen' : `Alle ${snaps.length} tonen`}</button></div>}
        </>
      )}
    </Card>
  );
}

function SnapshotSheet(props: { open: boolean; onClose: () => void; a: AccountSummary }): JSX.Element {
  const { a } = props;
  const isCard = a.type === 'credit_card';
  const isInvestment = a.type === 'investment';
  const [date, setDate] = useState(today.value);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = isCard ? 'Openstaand bedrag' : isInvestment ? 'Waarde portefeuille' : 'Saldo';

  const submit = async (e: Event) => {
    e.preventDefault();
    const cents = parseEuroInput(amount);
    if (cents === null) { setError('Vul een geldig bedrag in, bijvoorbeeld 1.234,56'); return; }
    if (!date || date > today.value) { setError('Kies een datum vandaag of eerder'); return; }
    // A credit card's outstanding amount is money owed: store it as a negative balance.
    const balanceCents = isCard ? -Math.abs(cents) : cents;
    setBusy(true);
    setError(null);
    try {
      await mutate('POST', `/api/accounts/${a.id}/snapshots`, { date, balanceCents, note: note.trim() || null });
      toast(`${label} vastgelegd`, 'success');
      setAmount('');
      setNote('');
      props.onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={props.open} onClose={props.onClose} title={`${label} vastleggen`} subtitle={a.name}>
      <form class="form" onSubmit={submit}>
        <Field label="Datum"><input class="input" type="date" value={date} max={today.value} required onInput={(e) => setDate((e.currentTarget as HTMLInputElement).value)} /></Field>
        <Field label={label} hint={isCard ? 'Het bedrag dat je nog moet betalen; dit telt als schuld.' : isInvestment ? 'De totale waarde volgens Rabo Beleggen op deze datum.' : 'Het saldo aan het eind van deze dag.'}>
          <MoneyInput value={amount} onInput={setAmount} autoFocus required />
        </Field>
        <Field label="Notitie (optioneel)"><input class="input" value={note} maxLength={200} onInput={(e) => setNote((e.currentTarget as HTMLInputElement).value)} /></Field>
        {error && <p class="field-error" role="alert">{error}</p>}
        <div class="form-actions"><Button type="submit" variant="primary" busy={busy}>Vastleggen</Button></div>
      </form>
    </Sheet>
  );
}

// ---------- investments ----------

function PositionsCard(props: { account: AccountSummary }): JSX.Element {
  const { account } = props;
  const q = useQuery<Position[]>(apiPath('/api/investments/positions', { accountId: account.id }));
  const [refreshing, setRefreshing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Position | null>(null);
  const [pricing, setPricing] = useState<Position | null>(null);
  const positions = q.data ?? [];
  const total = positions.reduce((s, p) => s + (p.valueCents ?? 0), 0);
  const missing = positions.filter((p) => p.valueCents === null).length;

  const refresh = async () => {
    setRefreshing(true);
    try {
      const res = await mutate<{ updated: number; errors: string[] }>('POST', '/api/investments/refresh');
      if (res.errors.length > 0) toast(`${plural(res.updated, 'koers', 'koersen')} bijgewerkt. Niet gelukt: ${res.errors.slice(0, 2).join('; ')}`, 'error', { ms: 9000 });
      else toast(res.updated > 0 ? `${plural(res.updated, 'koers', 'koersen')} bijgewerkt` : 'Koersen zijn al actueel', 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setRefreshing(false);
    }
  };

  const remove = async (p: Position) => {
    const ok = await confirmDialog({ title: `${p.name ?? p.isin} verwijderen?`, message: 'De positie verdwijnt uit deze rekening. Eerder berekende waarden blijven bewaard.', confirmLabel: 'Verwijderen', danger: true });
    if (!ok) return;
    try {
      await mutate('DELETE', `/api/investments/positions/${p.id}`);
      setEditing(null);
      toast('Positie verwijderd', 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };

  return (
    <Card
      title="Posities"
      action={<div class="btn-row-tight"><Button small icon="refresh" busy={refreshing} onClick={refresh} disabled={positions.length === 0}>Koersen verversen</Button><Button small icon="plus" onClick={() => setAdding(true)}>Toevoegen</Button></div>}
      pad={false}
    >
      {!q.data ? (
        q.error ? <ErrorState compact message={q.error} onRetry={q.reload} /> : <SkeletonRows rows={3} />
      ) : positions.length === 0 ? (
        <EmptyState compact icon="coins" title="Nog geen posities" actions={<Button small icon="plus" onClick={() => setAdding(true)}>Positie toevoegen</Button>}>
          Voeg je fondsen of obligaties toe met hun ISIN. Koersen van Euronext worden dagelijks opgehaald; voor andere fondsen vul je zelf een koers in.
        </EmptyState>
      ) : (
        <>
          <div class="table-scroll">
            <table class="table">
              <thead><tr><th scope="col">Fonds</th><th scope="col" class="num">Aantal</th><th scope="col" class="num hide-sm">Koers</th><th scope="col" class="num">Waarde</th><th scope="col"><span class="sr-only">Acties</span></th></tr></thead>
              <tbody>
                {positions.map((p) => (
                  <tr key={p.id}>
                    <th scope="row">
                      <span class="block truncate pos-name">{p.name ?? p.isin}</span>
                      <small class="muted mono">{p.isin}{p.priceSource === 'manual' ? ' · handmatig' : ''}</small>
                    </th>
                    <td class="num">{fmtNumber(p.quantity, 4)}{p.quoteKind === 'percent_of_nominal' && <small class="muted block">nominaal</small>}</td>
                    <td class="num hide-sm">
                      {p.lastPrice !== null ? <>{fmtNumber(p.lastPrice, 4)}{p.quoteKind === 'percent_of_nominal' ? '%' : ''}<small class="muted block">{p.lastPriceDate ? fmtDateMedium(p.lastPriceDate) : ''}</small></> : <span class="muted">–</span>}
                    </td>
                    <td class="num">{p.valueCents !== null ? <Amount cents={p.valueCents} /> : <button type="button" class="link" onClick={() => setPricing(p)}>Koers invullen</button>}</td>
                    <td class="actions-cell">
                      <IconButton icon="dots" label={`Opties voor ${p.name ?? p.isin}`} onClick={() => setEditing(p)} />
                    </td>
                  </tr>
                ))}
                <tr class="total-row"><th scope="row">Totaal</th><td /><td class="hide-sm" /><td class="num"><Amount cents={total} /></td><td /></tr>
              </tbody>
            </table>
          </div>
          {missing > 0 && <div class="card-foot muted small">{plural(missing, 'positie heeft', 'posities hebben')} nog geen koers; vul die handmatig in.</div>}
        </>
      )}
      <PositionSheet open={adding} onClose={() => setAdding(false)} accountId={account.id} />
      <PositionEditSheet position={editing} onClose={() => setEditing(null)} onPrice={(p) => { setEditing(null); setPricing(p); }} onDelete={remove} />
      <PriceSheet position={pricing} onClose={() => setPricing(null)} />
    </Card>
  );
}

function PositionSheet(props: { open: boolean; onClose: () => void; accountId: number }): JSX.Element {
  const [isin, setIsin] = useState('');
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('');
  const [quoteKind, setQuoteKind] = useState<Position['quoteKind']>('unit');
  const [priceSource, setPriceSource] = useState<Position['priceSource']>('euronext');
  const [mic, setMic] = useState('XAMS');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: Event) => {
    e.preventDefault();
    const code = isin.replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(code)) { setError('Vul een geldige ISIN in (12 tekens, bijvoorbeeld NL0010273215)'); return; }
    const qty = parseDecimalInput(quantity);
    if (qty === null || qty < 0) { setError(quoteKind === 'percent_of_nominal' ? 'Vul het nominale bedrag in' : 'Vul het aantal stuks in'); return; }
    setBusy(true);
    setError(null);
    try {
      await mutate('POST', '/api/investments/positions', {
        accountId: props.accountId, isin: code, name: name.trim() || null, quantity: qty, quoteKind, priceSource,
        mic: priceSource === 'euronext' ? mic.trim().toUpperCase() || 'XAMS' : null,
      });
      toast('Positie toegevoegd', 'success');
      setIsin(''); setName(''); setQuantity('');
      props.onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={props.open} onClose={props.onClose} title="Positie toevoegen">
      <form class="form" onSubmit={submit}>
        <Field label="ISIN"><input class="input mono" value={isin} maxLength={14} autoCapitalize="characters" spellcheck={false} required onInput={(e) => setIsin((e.currentTarget as HTMLInputElement).value)} placeholder="NL0000000000" /></Field>
        <Field label="Naam (optioneel)"><input class="input" value={name} maxLength={120} onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)} placeholder="Bijvoorbeeld: Wereldwijd indexfonds" /></Field>
        <Field label="Notering">
          <select class="select" value={quoteKind} onChange={(e) => setQuoteKind((e.currentTarget as HTMLSelectElement).value as Position['quoteKind'])}>
            <option value="unit">Per stuk (aandelen, fondsen, ETF's)</option>
            <option value="percent_of_nominal">Percentage van nominaal (obligaties)</option>
          </select>
        </Field>
        <Field label={quoteKind === 'percent_of_nominal' ? 'Nominaal bedrag' : 'Aantal stuks'}>
          <input class="input" inputMode="decimal" value={quantity} required onInput={(e) => setQuantity((e.currentTarget as HTMLInputElement).value)} placeholder={quoteKind === 'percent_of_nominal' ? '10.000' : '12,5'} />
        </Field>
        <Field label="Koersbron">
          <select class="select" value={priceSource} onChange={(e) => setPriceSource((e.currentTarget as HTMLSelectElement).value as Position['priceSource'])}>
            <option value="euronext">Euronext (automatisch)</option>
            <option value="manual">Handmatig invullen</option>
          </select>
        </Field>
        {priceSource === 'euronext' && (
          <Field label="Beurs (MIC)" hint="XAMS = Euronext Amsterdam, XBRU = Brussel, XPAR = Parijs">
            <input class="input mono" value={mic} maxLength={4} autoCapitalize="characters" onInput={(e) => setMic((e.currentTarget as HTMLInputElement).value)} />
          </Field>
        )}
        {error && <p class="field-error" role="alert">{error}</p>}
        <div class="form-actions"><Button type="submit" variant="primary" busy={busy}>Toevoegen</Button></div>
      </form>
    </Sheet>
  );
}

function PositionEditSheet(props: { position: Position | null; onClose: () => void; onPrice: (p: Position) => void; onDelete: (p: Position) => void }): JSX.Element {
  const p = props.position;
  return (
    <Sheet open={p !== null} onClose={props.onClose} title={p?.name ?? p?.isin ?? 'Positie'} subtitle={p ? <span class="mono">{p.isin}</span> : undefined}>
      {p && <PositionEditForm key={p.id} p={p} onClose={props.onClose} onPrice={props.onPrice} onDelete={props.onDelete} />}
    </Sheet>
  );
}

function PositionEditForm(props: { p: Position; onClose: () => void; onPrice: (p: Position) => void; onDelete: (p: Position) => void }): JSX.Element {
  const { p } = props;
  const [name, setName] = useState(p.name ?? '');
  const [quantity, setQuantity] = useState(fmtNumber(p.quantity, 6));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: Event) => {
    e.preventDefault();
    const qty = parseDecimalInput(quantity);
    if (qty === null || qty < 0) { setError('Vul een geldig aantal in'); return; }
    setBusy(true);
    setError(null);
    try {
      await mutate('PATCH', `/api/investments/positions/${p.id}`, { name: name.trim() || null, quantity: qty });
      toast('Positie bijgewerkt', 'success');
      props.onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form class="form" onSubmit={submit}>
      <Field label="Naam"><input class="input" value={name} maxLength={120} onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)} /></Field>
      <Field label={p.quoteKind === 'percent_of_nominal' ? 'Nominaal bedrag' : 'Aantal stuks'}>
        <input class="input" inputMode="decimal" value={quantity} onInput={(e) => setQuantity((e.currentTarget as HTMLInputElement).value)} />
      </Field>
      {error && <p class="field-error" role="alert">{error}</p>}
      <div class="form-actions form-actions-split">
        <Button variant="danger" icon="trash" onClick={() => props.onDelete(p)}>Verwijderen</Button>
        <span class="grow" />
        <Button onClick={() => props.onPrice(p)}>Koers invullen</Button>
        <Button type="submit" variant="primary" busy={busy}>Opslaan</Button>
      </div>
    </form>
  );
}

function PriceSheet(props: { position: Position | null; onClose: () => void }): JSX.Element {
  const p = props.position;
  return (
    <Sheet open={p !== null} onClose={props.onClose} title="Koers invullen" subtitle={p ? `${p.name ?? ''} ${p.isin}`.trim() : undefined}>
      {p && <PriceForm key={p.id} p={p} onClose={props.onClose} />}
    </Sheet>
  );
}

function PriceForm(props: { p: Position; onClose: () => void }): JSX.Element {
  const { p } = props;
  const [date, setDate] = useState(today.value);
  const [price, setPrice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pct = p.quoteKind === 'percent_of_nominal';
  const submit = async (e: Event) => {
    e.preventDefault();
    const v = parseDecimalInput(price);
    if (v === null || v <= 0) { setError(pct ? 'Vul de koers in procenten in, bijvoorbeeld 98,75' : 'Vul een geldige koers in'); return; }
    setBusy(true);
    setError(null);
    try {
      await mutate('POST', '/api/investments/prices', { isin: p.isin, date, price: v });
      toast('Koers opgeslagen', 'success');
      props.onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form class="form" onSubmit={submit}>
      <Field label="Datum"><input class="input" type="date" value={date} max={today.value} required onInput={(e) => setDate((e.currentTarget as HTMLInputElement).value)} /></Field>
      <Field label={pct ? 'Koers (% van nominaal)' : 'Koers per stuk (€)'}>
        <input class="input" inputMode="decimal" value={price} autoFocus required onInput={(e) => setPrice((e.currentTarget as HTMLInputElement).value)} placeholder={pct ? '98,75' : '104,32'} />
      </Field>
      {error && <p class="field-error" role="alert">{error}</p>}
      <div class="form-actions"><Button type="submit" variant="primary" busy={busy}>Opslaan</Button></div>
    </form>
  );
}
