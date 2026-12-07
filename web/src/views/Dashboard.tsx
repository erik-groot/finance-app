// Overzicht (DESIGN.md §8, mockups overzicht.html + desktop-overzicht.html): large title with the date; the
// Vermogen graphite slab (hero number, verdict, month-end line, range chip/menu, Bezittingen · Schulden); one
// attention row (opens a sheet with the alerts); the budget row; the month card (Uitgegeven, same-day comparison,
// pace chart, Inkomsten / Over deze maand); Grootste uitgaven; Binnenkort; Rekeningen; Recent.
// Phone: one column. Desktop (≥ 900px): two columns with align-items: start, the slab tops the left column.
import { createPortal, type JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  AccountSummary, AccountType, Alert, CategoriesResponse, DashboardResponse, NetWorthReport, RecurringReport, Transaction,
} from '../../../shared/types.ts';
import { addDays, firstDayOfMonth, lastDayOfMonth } from '../../../shared/dates.ts';
import { formatCents } from '../../../shared/money.ts';
import { apiPath, invalidate, useQuery } from '../api.ts';
import { AreaChart } from '../components/charts/AreaChart.tsx';
import { PaceChart } from '../components/charts/PaceChart.tsx';
import { BudgetRow } from '../components/budget/DashboardCard.tsx';
import { budgetHash } from '../components/budget/logic.ts';
import { useBudgetMonth, useBudgetSummary, useMediaQuery } from '../components/budget/useBudget.ts';
import { CategoryTile, categoryLabel } from '../components/CategoryTile.tsx';
import { Icon, type IconName } from '../components/icons.tsx';
import { TxSheet } from '../components/tx.tsx';
import { Amount, cx, EmptyState, ErrorState, LinkButton, Pill, radioGroupKeys, radioTabIndex, SectionHead, Sheet, Skeleton } from '../components/ui.tsx';
import { useStoredState } from '../hooks.ts';
import { categoryVars } from '../lib/colors.ts';
import { MONTHS_LONG, staleLabel } from '../lib/format.ts';
import {
  accountParts, attentionReason, attentionTitle, dayHeading, heroParts, longDate, netWorthVerdict, NW_RANGE_LABELS, NW_RANGES,
  paceCompare, parseRange, rangeSeries, recentDays, shareLabel, shortDate, soonRows, trimLeadingZeros,
  type NwRange, type SoonNeed, type VerdictPart,
} from '../lib/overview.ts';
import { buildHash } from '../lib/route.ts';
import { Page, ToolbarMenu, usePageHeader } from '../page.tsx';
import { lsGetJson, lsSet, today } from '../state.ts';

const DISMISSED_KEY = 'fin.dismissedAlerts';
const DESK_QUERY = '(min-width: 900px)';
/** Two columns from here (DESIGN §8 desktop); between 900 and 1100px the desktop shell keeps one column. */
const COLS_QUERY = '(min-width: 1100px)';

const monthName = (month: string) => {
  const s = MONTHS_LONG[Number(month.slice(5, 7)) - 1] ?? '';
  return s.charAt(0).toUpperCase() + s.slice(1);
};

export function Dashboard(): JSX.Element {
  const q = useQuery<DashboardResponse>('/api/dashboard');
  const [openTx, setOpenTx] = useState<Transaction | null>(null);
  const desk = useMediaQuery(DESK_QUERY);
  const cols = useMediaQuery(COLS_QUERY);
  const t = today.value;
  const d = q.data;

  usePageHeader({
    title: 'Overzicht',
    subtitle: longDate(d?.asOf ?? t, t),
    actions: (
      <ToolbarMenu
        items={[
          { label: 'Vernieuwen', icon: 'refresh', onSelect: () => invalidate() },
          { label: 'Rekeningen', icon: 'landmark', onSelect: () => { location.hash = '#/accounts'; } },
          { label: 'Importeren', icon: 'trayIn', onSelect: () => { location.hash = '#/import'; } },
        ]}
      />
    ),
  });

  if (!d) {
    return (
      <Page wide>
        {q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <DashboardSkeleton desk={desk} cols={cols} />}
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

  const slab = <NetWorthSlab d={d} desk={desk} />;
  const status = (
    <div class="stack-12 dash-status">
      <AttentionRow alerts={d.alerts} />
      <BudgetRow />
    </div>
  );
  // `pace` is missing in a response from before the redesign. The service worker can still serve such a copy
  // from its offline cache right after an update (API cache entries outlive the app shell), so the month card is
  // left out instead of crashing the whole view; it returns with the first fresh response.
  const month = d.pace ? <MonthCard d={d} desk={desk} /> : null;
  const top = <TopSpending d={d} />;
  const soon = <SoonCard />;
  const accounts = <AccountsCard accounts={d.accounts} />;
  const recent = <RecentCard d={d} desk={cols} onOpen={setOpenTx} />;

  return (
    <Page wide class={cx('dash', cols && 'dash-wide', q.loading && 'is-refreshing-soft')}>
      {cols ? (
        <div class="dash-cols">
          <div class="dash-col">{slab}{accounts}{recent}</div>
          <div class="dash-col">{status}{month}{top}{soon}</div>
        </div>
      ) : (
        <>{slab}{status}{month}{top}{soon}{accounts}{recent}</>
      )}
      <TxSheet tx={openTx} onClose={() => setOpenTx(null)} onUpdated={() => invalidate()} />
    </Page>
  );
}

// ---------- verdict text ----------

function Verdict(props: { parts: VerdictPart[] }): JSX.Element {
  return (
    <>
      {props.parts.map((p, i) => (typeof p === 'string' ? p : <b key={i} class="amt">{formatCents(p.cents, { sign: p.sign })}</b>))}
    </>
  );
}

/** The amount is read from a visually hidden copy: an aria-label on a plain <div> is ignored by screen readers. */
function HeroNumber(props: { cents: number }): JSX.Element {
  const p = heroParts(props.cents);
  return (
    <div class="hero-num amt">
      <span class="sr-only">{formatCents(props.cents)}</span>
      {p.cur && <span class="cur" aria-hidden="true">{p.cur}</span>}
      <span aria-hidden="true">{p.main}</span>
      {p.cents && <span class="cents" aria-hidden="true">{p.cents}</span>}
    </div>
  );
}

// ---------- Vermogen slab ----------

function NetWorthSlab(props: { d: DashboardResponse; desk: boolean }): JSX.Element {
  const { d, desk } = props;
  const [stored, setRange] = useStoredState<string>('fin.dashRange', '1J');
  const range = parseRange(stored);
  const [scrub, setScrub] = useState<number | null>(null);
  const t = d.asOf;
  const first = d.netWorth.firstDataDate;
  const allFrom = first && first > addDays(t, -10_900) ? first : addDays(t, -10_900);
  const all = useQuery<NetWorthReport>(range === 'Alles' ? apiPath('/api/reports/networth', { from: allFrom, to: t, interval: 'month' }) : null);

  const series = useMemo(() => {
    if (range === 'Alles' && all.data) {
      const pts = trimLeadingZeros(all.data.points);
      if (pts.length >= 4) return { dates: pts.map((p) => p.date), values: pts.map((p) => p.totalCents) };
    }
    // 'Alles' while loading or with a short history: the closes of the daily year.
    return rangeSeries(d.netWorthSeries, range);
  }, [range, d.netWorthSeries, all.data]);

  const n = series.values.length;
  const scrubbing = scrub !== null && scrub < n;
  const shown = scrubbing ? series.values[scrub] : d.netWorth.totalCents;
  const verdict: VerdictPart[] = scrubbing ? sinceVerdict(series.values[scrub] - series.values[0], series.dates[0], t) : netWorthVerdict(d.netWorth, t);
  const liabilities = Math.abs(Math.min(0, d.netWorth.liabilitiesCents));
  const change = (v: NwRange) => { setRange(v); setScrub(null); };

  return (
    <section class="slab dash-nw" aria-label="Vermogen">
      <div class="slab-head">
        <span class="slab-label">{scrubbing ? `Vermogen op ${shortDate(series.dates[scrub], t)}` : 'Vermogen'}</span>
        {desk ? <RangeSegments value={range} onChange={change} /> : <RangeChip value={range} onChange={change} />}
      </div>
      <HeroNumber cents={shown} />
      <p class="slab-verdict" aria-live={scrubbing ? 'polite' : undefined}><Verdict parts={verdict} /></p>
      <div class={cx('dash-nw-chart', range === 'Alles' && all.loading && 'is-refreshing')}>
        <AreaChart
          dates={series.dates}
          values={series.values}
          label={`Vermogen, ${NW_RANGE_LABELS[range].toLowerCase()}${range === '1J' || range === 'Alles' ? ' (maandeinde)' : range === '6M' ? ' (weekeinde)' : ''}`}
          height={desk ? 176 : 104}
          maxYTicks={desk ? 3 : 2}
          tooltip={false}
          onScrub={setScrub}
        />
      </div>
      <p class="slab-foot">
        Bezittingen <b class="amt">{formatCents(Math.max(0, d.netWorth.assetsCents))}</b>
        {' · '}Schulden <b class="amt">{formatCents(liabilities)}</b>
      </p>
    </section>
  );
}

function sinceVerdict(change: number, from: string, t: string): VerdictPart[] {
  const since = ` sinds ${shortDate(from, t)}.`;
  if (change > 0) return ['Gegroeid met ', { cents: change, sign: true }, since];
  if (change < 0) return ['Gedaald met ', { cents: -change }, since];
  return [`Gelijk gebleven${since}`];
}

/** Desktop: the slab's range control (paper-free, on graphite). */
function RangeSegments(props: { value: NwRange; onChange: (v: NwRange) => void }): JSX.Element {
  return (
    <div class="range" role="radiogroup" aria-label="Periode" onKeyDown={radioGroupKeys}>
      {NW_RANGES.map((r, i) => (
        <button key={r} type="button" role="radio" aria-checked={props.value === r ? 'true' : 'false'} tabIndex={radioTabIndex(props.value === r, i, NW_RANGES.includes(props.value))} aria-label={NW_RANGE_LABELS[r]} onClick={() => props.onChange(r)}>
          {r}
        </button>
      ))}
    </div>
  );
}

/** Phone: a compact chip ("1 jaar ⌄") that opens the one temporary glass menu. */
function RangeChip(props: { value: NwRange; onChange: (v: NwRange) => void }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  const toggle = () => {
    if (!open) {
      const r = btn.current?.getBoundingClientRect();
      if (r) setPos({ top: Math.round(r.bottom + 8), right: Math.max(8, Math.round(window.innerWidth - r.right)) });
    }
    setOpen((o) => !o);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const el = e.target as Node;
      if (!menu.current?.contains(el) && !btn.current?.contains(el)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); btn.current?.focus(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>('.menu-item-g') ?? [])];
        if (items.length === 0) return;
        e.preventDefault();
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        items[e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length].focus();
      }
    };
    const onScroll = () => setOpen(false);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, { passive: true });
    requestAnimationFrame(() => menu.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus());
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll);
    };
  }, [open]);

  return (
    <>
      <button
        ref={btn}
        type="button"
        class="slab-chip hit"
        aria-haspopup="menu"
        aria-expanded={open ? 'true' : 'false'}
        aria-label={`Periode: ${NW_RANGE_LABELS[props.value]}`}
        onClick={toggle}
      >
        {NW_RANGE_LABELS[props.value]}<Icon name="chevronDown" />
      </button>
      {open && createPortal(
        <div ref={menu} class="glass glass-menu range-menu" role="menu" aria-label="Periode" style={pos ? { '--menu-top': `${pos.top}px`, right: `${pos.right}px` } : undefined}>
          {/* the items scroll inside, so the specular ring stays put (components.css .menu-scroll) */}
          <div class="menu-scroll" role="presentation">
            {NW_RANGES.map((r) => (
              <button
                key={r}
                type="button"
                role="menuitemradio"
                aria-checked={props.value === r ? 'true' : 'false'}
                class="menu-item-g"
                onClick={() => { setOpen(false); btn.current?.focus(); props.onChange(r); }}
              >
                <span>{NW_RANGE_LABELS[r]}</span>
                {props.value === r && <Icon name="check" />}
              </button>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

// ---------- attention row + sheet ----------

function AttentionRow(props: { alerts: Alert[] }): JSX.Element | null {
  const [dismissed, setDismissed] = useState<string[]>(() => lsGetJson<string[]>(DISMISSED_KEY, []));
  const [open, setOpen] = useState(false);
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
  useEffect(() => { if (visible.length === 0) setOpen(false); }, [visible.length]);

  const dismiss = (id: string) => {
    const next = [...dismissed, id];
    setDismissed(next);
    lsSet(DISMISSED_KEY, JSON.stringify(next));
  };
  const go = (href: string) => {
    setOpen(false);
    setTimeout(() => { location.hash = href; }, 260); // after the sheet's exit
  };

  const reasons = [...new Set(visible.map(attentionReason))];
  const severe = visible.some((a) => a.level === 'error');
  return (
    <>
      {visible.length > 0 && (
        <div class="card card-1">
          <button type="button" class="row attn" aria-haspopup="dialog" onClick={() => setOpen(true)}>
            <span class={cx('tile', severe ? 'tile-neg' : 'tile-warn')} aria-hidden="true"><Icon name="alert" /></span>
            <span class="row-main">
              <span class="row-title strong">{attentionTitle(visible.length)}</span>
              <span class="row-meta">{reasons.join(' · ')}</span>
            </span>
            <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" /></span>
          </button>
        </div>
      )}
      <Sheet open={open} onClose={() => setOpen(false)} title="Aandacht" subtitle={attentionTitle(visible.length)}>
        <div class="attn-list">
          {visible.map((a) => (
            <section class="card attn-item" key={a.id}>
              <div class="attn-item-head">
                <span class={cx('tile', a.level === 'error' ? 'tile-neg' : a.level === 'warning' ? 'tile-warn' : 'tile-accent')} aria-hidden="true">
                  <Icon name={a.level === 'info' ? 'info' : a.level === 'error' ? 'minusCircle' : 'alert'} />
                </span>
                <div class="attn-item-text">
                  <h3 class="attn-item-title">{a.title}</h3>
                  <p class="attn-item-msg">{a.message}</p>
                </div>
              </div>
              <div class="attn-item-actions">
                {a.action && (
                  <a class="btn btn-sm btn-ink hit" href={a.action.href} onClick={(e) => { e.preventDefault(); go(a.action!.href); }}>
                    {a.action.label}
                  </a>
                )}
                <button type="button" class="btn btn-sm btn-secondary hit" onClick={() => dismiss(a.id)}>Verbergen</button>
              </div>
            </section>
          ))}
        </div>
        <p class="sh-caption attn-caption">Een verborgen melding komt terug zodra de situatie opnieuw ontstaat.</p>
      </Sheet>
    </>
  );
}

// ---------- the month: Uitgegeven + pace ----------

function MonthCard(props: { d: DashboardResponse; desk: boolean }): JSX.Element {
  const { d, desk } = props;
  const p = d.pace;
  const t = d.asOf;
  const [day, setDay] = useState<number | null>(null);
  const today = p.current.length;
  const shownDay = day ?? today;
  const scrubbing = day !== null;
  // Always the pace value of the shown day: the headline says "t/m <day>", and the verdict and the chart compare
  // that same figure. (The month totals also count a booked row dated after today; the pace stops at today.)
  const spent = p.current[shownDay - 1] ?? d.currentMonth.expenseCents;
  const cmp = paceCompare(p.current, p.previous, shownDay, p.daysInMonth);
  const prevName = monthName(p.previousMonth);
  const curName = monthName(p.month);
  const income = d.currentMonth.incomeCents;
  const net = income - d.currentMonth.expenseCents;
  const range = { from: firstDayOfMonth(p.month), to: lastDayOfMonth(p.month) };
  const top = p.topIncome;

  let verdict: JSX.Element | string;
  if (!cmp) {
    verdict = p.previous === null ? `Nog geen gegevens van ${prevName.toLowerCase()} om mee te vergelijken.` : 'Nog niets uitgegeven deze maand.';
  } else {
    const on = `op ${cmp.prevDay} ${prevName.toLowerCase()}`;
    verdict = cmp.diff < 0
      ? <><span class="delta pos"><Icon name="arrowDownRight" /><span class="amt">{formatCents(-cmp.diff)}</span></span> minder dan {on}</>
      : cmp.diff > 0
        ? <><span class="delta"><Icon name="arrowUpRight" /><span class="amt">{formatCents(cmp.diff)}</span></span> meer dan {on}</>
        : <>Evenveel als {on}</>;
  }

  return (
    <>
      <SectionHead title={curName} />
      <section class="card month" aria-label={`${curName}: uitgaven en inkomsten`}>
        <a class="month-top" href={buildHash('/transactions', { kind: 'expense', ...range })}>
          <span class="month-label">Uitgegeven</span>
          <span class="month-date">t/m {shortDate(`${p.month}-${String(shownDay).padStart(2, '0')}`, t)}</span>
        </a>
        <div class="card-num amt">{formatCents(spent)}</div>
        <p class="month-verdict" aria-live={scrubbing ? 'polite' : undefined}>{verdict}</p>
        {today > 0 && (
          <div class="pace">
            <PaceChart
              current={p.current}
              previous={p.previous}
              daysInMonth={p.daysInMonth}
              month={p.month}
              previousMonth={p.previousMonth}
              height={desk ? 142 : 124}
              maxYTicks={desk ? 3 : 2}
              label={`Cumulatieve uitgaven ${curName.toLowerCase()}${p.previous ? ` tegenover ${prevName.toLowerCase()}` : ''}`}
              onScrub={setDay}
            />
          </div>
        )}
        {p.previous && cmp && (
          <div class="chart-legend">
            <span><i class="sw" aria-hidden="true" />{curName}</span>
            <span><i class="sw sw-cmp" aria-hidden="true" />{prevName}<b class="amt">{formatCents(cmp.prev)}</b></span>
          </div>
        )}
        <div class="month-stats">
          <a class="month-stat" href={buildHash('/transactions', { kind: 'income', ...range })}>
            <span class="stat-label">Inkomsten</span>
            {income > 0
              ? <span class="stat-num amt pos">{formatCents(income, { sign: true })}</span>
              : <span class="stat-num amt amt-zero">{formatCents(0)}</span>}
            <span class="stat-sub">
              {income <= 0 ? 'nog niets ontvangen' : top ? (top.count > 1 ? `${top.payee} en ${top.count - 1} meer` : `${top.payee} · ${shortDate(top.date, t)}`) : 'deze maand'}
            </span>
          </a>
          <div class="month-stat">
            <span class="stat-label">Over deze maand</span>
            <span class={cx('stat-num amt', net === 0 && 'amt-zero')}>{formatCents(net)}</span>
            <span class="stat-sub">inkomsten min uitgaven</span>
          </div>
        </div>
      </section>
    </>
  );
}

// ---------- Grootste uitgaven ----------

function TopSpending(props: { d: DashboardResponse }): JSX.Element {
  const { d } = props;
  const rows = d.spendingByCategory.filter((c) => c.cents > 0);
  const total = rows.reduce((s, c) => s + c.cents, 0);
  const from = firstDayOfMonth(d.currentMonth.month);
  const to = lastDayOfMonth(d.currentMonth.month);
  const hrefFor = (categoryId: number | null) =>
    categoryId === null ? buildHash('/transactions', { uncategorized: true, kind: 'expense', from, to }) : buildHash('/transactions', { categoryId, from, to });
  return (
    <>
      <SectionHead title="Grootste uitgaven" link={rows.length > 0 ? { href: buildHash('/reports', { tab: 'categories' }), label: 'Alles' } : undefined} />
      {rows.length === 0 ? (
        <section class="card">
          <EmptyState compact icon="tag" title="Nog geen uitgaven deze maand">Zodra er uitgaven binnenkomen, zie je hier waar je geld naartoe gaat.</EmptyState>
        </section>
      ) : (
        <section class="card">
          {rows.slice(0, 3).map((c) => {
            const pct = total > 0 ? (c.cents / total) * 100 : 0;
            return (
              <a key={c.categoryId ?? 'none'} class="row rank-row" href={hrefFor(c.categoryId)} style={categoryVars(c.categoryId === null ? null : c.color)}>
                {c.categoryId === null ? <CategoryTile uncategorised /> : <CategoryTile name={c.name} color={c.color} />}
                <span class="rank-name">{categoryLabel(c.name)}</span>
                <span class="rank-amt amt">{formatCents(c.cents)}</span>
                <span class="rank-meter">
                  <span class="rank-bar" aria-hidden="true"><i style={{ '--w': `${pct.toFixed(1)}%` } as Record<string, string>} /></span>
                  <span class="rank-pct amt">{shareLabel(c.cents, total)}</span>
                </span>
              </a>
            );
          })}
        </section>
      )}
    </>
  );
}

// ---------- Binnenkort ----------

function SoonCard(): JSX.Element | null {
  const t = today.value;
  const sq = useBudgetSummary();
  const started = sq.data?.started ? sq.data.month : null;
  const mq = useBudgetMonth(started);
  const rq = useQuery<RecurringReport>('/api/reports/recurring');
  const cq = useQuery<CategoriesResponse>('/api/categories');
  if (!rq.data && !mq.data) return null;

  const rowsByName = new Map<string, { color: string; available: number }>();
  for (const g of mq.data?.groups ?? []) for (const c of g.categories) rowsByName.set(c.name, { color: c.color, available: c.availableCents });
  const colorByName = new Map<string, string>();
  for (const c of cq.data?.categories ?? []) colorByName.set(c.name, c.color);

  const needs: SoonNeed[] = [];
  for (const g of mq.data?.groups ?? []) {
    for (const c of g.categories) {
      if (c.hidden || c.state !== 'underfunded') continue;
      needs.push({ id: c.id, name: c.name, color: c.color, dueDate: c.progress?.dueDate ?? null, needCents: c.progress?.underfundedCents ?? 0, label: c.progress?.label ?? null });
    }
  }
  const rows = soonRows(needs, rq.data?.items ?? [], t, (name) => {
    if (!name) return { color: null, availableCents: null };
    const r = rowsByName.get(name);
    return { color: r?.color ?? colorByName.get(name) ?? null, availableCents: r ? r.available : null };
  });
  if (rows.length === 0) return null;
  const month = mq.data?.month ?? null;
  const link = rows.some((r) => r.kind === 'need')
    ? { href: budgetHash({ month, view: 'underfunded' }), label: 'Alles' }
    : { href: buildHash('/reports', { tab: 'recurring' }), label: 'Alles' };

  return (
    <>
      <SectionHead title="Binnenkort" link={link} />
      <section class="card soon">
        {rows.map((r) => (
          <a
            key={r.key}
            class="row"
            href={r.kind === 'need' ? budgetHash({ month, cat: r.categoryId ?? null }) : buildHash('/reports', { tab: 'recurring' })}
          >
            {r.tileName ? <CategoryTile name={r.tileName} color={r.tileColor} /> : <CategoryTile icon="calendar" />}
            <span class="row-main">
              <span class={cx('row-title', r.kind === 'bill' && 'one-line')}>{r.kind === 'need' ? categoryLabel(r.title) : r.title}</span>
              <span class="row-meta">{r.meta}</span>
            </span>
            <span class="row-trail">
              {r.kind === 'need' ? (
                <>
                  <Pill tone="warn" label={`Nog ${formatCents(r.cents)} nodig`}><span class="amt">{formatCents(r.cents)}</span></Pill>
                  <span class="row-note">nog nodig</span>
                </>
              ) : (
                <>
                  <span class="row-amt amt">{formatCents(r.cents)}</span>
                  {r.ready && <span class="row-note soon-ready"><Icon name="check" />klaar</span>}
                </>
              )}
            </span>
          </a>
        ))}
      </section>
    </>
  );
}

// ---------- Rekeningen ----------

const ACCOUNT_ICONS: Record<AccountType, IconName> = {
  checking: 'wallet', savings: 'piggyBank', credit_card: 'card', investment: 'trend', cash: 'wallet', loan: 'landmark', other: 'landmark',
};

/** Account row (DESIGN §6): neutral glyph tile, name, type with the masked number as its own token, balance + flags. */
export function AccountRow(props: { a: AccountSummary; chevron?: boolean }): JSX.Element {
  const { a } = props;
  const p = accountParts(a);
  const stale = staleLabel(a.staleDays, a.type === 'checking' && a.bankLinked ? 2 : 7);
  return (
    <a class="row arow" href={`#/accounts/${a.id}`}>
      <span class="tile tile-neutral" aria-hidden="true"><Icon name={ACCOUNT_ICONS[a.type] ?? 'landmark'} /></span>
      <span class="row-main">
        <span class="row-title">{p.name}</span>
        <span class="row-meta">{p.meta}{p.mask && <> <span class="mask amt">{p.mask}</span></>}</span>
      </span>
      <span class="row-trail">
        <Amount cents={a.balanceCents} class="row-amt" />
        {a.balanceEstimated ? (
          <span class="flag-warn" title="Geschat uit je transacties sinds het laatste afschrift."><Icon name="alert" />saldo geschat</span>
        ) : stale ? (
          <span class="row-note" title={a.balanceDate ? `Laatste gegevens: ${a.balanceDate}` : undefined}>{stale}</span>
        ) : null}
      </span>
      {props.chevron && <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" /></span>}
    </a>
  );
}

function AccountsCard(props: { accounts: AccountSummary[] }): JSX.Element {
  const visible = props.accounts.filter((a) => !a.isArchived);
  return (
    <>
      <SectionHead title="Rekeningen" link={{ href: '#/accounts', label: 'Beheren' }} />
      <section class="card dash-accounts">
        {visible.map((a) => <AccountRow key={a.id} a={a} />)}
      </section>
    </>
  );
}

// ---------- Recent ----------

const ACCOUNT_SHORT: Record<AccountType, string> = {
  checking: 'Betaal', savings: 'Spaar', credit_card: 'Creditcard', investment: 'Beleggen', cash: 'Contant', loan: 'Lening', other: 'Overig',
};

function RecentCard(props: { d: DashboardResponse; desk: boolean; onOpen: (tx: Transaction) => void }): JSX.Element {
  const { d, desk } = props;
  const t = today.value;
  const days = recentDays(d.recentTransactions, 5);
  const byId = new Map(d.accounts.map((a) => [a.id, a]));
  // The account in the meta line: its short type ("Betaal") when that is unique, otherwise its name.
  const typeCount = new Map<AccountType, number>();
  for (const a of d.accounts) typeCount.set(a.type, (typeCount.get(a.type) ?? 0) + 1);
  const accountLabel = (tx: Transaction) => {
    if (d.accounts.length < 2) return null;
    const a = byId.get(tx.accountId);
    if (!a) return tx.accountName;
    return (typeCount.get(a.type) ?? 0) === 1 ? ACCOUNT_SHORT[a.type] : accountParts(a).name;
  };
  return (
    <>
      <SectionHead title="Recent" link={desk ? { href: '#/transactions', label: 'Alle transacties' } : undefined} />
      {days.length === 0 ? (
        <section class="card"><EmptyState compact icon="list" title="Nog geen transacties" /></section>
      ) : days.map((day) => (
        <div key={day.date} class="dash-day">
          <div class="day-head">
            <span>{dayHeading(day.date, t)}</span>
            {day.totalCents !== 0 && <span class="day-total amt">{formatCents(day.totalCents, { sign: true })}</span>}
          </div>
          <section class="card">
            {day.items.map((tx) => <RecentRow key={tx.id} tx={tx} account={accountLabel(tx)} onOpen={props.onOpen} />)}
          </section>
        </div>
      ))}
      {!desk && (
        <div class="more-link"><a class="btn-link" href="#/transactions">Alle transacties<Icon name="chevronRight" /></a></div>
      )}
    </>
  );
}

function RecentRow(props: { tx: Transaction; account: string | null; onOpen: (tx: Transaction) => void }): JSX.Element {
  const { tx } = props;
  const split = tx.isSplit && tx.splits.length > 0;
  const uncategorised = !split && !tx.isTransfer && tx.categoryId === null;
  const acct = props.account ? ` · ${props.account}` : '';
  const income = !tx.isTransfer && tx.amountCents > 0;
  return (
    <button type="button" class="row trow" onClick={() => props.onOpen(tx)}>
      {tx.isTransfer ? <CategoryTile icon="arrowsLeftRightH" />
        : split ? <CategoryTile icon="split" />
          : uncategorised ? <CategoryTile uncategorised />
            : <CategoryTile name={tx.categoryName} color={tx.categoryColor} />}
      <span class="row-main">
        <span class="row-title one-line">{tx.payee || 'Onbekend'}</span>
        <span class="row-meta one-line">
          {tx.status === 'pending' && <span class="meta-pending"><Icon name="clock" />In behandeling · </span>}
          {tx.isTransfer ? `Overboeking${acct}`
            : split ? `Gesplitst · ${tx.splits.length}${acct}`
              : uncategorised ? <><span class="meta-pick">Kies categorie</span>{acct}</>
                : `${categoryLabel(tx.categoryName)}${acct}`}
        </span>
      </span>
      <span class={cx('row-amt amt', income && 'amt-pos', tx.isTransfer && 'amt-transfer')}>
        {formatCents(tx.amountCents, { sign: income })}
      </span>
    </button>
  );
}

// ---------- skeleton ----------

function DashboardSkeleton(props: { desk: boolean; cols: boolean }): JSX.Element {
  const slab = (
    <div class="slab dash-nw dash-skel-slab" aria-hidden="true">
      <Skeleton w="90px" h="0.9em" />
      <Skeleton w="220px" h="2.8em" class="mt-1" />
      <Skeleton w="80%" h="0.9em" class="mt-1" />
      <Skeleton h={props.desk ? '176px' : '104px'} class="mt-2" radius="12px" />
    </div>
  );
  const rows = (
    <div class="stack-12 dash-status" aria-hidden="true">
      <div class="card card-1 dash-row-skel"><Skeleton w="36px" h="36px" radius="10px" /><span class="grow"><Skeleton w="70%" h="1em" /><Skeleton w="45%" h="0.8em" class="mt-1" /></span></div>
      <div class="card"><Skeleton h="180px" radius="12px" /></div>
    </div>
  );
  return (
    <div class={props.cols ? 'dash-cols' : undefined} aria-busy="true" aria-label="Overzicht laden…">
      {props.cols ? <><div class="dash-col">{slab}</div><div class="dash-col">{rows}</div></> : <>{slab}{rows}</>}
    </div>
  );
}
