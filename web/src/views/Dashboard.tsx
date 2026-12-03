// Overzicht: net worth hero + chart, this month, spending by category, last months, accounts,
// recent transactions and alerts.
import type { JSX } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { AccountSummary, Alert, DashboardResponse, NetWorthReport, Transaction } from '../../../shared/types.ts';
import { addDays, firstDayOfMonth, lastDayOfMonth, monthOf } from '../../../shared/dates.ts';
import { formatCents } from '../../../shared/money.ts';
import { apiPath, invalidate, useQuery } from '../api.ts';
import { AreaChart } from '../components/charts/AreaChart.tsx';
import { BarChart } from '../components/charts/BarChart.tsx';
import { BarList, Donut, type Slice } from '../components/charts/Donut.tsx';
import { BudgetCard } from '../components/budget/DashboardCard.tsx';
import { Icon } from '../components/icons.tsx';
import { TxRow, TxSheet } from '../components/tx.tsx';
import { Amount, Badge, Card, cx, EmptyState, ErrorState, LinkButton, Notice, Segmented, Skeleton } from '../components/ui.tsx';
import { useStoredState } from '../hooks.ts';
import { foldTail, OTHER_COLOR } from '../lib/colors.ts';
import { fmtDay, fmtMonth, fmtPct, staleLabel } from '../lib/format.ts';
import { ACCOUNT_TYPE_COLORS, ACCOUNT_TYPE_LABELS } from '../lib/labels.ts';
import { buildHash } from '../lib/route.ts';
import { Page } from '../page.tsx';
import { lsGetJson, lsSet, today } from '../state.ts';

type Range = '3M' | '6M' | '1J' | 'Alles';
const RANGE_DAYS: Record<Exclude<Range, 'Alles'>, number> = { '3M': 91, '6M': 182, '1J': 365 };
const DISMISSED_KEY = 'fin.dismissedAlerts';

export function Dashboard(): JSX.Element {
  const q = useQuery<DashboardResponse>('/api/dashboard');
  const [openTx, setOpenTx] = useState<Transaction | null>(null);
  const d = q.data;

  if (!d) {
    return (
      <Page wide>
        {q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <DashboardSkeleton />}
      </Page>
    );
  }

  if (d.accounts.length === 0) {
    return (
      <Page>
        <EmptyState
          icon="sparkle"
          title="Welkom bij je financiële overzicht"
          actions={
            <>
              <LinkButton href="#/import" variant="primary" icon="upload">CSV importeren</LinkButton>
              <LinkButton href="#/settings/bank" icon="bank">Rabobank koppelen</LinkButton>
            </>
          }
        >
          Er staan nog geen rekeningen in. Importeer een CSV-export van de Rabobank of koppel je
          betaalrekening, dan verschijnt hier je vermogen, je uitgaven en je vaste lasten.
        </EmptyState>
      </Page>
    );
  }

  return (
    <Page wide class={cx(q.loading && 'is-refreshing')}>
      <Alerts alerts={d.alerts} />
      {d.uncategorizedCount > 0 && (
        <a class="pill-link" href={buildHash('/transactions', { uncategorized: true, from: addDays(d.asOf, -90), to: d.asOf })}>
          <span class="pill-count">{d.uncategorizedCount.toLocaleString('nl-NL')}</span>
          {d.uncategorizedCount === 1 ? 'transactie zonder categorie' : 'transacties zonder categorie'}
          <Icon name="chevronRight" size={16} />
        </a>
      )}
      <div class="dash-grid">
        <NetWorthCard d={d} />
        <div class="dash-side">
          <MonthCards d={d} />
          <BudgetCard />
          <AssetsCard d={d} />
        </div>
        <SpendingCard d={d} />
        <MonthsCard d={d} />
        <AccountsCard accounts={d.accounts} />
        <Card title="Recente transacties" action={<a class="link" href="#/transactions">Alles <Icon name="chevronRight" size={14} /></a>} class="dash-recent" pad={false}>
          {d.recentTransactions.length === 0 ? (
            <EmptyState compact icon="list" title="Nog geen transacties" />
          ) : (
            <div class="tx-list">
              {d.recentTransactions.map((tx) => <TxRow key={tx.id} tx={tx} onOpen={setOpenTx} showDate showAccount={d.accounts.length > 1} />)}
            </div>
          )}
        </Card>
      </div>
      <TxSheet tx={openTx} onClose={() => setOpenTx(null)} onUpdated={() => invalidate()} />
    </Page>
  );
}

// ---------- alerts ----------

function Alerts(props: { alerts: Alert[] }): JSX.Element | null {
  const [dismissed, setDismissed] = useState<string[]>(() => lsGetJson<string[]>(DISMISSED_KEY, []));
  // Forget dismissals for alerts that are gone, so a condition that returns later shows again.
  useEffect(() => {
    const ids = new Set(props.alerts.map((a) => a.id));
    const kept = dismissed.filter((id) => ids.has(id));
    if (kept.length !== dismissed.length) {
      setDismissed(kept);
      lsSet(DISMISSED_KEY, JSON.stringify(kept));
    }
  }, [props.alerts]);
  const visible = props.alerts.filter((a) => !dismissed.includes(a.id));
  if (visible.length === 0) return null;
  const dismiss = (id: string) => {
    const next = [...dismissed, id];
    setDismissed(next);
    lsSet(DISMISSED_KEY, JSON.stringify(next));
  };
  return (
    <div class="alerts">
      {visible.map((a) => (
        <Notice
          key={a.id}
          tone={a.level}
          title={a.title}
          onClose={() => dismiss(a.id)}
          action={a.action ? <a class="link" href={a.action.href}>{a.action.label} <Icon name="chevronRight" size={14} /></a> : undefined}
        >
          {a.message}
        </Notice>
      ))}
    </div>
  );
}

// ---------- net worth ----------

function trimLeadingEmpty(points: NetWorthReport['points']): NetWorthReport['points'] {
  const first = points.findIndex((p) => p.totalCents !== 0 || p.assetsCents !== 0 || p.liabilitiesCents !== 0);
  return first <= 0 ? points : points.slice(first);
}

function NetWorthCard(props: { d: DashboardResponse }): JSX.Element {
  const { d } = props;
  const [range, setRange] = useStoredState<Range>('fin.dashRange', '1J');
  const [scrub, setScrub] = useState<number | null>(null);
  const t = today.value;
  const all = useQuery<NetWorthReport>(range === 'Alles' ? apiPath('/api/reports/networth', { from: addDays(t, -3650), to: t, interval: 'week' }) : null);

  const series = useMemo(() => {
    if (range === 'Alles') {
      const pts = all.data ? trimLeadingEmpty(all.data.points) : [];
      if (pts.length >= 2) return { dates: pts.map((p) => p.date), values: pts.map((p) => p.totalCents) };
      // While loading (or when history is short) fall back to the daily year
    }
    const pts = d.netWorthSeries;
    const n = range === 'Alles' ? pts.length : Math.min(pts.length, RANGE_DAYS[range] + 1);
    const slice = pts.slice(pts.length - n);
    return { dates: slice.map((p) => p.date), values: slice.map((p) => p.totalCents) };
  }, [range, d.netWorthSeries, all.data]);

  const scrubbing = scrub !== null && scrub < series.values.length;
  const shown = scrubbing ? series.values[scrub] : d.netWorth.totalCents;
  const rangeChange = series.values.length >= 2 ? (scrubbing ? series.values[scrub] : series.values[series.values.length - 1]) - series.values[0] : null;

  return (
    <Card class="dash-hero">
      <div class="hero-head">
        <div>
          <div class="hero-label">{scrubbing ? `Vermogen op ${fmtDay(series.dates[scrub], t)}` : 'Vermogen'}</div>
          <div class="hero-value"><Amount cents={shown} variant="balance" proportional /></div>
          <div class="hero-deltas">
            {scrubbing && rangeChange !== null ? (
              <Delta cents={rangeChange} label={`sinds ${fmtDay(series.dates[0], t)}`} />
            ) : (
              <>
                <Delta cents={d.netWorth.change30dCents} label="30 dagen" />
                <Delta cents={d.netWorth.changeYtdCents} label="dit jaar" />
              </>
            )}
          </div>
        </div>
        <Segmented<Range>
          small
          label="Periode"
          value={range}
          onChange={(v) => { setRange(v); setScrub(null); }}
          options={[{ value: '3M', label: '3M' }, { value: '6M', label: '6M' }, { value: '1J', label: '1J' }, { value: 'Alles', label: 'Alles' }]}
        />
      </div>
      <div class={cx('hero-chart', range === 'Alles' && all.loading && 'is-refreshing')}>
        <AreaChart dates={series.dates} values={series.values} label="Vermogen in de tijd" height="fill" onScrub={setScrub} showChange />
      </div>
    </Card>
  );
}

function Delta(props: { cents: number; label: string }): JSX.Element {
  const up = props.cents > 0;
  const down = props.cents < 0;
  return (
    <span class={cx('delta', up && 'delta-up', down && 'delta-down')}>
      {(up || down) && <Icon name={up ? 'arrowUp' : 'arrowDown'} size={14} strokeWidth={2.2} />}
      <Amount cents={props.cents} sign />
      <span class="delta-label">{props.label}</span>
    </span>
  );
}

// ---------- this month ----------

function MonthCards(props: { d: DashboardResponse }): JSX.Element {
  const m = props.d.currentMonth;
  const month = monthOf(props.d.asOf || today.value);
  const range = { from: firstDayOfMonth(month), to: lastDayOfMonth(month) };
  const vsAvg = m.expenseVsAvgPct;
  return (
    <div class="stat-row" aria-label={`Deze maand (${fmtMonth(month)})`}>
      <a class="stat" href={buildHash('/transactions', { kind: 'income', ...range })}>
        <span class="stat-label">Inkomsten</span>
        <Amount cents={m.incomeCents} class="stat-value amt-pos" proportional />
        <span class="stat-sub">{fmtMonth(month)}</span>
      </a>
      <a class="stat" href={buildHash('/transactions', { kind: 'expense', ...range })}>
        <span class="stat-label">Uitgaven</span>
        <Amount cents={m.expenseCents} class="stat-value" proportional />
        <span class="stat-sub">
          {vsAvg === null ? 'deze maand' : vsAvg === 0 ? 'gelijk aan gemiddeld' : `${fmtPct(Math.abs(vsAvg) / 100)} ${vsAvg > 0 ? 'meer' : 'minder'} dan gemiddeld`}
        </span>
      </a>
      <div class="stat">
        <span class="stat-label">Spaarquote</span>
        <span class="stat-value">{m.savingsRate === null ? '–' : fmtPct(m.savingsRate)}</span>
        <span class="stat-sub">
          {m.netCents >= 0 ? <><Amount cents={m.netCents} /> over</> : <><Amount cents={-m.netCents} /> tekort</>}
        </span>
      </div>
    </div>
  );
}

function AssetsCard(props: { d: DashboardResponse }): JSX.Element {
  const nw = props.d.netWorth;
  const assets = Math.max(0, nw.assetsCents);
  const liab = Math.abs(Math.min(0, nw.liabilitiesCents));
  const sum = assets + liab;
  const types = nw.byType.filter((t) => t.cents !== 0).sort((a, b) => b.cents - a.cents);
  return (
    <Card title="Bezittingen en schulden" class="dash-assets">
      <div class="ab-numbers">
        <div><span class="muted small">Bezittingen</span><Amount cents={assets} class="ab-value" proportional /></div>
        <div class="right"><span class="muted small">Schulden</span><Amount cents={-liab} variant="balance" class="ab-value" proportional /></div>
      </div>
      {sum > 0 && (
        <div class="segbar" role="img" aria-label={`Bezittingen ${formatCents(assets)}, schulden ${formatCents(liab)}`}>
          {assets > 0 && <span class="segbar-part" style={{ flexGrow: assets, background: 'var(--accent)' }} />}
          {liab > 0 && <span class="segbar-part" style={{ flexGrow: Math.max(liab, sum * 0.01), background: 'var(--neg)' }} />}
        </div>
      )}
      {types.length > 0 && (
        <ul class="type-list">
          {types.map((t) => (
            <li key={t.type}>
              <span class="legend-swatch" style={{ background: ACCOUNT_TYPE_COLORS[t.type] }} aria-hidden="true" />
              <span class="grow">{ACCOUNT_TYPE_LABELS[t.type]}</span>
              <Amount cents={t.cents} variant="balance" />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ---------- spending ----------

function SpendingCard(props: { d: DashboardResponse }): JSX.Element {
  const { d } = props;
  const month = monthOf(d.asOf || today.value);
  const from = firstDayOfMonth(month);
  const to = lastDayOfMonth(month);
  const rows = d.spendingByCategory.filter((c) => c.cents > 0);
  const total = rows.reduce((s, c) => s + c.cents, 0);
  const slices: Slice[] = foldTail(
    rows.map((c) => ({ key: String(c.categoryId ?? 'none'), label: c.name, color: c.categoryId === null ? OTHER_COLOR : c.color, value: c.cents })),
    6, // part-to-whole at a glance: at most 6 segments incl. "Overig"; the bar list carries the detail
    (sum, count) => ({ key: '_other', label: `Overig (${count})`, color: OTHER_COLOR, value: sum }),
  );
  const hrefFor = (categoryId: number | null) =>
    categoryId === null ? buildHash('/transactions', { uncategorized: true, kind: 'expense', from, to }) : buildHash('/transactions', { categoryId, from, to });
  return (
    <Card title={`Uitgaven per categorie`} action={<a class="link" href={buildHash('/reports', { tab: 'categories' })}>Rapport <Icon name="chevronRight" size={14} /></a>} class="dash-spending">
      {rows.length === 0 ? (
        <EmptyState compact icon="tag" title="Nog geen uitgaven deze maand">Zodra er uitgaven binnenkomen, zie je hier waar je geld naartoe gaat.</EmptyState>
      ) : (
        <div class="spending">
          <Donut slices={slices} label={`Uitgaven ${fmtMonth(month)} per categorie`} totalLabel={fmtMonth(month).split(' ')[0]} />
          <BarList
            total={total}
            max={8}
            rows={rows.map((c) => ({
              key: String(c.categoryId ?? 'none'),
              label: c.name,
              sublabel: c.count > 0 ? `${c.count}×` : undefined,
              color: c.categoryId === null ? OTHER_COLOR : c.color,
              cents: c.cents,
              href: hrefFor(c.categoryId),
            }))}
          />
        </div>
      )}
    </Card>
  );
}

function MonthsCard(props: { d: DashboardResponse }): JSX.Element {
  const months = props.d.lastMonths;
  const hasData = months.some((m) => m.incomeCents !== 0 || m.expenseCents !== 0);
  return (
    <Card title="Inkomsten en uitgaven" action={<a class="link" href={buildHash('/reports', { tab: 'monthly' })}>Per maand <Icon name="chevronRight" size={14} /></a>} class="dash-months">
      {!hasData ? (
        <EmptyState compact icon="chart" title="Nog geen maanden om te vergelijken" />
      ) : (
        <div class="fill-box">
          <BarChart
            months={months.map((m) => m.month)}
            series={[
              { key: 'income', label: 'Inkomsten', color: 'var(--c-income)', values: months.map((m) => m.incomeCents) },
              { key: 'expense', label: 'Uitgaven', color: 'var(--c-expense)', values: months.map((m) => m.expenseCents) },
            ]}
            label="Inkomsten en uitgaven per maand"
            height="fill"
            highlightLast
            onSelect={(m) => { location.hash = buildHash('/transactions', { from: firstDayOfMonth(m), to: lastDayOfMonth(m) }); }}
          />
        </div>
      )}
    </Card>
  );
}

// ---------- accounts ----------

export function AccountLine(props: { a: AccountSummary }): JSX.Element {
  const { a } = props;
  const stale = staleLabel(a.staleDays, a.type === 'checking' && a.bankLinked ? 2 : 7);
  return (
    <a class="acct-row" href={`#/accounts/${a.id}`}>
      <span class="acct-color" style={{ background: a.color || ACCOUNT_TYPE_COLORS[a.type] }} aria-hidden="true" />
      <span class="acct-main">
        <span class="acct-name truncate">{a.name}</span>
        <span class="acct-meta">
          {ACCOUNT_TYPE_LABELS[a.type]}
          {a.bankLinked && <> · <Icon name="link" size={12} /> gekoppeld</>}
        </span>
      </span>
      <span class="acct-right">
        <Amount cents={a.balanceCents} variant="balance" />
        <span class="acct-flags">
          {a.balanceEstimated && <Badge tone="warning" title="Saldo berekend uit overboekingen; leg het echte saldo vast voor meer zekerheid">geschat</Badge>}
          {stale && <Badge title={a.balanceDate ? `Laatste gegevens: ${a.balanceDate}` : undefined}>{stale}</Badge>}
        </span>
      </span>
    </a>
  );
}

function AccountsCard(props: { accounts: AccountSummary[] }): JSX.Element {
  const visible = props.accounts.filter((a) => !a.isArchived);
  return (
    <Card title="Rekeningen" action={<a class="link" href="#/accounts">Beheren <Icon name="chevronRight" size={14} /></a>} class="dash-accounts" pad={false}>
      <div class="acct-list">
        {visible.map((a) => <AccountLine key={a.id} a={a} />)}
      </div>
    </Card>
  );
}

// ---------- skeleton ----------

function DashboardSkeleton(): JSX.Element {
  return (
    <div class="dash-grid" aria-busy="true" aria-label="Overzicht laden…">
      <div class="card dash-hero">
        <Skeleton w="90px" h="0.8em" />
        <Skeleton w="220px" h="2.6em" class="mt-1" />
        <Skeleton w="160px" h="0.8em" class="mt-1" />
        <Skeleton h="200px" class="mt-2" radius="12px" />
      </div>
      <div class="dash-side">
        <div class="stat-row">
          {[0, 1, 2].map((i) => <div class="stat" key={i}><Skeleton w="60%" h="0.8em" /><Skeleton w="80%" h="1.6em" /></div>)}
        </div>
        <div class="card"><Skeleton h="120px" radius="12px" /></div>
      </div>
      <div class="card dash-spending"><Skeleton h="180px" radius="12px" /></div>
      <div class="card dash-months"><Skeleton h="180px" radius="12px" /></div>
    </div>
  );
}

