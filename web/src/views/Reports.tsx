// Rapporten (DESIGN.md §8; mockups design/mockups/final/rapporten.html + rapport-uitgaven.html).
// Overview: large title + period chip, an In / Uit / Netto summary card and one card per report with a mini
// preview. Each card opens its detail page through the existing ?tab= param (categories, monthly, networth,
// recurring, payees), so older links keep working. The period (?months=6|12|24|36, default 12) is shared by the
// overview and every detail page; changing it keeps the other params.
import { createPortal, Fragment, type ComponentChildren, type JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  AccountType, CategoriesResponse, Category, CategoryReport, MonthlyReport, MonthTotals, NetWorthReport, PayeeReport,
  RecurringItem, RecurringReport,
} from '../../../shared/types.ts';
import { addDays, firstDayOfMonth, lastDayOfMonth, monthOf } from '../../../shared/dates.ts';
import { formatCents } from '../../../shared/money.ts';
import { apiPath, useQuery } from '../api.ts';
import { BarChart } from '../components/charts/BarChart.tsx';
import { DonutChart } from '../components/charts/Donut.tsx';
import { LineChart, Sparkline } from '../components/charts/LineChart.tsx';
import { CategoryTile, categoryLabel } from '../components/CategoryTile.tsx';
import { Icon, type IconName } from '../components/icons.tsx';
import { cx, EmptyState, ErrorState, LinkButton, Skeleton, SkeletonRows } from '../components/ui.tsx';
import { categoryVars, seqCell } from '../lib/colors.ts';
import { fmtDateMedium, fmtMonth, fmtMonthShort, fmtNumber, fmtPct, fmtPctValue, plural } from '../lib/format.ts';
import { ACCOUNT_TYPE_LABELS, ACCOUNT_TYPE_ORDER } from '../lib/labels.ts';
import {
  cadencePhrase, elapsedMonths, expectedPhrase, fixedCostClause, fixedCostShare, groupRanked, monthResultNote, monthsLabel,
  monthsPatch, monthsVerdict, monthsWithData, rangeLabel, REPORT_MONTHS, reportMonths, reportPeriod, reportTab, sharePct, shareWords,
  sumMonths, topShareVerdict, typicalMonthlyIncome, uncategorisedLeads, uncategorisedVerdict,
  type ReportMonths, type ReportPeriod, type ReportTab,
} from '../lib/reports.ts';
import { buildHash } from '../lib/route.ts';
import { Page, ToolbarMenu, usePageHeader, type MenuItem } from '../page.tsx';
import { hideAmounts, navigate, today } from '../state.ts';

interface Ctx {
  q: Record<string, string>;
  set: (patch: Record<string, string | undefined>) => void;
  period: ReportPeriod;
}

/** Last scroll position of the overview, restored when coming back from a detail page. */
let overviewY = 0;

export function Reports(props: { query: Record<string, string> }): JSX.Element {
  const q = props.query;
  const tab = reportTab(q);
  const period = reportPeriod(reportMonths(q), today.value);
  const set = (patch: Record<string, string | undefined>) => navigate(buildHash('/reports', { ...q, ...patch }), { replace: true });
  const ctx: Ctx = { q, set, period };
  // The shell only resets the scroll when the path changes; ?tab= switches stay on /reports. A detail page
  // opens at the top, going back returns to where the overview was.
  const shownTab = useRef(tab);
  useEffect(() => {
    if (shownTab.current === tab) return;
    shownTab.current = tab;
    window.scrollTo({ top: tab === null ? overviewY : 0 });
  }, [tab]);
  switch (tab) {
    case 'categories': return <CategoriesDetail {...ctx} />;
    case 'monthly': return <MonthlyDetail {...ctx} />;
    case 'networth': return <NetWorthDetail {...ctx} />;
    case 'recurring': return <RecurringDetail {...ctx} />;
    case 'payees': return <PayeesDetail {...ctx} />;
    default: return <Overview {...ctx} />;
  }
}

// ---------- shared: header, period chip, category metadata ----------

const detailHref = (q: Record<string, string>, tab: ReportTab) => buildHash('/reports', { ...q, tab, kind: undefined, by: undefined });

/** Header for the overview (no back link) or a detail page (back to Rapporten, keeping the period). */
function useReportHeader(ctx: Ctx, opts: { title: string; sub: string; inlineSub?: ComponentChildren; detail?: boolean; chip?: boolean; menu?: MenuItem[] }): void {
  const { q, set, period } = ctx;
  usePageHeader({
    title: opts.title,
    // Wraps between words only (never inside "Rapporten"); the chip moves under a title that does not fit.
    largeTitle: <span class="rp-title">{opts.title}</span>,
    subtitle: opts.sub,
    // Keyed per page: the shell keeps the header's component instance across ?tab= changes, so an open menu
    // would otherwise survive a back navigation.
    titleAccessory: opts.chip === false ? undefined : <PeriodChip key={reportTab(q) ?? 'overview'} months={period.months as ReportMonths} onChange={(n) => set(monthsPatch(n))} />,
    inlineSubtitle: opts.inlineSub ?? (opts.chip === false ? opts.sub : monthsLabel(period.months)),
    actions: opts.menu ? <ToolbarMenu label="Weergave" items={opts.menu} /> : undefined,
    back: opts.detail ? { href: buildHash('/reports', { ...q, tab: undefined, kind: undefined, by: undefined }), label: 'Rapporten' } : null,
  });
}

/**
 * "Laatste 12 maanden ⌄": a paper chip in the title row that opens the one temporary glass menu with the
 * period options (radio items, Esc / outside tap close it, focus returns to the chip).
 */
function PeriodChip(props: { months: ReportMonths; onChange: (n: ReportMonths) => void }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<Record<string, string>>({});
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const toggle = () => {
    if (!open && btn.current) {
      const r = btn.current.getBoundingClientRect();
      const w = 236;
      // Under the chip; right-aligned when there is room on the left (phone), otherwise left-aligned (desktop).
      setPos(r.right - w >= 8
        ? { top: `${Math.round(r.bottom + 8)}px`, right: `${Math.max(8, Math.round(window.innerWidth - r.right))}px`, left: 'auto', transformOrigin: 'top right' }
        : { top: `${Math.round(r.bottom + 8)}px`, left: `${Math.max(8, Math.round(r.left))}px`, right: 'auto', transformOrigin: 'top left' });
    }
    setOpen((o) => !o);
  };
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !btn.current?.contains(t)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); btn.current?.focus(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>('.menu-item-g') ?? [])];
        if (!items.length) return;
        e.preventDefault();
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        items[e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length].focus();
      }
    };
    // Close when the page really scrolls (the menu is fixed under the chip); ignore spurious scroll events
    // (focus, iOS rubber-banding, a scroll restore right after navigating).
    const y0 = window.scrollY;
    const onScroll = () => { if (Math.abs(window.scrollY - y0) > 8) close(); };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, { passive: true });
    requestAnimationFrame(() => menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true }));
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll);
    };
  }, [open]);
  return (
    <>
      <button ref={btn} type="button" class="period-chip" aria-haspopup="menu" aria-expanded={open ? 'true' : 'false'}
        aria-label={`Periode: ${monthsLabel(props.months).toLowerCase()}`} onClick={toggle}>
        {monthsLabel(props.months)}<Icon name="chevronDown" size={15} />
      </button>
      {open && createPortal(
        <div ref={menu} class="glass glass-menu rp-menu" role="menu" aria-label="Periode" style={{ ...pos, '--menu-top': pos.top }}>
          {/* the items scroll inside, so the specular ring stays put (components.css .menu-scroll) */}
          <div class="menu-scroll" role="presentation">
            {REPORT_MONTHS.map((n) => (
              <button key={n} type="button" role="menuitemradio" aria-checked={n === props.months ? 'true' : 'false'} class="menu-item-g"
                onClick={() => { setOpen(false); btn.current?.focus(); if (n !== props.months) props.onChange(n); }}>
                <span>{monthsLabel(n)}</span>
                {n === props.months && <Icon name="check" size={20} />}
              </button>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

interface CategoryMeta { byName: Map<string, Category>; groupOrder: string[] }

/** Stored categories (for tiles of payees / recurring items, which only carry the category name) and group order. */
function useCategoryMeta(): CategoryMeta {
  const r = useQuery<CategoriesResponse>('/api/categories');
  return useMemo(() => {
    const byName = new Map<string, Category>();
    for (const c of r.data?.categories ?? []) if (!byName.has(c.name)) byName.set(c.name, c);
    const groupOrder = [...(r.data?.groups ?? [])].sort((a, b) => a.sortOrder - b.sortOrder).map((g) => g.name);
    return { byName, groupOrder };
  }, [r.data]);
}

/** Tile for something that only knows its category name (payee, recurring item). */
function NamedTile(props: { meta: CategoryMeta; categoryName: string | null; fallback: string; size?: 28 | 36 }): JSX.Element {
  const c = props.categoryName ? props.meta.byName.get(props.categoryName) : undefined;
  if (c) return <CategoryTile name={c.name} color={c.color} size={props.size} />;
  if (props.categoryName) return <CategoryTile name={props.categoryName} size={props.size} />;
  return <CategoryTile name={props.fallback} size={props.size} />;
}

function Chev(): JSX.Element {
  return <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" size={18} /></span>;
}

/** Signed money: income-like positive in --pos with "+", negative in --neg. */
function Signed(props: { cents: number; class?: string }): JSX.Element {
  const c = props.cents;
  return <span class={cx('amt', c > 0 && 'pos', c < 0 && 'neg', props.class)}>{formatCents(c, { sign: true })}</span>;
}

function NoData(): JSX.Element {
  return (
    <EmptyState icon="chart" title="Nog niets te rapporteren" actions={<LinkButton href="#/import" variant="ink" icon="upload">Importeren</LinkButton>}>
      Rapporten vullen zich zodra er transacties zijn. Importeer een CSV of koppel je bank.
    </EmptyState>
  );
}

const TRANSFER_NOTE = 'Overboekingen tussen je eigen rekeningen tellen niet mee.';

/** Name of the money without a category (the server calls the row "Niet gecategoriseerd"). */
const UNCATEGORISED = 'Zonder categorie';

/** Net worth point density: month-end closes from a year, week ends for shorter periods. */
const nwInterval = (months: number) => (months >= 12 ? 'month' : 'week');

/** Leading points before the first non-zero balance (history not imported yet) are dropped. */
function trimNetWorth(d: NetWorthReport | undefined): NetWorthReport['points'] {
  if (!d) return [];
  const first = d.points.findIndex((p) => p.totalCents !== 0 || p.assetsCents !== 0 || p.liabilitiesCents !== 0);
  return first < 0 ? [] : d.points.slice(first);
}

/** Leading months without any data are dropped (charts would start with empty space). */
function trimMonths(months: MonthTotals[]): MonthTotals[] {
  const first = months.findIndex((m) => m.incomeCents !== 0 || m.expenseCents !== 0);
  return first < 0 ? [] : months.slice(first);
}

// ---------- overview ----------

function Overview(ctx: Ctx): JSX.Element {
  const { q, period } = ctx;
  useReportHeader(ctx, { title: 'Rapporten', sub: rangeLabel(period.from, period.to) });
  const monthly = useQuery<MonthlyReport>(apiPath('/api/reports/monthly', { months: period.months }));
  const cats = useQuery<CategoryReport>(apiPath('/api/reports/categories', { from: period.from, to: period.to, kind: 'expense' }));
  const nw = useQuery<NetWorthReport>(apiPath('/api/reports/networth', { from: period.startClose, to: period.to, interval: nwInterval(period.months) }));
  const rec = useQuery<RecurringReport>('/api/reports/recurring');
  const payees = useQuery<PayeeReport>(apiPath('/api/reports/payees', { from: period.from, to: period.to, limit: 30 }));
  const meta = useCategoryMeta();
  useEffect(() => {
    const onScroll = () => { overviewY = window.scrollY; };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  const m = monthly.data;
  if (!m) {
    return (
      <Page wide class="rp rp-overview">
        {monthly.error ? <ErrorState message={monthly.error} onRetry={monthly.reload} /> : (
          <>
            <section class="card rp-sum" aria-busy="true"><Skeleton h="44px" /><Skeleton h="1em" w="80%" class="mt-2" /></section>
            <div class="rp-reports">{[0, 1, 2].map((i) => <section key={i} class="card rp-report"><Skeleton h="1.1em" w="55%" /><Skeleton h="120px" class="mt-2" radius="12px" /></section>)}</div>
          </>
        )}
      </Page>
    );
  }
  if (monthsWithData(m.months) === 0 && !(nw.data && trimNetWorth(nw.data).length > 1)) return <Page><NoData /></Page>;
  return (
    <Page wide class={cx('rp rp-overview', monthly.loading && 'is-refreshing-soft')}>
      <SummaryCard report={m} period={period} />
      <div class="rp-reports">
        <CategoriesCard href={detailHref(q, 'categories')} data={cats.data} error={cats.error} />
        <MonthlyCard href={detailHref(q, 'monthly')} report={m} period={period} />
        <NetWorthCard href={detailHref(q, 'networth')} data={nw.data} error={nw.error} period={period} />
        <RecurringCard href={detailHref(q, 'recurring')} data={rec.data} error={rec.error} meta={meta} />
        <PayeesCard href={detailHref(q, 'payees')} data={payees.data} error={payees.error} meta={meta} />
      </div>
      <p class="list-foot rp-foot">{TRANSFER_NOTE}</p>
    </Page>
  );
}

/** In / Uit / Netto over the period, with the savings verdict. */
function SummaryCard(props: { report: MonthlyReport; period: ReportPeriod; title?: string }): JSX.Element {
  const s = sumMonths(props.report.months);
  const avg = props.report.averageIncomeCents - props.report.averageExpenseCents;
  const hasAvg = props.report.months.some((x) => x.month < props.period.currentMonth && (x.incomeCents || x.expenseCents));
  // The total includes the running month, the average only covers complete months: say so when they differ.
  const running = props.report.months.some((x) => x.month === props.period.currentMonth && (x.incomeCents || x.expenseCents));
  const perMonth = running ? 'per volledige maand' : 'per maand';
  const cells = [
    { label: 'In', text: formatCents(s.incomeCents, { sign: true }), cls: s.incomeCents > 0 ? 'pos' : '' },
    { label: 'Uit', text: formatCents(s.expenseCents), cls: '' },
    { label: 'Netto', text: formatCents(s.netCents, { sign: true }), cls: s.netCents > 0 ? 'pos' : s.netCents < 0 ? 'neg' : '' },
  ];
  const tight = Math.max(...cells.map((c) => c.text.length)) > 12;
  let verdict: ComponentChildren = null;
  if (s.netCents >= 0 && s.incomeCents > 0) {
    verdict = <>Je hield <b>{fmtPct(s.netCents / s.incomeCents)}</b> van je inkomsten over{hasAvg && avg > 0 && <>, gemiddeld <b class="amt">{formatCents(avg)}</b> {perMonth}</>}.</>;
  } else if (s.netCents < 0) {
    verdict = <>Je gaf <b class="amt">{formatCents(-s.netCents)}</b> meer uit dan er binnenkwam{hasAvg && avg < 0 && <>, gemiddeld <b class="amt">{formatCents(-avg)}</b> {perMonth}</>}.</>;
  }
  return (
    <section class={cx('card rp-sum', tight && 'is-tight')} aria-label={props.title ?? `Samenvatting ${monthsLabel(props.period.months).toLowerCase()}`}>
      <div class="rp-sum-cols">
        {cells.map((c, i) => (
          <Fragment key={c.label}>
            {i > 0 && <i class="rp-sum-sep" aria-hidden="true" />}
            <div><span class="rp-sum-label">{c.label}</span><span class={cx('rp-sum-num amt', c.cls)}>{c.text}</span></div>
          </Fragment>
        ))}
      </div>
      {verdict && <p class="rp-sum-verdict">{verdict}</p>}
    </section>
  );
}

function ReportCard(props: { href: string; title: string; verdict?: ComponentChildren; children?: ComponentChildren; class?: string }): JSX.Element {
  return (
    <a class={cx('card rp-report', props.class)} href={props.href}>
      <div class="rp-report-head"><h2 class="rp-report-title">{props.title}</h2><Chev /></div>
      {props.verdict && <p class="rp-verdict">{props.verdict}</p>}
      {props.children}
    </a>
  );
}

function CardState(props: { error: string | null; empty?: string }): JSX.Element {
  if (props.error) return <p class="rp-verdict">Kon dit rapport niet laden.</p>;
  if (props.empty) return <p class="rp-verdict">{props.empty}</p>;
  return <div class="rp-mini-skel" aria-busy="true"><Skeleton h="14px" w="70%" /><Skeleton h="14px" w="55%" /><Skeleton h="14px" w="62%" /></div>;
}

function CategoriesCard(props: { href: string; data?: CategoryReport; error: string | null }): JSX.Element {
  const d = props.data;
  const title = 'Uitgaven per categorie';
  if (!d) return <ReportCard href={props.href} title={title}><CardState error={props.error} /></ReportCard>;
  // Ranked by amount, the money without a category included: when that is the largest share it has to be the
  // first row and the verdict (Overzicht ranks it the same way), not a footnote on the detail page.
  const rows = d.rows.filter((r) => r.cents > 0).sort((a, b) => b.cents - a.cents);
  if (rows.length === 0 || d.totalCents <= 0) return <ReportCard href={props.href} title={title}><CardState error={null} empty="Geen uitgaven in deze periode." /></ReportCard>;
  const first = rows.find((r) => r.categoryId !== null);
  const uncat = rows.find((r) => r.categoryId === null);
  const verdict = uncat && uncategorisedLeads(uncat.cents, first?.cents ?? 0, d.totalCents)
    ? `${uncategorisedVerdict(uncat.cents, d.totalCents)}${first ? ` Daarna volgt ${categoryLabel(first.name)} met ${sharePct(first.cents, d.totalCents)}.` : ''}`
    : first ? topShareVerdict(categoryLabel(first.name), first.cents / d.totalCents) : undefined;
  const top = rows.slice(0, 4);
  return (
    <ReportCard href={props.href} title={title} verdict={verdict}>
      <div class="rp-mini-rank">
        {top.map((r) => {
          const none = r.categoryId === null;
          return (
            <div key={r.categoryId ?? 'none'} class={cx('rp-mr-row', none && 'is-uncat')} style={none ? undefined : categoryVars(r.color)}>
              {none ? <CategoryTile uncategorised size={28} /> : <CategoryTile name={r.name} color={r.color} size={28} />}
              <span class="rp-mr-name">{none ? UNCATEGORISED : categoryLabel(r.name)}</span>
              <span class="rp-mr-amt amt">{formatCents(r.cents)}</span>
              <span class="rp-mr-meter" aria-hidden="true">
                <span class="rp-mr-bar"><i style={{ '--w': `${Math.max(1, (r.cents / d.totalCents) * 100)}%` }} /></span>
                <span class="rp-mr-pct amt">{sharePct(r.cents, d.totalCents)}</span>
              </span>
            </div>
          );
        })}
      </div>
    </ReportCard>
  );
}

function MonthlyCard(props: { href: string; report: MonthlyReport; period: ReportPeriod }): JSX.Element {
  const months = trimMonths(props.report.months);
  const title = 'Inkomsten en uitgaven';
  if (months.length === 0) return <ReportCard href={props.href} title={title}><CardState error={null} empty="Nog geen transacties in deze periode." /></ReportCard>;
  const verdict = monthsVerdict(months, props.period.currentMonth);
  return (
    <ReportCard href={props.href} title={title} verdict={verdict}>
      <div class="rp-io">
        <BarChart
          mini
          months={months.map((x) => x.month)}
          series={[
            { key: 'income', label: 'In', values: months.map((x) => x.incomeCents) },
            { key: 'expense', label: 'Uit', values: months.map((x) => x.expenseCents) },
          ]}
          line={{ label: 'Netto', values: months.map((x) => x.netCents) }}
          label={`Inkomsten en uitgaven per maand, ${fmtMonth(months[0].month)} tot ${fmtMonth(months[months.length - 1].month)}. Netto per maand als lijn; ${fmtMonth(months[months.length - 1].month).split(' ')[0]} loopt nog.`}
          height={144}
          highlightLast={months[months.length - 1].month === props.period.currentMonth}
        />
      </div>
    </ReportCard>
  );
}

function NetWorthCard(props: { href: string; data?: NetWorthReport; error: string | null; period: ReportPeriod }): JSX.Element {
  const title = 'Vermogen';
  if (!props.data) return <ReportCard href={props.href} title={title}><CardState error={props.error} /></ReportCard>;
  const pts = trimNetWorth(props.data);
  if (pts.length === 0) return <ReportCard href={props.href} title={title}><CardState error={null} empty="Nog geen saldi bekend." /></ReportCard>;
  const last = pts[pts.length - 1].totalCents;
  const delta = last - pts[0].totalCents;
  const since = pts[0].date === props.period.startClose ? props.period.from : pts[0].date;
  return (
    <ReportCard href={props.href} title={title}>
      <div class="rp-nw-row">
        <div class="rp-nw-main">
          <div class="card-num amt">{formatCents(last)}</div>
          {pts.length > 1 && (
            <p class="rp-nw-delta">
              <span class={cx('rp-delta', delta > 0 && 'pos', delta < 0 && 'neg')}>
                <Icon name={delta >= 0 ? 'arrowUpRight' : 'arrowDownRight'} size={14} strokeWidth={2.2} />
                <span class="amt">{formatCents(delta, { sign: true })}</span>
              </span>{' '}<span class="rp-nw-since">sinds {fmtDateMedium(since)}</span>
            </p>
          )}
        </div>
        <Sparkline values={pts.map((p) => p.totalCents)} label={`Vermogen per ${nwInterval(props.period.months) === 'month' ? 'maandeinde' : 'week'}, ${fmtDateMedium(pts[0].date)} tot vandaag: van ${formatCents(pts[0].totalCents)} naar ${formatCents(last)}`} />
      </div>
    </ReportCard>
  );
}

/**
 * What a normal month brings in, from the last 12 months whatever the period chip says: the Vaste lasten card and
 * its detail page compare the costs with the same figure. Undefined while loading.
 */
function useTypicalIncome(): number | null | undefined {
  const r = useQuery<MonthlyReport>(apiPath('/api/reports/monthly', { months: 12 }));
  return r.data ? typicalMonthlyIncome(r.data.months, monthOf(today.value)) : undefined;
}

function RecurringCard(props: { href: string; data?: RecurringReport; error: string | null; meta: CategoryMeta }): JSX.Element {
  const title = 'Vaste lasten';
  const typical = useTypicalIncome();
  if (!props.data) return <ReportCard href={props.href} title={title}><CardState error={props.error} /></ReportCard>;
  const { expenses, expenseTotal, incomeTotal } = splitRecurring(props.data.items);
  if (expenses.length === 0) return <ReportCard href={props.href} title={title}><CardState error={null} empty="Nog geen vaste lasten herkend." /></ReportCard>;
  const top = expenses.slice(0, 3);
  const rest = expenses.slice(3);
  const restSum = rest.reduce((s, i) => s + Math.abs(i.monthlyEquivalentCents), 0);
  const verdict = <><b class="amt">{formatCents(expenseTotal)}</b> per maand{fixedCostClause(fixedCostShare(expenseTotal, incomeTotal, typical))}.</>;
  return (
    <ReportCard href={props.href} title={title} verdict={verdict}>
      <div class="rp-mini-list">
        {top.map((i) => (
          <div key={i.key} class="rp-ml-row">
            <NamedTile meta={props.meta} categoryName={i.categoryName} fallback={i.payee} size={28} />
            <span class="rp-ml-main">
              <span class="rp-ml-title one-line">{i.payee}</span>
              {/* Rows are per month (they add up to the verdict); a yearly or quarterly bill names its charge. */}
              <span class="rp-ml-meta">{cadencePhrase(i)}{i.cadence !== 'monthly' && <> · <span class="amt">{formatCents(Math.abs(i.currentCents))}</span> per keer</>}</span>
            </span>
            <span class="rp-ml-amt amt">{formatCents(Math.abs(i.monthlyEquivalentCents))}</span>
          </div>
        ))}
      </div>
      {rest.length > 0 && (
        <p class="rp-ml-foot">
          <span>En nog {rest.length}: {rest.slice(0, 3).map((i) => i.payee).join(', ')}{rest.length > 3 ? ' …' : ''}</span>
          <span class="amt">{formatCents(restSum)}</span>
        </p>
      )}
    </ReportCard>
  );
}

function splitRecurring(items: RecurringItem[]) {
  const expenses = items.filter((i) => i.averageCents < 0).sort((a, b) => a.monthlyEquivalentCents - b.monthlyEquivalentCents);
  const income = items.filter((i) => i.averageCents > 0).sort((a, b) => b.monthlyEquivalentCents - a.monthlyEquivalentCents);
  const expenseTotal = expenses.reduce((s, i) => s + Math.abs(i.monthlyEquivalentCents), 0);
  const incomeTotal = income.reduce((s, i) => s + Math.max(0, i.monthlyEquivalentCents), 0);
  return { expenses, income, expenseTotal, incomeTotal };
}

function payeeRows(d: PayeeReport) {
  return d.rows.filter((r) => r.cents > 0).sort((a, b) => b.cents - a.cents);
}

function PayeesCard(props: { href: string; data?: PayeeReport; error: string | null; meta: CategoryMeta }): JSX.Element {
  const title = 'Top ontvangers';
  if (!props.data) return <ReportCard href={props.href} title={title}><CardState error={props.error} /></ReportCard>;
  const rows = payeeRows(props.data);
  if (rows.length === 0) return <ReportCard href={props.href} title={title}><CardState error={null} empty="Geen uitgaven in deze periode." /></ReportCard>;
  const freq = [...rows].sort((a, b) => b.count - a.count)[0];
  const verdict = freq.count > 1
    ? <>{freq.payee}: {freq.count.toLocaleString('nl-NL')} keer, gemiddeld <b class="amt">{formatCents(Math.round(freq.cents / freq.count))}</b>.</>
    : <>{rows[0].payee} kreeg het meest: <b class="amt">{formatCents(rows[0].cents)}</b>.</>;
  return (
    <ReportCard href={props.href} title={title} verdict={verdict}>
      <div class="rp-mini-list">
        {rows.slice(0, 3).map((r) => (
          <div key={r.payee} class="rp-ml-row">
            <NamedTile meta={props.meta} categoryName={r.categoryName} fallback={r.payee} size={28} />
            <span class="rp-ml-main">
              <span class="rp-ml-title one-line">{r.payee}</span>
              <span class="rp-ml-meta">{r.categoryName ? `${categoryLabel(r.categoryName)} · ` : ''}{plural(r.count, 'betaling', 'betalingen')}</span>
            </span>
            <span class="rp-ml-amt amt">{formatCents(r.cents)}</span>
          </div>
        ))}
      </div>
    </ReportCard>
  );
}

// ---------- detail: uitgaven / inkomsten per categorie ----------

function CategoriesDetail(ctx: Ctx): JSX.Element {
  const { q, set, period } = ctx;
  const kind = q.kind === 'income' ? 'income' : 'expense';
  const noun = kind === 'income' ? 'Inkomsten' : 'Uitgaven';
  useReportHeader(ctx, {
    title: noun,
    sub: `Per categorie · ${rangeLabel(period.from, period.to)}`,
    detail: true,
    menu: [
      { label: 'Uitgaven per categorie', icon: kind === 'expense' ? 'check' : undefined, onSelect: () => set({ kind: undefined }) },
      { label: 'Inkomsten per categorie', icon: kind === 'income' ? 'check' : undefined, onSelect: () => set({ kind: 'income' }) },
    ],
  });
  const r = useQuery<CategoryReport>(apiPath('/api/reports/categories', { from: period.from, to: period.to, kind }));
  const meta = useCategoryMeta();
  const d = r.data;
  if (!d) return <Page class="rp rp-detail">{r.error ? <ErrorState message={r.error} onRetry={r.reload} /> : <DetailSkeleton />}</Page>;
  const rows = d.rows.filter((row) => row.cents > 0);
  if (rows.length === 0 || d.totalCents <= 0) {
    return (
      <Page class="rp rp-detail">
        <EmptyState icon="tag" title={kind === 'expense' ? 'Geen uitgaven in deze periode' : 'Geen inkomsten in deze periode'}>Kies een andere periode of importeer meer transacties.</EmptyState>
      </Page>
    );
  }
  const total = d.totalCents;
  const ranked = [...rows].filter((x) => x.categoryId !== null).sort((a, b) => b.cents - a.cents);
  const monthTotals = d.months.map((_, i) => rows.reduce((s, row) => s + (row.byMonth[i] ?? 0), 0));
  // "Per maand": over the time that has actually passed since the first month with data (the running month
  // counts for the part that is over), so 1 jan – 7 dec divides by 11,2 and not by 12.
  const spanMonths = elapsedMonths(d.months, monthTotals.map((v) => v > 0), period.to);
  const perMonth = Math.round(total / Math.max(1, spanMonths));
  const { groups, uncategorised } = groupRanked(rows, meta.groupOrder);
  const txHref = (categoryId: number | null, from: string, to: string) =>
    categoryId === null ? buildHash('/transactions', { uncategorized: true, from, to, kind }) : buildHash('/transactions', { categoryId, from, to });
  const first = ranked[0];
  const second = ranked[1];
  const words = first ? shareWords(first.cents / total) : null;
  // Money without a category leads the verdict when it outweighs the largest category (or is a fifth of
  // everything): "Hypotheek is de grootste post, met 8%" is not the answer while 59% has no category.
  const uncatLeads = !!uncategorised && uncategorisedLeads(uncategorised.cents, first?.cents ?? 0, total);
  const verdict = uncatLeads && uncategorised ? (
    <>
      <b>{sharePct(uncategorised.cents, total)}</b> van je {noun.toLowerCase()} heeft nog geen categorie.
      {first && <> Daarna volgt {categoryLabel(first.name)} met <b>{sharePct(first.cents, total)}</b>.</>}
    </>
  ) : first && (
    <>
      {words ? `${categoryLabel(first.name)} is ${words === 'vrijwel alles' ? 'vrijwel alles' : `${words} van alles`}.` : `${categoryLabel(first.name)} is de grootste post, met ${fmtPct(first.cents / total)}.`}
      {second && <> {categoryLabel(second.name)} volgt met <b>{sharePct(second.cents, total)}</b>.</>}
    </>
  );
  return (
    <Page wide class={cx('rp rp-detail rp-cat', r.loading && 'is-refreshing-soft')}>
      <div class="rp-cat-cols">
        <section class="card rp-dn-card" aria-label={`Verdeling van de ${noun.toLowerCase()}`}>
          <div class="rp-dn-top"><span class="rp-dn-label">{kind === 'income' ? 'Ontvangen' : 'Uitgegeven'}</span><span class="rp-dn-date">t/m {fmtDateMedium(period.to).replace(/ \d{4}$/, '')}</span></div>
          <div class="card-num amt">{formatCents(total)}</div>
          {verdict && <p class="rp-dn-verdict">{verdict}</p>}
          <DonutChart
            items={rows.map((row) => ({
              key: String(row.categoryId ?? 'none'), label: categoryLabel(row.name), value: row.cents,
              color: row.categoryId === null ? null : row.color, uncategorised: row.categoryId === null,
            }))}
            label={`${noun} per categorie, ${rangeLabel(period.from, period.to)}`}
            center={{ value: formatCents(perMonth), short: formatCents(perMonth, { compact: true }), sub: 'per maand' }}
          />
        </section>
        <div class="rp-cat-list">
          <div class="rp-caption"><span>Categorie</span><span>{kind === 'income' ? 'Ontvangen' : 'Uitgegeven'}</span></div>
          {groups.map((g) => (
            <section key={g.name} class="rp-group" aria-label={g.name}>
              <div class="rp-ghead">
                <span class="rp-gname">{g.name || 'Zonder groep'}</span>
                <span class="rp-gtotal"><span class="rp-gpct amt">{sharePct(g.cents, total)}</span><span class="amt">{formatCents(g.cents)}</span></span>
              </div>
              <div class="card">
                {g.rows.map((row) => (
                  <a key={row.categoryId} class="row rank-row has-chev" href={txHref(row.categoryId, d.from, d.to)} style={categoryVars(row.color)}>
                    <CategoryTile name={row.name} color={row.color} />
                    <span class="rank-name">{categoryLabel(row.name)}</span>
                    <span class="rank-amt amt">{formatCents(row.cents)}</span>
                    <span class="rank-meter" aria-hidden="true">
                      <span class="rank-bar"><i style={{ '--w': `${Math.max(0.5, (row.cents / total) * 100)}%` }} /></span>
                      <span class="rank-pct amt">{sharePct(row.cents, total)}</span>
                    </span>
                    <Chev />
                  </a>
                ))}
              </div>
            </section>
          ))}
          {uncategorised && (
            <section class="card rp-uncat">
              <a class="row" href={txHref(null, d.from, d.to)}>
                <CategoryTile uncategorised />
                <span class="row-main"><span class="row-title">{uncategorised.count.toLocaleString('nl-NL')} zonder categorie</span><span class="row-meta meta-pick">Kies categorie</span></span>
                <span class="row-trail"><span class="row-amt amt">{formatCents(uncategorised.cents)}</span><span class="row-note amt">{sharePct(uncategorised.cents, total)}</span></span>
                <Chev />
              </a>
            </section>
          )}
          <p class="list-foot rp-foot">
            Percentages zijn van alle {noun.toLowerCase()} in deze periode.
            {spanMonths >= 1 && <> Het bedrag per maand is het gemiddelde over {fmtNumber(spanMonths, 1)} {spanMonths === 1 ? 'maand' : 'maanden'}.</>}
            {' '}{TRANSFER_NOTE}
          </p>
        </div>
      </div>
      {d.months.length > 1 && <CategoryHeatmap report={d} rows={[...ranked, ...(uncategorised ? [uncategorised] : [])]} txHref={txHref} />}
    </Page>
  );
}

/**
 * Per month × category, at every width: on a phone the table scrolls sideways under a sticky name column (the
 * only place to see one category's months and to open a month's transactions for it).
 */
function CategoryHeatmap(props: {
  report: CategoryReport;
  rows: CategoryReport['rows'];
  txHref: (categoryId: number | null, from: string, to: string) => string;
}): JSX.Element {
  const { report: d, rows } = props;
  const maxCell = Math.max(1, ...rows.flatMap((row) => row.byMonth));
  // A tooltip is plain text that the privacy blur cannot reach: leave the amount out while amounts are hidden.
  const hidden = hideAmounts.value;
  return (
    <section class="rp-heat-wrap" aria-label="Per maand">
      <div class="section-head"><h2 class="section-title">Per maand</h2></div>
      <div class="card rp-table-card">
        <div class="rp-table-scroll">
          <table class="rp-table rp-heat">
            <thead>
              <tr>
                <th scope="col" class="rp-sticky">Categorie</th>
                {d.months.map((m) => <th key={m} scope="col" class="num">{fmtMonthShort(m, d.months.length > 12 || m.slice(5) === '01')}</th>)}
                <th scope="col" class="num">Gem.</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.categoryId ?? 'none'}>
                  <th scope="row" class="rp-sticky">
                    <a href={props.txHref(row.categoryId, d.from, d.to)} class="rp-heat-name">
                      {row.categoryId === null ? <CategoryTile uncategorised size={28} /> : <CategoryTile name={row.name} color={row.color} size={28} />}
                      <span>{row.categoryId === null ? UNCATEGORISED : categoryLabel(row.name)}</span>
                    </a>
                  </th>
                  {row.byMonth.map((v, i) => {
                    // Calm ramp: seqStep takes the square root, so 0.25 stops the largest cell at step 6 of 12.
                    const cell = seqCell((v / maxCell) * 0.25);
                    const m = d.months[i];
                    return (
                      <td key={m} class="num rp-heat-cell" style={cell ?? undefined}>
                        {v > 0 ? (
                          <a href={props.txHref(row.categoryId, firstDayOfMonth(m), lastDayOfMonth(m))} title={hidden ? `${categoryLabel(row.name)}, ${fmtMonth(m)}` : `${categoryLabel(row.name)}, ${fmtMonth(m)}: ${formatCents(v)}`}>
                            <span class="amt">{formatCents(v, { compact: true })}</span>
                          </a>
                        ) : <span class="ink-3">–</span>}
                      </td>
                    );
                  })}
                  <td class="num"><span class="amt">{formatCents(row.averageCents, { compact: true })}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

function DetailSkeleton(): JSX.Element {
  return (
    <>
      <section class="card rp-dn-card" aria-busy="true"><Skeleton h="1em" w="30%" /><Skeleton h="34px" w="60%" class="mt-2" /><Skeleton h="180px" class="mt-2" radius="14px" /></section>
      <div class="card rp-skel-list"><SkeletonRows rows={5} /></div>
    </>
  );
}

// ---------- detail: inkomsten en uitgaven per maand ----------

function MonthlyDetail(ctx: Ctx): JSX.Element {
  const { period } = ctx;
  // Short large title (like "Uitgaven"), so the period chip fits next to it on a phone.
  useReportHeader(ctx, { title: 'In en uit', sub: `Per maand · ${rangeLabel(period.from, period.to)}`, detail: true });
  const r = useQuery<MonthlyReport>(apiPath('/api/reports/monthly', { months: period.months }));
  const d = r.data;
  if (!d) return <Page class="rp rp-detail">{r.error ? <ErrorState message={r.error} onRetry={r.reload} /> : <DetailSkeleton />}</Page>;
  const months = trimMonths(d.months);
  if (months.length === 0) return <Page class="rp rp-detail"><NoData /></Page>;
  const verdict = monthsVerdict(months, period.currentMonth);
  const partial = months[months.length - 1].month === period.currentMonth;
  const monthHref = (m: string) => buildHash('/transactions', { from: firstDayOfMonth(m), to: lastDayOfMonth(m) });
  const rows = [...months].reverse();
  const avgNet = d.averageIncomeCents - d.averageExpenseCents;
  const hasAvg = months.some((m) => m.month < period.currentMonth);
  return (
    <Page wide class={cx('rp rp-detail rp-monthly', r.loading && 'is-refreshing-soft')}>
      <SummaryCard report={d} period={period} title="Totaal in deze periode" />
      <section class="card rp-chart-card" aria-label="Per maand">
        {verdict && <p class="rp-chart-verdict">{verdict}</p>}
        <BarChart
          months={months.map((m) => m.month)}
          series={[
            { key: 'income', label: 'In', values: months.map((m) => m.incomeCents) },
            { key: 'expense', label: 'Uit', values: months.map((m) => m.expenseCents) },
          ]}
          line={{ label: 'Netto', values: months.map((m) => m.netCents) }}
          label="Inkomsten, uitgaven en netto per maand"
          height={240}
          highlightLast={partial}
          onSelect={(m) => navigate(monthHref(m))}
        />
      </section>
      {hasAvg && (
        <section class="card rp-avg" aria-label="Gemiddeld per volledige maand">
          <div class="rp-avg-row"><span>Gemiddeld in</span><span class="amt pos">{formatCents(d.averageIncomeCents, { sign: true })}</span></div>
          <div class="rp-avg-row"><span>Gemiddeld uit</span><span class="amt">{formatCents(d.averageExpenseCents)}</span></div>
          <div class="rp-avg-row strong"><span>Gemiddeld over</span><Signed cents={avgNet} /></div>
          <p class="rp-avg-note">Per volledige maand; {partial ? `${fmtMonth(period.currentMonth).split(' ')[0]} loopt nog en telt niet mee.` : 'alle maanden in de periode.'}</p>
        </section>
      )}
      <div class="section-head"><h2 class="section-title">Per maand</h2></div>
      {/* phone: a list; desktop: a table (max ~900px) */}
      <section class="card rp-month-list phone-only">
        {rows.map((m) => {
          // The running month is not a result yet: its net so far stays neutral ink, "loopt nog" under it.
          const open = partial && m.month === period.currentMonth;
          return (
            <a key={m.month} class="row no-tile rp-month-row" href={monthHref(m.month)}>
              <span class="row-main">
                <span class="row-title">{cap(fmtMonth(m.month))}</span>
                {/* each label stays with its amount when the line breaks */}
                <span class="row-meta">
                  <span class="rp-pair">In <span class="amt">{formatCents(m.incomeCents, { sign: m.incomeCents > 0 })}</span></span>
                  {' · '}
                  <span class="rp-pair">Uit <span class="amt">{formatCents(m.expenseCents)}</span></span>
                </span>
              </span>
              <span class="row-trail">
                {open ? <span class="row-amt amt">{formatCents(m.netCents, { sign: true })}</span> : <Signed cents={m.netCents} class="row-amt" />}
                {open ? <span class="row-note">loopt nog</span> : m.incomeCents > 0 && <span class="row-note">{monthResultNote(m.netCents, m.incomeCents)}</span>}
              </span>
              <Chev />
            </a>
          );
        })}
      </section>
      <section class="card rp-table-card desk-only">
        <div class="rp-table-scroll">
          <table class="rp-table">
            <thead><tr><th scope="col">Maand</th><th scope="col" class="num">Inkomsten</th><th scope="col" class="num">Uitgaven</th><th scope="col" class="num">Netto</th><th scope="col" class="num">Spaarquote</th></tr></thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.month} class="is-link" onClick={() => navigate(monthHref(m.month))}>
                  <th scope="row"><a href={monthHref(m.month)}>{cap(fmtMonth(m.month))}</a>{m.month === period.currentMonth && partial && <span class="rp-tag">loopt nog</span>}</th>
                  <td class="num"><span class="amt">{formatCents(m.incomeCents, { sign: m.incomeCents > 0 })}</span></td>
                  <td class="num"><span class="amt">{formatCents(m.expenseCents)}</span></td>
                  <td class="num">{m.month === period.currentMonth && partial ? <span class="amt">{formatCents(m.netCents, { sign: true })}</span> : <Signed cents={m.netCents} />}</td>
                  <td class="num">{m.incomeCents > 0 ? fmtPct(m.netCents / m.incomeCents) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <p class="list-foot rp-foot">{TRANSFER_NOTE}</p>
    </Page>
  );
}

const cap = (s: string) => s.charAt(0).toLocaleUpperCase('nl-NL') + s.slice(1);

// ---------- detail: vermogen ----------

const TYPE_ICON: Record<AccountType, IconName> = {
  checking: 'wallet', savings: 'piggyBank', credit_card: 'card', investment: 'trend', cash: 'coins', loan: 'landmark', other: 'landmark',
};

function NetWorthDetail(ctx: Ctx): JSX.Element {
  const { q, set, period } = ctx;
  const by = q.by === 'account' ? 'account' : 'type';
  const interval = nwInterval(period.months);
  useReportHeader(ctx, {
    title: 'Vermogen',
    sub: `${interval === 'month' ? 'Per maandeinde' : 'Per week'} · ${rangeLabel(period.from, period.to)}`,
    detail: true,
    menu: [
      { label: 'Per soort rekening', icon: by === 'type' ? 'check' : undefined, onSelect: () => set({ by: undefined }) },
      { label: 'Per rekening', icon: by === 'account' ? 'check' : undefined, onSelect: () => set({ by: 'account' }) },
    ],
  });
  const r = useQuery<NetWorthReport>(apiPath('/api/reports/networth', { from: period.startClose, to: period.to, interval }));
  const [scrub, setScrub] = useState<number | null>(null);
  const d = r.data;
  const pts = trimNetWorth(d);
  if (!d) return <Page class="rp rp-detail">{r.error ? <ErrorState message={r.error} onRetry={r.reload} /> : <DetailSkeleton />}</Page>;
  if (pts.length === 0) return <Page class="rp rp-detail"><NoData /></Page>;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const shown = scrub !== null && scrub < pts.length ? pts[scrub] : last;
  const delta = shown.totalCents - first.totalCents;
  const since = first.date === period.startClose ? period.from : first.date;
  type Line = { key: string; label: string; meta: string; icon: IconName; now: number; start: number };
  let lines: Line[];
  if (by === 'type') {
    lines = ACCOUNT_TYPE_ORDER
      .filter((ty) => pts.some((p) => (p.byType[ty] ?? 0) !== 0))
      .map((ty) => {
        const n = d.accounts.filter((a) => a.type === ty).length;
        return { key: ty, label: ACCOUNT_TYPE_LABELS[ty], meta: plural(n, 'rekening', 'rekeningen'), icon: TYPE_ICON[ty], now: last.byType[ty] ?? 0, start: first.byType[ty] ?? 0 };
      });
  } else {
    lines = d.accounts.map((a) => ({
      key: String(a.id), label: a.name, meta: ACCOUNT_TYPE_LABELS[a.type], icon: TYPE_ICON[a.type],
      now: last.byAccount[String(a.id)] ?? 0, start: first.byAccount[String(a.id)] ?? 0,
    })).filter((x) => x.now !== 0 || x.start !== 0).sort((a, b) => b.now - a.now);
  }
  return (
    <Page wide class={cx('rp rp-detail rp-nw', r.loading && 'is-refreshing-soft')}>
      <section class="card rp-nw-card" aria-label="Vermogen in de tijd">
        <div class="rp-dn-top"><span class="rp-dn-label">Vermogen</span><span class="rp-dn-date">{scrub !== null ? fmtDateMedium(shown.date) : 'vandaag'}</span></div>
        <div class="card-num amt" aria-live="polite">{formatCents(shown.totalCents)}</div>
        <p class="rp-nw-delta">
          <span class={cx('rp-delta', delta > 0 && 'pos', delta < 0 && 'neg')}>
            <Icon name={delta >= 0 ? 'arrowUpRight' : 'arrowDownRight'} size={14} strokeWidth={2.2} />
            <span class="amt">{formatCents(delta, { sign: true })}</span>
          </span>{' '}sinds {fmtDateMedium(since)}
        </p>
        <div class="rp-nw-chart">
          <LineChart dates={pts.map((p) => p.date)} values={pts.map((p) => p.totalCents)} label={`Vermogen ${interval === 'month' ? 'per maandeinde' : 'per week'}`} height={210} onScrub={setScrub} />
        </div>
      </section>
      <div class="section-head"><h2 class="section-title">{by === 'type' ? 'Per soort rekening' : 'Per rekening'}</h2></div>
      <section class="card">
        {lines.map((x) => (
          <div key={x.key} class="row">
            <span class="tile tile-neutral" aria-hidden="true"><Icon name={x.icon} size={20} /></span>
            <span class="row-main"><span class="row-title">{x.label}</span><span class="row-meta">{x.meta}</span></span>
            <span class="row-trail">
              <span class={cx('row-amt amt', x.now < 0 && 'neg')}>{formatCents(x.now)}</span>
              <span class="row-note"><Signed cents={x.now - x.start} /></span>
            </span>
          </div>
        ))}
      </section>
      <p class="list-foot rp-foot">Verschil sinds {fmtDateMedium(since)}. Schulden (zoals een creditcard) tellen negatief mee.</p>
    </Page>
  );
}

// ---------- detail: vaste lasten ----------

function RecurringDetail(ctx: Ctx): JSX.Element {
  useReportHeader(ctx, { title: 'Vaste lasten', sub: 'Herkend uit terugkerende betalingen', detail: true, chip: false });
  const r = useQuery<RecurringReport>('/api/reports/recurring');
  const meta = useCategoryMeta();
  const typical = useTypicalIncome();
  const d = r.data;
  if (!d) return <Page class="rp rp-detail">{r.error ? <ErrorState message={r.error} onRetry={r.reload} /> : <DetailSkeleton />}</Page>;
  if (d.items.length === 0) {
    return (
      <Page class="rp rp-detail">
        <EmptyState icon="repeat" title="Nog geen vaste lasten gevonden">
          Vaste lasten en abonnementen worden herkend zodra dezelfde betaling een paar keer is voorgekomen. Met een paar maanden aan transacties verschijnen ze hier vanzelf.
        </EmptyState>
      </Page>
    );
  }
  const { expenses, income, expenseTotal, incomeTotal } = splitRecurring(d.items);
  const t = today.value;
  const cells = [
    { label: 'Per maand', text: formatCents(expenseTotal), cls: '' },
    { label: 'Per jaar', text: formatCents(expenseTotal * 12), cls: '' },
    { label: 'Vaste inkomsten', text: formatCents(incomeTotal, { sign: true }), cls: incomeTotal > 0 ? 'pos' : '' },
  ];
  const list = (items: RecurringItem[]) => items.map((i) => {
    const due = expectedPhrase(i, t);
    const soon = due.state === 'upcoming' && i.nextExpectedDate <= addDays(t, 7);
    const change = i.priceChangePct !== null && Math.abs(i.priceChangePct) >= 1 ? i.priceChangePct : null;
    const worse = change !== null && (change > 0) === (i.averageCents < 0);
    return (
      <a key={i.key} class="row" href={buildHash('/transactions', { q: i.payee })}>
        <NamedTile meta={meta} categoryName={i.categoryName} fallback={i.payee} />
        <span class="row-main">
          <span class="row-title one-line">{i.payee}</span>
          <span class="row-meta">{cadencePhrase(i)} · {soon ? <b>{due.text}</b> : due.text}</span>
        </span>
        <span class="row-trail">
          {/* One charge at the current price (the same figure as Binnenkort; for a monthly bill also the figure on
              the Rapporten card). Costs as magnitudes like every other report, income green with "+". */}
          <span class={cx('row-amt amt', i.averageCents > 0 && 'amt-pos')}>{formatCents(Math.abs(i.currentCents), { sign: i.averageCents > 0 })}</span>
          {i.cadence !== 'monthly' && (
            <span class="row-note"><span class="amt">{formatCents(Math.abs(i.monthlyEquivalentCents))}</span>&nbsp;p/m</span>
          )}
          {change !== null && (
            <span class={cx('row-note', worse ? 'meta-warn' : 'pos')}>
              <Icon name={change > 0 ? 'arrowUpRight' : 'arrowDownRight'} size={13} strokeWidth={2.4} />{fmtPctValue(Math.abs(change), 0)} {change > 0 ? 'hoger' : 'lager'}
            </span>
          )}
        </span>
        <Chev />
      </a>
    );
  });
  return (
    <Page wide class={cx('rp rp-detail rp-rec', r.loading && 'is-refreshing-soft')}>
      <section class="card rp-sum" aria-label="Vaste lasten samengevat">
        <div class="rp-sum-cols">
          {cells.map((c, i) => (
            <Fragment key={c.label}>
              {i > 0 && <i class="rp-sum-sep" aria-hidden="true" />}
              <div><span class="rp-sum-label">{c.label}</span><span class={cx('rp-sum-num amt', c.cls)}>{c.text}</span></div>
            </Fragment>
          ))}
        </div>
        <p class="rp-sum-verdict">
          <b class="amt">{formatCents(expenseTotal)}</b> per maand aan {plural(expenses.length, 'vaste last', 'vaste lasten')}
          {fixedCostClause(fixedCostShare(expenseTotal, incomeTotal, typical))}.
        </p>
      </section>
      {expenses.length > 0 && (
        <>
          <div class="section-head"><h2 class="section-title">Lasten en abonnementen</h2></div>
          <section class="card">{list(expenses)}</section>
        </>
      )}
      {income.length > 0 && (
        <>
          <div class="section-head"><h2 class="section-title">Vaste inkomsten</h2></div>
          <section class="card">{list(income)}</section>
        </>
      )}
      <p class="list-foot rp-foot">Bedragen zijn per betaling, tegen de huidige prijs. "p/m" rekent een betaling per week, kwartaal of jaar om naar een maand; die bedragen tellen mee in het totaal per maand.</p>
    </Page>
  );
}

// ---------- detail: top ontvangers ----------

function PayeesDetail(ctx: Ctx): JSX.Element {
  const { period } = ctx;
  useReportHeader(ctx, { title: 'Top ontvangers', sub: `Uitgaven per ontvanger · ${rangeLabel(period.from, period.to)}`, detail: true });
  const r = useQuery<PayeeReport>(apiPath('/api/reports/payees', { from: period.from, to: period.to, limit: 30 }));
  const meta = useCategoryMeta();
  const d = r.data;
  if (!d) return <Page class="rp rp-detail">{r.error ? <ErrorState message={r.error} onRetry={r.reload} /> : <DetailSkeleton />}</Page>;
  const rows = payeeRows(d);
  if (rows.length === 0) return <Page class="rp rp-detail"><EmptyState icon="user" title="Geen uitgaven in deze periode">Kies een andere periode.</EmptyState></Page>;
  const top = rows[0];
  const freq = [...rows].sort((a, b) => b.count - a.count)[0];
  return (
    <Page wide class={cx('rp rp-detail rp-payees', r.loading && 'is-refreshing-soft')}>
      <section class="card rp-sum rp-payee-sum">
        <p class="rp-sum-verdict is-first">
          {top.payee} kreeg het meest: <b class="amt">{formatCents(top.cents)}</b> in {plural(top.count, 'betaling', 'betalingen')}.
          {freq.payee !== top.payee && freq.count > 1 && <> Het vaakst betaalde je {freq.payee}: {freq.count.toLocaleString('nl-NL')} keer, gemiddeld <b class="amt">{formatCents(Math.round(freq.cents / freq.count))}</b>.</>}
        </p>
      </section>
      <div class="rp-caption"><span>Ontvanger</span><span>Uitgegeven</span></div>
      <section class="card">
        {rows.map((row) => (
          <a key={row.payee} class="row rp-payee" href={buildHash('/transactions', { q: row.payee, from: period.from, to: period.to })}>
            <NamedTile meta={meta} categoryName={row.categoryName} fallback={row.payee} />
            {/* payee titles are the one place that may ellipsise; category names in the meta wrap */}
            <span class="row-main">
              <span class="row-title one-line">{row.payee}</span>
              <span class="row-meta">{row.categoryName ? `${categoryLabel(row.categoryName)} · ` : ''}<span class="rp-pair">{row.count.toLocaleString('nl-NL')} keer</span></span>
            </span>
            <span class="row-trail">
              <span class="row-amt amt">{formatCents(row.cents)}</span>
              {row.count > 1 && <span class="row-note">gem. <span class="amt">{formatCents(Math.round(row.cents / row.count))}</span></span>}
            </span>
            <Chev />
          </a>
        ))}
      </section>
      <p class="list-foot rp-foot">De {rows.length} grootste ontvangers van uitgaven in deze periode. {TRANSFER_NOTE}</p>
    </Page>
  );
}
