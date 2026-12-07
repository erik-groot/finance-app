// Budget (YNAB-style envelopes; Grafiet & Papier, DESIGN.md §6/§8, budget.html + desktop-budget.html).
// Route: #/budget?month=YYYY-MM[&cat=<id>][&view=underfunded].
// Phone: the month as large title (menu = month picker, sunken ‹ › steppers), the graphite RTA slab with a
// generated verdict, the overspent banner (Dekken), segmented Alles / Nog nodig / Overbesteed (or Beschikbaar),
// groups in stored order with budget rows, the category sheet.
// Wide (≥1280px, DESK_MEDIA_QUERY): table + sticky inspector with keyboard support (↑/↓, Enter, Esc, ⌘Z / ⌘⇧Z).
// Narrower windows (also with the sidebar) use the phone list: the table and inspector need ~1275px side by side.
// Without a month in the route it opens on today's month, or on the start month when the budget starts later.
import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BudgetCategoryRow, BudgetMonthResponse, Transaction } from '../../../shared/types.ts';
import { formatCents } from '../../../shared/money.ts';
import { invalidate } from '../api.ts';
import { AssignMode } from '../components/budget/AssignMode.tsx';
import { AssignSheet } from '../components/budget/AssignSheet.tsx';
import { autoAssign, forcedMonths, redo, undo, undoState, unlockMonth } from '../components/budget/actions.ts';
import { BudgetList, UncategorizedRow } from '../components/budget/BudgetList.tsx';
import { BudgetTable } from '../components/budget/BudgetTable.tsx';
import { CategoryDetails, type CommitRef } from '../components/budget/CategoryDetails.tsx';
import { Inspector } from '../components/budget/Inspector.tsx';
import {
  budgetHash, budgetKeyAction, type BudgetView, DESK_MEDIA_QUERY, findRow, flatRows, futureShortfall, groupOf, isBeforeStart, KEY_OVERLAY_SELECTOR, keyFocus,
  landingMonth, monthDayFraction, monthSubtitle, monthTitle, nameLabel, neighbourMonth, parseBudgetQuery, BUDGET_VIEWS, VIEW_LABELS, viewCounts, visibleGroups,
} from '../components/budget/logic.ts';
import { MoveSheet, type MoveRequest } from '../components/budget/MoveSheet.tsx';
import { MovesSheet } from '../components/budget/MovesSheet.tsx';
import { RtaBreakdown, RtaSlab } from '../components/budget/parts.tsx';
import { StartCard } from '../components/budget/StartCard.tsx';
import { SuggestionsSheet } from '../components/budget/SuggestionsSheet.tsx';
import { useBudgetMonth, useBudgetSummary, useMediaQuery } from '../components/budget/useBudget.ts';
import { Icon } from '../components/icons.tsx';
import { TxSheet } from '../components/tx.tsx';
import { Button, cx, ErrorState, Notice, Segmented, Sheet, Skeleton } from '../components/ui.tsx';
import { useStoredState } from '../hooks.ts';
import { errorMessage } from '../api.ts';
import { fmtMonth } from '../lib/format.ts';
import { Page, ToolbarButton, ToolbarMenu, usePageHeader, type MenuItem } from '../page.tsx';
import { navigate, toast, today } from '../state.ts';

export function Budget(props: { query: Record<string, string> }): JSX.Element {
  const [storedView, setStoredView] = useStoredState<BudgetView>('fin.budget.view', 'all');
  const parsed = parseBudgetQuery(props.query, today.value);
  const view: BudgetView = props.query.view ? parsed.view : (BUDGET_VIEWS.includes(storedView) ? storedView : 'all');
  const { month, cat } = parsed;
  const desktop = useMediaQuery(DESK_MEDIA_QUERY);

  const summary = useBudgetSummary(true, { ignoreBudget: true });
  const notStarted = summary.data?.started === false;
  const q = useBudgetMonth(notStarted ? null : month, { shown: true });
  const m = q.data;

  const go = (r: { month?: string; cat?: number | null; view?: BudgetView }) => {
    navigate(budgetHash({ month: r.month ?? month, cat: r.cat === undefined ? cat : r.cat, view: r.view ?? view }), { replace: true });
  };

  // Land on the start month when the budget starts after today's month and the route names no month.
  const landing = m && m.month === month ? landingMonth(props.query, m) : null;
  useEffect(() => { if (landing) go({ month: landing }); }, [landing]);

  if (notStarted) return <Page><PlainHeader title="Budget" /><StartCard /></Page>;
  if (!m || landing) {
    return (
      <Page wide={desktop}>
        <PlainHeader title={monthTitle(month)} />
        {/* Wait for the summary before showing a month error: an unstarted budget has no months yet. */}
        {q.error && !summary.loading ? (
          <div class="stack">
            <ErrorState message={q.error ?? summary.error ?? ''} onRetry={() => { q.reload(); summary.reload(); }} />
            {month !== today.value.slice(0, 7) ? <a class="section-link" href={budgetHash({ month: today.value.slice(0, 7) })}>Naar deze maand<Icon name="chevronRight" size={16} /></a> : null}
          </div>
        ) : <BudgetSkeleton />}
      </Page>
    );
  }
  return <BudgetMonth m={m} month={month} cat={cat} view={view} desktop={desktop} loading={q.loading || q.stale} go={go} setStoredView={setStoredView} />;
}

/** Header while the month loads (or before the budget starts). */
function PlainHeader(props: { title: string }): null {
  usePageHeader({ title: props.title });
  return null;
}

function BudgetMonth(props: {
  m: BudgetMonthResponse;
  month: string;
  cat: number | null;
  view: BudgetView;
  desktop: boolean;
  loading: boolean;
  go: (r: { month?: string; cat?: number | null; view?: BudgetView }) => void;
  setStoredView: (v: BudgetView) => void;
}): JSX.Element {
  const { m, view, desktop, go } = props;
  const [collapsed, setCollapsed] = useStoredState<number[]>('fin.budget.collapsed', []);
  const [showBars, setShowBars] = useStoredState<boolean>('fin.budget.bars', true);
  const [assignOpen, setAssignOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [moveReq, setMoveReq] = useState<MoveRequest | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [suggOpen, setSuggOpen] = useState(false);
  const [movesOpen, setMovesOpen] = useState(false);
  const [breakdown, setBreakdown] = useState(false);
  const [openTx, setOpenTx] = useState<Transaction | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [autoBusy, setAutoBusy] = useState(false);
  const commitRef: CommitRef = useRef(null);

  useEffect(() => { setEditingId(null); }, [m.month]);

  // Before the start month nothing counts and the server refuses every write, also a forced one.
  const beforeStart = isBeforeStart(m);
  const editable = !beforeStart && (m.editable || forcedMonths.value.includes(m.month));
  const isPast = m.month < m.currentMonth;
  const row = findRow(m, props.cat);
  const counts = useMemo(() => viewCounts(m.groups), [m]);
  const overspent = useMemo(() => flatRows(m.groups, true).filter((r) => r.availableCents < 0), [m]);
  const shortfall = futureShortfall(m);
  const prev = neighbourMonth(m.months, m.month, -1);
  const next = neighbourMonth(m.months, m.month, 1);
  const dayFraction = monthDayFraction(m.month, today.value);

  const toggleGroup = (id: number) => setCollapsed(collapsed.includes(id) ? collapsed.filter((x) => x !== id) : [...collapsed, id]);
  const setView = (v: BudgetView) => { props.setStoredView(v); go({ view: v }); };
  const openCat = (id: number | null) => go({ cat: id });
  const coverRow = (r: BudgetCategoryRow) => setMoveReq({ anchorId: r.id, dir: 'to', amountCents: -r.availableCents, cover: true });
  const cover = () => { if (overspent[0]) coverRow(overspent[0]); };
  const autoNeed = async () => {
    setAutoBusy(true);
    try { await autoAssign(m.month, 'underfunded'); } catch (err) { toast(errorMessage(err), 'error'); } finally { setAutoBusy(false); }
  };

  // Rows in table order, for keyboard navigation.
  const order = useMemo(() => visibleGroups(m.groups, view)
    .filter(({ group }) => view !== 'all' || !collapsed.includes(group.id))
    .flatMap(({ rows }) => rows.map((r) => r.id)), [m, view, collapsed]);

  useEffect(() => {
    if (!desktop) return;
    // On window, so it runs after every other key handler of the page. budgetKeyAction leaves the key alone while a
    // sheet or a glass menu is open (the toolbar menu is a portalled div[role=menu] with its own ↑/↓/Esc; its items
    // need Enter), when another handler took it, while typing, and for Enter on a focused button or link.
    const onKey = (e: KeyboardEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      const action = budgetKeyAction(e, {
        overlay: document.querySelector(KEY_OVERLAY_SELECTOR) !== null,
        focus: keyFocus(t, props.cat),
        selected: props.cat !== null,
        editable,
        rows: order.length,
      });
      if (!action) return;
      e.preventDefault();
      if (action === 'undo') void undo();
      else if (action === 'redo') void redo();
      else if (action === 'next' || action === 'prev') {
        const i = props.cat === null ? -1 : order.indexOf(props.cat);
        const j = action === 'next' ? Math.min(order.length - 1, i + 1) : i <= 0 ? 0 : i - 1;
        openCat(order[j]);
        const rowEl = document.getElementById(`bt-${order[j]}`);
        rowEl?.scrollIntoView({ block: 'nearest' });
        // Focus that was in the table follows the selection, so Enter keeps editing the selected row (a row name
        // that is focused but not selected takes Enter itself and selects that row).
        if (t?.closest('.trw')) rowEl?.querySelector<HTMLElement>('.trw-name')?.focus({ preventScroll: true });
      } else if (action === 'edit') {
        setEditingId(props.cat);
      } else {
        setEditingId(null);
        openCat(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [desktop, order, props.cat, editable, m.month, view]);

  // ---------- header ----------
  const title = monthTitle(m.month);
  const year = m.month.slice(0, 4);
  const rta = m.readyToAssignCents;
  const menu: MenuItem[] = [
    ...(editable && rta > 0 ? [{ label: 'Toewijzen', icon: 'wallet' as const, onSelect: () => setAssignOpen(true) }] : []),
    ...(editable ? [{ label: 'Zelf verdelen', icon: 'list' as const, onSelect: () => setManualOpen(true) }] : []),
    { label: 'Doelen voorstellen', icon: 'target', onSelect: () => setSuggOpen(true) },
    { label: 'Recente verplaatsingen', icon: 'history', onSelect: () => setMovesOpen(true) },
    ...(editable && !desktop ? [{ label: 'Ongedaan maken', icon: 'undo' as const, onSelect: () => void undo() }] : []),
    ...(editable && !desktop && undoState.value.canRedo ? [{ label: 'Opnieuw', icon: 'redo' as const, onSelect: () => void redo() }] : []),
    { label: 'Maand kiezen', icon: 'calendar', onSelect: () => setPickerOpen(true), separated: true },
    ...(m.month !== m.currentMonth ? [{ label: 'Naar deze maand', icon: 'chevronRight' as const, onSelect: () => go({ month: m.currentMonth, cat: null }) }] : []),
    { label: showBars ? 'Balken verbergen' : 'Balken tonen', icon: 'chartBar', onSelect: () => setShowBars(!showBars) },
    { label: 'Eerder budget importeren', icon: 'upload', onSelect: () => navigate('#/import'), separated: true },
    { label: 'Rekeningen in je budget', icon: 'card', onSelect: () => navigate('#/accounts') },
    { label: 'Categorieën beheren', icon: 'tag', onSelect: () => navigate('#/settings/categories') },
  ];
  const stepper = (target: string | null, dirIcon: 'chevronLeft' | 'chevronRight', cls: string) => (
    <button
      type="button"
      class={cls}
      aria-label={target ? `${monthTitle(target)}${target.slice(0, 4) !== year ? ` ${target.slice(0, 4)}` : ''}` : dirIcon === 'chevronLeft' ? 'Geen eerdere maand' : 'Geen latere maand'}
      aria-disabled={target ? undefined : 'true'}
      onClick={() => { if (target) go({ month: target, cat: null }); }}
    >
      <Icon name={dirIcon} size={18} strokeWidth={2.2} />
    </button>
  );
  usePageHeader({
    title: `${title} ${year}`,
    largeTitle: (
      <button type="button" class="title-btn bud-title" onClick={() => setPickerOpen(true)} aria-label={`${fmtMonth(m.month)}, andere maand kiezen`}>
        {title}
        <span class={cx('yr', year === m.currentMonth.slice(0, 4) && 'yr-cur')}>&nbsp;{year}</span>
        <span class="title-chev" aria-hidden="true"><Icon name="chevronDown" size={22} /></span>
      </button>
    ),
    subtitle: <>{monthSubtitle(m, today.value)}{props.loading && <span class="bud-spin spinner" aria-label="Bijwerken" />}</>,
    titleAccessory: <div class="steppers phone-only">{stepper(prev, 'chevronLeft', 'stepper')}{stepper(next, 'chevronRight', 'stepper')}</div>,
    inlineTitle: title,
    inlineSubtitle: beforeStart ? undefined : rta < 0
      ? <><span class="amt">{formatCents(-rta)}</span> te veel toegewezen</>
      : rta === 0 ? <>Alles toegewezen</> : <><span class="amt">{formatCents(rta)}</span> toe te wijzen</>,
    actions: desktop ? (
      <>
        <ToolbarButton icon="undo" label="Ongedaan maken (⌘Z)" onClick={() => void undo()} disabled={!editable} />
        <ToolbarButton icon="redo" label="Opnieuw (⌘⇧Z)" onClick={() => void redo()} disabled={!editable || !undoState.value.canRedo} />
        <ToolbarMenu label="Budgetmenu" items={menu} />
      </>
    ) : <ToolbarMenu label="Budgetmenu" items={menu} />,
    desktopActions: (
      <div class="mswitch" role="group" aria-label="Maand">
        {stepper(prev, 'chevronLeft', 'ms-btn')}
        <button type="button" class="ms-now" onClick={() => (m.month === m.currentMonth ? setPickerOpen(true) : go({ month: m.currentMonth, cat: null }))}>
          {m.month === m.currentMonth ? 'Deze maand' : 'Naar deze maand'}
        </button>
        {stepper(next, 'chevronRight', 'ms-btn')}
      </div>
    ),
  });

  // ---------- content ----------
  const startNotice = (
    <Notice
      tone="info"
      title={`Je budget begint in ${fmtMonth(m.startMonth)}`}
      action={<a class="link" href={budgetHash({ month: m.startMonth })}>Naar {fmtMonth(m.startMonth)}</a>}
    >
      Deze maand telt nog niet mee. Je startsaldo en je eerste Klaar om toe te wijzen staan in {fmtMonth(m.startMonth)}.
    </Notice>
  );

  const slab = beforeStart ? startNotice : (
    <RtaSlab
      m={m}
      editable={editable}
      desktop={desktop}
      busy={autoBusy}
      onInfo={() => setBreakdown(true)}
      onAssign={() => setAssignOpen(true)}
      onAutoNeed={() => void autoNeed()}
      onFix={() => setMoveReq({ anchorId: null, dir: 'to', amountCents: -m.readyToAssignCents })}
    />
  );

  const notices = (
    <>
      {isPast && !editable && !beforeStart && (
        <Notice tone="info" icon="lock" title="Afgesloten maand" action={<button type="button" class="link" onClick={() => unlockMonth(m.month)}>Toch bewerken</button>}>
          Wijzig oude maanden liever niet: tekorten zijn al verrekend in de volgende maand.
        </Notice>
      )}
      {shortfall && (
        <Notice tone="error" title={`Te veel toegewezen in ${fmtMonth(shortfall.month)}`} action={<a class="link" href={budgetHash({ month: shortfall.month })}>Bekijken</a>}>
          Je hebt vooruit meer toegewezen dan er is: Klaar om toe te wijzen staat daar op <span class="amt">{formatCents(shortfall.readyToAssignCents)}</span>.
        </Notice>
      )}
    </>
  );

  const overTotal = overspent.reduce((s, r) => s - r.availableCents, 0);
  const one = overspent.length === 1 ? overspent[0] : null;
  const banner = overspent.length > 0 ? (
    desktop ? (
      <div class="over" role="status">
        <span class="tile tile-neg" aria-hidden="true"><Icon name="minusCircle" size={18} /></span>
        <span class="over-text">{one ? <><b>{nameLabel(one.name)}</b> is </> : <><b>{overspent.length} categorieën</b> samen </>}<b class="amt">{formatCents(overTotal)}</b> overbesteed</span>
        {editable && <Button size="sm" variant="secondary" onClick={cover}>Dekken</Button>}
      </div>
    ) : (
      <div class="card card-1 row banner" role="status">
        <span class="tile tile-neg" aria-hidden="true"><Icon name="minusCircle" size={20} /></span>
        <span class="row-main">
          <span class="row-title strong">{one ? `${nameLabel(one.name)} is overbesteed` : `${overspent.length} categorieën zijn overbesteed`}</span>
          <span class="row-meta">{one ? '' : 'samen '}<span class="amt">{formatCents(overTotal)}</span> meer dan toegewezen</span>
        </span>
        {editable && <Button size="sm" variant="secondary" onClick={cover}>Dekken</Button>}
      </div>
    )
  ) : null;

  // Segments: Alles · Nog nodig · Overbesteed (only when something is) / Beschikbaar; a phone shows at most 3.
  const segs: BudgetView[] = desktop
    ? ['all', 'underfunded', ...(counts.overspent > 0 ? ['overspent' as const] : []), 'available']
    : ['all', 'underfunded', counts.overspent > 0 ? 'overspent' : 'available'];
  if (!segs.includes(view)) segs.push(view); // a stored or linked view stays reachable (e.g. Overbesteed after Dekken)
  const segmented = (
    <Segmented<BudgetView>
      label="Filter categorieën"
      block={!desktop}
      value={view}
      onChange={setView}
      class="bud-seg"
      options={segs.map((v) => ({
        value: v,
        label: VIEW_LABELS[v],
        count: v === 'underfunded' || v === 'overspent' ? counts[v] : undefined,
        tone: v === 'underfunded' ? 'warn' as const : v === 'overspent' ? 'neg' as const : undefined,
      }))}
    />
  );

  const g = row ? groupOf(m, row.id) : null;
  const onMove = (r: BudgetCategoryRow, dir: 'to' | 'from') =>
    setMoveReq(dir === 'to' && r.availableCents < 0 ? { anchorId: r.id, dir, amountCents: -r.availableCents, cover: true } : { anchorId: r.id, dir });

  return (
    <Page wide={desktop} class={cx('bud-page', props.loading && 'is-refreshing-soft')}>
      {desktop ? (
        <div class="bud-desk">
          <div class="bud-main">
            {notices}
            {slab}
            <div class="bud-filters">
              {segmented}
              {banner}
            </div>
            {view === 'all' && <UncategorizedRow m={m} desktop />}
            <BudgetTable
              m={m}
              view={view}
              collapsed={collapsed}
              onToggleGroup={toggleGroup}
              selectedId={props.cat}
              onSelect={(id) => { if (id !== props.cat) setEditingId(null); openCat(id); }}
              editingId={editingId}
              onEdit={setEditingId}
              editable={editable}
              onPill={(r) => onMove(r, r.availableCents < 0 ? 'to' : 'from')}
              onCover={coverRow}
              showBars={showBars}
              dayFraction={dayFraction}
            />
            <p class="bud-keys"><Icon name="info" size={14} /> ↑/↓ kiest een categorie, Enter wijzigt Toegewezen, Esc sluit, ⌘Z maakt ongedaan.</p>
          </div>
          <Inspector m={m} row={row} editable={editable} onClose={() => openCat(null)} onMove={onMove} onOpenTx={setOpenTx} />
        </div>
      ) : (
        <div class="bud-phone">
          {notices}
          {slab}
          {banner}
          {segmented}
          {view === 'all' && <UncategorizedRow m={m} />}
          <BudgetList
            m={m}
            view={view}
            collapsed={collapsed}
            onToggleGroup={toggleGroup}
            onOpen={(id) => openCat(id)}
            onCover={editable ? coverRow : undefined}
            showBars={showBars}
            editable={editable}
            dayFraction={dayFraction}
          />
        </div>
      )}

      {!desktop && (
        <Sheet
          open={!!row}
          onClose={() => openCat(null)}
          title="Categorie"
          detent="large"
          action={<Button variant="ink" size="sm" onClick={async () => { await commitRef.current?.(); openCat(null); }}>Gereed</Button>}
        >
          {row && <CategoryDetails key={row.id} m={m} row={row} groupName={g?.name ?? ''} editable={editable} onMove={(dir) => onMove(row, dir)} onOpenTx={setOpenTx} commitRef={commitRef} />}
        </Sheet>
      )}
      <AssignSheet open={assignOpen} onClose={() => setAssignOpen(false)} m={m} onManual={() => { setAssignOpen(false); setManualOpen(true); }} />
      <AssignMode open={manualOpen} onClose={() => setManualOpen(false)} m={m} />
      <MoveSheet m={m} req={moveReq} onClose={() => setMoveReq(null)} />
      <SuggestionsSheet open={suggOpen} onClose={() => setSuggOpen(false)} />
      <MovesSheet open={movesOpen} onClose={() => setMovesOpen(false)} />
      <TxSheet tx={openTx} onClose={() => setOpenTx(null)} onUpdated={() => invalidate()} />

      <Sheet open={breakdown} onClose={() => setBreakdown(false)} title="Klaar om toe te wijzen">
        <p class="sheet-intro">Zo komt het bedrag van {fmtMonth(m.month)} tot stand.</p>
        <RtaBreakdown m={m} />
      </Sheet>

      <Sheet open={pickerOpen} onClose={() => setPickerOpen(false)} title="Maand kiezen">
        <section class="card list no-tiles month-list" role="listbox" aria-label="Maanden">
          {[...m.months].reverse().map((mo) => (
            <button type="button" role="option" key={mo} aria-selected={mo === m.month ? 'true' : 'false'} class={cx('lrow sel', mo === m.month && 'is-on')} onClick={() => { setPickerOpen(false); go({ month: mo, cat: null }); }}>
              <span class="sel-text">
                <span class="sel-title">{monthTitle(mo)} {mo.slice(0, 4)}</span>
                {(mo === m.currentMonth || mo === m.startMonth) && <span class="sel-sub">{mo === m.currentMonth ? 'Deze maand' : 'Start van je budget'}</span>}
              </span>
              <Icon name="check" size={22} class="sel-check" />
            </button>
          ))}
        </section>
      </Sheet>
    </Page>
  );
}

function BudgetSkeleton(): JSX.Element {
  return (
    <div class="bud-phone" aria-busy="true" aria-label="Budget laden…">
      <Skeleton h="176px" radius="26px" />
      <Skeleton h="36px" radius="18px" class="mt-3" />
      {[0, 1].map((i) => (
        <div key={i} class="bud-skel-group">
          <Skeleton w="40%" h="1.1em" />
          <div class="card bud-skel-card">
            {[0, 1, 2].map((j) => <div key={j} class="bud-skel-row"><Skeleton w="36px" h="36px" radius="10px" /><div class="grow"><Skeleton w={`${50 + ((i + j) * 13) % 35}%`} h="0.9em" /><Skeleton h="4px" class="mt-2" /></div></div>)}
          </div>
        </div>
      ))}
    </div>
  );
}
