// Rapporten: Maandoverzicht, Categorieën (+ heatmap), Vermogen, Vaste lasten, Top ontvangers.
// The active tab and filters live in the hash so reports can be linked and survive reloads.
import type { JSX } from 'preact';
import { useMemo } from 'preact/hooks';
import type { AccountType, CategoryReport, MonthlyReport, NetWorthReport, PayeeReport, RecurringReport } from '../../../shared/types.ts';
import { addDays, firstDayOfMonth, lastDayOfMonth } from '../../../shared/dates.ts';
import { formatCents } from '../../../shared/money.ts';
import { apiPath, useQuery } from '../api.ts';
import { BarChart } from '../components/charts/BarChart.tsx';
import { BarList } from '../components/charts/Donut.tsx';
import { StackedChart, type StackSeries } from '../components/charts/StackedChart.tsx';
import { Icon } from '../components/icons.tsx';
import { Amount, Badge, Card, cx, EmptyState, ErrorState, LinkButton, Segmented, Skeleton } from '../components/ui.tsx';
import { OTHER_COLOR, seqCell } from '../lib/colors.ts';
import { fmtDateMedium, fmtMonth, fmtMonthShort, fmtPct, fmtPctValue, plural } from '../lib/format.ts';
import { ACCOUNT_TYPE_COLORS, ACCOUNT_TYPE_LABELS, ACCOUNT_TYPE_ORDER, CADENCE_LABELS, SERIES_VARS } from '../lib/labels.ts';
import { CHART_RANGE_DAYS, PERIOD_LABELS, periodRange, type ChartRange, type PeriodKey } from '../lib/periods.ts';
import { buildHash } from '../lib/route.ts';
import { Page } from '../page.tsx';
import { navigate, today } from '../state.ts';

type Tab = 'monthly' | 'categories' | 'networth' | 'recurring' | 'payees';
const TABS: Array<{ value: Tab; label: string }> = [
  { value: 'monthly', label: 'Maandoverzicht' },
  { value: 'categories', label: 'Categorieën' },
  { value: 'networth', label: 'Vermogen' },
  { value: 'recurring', label: 'Vaste lasten' },
  { value: 'payees', label: 'Top ontvangers' },
];

const REPORT_PERIODS: PeriodKey[] = ['this-month', 'last-month', '3m', '6m', '12m', 'ytd', 'last-year'];

export function Reports(props: { query: Record<string, string> }): JSX.Element {
  const q = props.query;
  const tab: Tab = TABS.some((t) => t.value === q.tab) ? (q.tab as Tab) : 'monthly';
  const set = (patch: Record<string, string | undefined>) => navigate(buildHash('/reports', { ...q, ...patch }), { replace: true });
  return (
    <Page wide>
      <div class="tabs" role="tablist" aria-label="Rapporten">
        {TABS.map((t) => (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={tab === t.value ? 'true' : 'false'}
            class={cx('tab-btn', tab === t.value && 'is-active')}
            onClick={() => set({ tab: t.value })}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {tab === 'monthly' && <MonthlyTab q={q} set={set} />}
        {tab === 'categories' && <CategoriesTab q={q} set={set} />}
        {tab === 'networth' && <NetWorthTab q={q} set={set} />}
        {tab === 'recurring' && <RecurringTab />}
        {tab === 'payees' && <PayeesTab q={q} set={set} />}
      </div>
    </Page>
  );
}

interface TabProps { q: Record<string, string>; set: (patch: Record<string, string | undefined>) => void }

function Loading(): JSX.Element {
  return <div class="card"><Skeleton h="1.2em" w="40%" /><Skeleton h="220px" class="mt-2" radius="12px" /></div>;
}

function NoData(): JSX.Element {
  return (
    <EmptyState icon="chart" title="Nog niets te rapporteren" actions={<LinkButton href="#/import" variant="primary" icon="upload">Importeren</LinkButton>}>
      Rapporten vullen zich zodra er transacties zijn. Importeer een CSV of koppel je bank.
    </EmptyState>
  );
}

function PeriodSelect(props: { value: PeriodKey; onChange: (p: PeriodKey) => void }): JSX.Element {
  return (
    <label class="select-wrap">
      <span class="sr-only">Periode</span>
      <Icon name="calendar" size={16} />
      <select class="select" value={props.value} onChange={(e) => props.onChange((e.currentTarget as HTMLSelectElement).value as PeriodKey)}>
        {REPORT_PERIODS.map((p) => <option key={p} value={p}>{PERIOD_LABELS[p]}</option>)}
      </select>
    </label>
  );
}

function periodFrom(q: Record<string, string>, fallback: PeriodKey): PeriodKey {
  return REPORT_PERIODS.includes(q.period as PeriodKey) ? (q.period as PeriodKey) : fallback;
}

// ---------- Maandoverzicht ----------

function MonthlyTab({ q, set }: TabProps): JSX.Element {
  const months = q.months === '6' || q.months === '24' || q.months === '36' ? Number(q.months) : 12;
  const r = useQuery<MonthlyReport>(apiPath('/api/reports/monthly', { months }));
  const d = r.data;
  const toolbar = (
    <div class="toolbar">
      <Segmented small label="Aantal maanden" value={String(months)} onChange={(v) => set({ months: v === '12' ? undefined : v })}
        options={[{ value: '6', label: '6 mnd' }, { value: '12', label: '12 mnd' }, { value: '24', label: '24 mnd' }, { value: '36', label: '36 mnd' }]} />
    </div>
  );
  if (!d) return <>{toolbar}{r.error ? <ErrorState message={r.error} onRetry={r.reload} /> : <Loading />}</>;
  const hasData = d.months.some((m) => m.incomeCents || m.expenseCents);
  if (!hasData) return <>{toolbar}<NoData /></>;
  const avgNet = d.averageIncomeCents - d.averageExpenseCents;
  const rows = [...d.months].reverse();
  return (
    <div class={cx('stack', r.loading && 'is-refreshing')}>
      {toolbar}
      <div class="stat-row stat-row-3">
        <div class="stat"><span class="stat-label">Gem. inkomsten</span><Amount cents={d.averageIncomeCents} class="stat-value amt-pos" proportional /><span class="stat-sub">per maand</span></div>
        <div class="stat"><span class="stat-label">Gem. uitgaven</span><Amount cents={d.averageExpenseCents} class="stat-value" proportional /><span class="stat-sub">per maand</span></div>
        <div class="stat"><span class="stat-label">Gem. over</span><Amount cents={avgNet} variant="balance" sign class="stat-value" proportional /><span class="stat-sub">{d.averageIncomeCents > 0 ? `${fmtPct(avgNet / d.averageIncomeCents)} spaarquote` : 'per maand'}</span></div>
      </div>
      <Card title="Inkomsten en uitgaven per maand">
        <BarChart
          months={d.months.map((m) => m.month)}
          series={[
            { key: 'income', label: 'Inkomsten', color: 'var(--c-income)', values: d.months.map((m) => m.incomeCents) },
            { key: 'expense', label: 'Uitgaven', color: 'var(--c-expense)', values: d.months.map((m) => m.expenseCents) },
          ]}
          line={{ label: 'Netto', values: d.months.map((m) => m.netCents) }}
          label="Inkomsten, uitgaven en netto per maand"
          height={260}
          highlightLast
          onSelect={(m) => navigate(buildHash('/transactions', { from: firstDayOfMonth(m), to: lastDayOfMonth(m) }))}
        />
      </Card>
      <Card title="Per maand" pad={false}>
        <div class="table-scroll">
          <table class="table">
            <thead><tr><th scope="col">Maand</th><th scope="col" class="num">Inkomsten</th><th scope="col" class="num">Uitgaven</th><th scope="col" class="num">Netto</th><th scope="col" class="num hide-sm">Spaarquote</th></tr></thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.month} class="clickable" onClick={() => navigate(buildHash('/transactions', { from: firstDayOfMonth(m.month), to: lastDayOfMonth(m.month) }))}>
                  <th scope="row">{fmtMonth(m.month)}</th>
                  <td class="num"><Amount cents={m.incomeCents} /></td>
                  <td class="num"><Amount cents={m.expenseCents} /></td>
                  <td class="num"><Amount cents={m.netCents} variant="balance" sign /></td>
                  <td class="num hide-sm">{m.incomeCents > 0 ? fmtPct(m.netCents / m.incomeCents) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

// ---------- Categorieën ----------

function CategoriesTab({ q, set }: TabProps): JSX.Element {
  const period = periodFrom(q, '6m');
  const kind = q.kind === 'income' ? 'income' : 'expense';
  const t = today.value;
  const range = periodRange(period, t);
  const r = useQuery<CategoryReport>(apiPath('/api/reports/categories', { from: range.from, to: range.to, kind }));
  const d = r.data;
  const toolbar = (
    <div class="toolbar">
      <PeriodSelect value={period} onChange={(p) => set({ period: p })} />
      <Segmented small label="Soort" value={kind} onChange={(v) => set({ kind: v === 'expense' ? undefined : v })}
        options={[{ value: 'expense', label: 'Uitgaven' }, { value: 'income', label: 'Inkomsten' }]} />
    </div>
  );
  if (!d) return <>{toolbar}{r.error ? <ErrorState message={r.error} onRetry={r.reload} /> : <Loading />}</>;
  const rows = d.rows.filter((row) => row.cents > 0).sort((a, b) => b.cents - a.cents);
  if (rows.length === 0) {
    return <>{toolbar}<EmptyState icon="tag" title={kind === 'expense' ? 'Geen uitgaven in deze periode' : 'Geen inkomsten in deze periode'}>Kies een andere periode of importeer meer transacties.</EmptyState></>;
  }
  const txHref = (categoryId: number | null, from: string, to: string) =>
    categoryId === null ? buildHash('/transactions', { uncategorized: true, from, to, kind }) : buildHash('/transactions', { categoryId, from, to });
  const maxCell = Math.max(1, ...rows.flatMap((row) => row.byMonth));
  return (
    <div class={cx('stack', r.loading && 'is-refreshing')}>
      {toolbar}
      <Card title={<>{kind === 'expense' ? 'Uitgaven' : 'Inkomsten'} · <Amount cents={d.totalCents} /></>}>
        <BarList
          total={d.totalCents}
          rows={rows.map((row) => ({
            key: String(row.categoryId ?? 'none'),
            label: row.name,
            sublabel: d.months.length > 1 ? <>gem. <Amount cents={row.averageCents} compact />/mnd</> : `${row.count}×`,
            color: row.categoryId === null ? OTHER_COLOR : row.color,
            cents: row.cents,
            href: txHref(row.categoryId, d.from, d.to),
          }))}
        />
      </Card>
      {d.months.length > 1 && (
        <Card title="Per maand" pad={false}>
          <div class="table-scroll">
            <table class="table heatmap">
              <thead>
                <tr>
                  <th scope="col" class="sticky-col">Categorie</th>
                  {d.months.map((m) => <th key={m} scope="col" class="num">{fmtMonthShort(m, d.months.length > 12 || m.slice(5) === '01')}</th>)}
                  <th scope="col" class="num">Gem.</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.categoryId ?? 'none'}>
                    <th scope="row" class="sticky-col">
                      <a href={txHref(row.categoryId, d.from, d.to)} class="heat-name"><span class="dot" style={{ background: row.categoryId === null ? OTHER_COLOR : row.color }} aria-hidden="true" /><span class="truncate">{row.name}</span></a>
                    </th>
                    {row.byMonth.map((v, i) => {
                      const cell = seqCell(v / maxCell);
                      const m = d.months[i];
                      return (
                        <td key={m} class="num heat-cell" style={cell ?? undefined}>
                          {v > 0 ? (
                            <a href={txHref(row.categoryId, firstDayOfMonth(m), lastDayOfMonth(m))} title={`${row.name}, ${fmtMonth(m)}: ${formatCents(v)}`}>
                              <span class="amt">{formatCents(v, { compact: true })}</span>
                            </a>
                          ) : <span class="muted">–</span>}
                        </td>
                      );
                    })}
                    <td class="num"><Amount cents={row.averageCents} compact /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

// ---------- Vermogen ----------

type NwRange = Exclude<ChartRange, never>;

function NetWorthTab({ q, set }: TabProps): JSX.Element {
  const range: NwRange = (['3M', '6M', '1J', '3J', 'Alles'] as const).includes(q.range as NwRange) ? (q.range as NwRange) : '1J';
  const by = q.by === 'account' ? 'account' : 'type';
  const t = today.value;
  const days = CHART_RANGE_DAYS[range];
  const from = days === null ? addDays(t, -3650) : addDays(t, -days);
  const autoInterval = days === null || days > 1100 ? 'month' : days > 400 ? 'week' : 'day';
  const interval = q.interval === 'day' || q.interval === 'week' || q.interval === 'month' ? q.interval : autoInterval;
  const r = useQuery<NetWorthReport>(apiPath('/api/reports/networth', { from, to: t, interval }));
  const d = r.data;

  const view = useMemo(() => {
    if (!d) return null;
    let points = d.points;
    const first = points.findIndex((p) => p.totalCents !== 0 || p.assetsCents !== 0 || p.liabilitiesCents !== 0);
    if (first > 0) points = points.slice(first);
    const dates = points.map((p) => p.date);
    let series: StackSeries[];
    if (by === 'type') {
      const types = ACCOUNT_TYPE_ORDER.filter((ty) => points.some((p) => (p.byType[ty] ?? 0) !== 0));
      series = types.map((ty: AccountType) => ({ key: ty, label: ACCOUNT_TYPE_LABELS[ty], color: ACCOUNT_TYPE_COLORS[ty], values: points.map((p) => p.byType[ty] ?? 0) }));
    } else {
      series = d.accounts.map((a, i) => ({ key: String(a.id), label: a.name, color: a.color || SERIES_VARS[i % SERIES_VARS.length], values: points.map((p) => p.byAccount[String(a.id)] ?? 0) }));
    }
    return { dates, series, points };
  }, [d, by]);

  const toolbar = (
    <div class="toolbar">
      <Segmented small label="Periode" value={range} onChange={(v) => set({ range: v === '1J' ? undefined : v, interval: undefined })}
        options={(['3M', '6M', '1J', '3J', 'Alles'] as const).map((v) => ({ value: v, label: v }))} />
      <Segmented small label="Indeling" value={by} onChange={(v) => set({ by: v === 'type' ? undefined : v })}
        options={[{ value: 'type', label: 'Per soort' }, { value: 'account', label: 'Per rekening' }]} />
      <Segmented small label="Interval" value={interval} onChange={(v) => set({ interval: v === autoInterval ? undefined : v })}
        options={[{ value: 'day', label: 'Dag' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Maand' }]} />
    </div>
  );
  if (!d || !view) return <>{toolbar}{r.error ? <ErrorState message={r.error} onRetry={r.reload} /> : <Loading />}</>;
  if (view.points.length === 0 || view.series.length === 0) return <>{toolbar}<NoData /></>;
  const last = view.points[view.points.length - 1];
  const firstPt = view.points[0];
  const rows = view.series
    .map((s) => ({ s, now: s.values[s.values.length - 1] ?? 0, start: s.values[0] ?? 0 }))
    .filter((x) => x.now !== 0 || x.start !== 0)
    .sort((a, b) => b.now - a.now);
  return (
    <div class={cx('stack', r.loading && 'is-refreshing')}>
      {toolbar}
      <Card title={<>Vermogen · <Amount cents={last.totalCents} variant="balance" /></>}>
        <p class="muted small card-sub">
          <Amount cents={last.totalCents - firstPt.totalCents} sign /> sinds {fmtDateMedium(firstPt.date)}
        </p>
        <StackedChart dates={view.dates} series={view.series} label={`Vermogen ${by === 'type' ? 'per soort rekening' : 'per rekening'}`} height={300} />
      </Card>
      <Card title={by === 'type' ? 'Per soort' : 'Per rekening'} pad={false}>
        <div class="table-scroll">
          <table class="table">
            <thead><tr><th scope="col">{by === 'type' ? 'Soort' : 'Rekening'}</th><th scope="col" class="num">Nu</th><th scope="col" class="num">Verschil</th></tr></thead>
            <tbody>
              {rows.map(({ s, now, start }) => (
                <tr key={s.key}>
                  <th scope="row"><span class="legend-swatch" style={{ background: s.color }} aria-hidden="true" /> {s.label}</th>
                  <td class="num"><Amount cents={now} variant="balance" /></td>
                  <td class="num"><Amount cents={now - start} sign /></td>
                </tr>
              ))}
              <tr class="total-row">
                <th scope="row">Totaal</th>
                <td class="num"><Amount cents={last.totalCents} variant="balance" /></td>
                <td class="num"><Amount cents={last.totalCents - firstPt.totalCents} sign /></td>
              </tr>
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

// ---------- Vaste lasten ----------

function RecurringTab(): JSX.Element {
  const r = useQuery<RecurringReport>('/api/reports/recurring');
  const d = r.data;
  if (!d) return r.error ? <ErrorState message={r.error} onRetry={r.reload} /> : <Loading />;
  if (d.items.length === 0) {
    return (
      <EmptyState icon="repeat" title="Nog geen vaste lasten gevonden">
        Vaste lasten en abonnementen worden herkend zodra dezelfde betaling een paar keer is voorgekomen.
        Met een paar maanden aan transacties verschijnen ze hier vanzelf.
      </EmptyState>
    );
  }
  const expenses = d.items.filter((i) => i.averageCents < 0).sort((a, b) => a.monthlyEquivalentCents - b.monthlyEquivalentCents);
  const income = d.items.filter((i) => i.averageCents >= 0).sort((a, b) => b.monthlyEquivalentCents - a.monthlyEquivalentCents);
  const expenseTotal = expenses.reduce((s, i) => s + i.monthlyEquivalentCents, 0);
  const t = today.value;
  const list = (items: typeof d.items) => (
    <ul class="rec-list">
      {items.map((i) => {
        const soon = i.nextExpectedDate >= t && i.nextExpectedDate <= addDays(t, 7);
        const overdue = i.nextExpectedDate < addDays(t, -5);
        return (
          <li key={i.key} class="rec-row">
            <a class="rec-main" href={buildHash('/transactions', { q: i.payee })}>
              <span class="rec-name truncate">{i.payee}</span>
              <span class="rec-meta">
                {CADENCE_LABELS[i.cadence]}
                {i.categoryName && <> · {i.categoryName}</>}
                {' · '}{overdue ? <>laatst {fmtDateMedium(i.lastDate)}</> : <>volgende {soon ? <strong>{fmtDateMedium(i.nextExpectedDate)}</strong> : fmtDateMedium(i.nextExpectedDate)}</>}
              </span>
            </a>
            <span class="rec-right">
              <Amount cents={i.averageCents} variant="flow" />
              <span class="rec-sub">
                {i.cadence !== 'monthly' && <><Amount cents={i.monthlyEquivalentCents} compact />/mnd </>}
                {i.priceChangePct !== null && Math.abs(i.priceChangePct) >= 1 && (
                  <Badge tone={(i.priceChangePct > 0) === (i.averageCents < 0) ? 'warning' : 'success'} title="Verschil met het vorige bedrag">
                    {i.priceChangePct > 0 ? '▲' : '▼'} {fmtPctValue(Math.abs(i.priceChangePct), 1)}
                  </Badge>
                )}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
  return (
    <div class={cx('stack', r.loading && 'is-refreshing')}>
      <div class="stat-row stat-row-3">
        <div class="stat"><span class="stat-label">Vaste lasten per maand</span><Amount cents={Math.abs(expenseTotal)} class="stat-value" proportional /><span class="stat-sub">{plural(expenses.length, 'betaling', 'betalingen')}</span></div>
        <div class="stat"><span class="stat-label">Per jaar</span><Amount cents={Math.abs(expenseTotal) * 12} class="stat-value" proportional /><span class="stat-sub">bij gelijke bedragen</span></div>
        <div class="stat"><span class="stat-label">Netto per maand</span><Amount cents={d.monthlyTotalCents} variant="balance" sign class="stat-value" proportional /><span class="stat-sub">vaste inkomsten min lasten</span></div>
      </div>
      {expenses.length > 0 && <Card title="Vaste lasten en abonnementen" pad={false}>{list(expenses)}</Card>}
      {income.length > 0 && <Card title="Vaste inkomsten" pad={false}>{list(income)}</Card>}
    </div>
  );
}

// ---------- Top ontvangers ----------

function PayeesTab({ q, set }: TabProps): JSX.Element {
  const period = periodFrom(q, '12m');
  const range = periodRange(period, today.value);
  const r = useQuery<PayeeReport>(apiPath('/api/reports/payees', { from: range.from, to: range.to, limit: 30 }));
  const d = r.data;
  const toolbar = <div class="toolbar"><PeriodSelect value={period} onChange={(p) => set({ period: p })} /></div>;
  if (!d) return <>{toolbar}{r.error ? <ErrorState message={r.error} onRetry={r.reload} /> : <Loading />}</>;
  const rows = d.rows.filter((row) => row.cents !== 0).map((row) => ({ ...row, cents: Math.abs(row.cents) })).sort((a, b) => b.cents - a.cents);
  if (rows.length === 0) return <>{toolbar}<EmptyState icon="user" title="Geen uitgaven in deze periode">Kies een andere periode.</EmptyState></>;
  const total = rows.reduce((s, row) => s + row.cents, 0);
  return (
    <div class={cx('stack', r.loading && 'is-refreshing')}>
      {toolbar}
      <Card title="Waar gaat je geld naartoe?">
        <BarList
          total={total}
          rows={rows.map((row) => ({
            key: row.payee,
            label: row.payee,
            sublabel: `${row.count}×${row.categoryName ? ` · ${row.categoryName}` : ''}`,
            color: 'var(--c-expense)',
            cents: row.cents,
            href: buildHash('/transactions', { q: row.payee, from: range.from, to: range.to }),
          }))}
        />
      </Card>
    </div>
  );
}
