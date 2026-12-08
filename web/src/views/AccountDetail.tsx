// Account detail (pushed from Rekeningen): the balance on paper with the calm area chart, recent transactions in
// day sections (shared rows from components/tx.tsx), recorded balances ("Saldo vastleggen"), and for investment
// accounts the positions with price refresh and manual prices, followed by their allocation against the market
// weights (components/Allocation.tsx). Actions live in the toolbar menu and in a quiet
// list at the end (DESIGN.md §6 grouped list; no graphite slab here: that is for Overzicht and Budget only).
import type { JSX } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import type {
  Account, AccountSummary, BalanceSnapshot, NetWorthReport, Position, Transaction, TransactionListResponse,
} from '../../../shared/types.ts';
import { addDays } from '../../../shared/dates.ts';
import { parseEuroInput } from '../../../shared/money.ts';
import { apiPath, errorMessage, invalidate, mutate, useQuery } from '../api.ts';
import { AllocationSection } from '../components/Allocation.tsx';
import { AreaChart } from '../components/charts/AreaChart.tsx';
import { Icon } from '../components/icons.tsx';
import { TxGroups, TxSheet } from '../components/tx.tsx';
import {
  Amount, Button, cx, EmptyState, ErrorState, Field, IconButton, LinkButton, MoneyInput, SectionHead, Segmented, Sheet, Skeleton, SkeletonRows,
} from '../components/ui.tsx';
import { useStoredState } from '../hooks.ts';
import { accountMeta } from '../lib/accounts.ts';
import { fmtDateMedium, fmtIban, fmtNumber, parseDecimalInput, plural, staleLabel } from '../lib/format.ts';
import { ACCOUNT_TYPE_LABELS, SNAPSHOT_SOURCE_LABELS } from '../lib/labels.ts';
import { buildHash } from '../lib/route.ts';
import { Page, ToolbarMenu, usePageHeader, useTitle } from '../page.tsx';
import { confirmDialog, navigate, today, toast } from '../state.ts';
import { AccountForm, AccountFormSubmit } from './Accounts.tsx';

type Range = '3M' | '6M' | '1J' | 'Alles';

export function AccountDetail(props: { id: number }): JSX.Element {
  const accounts = useQuery<AccountSummary[]>('/api/accounts');
  const a = accounts.data?.find((x) => x.id === props.id);
  useTitle(a?.name ?? null);

  if (!accounts.data) {
    return (
      <Page>
        {accounts.error ? <ErrorState message={accounts.error} onRetry={accounts.reload} /> : (
          <section class="card acct-balance"><Skeleton w="30%" h="0.9em" /><Skeleton w="55%" h="2.2em" class="mt-1" /><Skeleton h="180px" class="mt-2" radius="12px" /></section>
        )}
      </Page>
    );
  }
  if (!a) {
    return (
      <Page>
        <section class="card">
          <EmptyState icon="wallet" title="Rekening niet gevonden" actions={<LinkButton href="#/accounts">Naar Rekeningen</LinkButton>}>
            Deze rekening bestaat niet (meer).
          </EmptyState>
        </section>
      </Page>
    );
  }
  return <AccountView a={a} />;
}

/**
 * Subtitle under the account name: the type plus the account number as its own muted token. A full IBAN or
 * portfolio number gets a "·" separator; a short mask ("··9876") follows the type directly, like on Rekeningen.
 */
function numberToken(a: AccountSummary, mask: string | null): { text: string; sep: boolean } | null {
  if (a.iban) return { text: fmtIban(a.iban), sep: true };
  if (a.portfolioNumber) return { text: a.portfolioNumber, sep: true };
  return mask ? { text: mask, sep: false } : null;
}

function AccountView(props: { a: AccountSummary }): JSX.Element {
  const { a } = props;
  const [editing, setEditing] = useState(false);
  const [snapOpen, setSnapOpen] = useState(false);
  const [openTx, setOpenTx] = useState<Transaction | null>(null);
  const isCard = a.type === 'credit_card';
  const isInvestment = a.type === 'investment';
  const snapLabel = isCard ? 'Openstaand bedrag vastleggen' : isInvestment ? 'Waarde vastleggen' : 'Saldo vastleggen';
  // Same split as the row on Rekeningen: a trailing "...9876" in the stored name moves to the subtitle's mask.
  const meta = accountMeta(a);
  const num = numberToken(a, meta.mask);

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

  usePageHeader({
    title: meta.title,
    subtitle: <>{ACCOUNT_TYPE_LABELS[a.type]}{num && <>{num.sep ? ' · ' : ' '}<span class="mask amt">{num.text}</span></>}</>,
    inlineSubtitle: <Amount cents={a.balanceCents} />,
    actions: (
      <ToolbarMenu
        label="Menu: saldo vastleggen, wijzigen, verwijderen"
        items={[
          { label: snapLabel, icon: 'plus', onSelect: () => setSnapOpen(true) },
          { label: 'Wijzigen', icon: 'edit', onSelect: () => setEditing(true) },
          { label: 'Alle transacties', icon: 'list', onSelect: () => navigate(buildHash('/transactions', { accountId: a.id })) },
          { label: 'Rekening verwijderen', icon: 'trash', danger: true, separated: true, onSelect: () => void remove() },
        ]}
      />
    ),
  });

  return (
    <Page>
      <div class="acct-page">
        <BalanceCard a={a} />

        {isInvestment && <PositionsSection account={a} />}

        <RecentTx a={a} onOpen={setOpenTx} />

        <SnapshotsSection a={a} onAdd={() => setSnapOpen(true)} />

        <section class="card list acct-actions">
          <button type="button" class="lrow" onClick={() => setEditing(true)}>
            <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="edit" size={18} /></span>
            <span class="lrow-title">Rekening wijzigen</span>
            <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" size={18} /></span>
          </button>
          <button type="button" class="lrow lrow-danger" onClick={() => void remove()}>
            <span class="tile tile-neg lrow-tile" aria-hidden="true"><Icon name="trash" size={18} /></span>
            <span class="lrow-title">Rekening verwijderen</span>
          </button>
        </section>
        <p class="list-foot">Verwijderen haalt de rekening met al haar transacties en saldi weg. Archiveren (onder Wijzigen) bewaart de historie.</p>
      </div>

      <Sheet open={editing} onClose={() => setEditing(false)} title="Rekening" detent="large" action={<AccountFormSubmit formId="account-edit" label="Gereed" />}>
        {editing && (
          <AccountForm
            id="account-edit"
            key={a.id}
            initial={a}
            onBudget={a.onBudget}
            onSubmit={async (input) => {
              await mutate<Account>('PATCH', `/api/accounts/${a.id}`, input);
              setEditing(false);
              toast('Rekening opgeslagen', 'success');
            }}
          />
        )}
      </Sheet>
      <SnapshotSheet open={snapOpen} onClose={() => setSnapOpen(false)} a={a} />
      <TxSheet tx={openTx} onClose={() => setOpenTx(null)} onUpdated={() => invalidate()} />
    </Page>
  );
}

// ---------- balance + chart ----------

function BalanceCard(props: { a: AccountSummary }): JSX.Element {
  const { a } = props;
  const [range, setRange] = useStoredState<Range>('fin.acctRange', '1J');
  const t = today.value;
  const from = range === '3M' ? addDays(t, -91) : range === '6M' ? addDays(t, -182) : range === '1J' ? addDays(t, -365) : addDays(t, -3650);
  // Calm sampling like the net-worth chart (DESIGN §6 Charts): 3M daily, 6M weekly closes, 1J/Alles month-end
  // closes (the API adds today as the last point), so salary days do not turn a year into a sawtooth.
  const interval = range === '3M' ? 'day' : range === '6M' ? 'week' : 'month';
  // Net worth only covers accounts that count towards it; otherwise derive a step line from snapshots.
  const nw = useQuery<NetWorthReport>(a.countsInNetWorth ? apiPath('/api/reports/networth', { from, to: t, interval }) : null);
  const snaps = useQuery<BalanceSnapshot[]>(a.countsInNetWorth ? null : `/api/accounts/${a.id}/snapshots`);
  const stale = staleLabel(a.staleDays, a.type === 'checking' && a.bankLinked ? 2 : 7);
  const isCard = a.type === 'credit_card';
  const metaLine = [
    a.balanceDate ? `per ${fmtDateMedium(a.balanceDate)}` : null,
    a.balanceSource ? SNAPSHOT_SOURCE_LABELS[a.balanceSource] : null,
    stale,
  ].filter(Boolean).join(' · ');

  const series = useMemo(() => {
    if (a.countsInNetWorth) {
      if (!nw.data) return null;
      const key = String(a.id);
      let pts = nw.data.points.map((p) => ({ date: p.date, v: p.byAccount[key] }));
      if (pts.every((p) => p.v === undefined)) return { dates: [], values: [] };
      // The net-worth report carries an investment account's first snapshot backwards (so the start of tracking
      // is not counted as growth); the account's own chart starts at that first snapshot.
      const firstDate = a.type === 'investment' ? nw.data.accounts.find((x) => x.id === a.id)?.firstDate : null;
      if (firstDate) {
        const own = pts.filter((p) => p.date >= firstDate);
        if (own.length > 0) pts = own;
      }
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
  }, [nw.data, snaps.data, a.id, a.countsInNetWorth, from, t]);

  const error = nw.error ?? snaps.error;
  // What is special about this account, as one line inside the balance card (not a lone caption under it).
  const flags = [
    a.bankLinked && 'Gekoppeld aan je bank',
    a.isHousing && 'Woning of hypotheek',
    !a.countsInNetWorth && 'Niet in vermogen',
    !a.onBudget && 'Buiten budget',
    a.isArchived && 'Gearchiveerd',
  ].filter(Boolean) as string[];

  return (
    <>
      <section class="card acct-balance" aria-label="Saldo">
        <div class="ab-head">
          <span class="ab-label">{isCard ? 'Openstaand' : a.type === 'investment' ? 'Waarde' : 'Saldo'}</span>
          <Segmented<Range>
            small
            label="Periode"
            value={range}
            onChange={setRange}
            options={[{ value: '3M', label: '3M' }, { value: '6M', label: '6M' }, { value: '1J', label: '1J' }, { value: 'Alles', label: 'Alles' }]}
          />
        </div>
        <Amount cents={a.balanceCents} class="card-num" />
        <p class="ab-meta">
          {metaLine && <span>{metaLine}</span>}
          {a.balanceEstimated && <span class="flag-warn"><Icon name="alert" size={13} />saldo geschat</span>}
        </p>
        {flags.length > 0 && <p class="ab-flags">{flags.join(' · ')}</p>}
        <div class={cx('ab-chart', (nw.loading || snaps.loading) && 'is-refreshing')}>
          {!series ? (
            error ? <ErrorState compact message={error} onRetry={() => { nw.reload(); snaps.reload(); }} /> : <Skeleton h="180px" radius="12px" />
          ) : series.dates.length < 2 ? (
            <EmptyState compact icon="trend" title="Nog geen verloop">Na een import of een paar vastgelegde saldi zie je hier het verloop.</EmptyState>
          ) : (
            <AreaChart dates={series.dates} values={series.values} label={`Saldo ${a.name}`} color="var(--chart-line)" height={180} showChange />
          )}
        </div>
      </section>
      {a.balanceEstimated && (
        <p class="list-foot">
          {a.type === 'savings'
            ? 'Saldo geschat: spaarrekeningen zitten niet in de bankkoppeling, dus het saldo volgt de overboekingen vanaf je betaalrekening. Leg af en toe het echte saldo vast of importeer een CSV van deze rekening.'
            : 'Saldo geschat uit je transacties sinds het laatste afschrift. Leg het actuele saldo vast of importeer een recente CSV voor een exact saldo.'}
        </p>
      )}
    </>
  );
}

// ---------- recent transactions ----------

function RecentTx(props: { a: AccountSummary; onOpen: (tx: Transaction) => void }): JSX.Element | null {
  const { a } = props;
  const q = useQuery<TransactionListResponse>(apiPath('/api/transactions', { accountId: a.id, limit: 8 }));
  if (a.type === 'investment' && (q.data?.total ?? 0) === 0) return null;
  const total = q.data?.total ?? 0;
  return (
    <div class="acct-section">
      <SectionHead
        title="Transacties"
        link={total > 0 ? { href: buildHash('/transactions', { accountId: a.id }), label: `Alle ${total.toLocaleString('nl-NL')}` } : undefined}
      />
      {!q.data ? (
        q.error ? <ErrorState compact message={q.error} onRetry={q.reload} /> : <section class="card"><SkeletonRows rows={4} /></section>
      ) : q.data.items.length === 0 ? (
        <section class="card">
          <EmptyState compact icon="list" title="Nog geen transacties" actions={<LinkButton href="#/import" small icon="trayIn">Importeren</LinkButton>} />
        </section>
      ) : (
        <TxGroups items={q.data.items} onOpen={props.onOpen} />
      )}
    </div>
  );
}

// ---------- recorded balances ----------

function SnapshotsSection(props: { a: AccountSummary; onAdd: () => void }): JSX.Element {
  const { a } = props;
  const q = useQuery<BalanceSnapshot[]>(`/api/accounts/${a.id}/snapshots`);
  const [showAll, setShowAll] = useState(false);
  const snaps = q.data ? [...q.data].sort((x, y) => y.date.localeCompare(x.date)) : [];
  const shown = showAll ? snaps : snaps.slice(0, 5);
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
    <div class="acct-section">
      <div class="section-head">
        <h2 class="section-title">Vastgelegde saldi</h2>
        <button type="button" class="section-link" onClick={props.onAdd}>Toevoegen<Icon name="plus" size={16} /></button>
      </div>
      {!q.data ? (
        q.error ? <ErrorState compact message={q.error} onRetry={q.reload} /> : <section class="card"><SkeletonRows rows={3} /></section>
      ) : snaps.length === 0 ? (
        <section class="card">
          <EmptyState compact icon="calendar" title="Nog geen saldi vastgelegd">
            {a.type === 'savings' ? 'Leg het saldo van je spaarrekening vast, dan rekent de app vanaf daar verder.' : 'Saldi uit imports en de bankkoppeling verschijnen hier ook.'}
          </EmptyState>
        </section>
      ) : (
        <section class="card acct-snaps">
          {shown.map((s) => (
            <div key={s.id} class="row acct-snap">
              <span class="tile tile-neutral" aria-hidden="true"><Icon name={s.source === 'manual' ? 'edit' : s.source === 'bank' ? 'link' : 'trayIn'} size={18} /></span>
              <span class="row-main">
                <span class="row-title">{fmtDateMedium(s.date)}</span>
                <span class="row-meta">{SNAPSHOT_SOURCE_LABELS[s.source]}{s.note ? ` · ${s.note}` : ''}{isCard && s.balanceCents < 0 ? ' · openstaand' : ''}</span>
              </span>
              <span class="row-trail"><Amount cents={s.balanceCents} class="row-amt" /></span>
              <IconButton icon="trash" label={`Saldo van ${fmtDateMedium(s.date)} verwijderen`} class="acct-snap-del" onClick={() => void remove(s)} />
            </div>
          ))}
          {snaps.length > 5 && (
            <button type="button" class="row no-tile acct-snap-more" onClick={() => setShowAll(!showAll)}>
              <span class="row-title accent">{showAll ? 'Minder tonen' : `Alle ${snaps.length} tonen`}</span>
            </button>
          )}
        </section>
      )}
    </div>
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
    if (busy) return;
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
    <Sheet
      open={props.open}
      onClose={props.onClose}
      title={`${label} vastleggen`}
      subtitle={a.name}
      footer={<Button type="submit" form="snapshot-form" variant="ink" size="lg" block busy={busy}>Leg {label.toLowerCase()} vast</Button>}
    >
      <form class="form" id="snapshot-form" onSubmit={submit}>
        <Field label={label} hint={isCard ? 'Het bedrag dat je nog moet betalen; dit telt als schuld.' : isInvestment ? 'De totale waarde volgens Rabo Beleggen op deze datum.' : 'Het saldo aan het eind van deze dag.'}>
          <MoneyInput value={amount} onInput={setAmount} autoFocus required />
        </Field>
        <Field label="Datum"><input class="input" type="date" value={date} max={today.value} required onInput={(e) => setDate((e.currentTarget as HTMLInputElement).value)} /></Field>
        <Field label="Notitie (optioneel)"><input class="input" value={note} maxLength={200} onInput={(e) => setNote((e.currentTarget as HTMLInputElement).value)} /></Field>
        {error && <p class="field-error" role="alert">{error}</p>}
      </form>
    </Sheet>
  );
}

// ---------- investments ----------

function PositionsSection(props: { account: AccountSummary }): JSX.Element {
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
    <>
    <div class="acct-section">
      <div class="section-head">
        <h2 class="section-title">Posities</h2>
        <button type="button" class="section-link" onClick={() => setAdding(true)}>Toevoegen<Icon name="plus" size={16} /></button>
      </div>
      {!q.data ? (
        q.error ? <ErrorState compact message={q.error} onRetry={q.reload} /> : <section class="card"><SkeletonRows rows={3} /></section>
      ) : positions.length === 0 ? (
        <section class="card">
          <EmptyState compact icon="coins" title="Nog geen posities" actions={<Button small icon="plus" onClick={() => setAdding(true)}>Positie toevoegen</Button>}>
            Voeg je fondsen of obligaties toe met hun ISIN. Koersen worden dagelijks opgehaald bij Euronext, en voor niet-genoteerde fondsen bij FT Markets. Lukt dat niet, dan vul je zelf een koers in.
          </EmptyState>
        </section>
      ) : (
        <>
          <section class="card">
            {positions.map((p) => (
              <button type="button" key={p.id} class="row no-tile pos-row" onClick={() => setEditing(p)}>
                <span class="row-main">
                  <span class="row-title">{p.name ?? p.isin}</span>
                  <span class="row-meta">
                    {/* quantity × koers is the position value: both blur with the amounts (class "amt") */}
                    <span class="amt">{fmtNumber(p.quantity, 4)}</span> {p.quoteKind === 'percent_of_nominal' ? 'nominaal' : 'stuks'}
                    {p.lastPrice !== null && <> · koers <span class="amt">{fmtNumber(p.lastPrice, 4)}{p.quoteKind === 'percent_of_nominal' ? '%' : ''}</span>{p.lastPriceDate ? ` (${fmtDateMedium(p.lastPriceDate)})` : ''}</>}
                    {p.priceSource === 'manual' && ' · handmatig'}
                  </span>
                  <span class="row-meta mono pos-isin">{p.isin}</span>
                </span>
                <span class="row-trail">
                  {p.valueCents !== null ? <Amount cents={p.valueCents} class="row-amt" /> : <span class="row-note accent">Koers invullen</span>}
                </span>
              </button>
            ))}
            <div class="row no-tile pos-total">
              <span class="row-main"><span class="row-title strong">Totaal</span></span>
              <span class="row-trail"><Amount cents={total} class="row-amt" /></span>
            </div>
          </section>
          {missing > 0 && <p class="list-foot">{plural(missing, 'positie heeft', 'posities hebben')} nog geen koers; tik erop om die zelf in te vullen.</p>}
          <div class="btn-row"><Button small icon="refresh" busy={refreshing} onClick={refresh}>Koersen verversen</Button></div>
        </>
      )}
      <PositionSheet open={adding} onClose={() => setAdding(false)} accountId={account.id} />
      <PositionEditSheet position={editing} onClose={() => setEditing(null)} onPrice={(p) => { setEditing(null); setPricing(p); }} onDelete={remove} />
      <PriceSheet position={pricing} onClose={() => setPricing(null)} />
    </div>
    {q.data && <AllocationSection positions={positions} />}
    </>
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
    if (busy) return;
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
    <Sheet open={props.open} onClose={props.onClose} title="Positie toevoegen" detent="large" action={<Button type="submit" form="position-add" variant="ink" size="sm">Voeg toe</Button>}>
      <form class="form" id="position-add" onSubmit={submit}>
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
            <option value="euronext">Automatisch (Euronext of FT Markets)</option>
            <option value="manual">Handmatig invullen</option>
          </select>
        </Field>
        {priceSource === 'euronext' && (
          <Field label="Beurs (MIC)" hint="XAMS = Euronext Amsterdam, XBRU = Brussel, XPAR = Parijs">
            <input class="input mono" value={mic} maxLength={4} autoCapitalize="characters" onInput={(e) => setMic((e.currentTarget as HTMLInputElement).value)} />
          </Field>
        )}
        {error && <p class="field-error" role="alert">{error}</p>}
      </form>
    </Sheet>
  );
}

function PositionEditSheet(props: { position: Position | null; onClose: () => void; onPrice: (p: Position) => void; onDelete: (p: Position) => void }): JSX.Element {
  const p = props.position;
  return (
    <Sheet
      open={p !== null}
      onClose={props.onClose}
      title={p?.name ?? p?.isin ?? 'Positie'}
      subtitle={p ? <span class="mono">{p.isin}</span> : undefined}
      action={<Button type="submit" form="position-edit" variant="ink" size="sm">Gereed</Button>}
    >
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
    if (busy) return;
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
    <form class="form" id="position-edit" onSubmit={submit}>
      <Field label="Naam"><input class="input" value={name} maxLength={120} onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)} /></Field>
      <Field label={p.quoteKind === 'percent_of_nominal' ? 'Nominaal bedrag' : 'Aantal stuks'}>
        <input class="input" inputMode="decimal" value={quantity} onInput={(e) => setQuantity((e.currentTarget as HTMLInputElement).value)} />
      </Field>
      <section class="card list">
        <button type="button" class="lrow" onClick={() => props.onPrice(p)}>
          <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="edit" size={18} /></span>
          <span class="lrow-title">Koers invullen</span>
          <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" size={18} /></span>
        </button>
        <button type="button" class="lrow lrow-danger" onClick={() => props.onDelete(p)}>
          <span class="tile tile-neg lrow-tile" aria-hidden="true"><Icon name="trash" size={18} /></span>
          <span class="lrow-title">Positie verwijderen</span>
        </button>
      </section>
      {error && <p class="field-error" role="alert">{error}</p>}
    </form>
  );
}

function PriceSheet(props: { position: Position | null; onClose: () => void }): JSX.Element {
  const p = props.position;
  return (
    <Sheet
      open={p !== null}
      onClose={props.onClose}
      title="Koers invullen"
      subtitle={p ? `${p.name ?? ''} ${p.isin}`.trim() : undefined}
      footer={<Button type="submit" form="price-form" variant="ink" size="lg" block>Sla koers op</Button>}
    >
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
    if (busy) return;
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
    <form class="form" id="price-form" onSubmit={submit}>
      <Field label={pct ? 'Koers (% van nominaal)' : 'Koers per stuk (€)'}>
        <input class="input" inputMode="decimal" value={price} autoFocus required onInput={(e) => setPrice((e.currentTarget as HTMLInputElement).value)} placeholder={pct ? '98,75' : '104,32'} />
      </Field>
      <Field label="Datum"><input class="input" type="date" value={date} max={today.value} required onInput={(e) => setDate((e.currentTarget as HTMLInputElement).value)} /></Field>
      {error && <p class="field-error" role="alert">{error}</p>}
    </form>
  );
}
