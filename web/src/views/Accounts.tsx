// Rekeningen (DESIGN.md §6 Account row, §8; design/mockups/final/rekeningen.html): a paper net-worth line with a
// month-end sparkline, accounts in grouped lists per type with neutral glyph tiles, the masked number as its own
// token, subtotals only with ≥ 2 accounts, "saldo geschat" inline, and "Rekening toevoegen" in the toolbar menu.
import { Fragment, type JSX } from 'preact';
import { useId, useMemo, useState } from 'preact/hooks';
import type { Account, AccountInput, AccountSummary, AccountType, BankStatus, ImportRecord, NetWorthReport } from '../../../shared/types.ts';
import { addDays } from '../../../shared/dates.ts';
import { formatCents } from '../../../shared/money.ts';
import { apiPath, errorMessage, mutate, useQuery } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { Amount, Button, cx, EmptyState, ErrorState, Field, LinkButton, Sheet, SkeletonRows, Toggle } from '../components/ui.tsx';
import {
  accountGlyph, accountMeta, changeSince, groupAccounts, monthEndCloses, netWorthOf, sparkGeometry, statusLine, trimLeadingZeros,
  type SeriesPoint,
} from '../lib/accounts.ts';
import { MONTHS_SHORT, staleLabel } from '../lib/format.ts';
import { ACCOUNT_TYPE_LABELS } from '../lib/labels.ts';
import { Page, ToolbarMenu, usePageHeader } from '../page.tsx';
import { navigate, today, toast } from '../state.ts';
import { CalmColorPicker } from './Categories.tsx';

const ESTIMATE_NOTE = 'Geschat uit je transacties sinds het laatste afschrift.';

export function Accounts(): JSX.Element {
  const q = useQuery<AccountSummary[]>('/api/accounts');
  const bank = useQuery<BankStatus>('/api/bank/status');
  const imports = useQuery<ImportRecord[]>('/api/imports');
  const [adding, setAdding] = useState<AccountType | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const accounts = q.data;
  const total = accounts && accounts.length > 0 ? netWorthOf(accounts) : null;

  usePageHeader({
    title: 'Rekeningen',
    inlineSubtitle: total !== null ? <><span class="amt">{formatCents(total)}</span> vermogen</> : undefined,
    actions: (
      <ToolbarMenu
        label="Menu: rekening toevoegen, importeren"
        items={[
          { label: 'Rekening toevoegen', icon: 'plus', onSelect: () => setAdding('cash') },
          { label: 'Importeren', icon: 'trayIn', onSelect: () => navigate('#/import') },
          { label: 'Bankkoppeling', icon: 'link', onSelect: () => navigate('#/settings/bank') },
        ]}
      />
    ),
  });

  let body: JSX.Element;
  if (!accounts) {
    body = q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <section class="card"><SkeletonRows rows={4} /></section>;
  } else if (accounts.length === 0) {
    body = (
      <section class="card">
        <EmptyState
          icon="wallet"
          title="Nog geen rekeningen"
          actions={<><LinkButton href="#/import" variant="primary" icon="trayIn">CSV importeren</LinkButton><LinkButton href="#/settings/bank" icon="link">Bank koppelen</LinkButton><Button icon="plus" onClick={() => setAdding('cash')}>Zelf toevoegen</Button></>}
        >
          Rekeningen ontstaan vanzelf bij een import of bankkoppeling. Voor contant geld of een lening voeg je er zelf een toe.
        </EmptyState>
      </section>
    );
  } else {
    const active = accounts.filter((a) => !a.isArchived);
    const archived = accounts.filter((a) => a.isArchived);
    const sections = groupAccounts(active);
    const hasInvest = sections.some((s) => s.key === 'invest');
    // "saldo geschat" is explained once, under the first section that shows the flag.
    const noteKey = sections.find((s) => s.items.some((a) => a.balanceEstimated))?.key;
    const line = statusLine(bank.data, imports.data, today.value);
    body = (
      <div class={cx(q.loading && 'is-refreshing')}>
        <NetWorthCard totalCents={total ?? 0} />
        {sections.map((s) => (
          <Fragment key={s.key}>
            {s.key === 'other' && !hasInvest && <InvestSlot onAdd={() => setAdding('investment')} />}
            <div class="acc-group">
              <div class="acc-head">
                <h2 class="acc-name">{s.title}</h2>
                {s.subtotalCents !== null && <Amount cents={s.subtotalCents} class="acc-total" />}
              </div>
              <section class="card">
                {s.items.map((a) => <AccountRow key={a.id} a={a} />)}
              </section>
              {s.key === noteKey && <p class="list-foot">{ESTIMATE_NOTE}</p>}
            </div>
          </Fragment>
        ))}
        {!hasInvest && !sections.some((s) => s.key === 'other') && <InvestSlot onAdd={() => setAdding('investment')} />}
        {archived.length > 0 && (
          <div class="acc-group">
            <section class="card">
              <button type="button" class="lrow acc-archived-toggle" aria-expanded={showArchived ? 'true' : 'false'} onClick={() => setShowArchived(!showArchived)}>
                <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="folder" size={18} /></span>
                <span class="lrow-title">Gearchiveerd</span>
                <span class="lrow-value">{archived.length}</span>
                <span class="row-chev" aria-hidden="true"><Icon name={showArchived ? 'chevronUp' : 'chevronDown'} size={18} /></span>
              </button>
              {showArchived && archived.map((a) => <AccountRow key={a.id} a={a} />)}
            </section>
          </div>
        )}
        {line && (
          <p class={cx('status-foot center', line.tone === 'warn' && 'is-warn')}>
            <Icon name={line.tone === 'warn' ? 'alert' : 'checkCircle'} size={15} />
            <span>{line.text}</span>
          </p>
        )}
      </div>
    );
  }

  return (
    <Page>
      {body}
      <Sheet open={adding !== null} onClose={() => setAdding(null)} title="Nieuwe rekening" action={<AccountFormSubmit formId="account-add" label="Voeg toe" />}>
        {adding !== null && (
          <AccountForm
            id="account-add"
            initialType={adding}
            onSubmit={async (input) => {
              const acc = await mutate<Account>('POST', '/api/accounts', input);
              setAdding(null);
              toast(`${acc.name} toegevoegd`, 'success');
              navigate(`#/accounts/${acc.id}`);
            }}
          />
        )}
      </Sheet>
    </Page>
  );
}

// ---------- rows ----------

/**
 * One account in a grouped list: neutral glyph tile · name + "Rabobank ··6789" · balance (+ "saldo geschat", or
 * "24 dagen oud" for a balance that has not been updated for a while, like the row on Overzicht) · chevron.
 */
export function AccountRow(props: { a: AccountSummary }): JSX.Element {
  const { a } = props;
  const meta = accountMeta(a);
  const stale = a.isArchived ? null : staleLabel(a.staleDays, a.type === 'checking' && a.bankLinked ? 2 : 7);
  return (
    <a class={cx('row arow', a.isArchived && 'is-archived')} href={`#/accounts/${a.id}`}>
      <span class="tile tile-neutral" aria-hidden="true"><Icon name={accountGlyph(a.type)} size={20} /></span>
      <span class="row-main">
        <span class="row-title">{meta.title}</span>
        <span class="row-meta">
          {meta.lead}
          {meta.mask && <> <span class="mask amt">{meta.mask}</span></>}
          {!a.countsInNetWorth && ' · niet in vermogen'}
        </span>
      </span>
      <span class="row-trail">
        <Amount cents={a.balanceCents} class="row-amt" />
        {a.balanceEstimated ? (
          <span class="flag-warn"><Icon name="alert" size={13} />saldo geschat</span>
        ) : stale ? (
          <span class="row-note" title={a.balanceDate ? `Laatste gegevens: ${a.balanceDate}` : undefined}>{stale}</span>
        ) : null}
      </span>
      <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" size={18} /></span>
    </a>
  );
}

function InvestSlot(props: { onAdd: () => void }): JSX.Element {
  return (
    <div class="acc-group">
      <div class="acc-head"><h2 class="acc-name">Beleggen</h2></div>
      <section class="card">
        <div class="row slot">
          <span class="tile tile-slot" aria-hidden="true"><Icon name="trend" size={20} /></span>
          <span class="row-main"><span class="row-title">Nog geen beleggingen</span><span class="row-meta">Telt mee in je vermogen</span></span>
          <button type="button" class="btn-link" onClick={props.onAdd}>Toevoegen</button>
        </div>
      </section>
    </div>
  );
}

// ---------- net worth line ----------

/** Paper card (not a slab): Vermogen, the change over 30 days and a month-end sparkline over the last year. */
function NetWorthCard(props: { totalCents: number }): JSX.Element {
  const t = today.value;
  const from = addDays(t, -365);
  // Daily points: the "in 30 dagen" change needs them; the sparkline keeps only the month-end closes.
  const nw = useQuery<NetWorthReport>(apiPath('/api/reports/networth', { from, to: t, interval: 'day' }));
  const series = useMemo<SeriesPoint[]>(
    () => trimLeadingZeros((nw.data?.points ?? []).map((p) => ({ date: p.date, cents: p.totalCents }))),
    [nw.data],
  );
  const delta = series.length > 0 ? changeSince(series, addDays(t, -30)) : null;
  const closes = monthEndCloses(series);
  return (
    <section class="card card-1 nw" aria-label="Vermogen">
      <div class="nw-text">
        <span class="nw-label">Vermogen</span>
        <Amount cents={props.totalCents} class="card-num" />
        {delta !== null && (
          <span class="nw-delta">
            <span class={cx('nw-chg', delta > 0 ? 'pos' : 'ink-2')}>
              <Icon name={delta >= 0 ? 'arrowUpRight' : 'arrowDownRight'} size={14} strokeWidth={2.2} />
              <Amount cents={delta} sign />
            </span>{' '}in 30&nbsp;dagen
          </span>
        )}
      </div>
      {closes.length >= 3 && <Sparkline points={closes} />}
    </section>
  );
}

function Sparkline(props: { points: SeriesPoint[] }): JSX.Element | null {
  const gid = `nw-spark-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const W = 124;
  const H = 42;
  const g = sparkGeometry(props.points.map((p) => p.cents), W, H, 4);
  if (!g) return null;
  const first = props.points[0];
  const last = props.points[props.points.length - 1];
  const month = MONTHS_SHORT[Number(first.date.slice(5, 7)) - 1];
  const label = `Vermogen per maandeinde, ${month} ${first.date.slice(0, 4)} tot nu: van ${formatCents(first.cents)} naar ${formatCents(last.cents)}`;
  return (
    <svg class="nw-spark" viewBox={`0 0 ${W} 58`} role="img" aria-label={label}>
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" class="sp-stop" stop-opacity="0.16" />
          <stop offset="1" class="sp-stop" stop-opacity="0" />
        </linearGradient>
      </defs>
      <path d={g.area} fill={`url(#${gid})`} />
      <path class="sp-line" d={g.line} />
      <circle class="sp-dot" cx={g.last[0]} cy={g.last[1]} r="3.5" />
      <text class="sp-tick" x="2" y="56">{month}</text>
      <text class="sp-tick" x={W - 2} y="56" text-anchor="end">nu</text>
    </svg>
  );
}

// ---------- add / edit form ----------

const TYPE_OPTIONS: AccountType[] = ['checking', 'savings', 'credit_card', 'investment', 'cash', 'loan', 'other'];

/** Header button of the account sheet; submits the form by id ("Gereed" on the edit sheet). */
export function AccountFormSubmit(props: { formId: string; label: string }): JSX.Element {
  return <Button type="submit" variant="ink" size="sm" form={props.formId}>{props.label}</Button>;
}

/**
 * Create/edit form for an account, submitted from the sheet header (AccountFormSubmit with the same id).
 * Throws from onSubmit are shown inline. `onBudget` (edit only) adds the "In budget" switch.
 */
export function AccountForm(props: {
  id: string;
  initial?: Account;
  initialType?: AccountType;
  onSubmit: (input: AccountInput) => Promise<void>;
  onBudget?: boolean;
}): JSX.Element {
  const a = props.initial;
  const [name, setName] = useState(a?.name ?? '');
  const [type, setType] = useState<AccountType>(a?.type ?? props.initialType ?? 'cash');
  const [iban, setIban] = useState(a?.iban ?? '');
  const [last4, setLast4] = useState(a?.cardLast4 ?? '');
  const [portfolio, setPortfolio] = useState(a?.portfolioNumber ?? '');
  const [color, setColor] = useState<string | null>(a?.color ?? null);
  const [inNetWorth, setInNetWorth] = useState(a?.includeInNetWorth ?? true);
  const [housing, setHousing] = useState(a?.isHousing ?? false);
  const [archived, setArchived] = useState(a?.isArchived ?? false);
  const [onBudget, setOnBudget] = useState(props.onBudget ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hintId = useId();

  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    if (!name.trim()) { setError('Geef de rekening een naam'); return; }
    setBusy(true);
    setError(null);
    const input: AccountInput = {
      name: name.trim(),
      type,
      iban: type === 'checking' || type === 'savings' ? iban.replace(/\s+/g, '').toUpperCase() || null : a?.iban ?? null,
      cardLast4: type === 'credit_card' ? last4.trim() || null : a?.cardLast4 ?? null,
      portfolioNumber: type === 'investment' ? portfolio.trim() || null : a?.portfolioNumber ?? null,
      color,
      includeInNetWorth: inNetWorth,
      isHousing: type === 'loan' || type === 'other' ? housing : false,
      isArchived: archived,
      ...(props.onBudget !== undefined ? { onBudget } : {}),
    };
    try {
      await props.onSubmit(input);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="form acc-form" id={props.id} onSubmit={submit} aria-busy={busy ? 'true' : undefined}>
      <Field label="Naam"><input class="input" value={name} maxLength={80} required autoFocus={!a} onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)} placeholder="Bijvoorbeeld: Spaarrekening" /></Field>
      <Field label="Soort">
        <select class="select" value={type} onChange={(e) => setType((e.currentTarget as HTMLSelectElement).value as AccountType)}>
          {TYPE_OPTIONS.map((t) => <option key={t} value={t}>{ACCOUNT_TYPE_LABELS[t]}</option>)}
        </select>
      </Field>
      {(type === 'checking' || type === 'savings') && (
        <Field label="IBAN" hint="Koppelt imports en overboekingen aan deze rekening">
          <input class="input mono" value={iban} maxLength={42} autoCapitalize="characters" autoComplete="off" spellcheck={false} onInput={(e) => setIban((e.currentTarget as HTMLInputElement).value)} placeholder="NL00 RABO 0123 4567 89" />
        </Field>
      )}
      {type === 'credit_card' && (
        <Field label="Laatste 4 cijfers van de kaart">
          <input class="input mono" value={last4} inputMode="numeric" maxLength={4} pattern="\d{4}" onInput={(e) => setLast4((e.currentTarget as HTMLInputElement).value)} placeholder="1234" />
        </Field>
      )}
      {type === 'investment' && (
        <Field label="Portefeuillenummer">
          <input class="input mono" value={portfolio} maxLength={40} onInput={(e) => setPortfolio((e.currentTarget as HTMLInputElement).value)} />
        </Field>
      )}
      <div class="field">
        <span class="field-label" id={hintId}>Kleur in grafieken</span>
        <CalmColorPicker value={color} onChange={setColor} labelledBy={hintId} />
      </div>
      <section class="card form-list">
        <Toggle checked={inNetWorth} onChange={setInNetWorth} label="Meetellen in vermogen" />
        {(type === 'loan' || type === 'other') && (
          <Toggle
            checked={housing}
            onChange={setHousing}
            label="Woning of hypotheek"
            hint="Huis, hypotheekdeel of bouwdepot: met één schakelaar onder Meer samen uit je vermogen te laten"
          />
        )}
        {props.onBudget !== undefined && (
          <Toggle
            checked={onBudget}
            onChange={setOnBudget}
            label="In budget"
            hint={onBudget ? 'Het geld op deze rekening verdeel je over je potjes' : 'Alleen bijhouden: telt niet mee in het budget'}
          />
        )}
        {a && <Toggle checked={archived} onChange={setArchived} label="Archiveren" hint="Verbergt de rekening uit lijsten; de historie blijft bewaard" />}
      </section>
      {props.onBudget !== undefined && onBudget !== props.onBudget && (
        <p class="list-foot form-note">Je budget wordt opnieuw berekend vanaf de startmaand. Overboekingen naar en van deze rekening gaan {onBudget ? 'niet meer' : 'wel'} mee als uitgave of inkomen.</p>
      )}
      {error && <p class="field-error" role="alert"><Icon name="alert" size={14} /> {error}</p>}
    </form>
  );
}
