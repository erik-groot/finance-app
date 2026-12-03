// Budget (YNAB-style envelopes). Route: #/budget?month=YYYY-MM[&cat=<id>][&view=underfunded].
// Phone: sticky month switcher, RTA banner, overspent pill, view chips, one card per group, category sheet.
// Wide (≥1280px, DESK_MEDIA_QUERY): table + sticky inspector with keyboard support (↑/↓, Enter, Esc, ⌘Z / ⌘⇧Z).
// Narrower windows (also with the sidebar) use the phone list: the table and inspector need ~1275px side by side.
// Without a month in the route it opens on today's month, or on the start month when the budget starts later.
import type { JSX } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { BudgetMonthResponse, Transaction } from '../../../shared/types.ts';
import { invalidate } from '../api.ts';
import { AssignMode } from '../components/budget/AssignMode.tsx';
import { forcedMonths, redo, undo, undoState, unlockMonth } from '../components/budget/actions.ts';
import { BudgetList, UncategorizedRow } from '../components/budget/BudgetList.tsx';
import { BudgetTable } from '../components/budget/BudgetTable.tsx';
import { CategoryDetails } from '../components/budget/CategoryDetails.tsx';
import { Inspector } from '../components/budget/Inspector.tsx';
import {
  BUDGET_VIEWS, budgetHash, type BudgetView, DESK_MEDIA_QUERY, findRow, flatRows, futureShortfall, groupOf, isBeforeStart,
  landingMonth, neighbourMonth, parseBudgetQuery, VIEW_LABELS, viewCounts, visibleGroups,
} from '../components/budget/logic.ts';
import { MoveSheet, type MoveRequest } from '../components/budget/MoveSheet.tsx';
import { MovesSheet } from '../components/budget/MovesSheet.tsx';
import { RtaBanner, RtaBreakdown } from '../components/budget/parts.tsx';
import { StartCard } from '../components/budget/StartCard.tsx';
import { SuggestionsSheet } from '../components/budget/SuggestionsSheet.tsx';
import { useBudgetMonth, useBudgetSummary, useMediaQuery } from '../components/budget/useBudget.ts';
import { Icon } from '../components/icons.tsx';
import { TxSheet } from '../components/tx.tsx';
import { Amount, cx, ErrorState, IconButton, Notice, Sheet, Skeleton, Toggle } from '../components/ui.tsx';
import { useStoredState } from '../hooks.ts';
import { fmtMonth, plural } from '../lib/format.ts';
import { Page } from '../page.tsx';
import { navigate, today } from '../state.ts';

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

  if (notStarted) return <Page><StartCard /></Page>;
  if (!m || landing) {
    return (
      <Page wide={desktop}>
        {/* Wait for the summary before showing a month error: an unstarted budget has no months yet. */}
        {q.error && !summary.loading ? (
          <div class="stack">
            <ErrorState message={q.error ?? summary.error ?? ''} onRetry={() => { q.reload(); summary.reload(); }} />
            {month !== today.value.slice(0, 7) ? <a class="link" href={budgetHash({ month: today.value.slice(0, 7) })}>Naar deze maand <Icon name="chevronRight" size={14} /></a> : null}
          </div>
        ) : <BudgetSkeleton />}
      </Page>
    );
  }
  return <BudgetMonth m={m} month={month} cat={cat} view={view} desktop={desktop} loading={q.loading || q.stale} go={go} setStoredView={setStoredView} />;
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
  const [moveReq, setMoveReq] = useState<MoveRequest | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [suggOpen, setSuggOpen] = useState(false);
  const [movesOpen, setMovesOpen] = useState(false);
  const [breakdown, setBreakdown] = useState(false);
  const [openTx, setOpenTx] = useState<Transaction | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);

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

  const toggleGroup = (id: number) => setCollapsed(collapsed.includes(id) ? collapsed.filter((x) => x !== id) : [...collapsed, id]);
  const setView = (v: BudgetView) => { props.setStoredView(v); go({ view: v }); };
  const openCat = (id: number | null) => go({ cat: id });
  const cover = () => {
    const first = overspent[0];
    if (first) setMoveReq({ anchorId: first.id, dir: 'to', amountCents: -first.availableCents, cover: true });
  };

  // Rows in table order, for keyboard navigation.
  const order = useMemo(() => visibleGroups(m.groups, view)
    .filter(({ group }) => view !== 'all' || !collapsed.includes(group.id))
    .flatMap(({ rows }) => rows.map((r) => r.id)), [m, view, collapsed]);

  useEffect(() => {
    if (!desktop) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key === 'z' || e.key === 'Z' || e.key === 'y')) {
        if (typing || !editable) return;
        e.preventDefault();
        if (e.key === 'y' || e.shiftKey) void redo(); else void undo();
        return;
      }
      if (typing || mod || e.altKey) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (order.length === 0) return;
        e.preventDefault();
        const i = props.cat === null ? -1 : order.indexOf(props.cat);
        const j = e.key === 'ArrowDown' ? Math.min(order.length - 1, i + 1) : i <= 0 ? 0 : i - 1;
        openCat(order[j]);
        document.getElementById(`bt-${order[j]}`)?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && props.cat !== null && editable) {
        e.preventDefault();
        setEditingId(props.cat);
      } else if (e.key === 'Escape' && props.cat !== null) {
        e.preventDefault();
        setEditingId(null);
        openCat(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [desktop, order, props.cat, editable, m.month, view]);

  const monthBar = (
    <div class="bud-monthbar">
      <IconButton icon="back" label="Vorige maand" disabled={!prev} onClick={() => prev && go({ month: prev })} />
      <button type="button" class="bud-month-title" onClick={() => setPickerOpen(true)} aria-label={`${fmtMonth(m.month)}, andere maand kiezen`}>
        <span>{fmtMonth(m.month)}</span>
        <Icon name="chevronDown" size={16} />
      </button>
      <IconButton icon="chevronRight" label="Volgende maand" disabled={!next} onClick={() => next && go({ month: next })} />
      {m.month !== m.currentMonth && (
        <button type="button" class="bud-today" onClick={() => go({ month: m.currentMonth })}>Vandaag</button>
      )}
      <span class="grow" />
      {props.loading && <span class="spinner bud-spin" aria-label="Bijwerken" />}
      {desktop && editable && (
        <>
          <IconButton icon="undo" label="Ongedaan maken (⌘Z)" onClick={() => void undo()} />
          <IconButton icon="redo" label="Opnieuw (⌘⇧Z)" onClick={() => void redo()} disabled={!undoState.value.canRedo} />
        </>
      )}
      <IconButton icon="dots" label="Budgetmenu" onClick={() => setMenuOpen(true)} />
    </div>
  );

  const startNotice = (
    <Notice
      tone="info"
      title={`Je budget begint in ${fmtMonth(m.startMonth)}`}
      action={<a class="link" href={budgetHash({ month: m.startMonth })}>Naar {fmtMonth(m.startMonth)} <Icon name="chevronRight" size={14} /></a>}
    >
      Deze maand telt nog niet mee. Je startsaldo en je eerste Klaar om toe te wijzen staan in {fmtMonth(m.startMonth)}.
    </Notice>
  );

  const banner = beforeStart ? startNotice : (
    <div class="bud-rta-wrap">
      <RtaBanner
        cents={m.readyToAssignCents}
        onAssign={editable ? () => setAssignOpen(true) : undefined}
        onFix={editable ? () => setMoveReq({ anchorId: null, dir: 'to', amountCents: -m.readyToAssignCents }) : undefined}
        compact={desktop}
      />
      {!desktop && (
        <button type="button" class="link small bud-breakdown-toggle" aria-expanded={breakdown ? 'true' : 'false'} onClick={() => setBreakdown(!breakdown)}>
          {breakdown ? 'Verberg berekening' : 'Hoe komt dit bedrag tot stand?'} <Icon name="chevronDown" size={14} class={cx('bud-caret', !breakdown && 'is-closed')} />
        </button>
      )}
      {!desktop && breakdown && <div class="card bud-breakdown-card"><RtaBreakdown m={m} /></div>}
    </div>
  );

  const alerts = (
    <>
      {isPast && !editable && !beforeStart && (
        <Notice tone="info" title="Afgesloten maand" action={<button type="button" class="link" onClick={() => unlockMonth(m.month)}>Toch bewerken</button>}>
          Wijzig oude maanden liever niet: tekorten zijn al verrekend in de volgende maand.
        </Notice>
      )}
      {shortfall && (
        <Notice tone="error" title={`Te veel toegewezen in ${fmtMonth(shortfall.month)}`} action={<a class="link" href={budgetHash({ month: shortfall.month })}>Bekijken <Icon name="chevronRight" size={14} /></a>}>
          Je hebt vooruit meer toegewezen dan er is: Klaar om toe te wijzen staat daar op <Amount cents={shortfall.readyToAssignCents} />.
        </Notice>
      )}
      {overspent.length > 0 && editable && (
        <button type="button" class="pill-link pill-danger" onClick={cover}>
          <span class="pill-count">{overspent.length}</span>
          {overspent.length === 1 ? 'categorie overbesteed' : 'categorieën overbesteed'}
          <span class="pill-action">Dekken</span>
          <Icon name="chevronRight" size={16} />
        </button>
      )}
    </>
  );

  const chips = (
    <div class="chips bud-chips" role="toolbar" aria-label="Weergave">
      {BUDGET_VIEWS.filter((v) => v === 'all' || v === view || counts[v] > 0 || v === 'underfunded' || v === 'overspent').map((v) => (
        <span class={cx('chip', v === view && 'is-active')} key={v}>
          <button type="button" class="chip-main" aria-pressed={v === view ? 'true' : 'false'} onClick={() => setView(v)}>
            <span>{VIEW_LABELS[v]}</span>
            {v !== 'all' && <span class="chip-count">{counts[v]}</span>}
          </button>
        </span>
      ))}
    </div>
  );

  const g = row ? groupOf(m, row.id) : null;
  return (
    <Page wide={desktop} class={cx('bud-page', props.loading && 'is-refreshing-soft')}>
      <div class="bud-sticky">{monthBar}</div>
      {desktop ? (
        <div class="bud-desk">
          <div class="bud-main stack-sm">
            {banner}
            {alerts}
            {chips}
            {view === 'all' && <UncategorizedRow m={m} />}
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
              onPill={(r) => setMoveReq(r.availableCents < 0 ? { anchorId: r.id, dir: 'to', amountCents: -r.availableCents } : { anchorId: r.id, dir: 'from' })}
              showBars={showBars}
            />
            <p class="muted small bud-keys"><Icon name="info" size={14} /> ↑/↓ kiest een categorie, Enter wijzigt Toegewezen, Esc sluit, ⌘Z maakt ongedaan.</p>
          </div>
          <Inspector
            m={m}
            row={row}
            editable={editable}
            onClose={() => openCat(null)}
            onMove={(r, dir) => setMoveReq(dir === 'to' && r.availableCents < 0 ? { anchorId: r.id, dir, amountCents: -r.availableCents } : { anchorId: r.id, dir })}
            onOpenTx={setOpenTx}
          />
        </div>
      ) : (
        <div class="stack-sm bud-phone">
          {banner}
          {alerts}
          {chips}
          <BudgetList m={m} view={view} collapsed={collapsed} onToggleGroup={toggleGroup} onOpen={(id) => openCat(id)} showBars={showBars} />
          {m.ageOfMoneyDays !== null && <p class="muted small center">Leeftijd van je geld: {plural(m.ageOfMoneyDays, 'dag', 'dagen')}</p>}
        </div>
      )}

      {!desktop && (
        <Sheet open={!!row} onClose={() => openCat(null)} title={row?.name ?? ''} subtitle={row ? `${g?.name ?? ''} · ${fmtMonth(m.month)}` : undefined}>
          {row && <CategoryDetails key={row.id} m={m} row={row} groupName={g?.name ?? ''} editable={editable} onMove={(dir) => setMoveReq(dir === 'to' && row.availableCents < 0 ? { anchorId: row.id, dir, amountCents: -row.availableCents } : { anchorId: row.id, dir })} onOpenTx={setOpenTx} />}
        </Sheet>
      )}
      <AssignMode open={assignOpen} onClose={() => setAssignOpen(false)} m={m} />
      <MoveSheet m={m} req={moveReq} onClose={() => setMoveReq(null)} />
      <SuggestionsSheet open={suggOpen} onClose={() => setSuggOpen(false)} />
      <MovesSheet open={movesOpen} onClose={() => setMovesOpen(false)} />
      <TxSheet tx={openTx} onClose={() => setOpenTx(null)} onUpdated={() => invalidate()} />

      <Sheet open={pickerOpen} onClose={() => setPickerOpen(false)} title="Maand kiezen">
        <div class="option-list month-list">
          {[...m.months].reverse().map((mo) => (
            <button type="button" key={mo} class="option" aria-pressed={mo === m.month ? 'true' : 'false'} onClick={() => { setPickerOpen(false); go({ month: mo }); }}>
              <span class="grow">{fmtMonth(mo)}</span>
              {mo === m.currentMonth && <small class="muted">deze maand</small>}
              {mo === m.startMonth && <small class="muted">start</small>}
              {mo === m.month && <Icon name="check" size={16} />}
            </button>
          ))}
        </div>
      </Sheet>

      <Sheet open={menuOpen} onClose={() => setMenuOpen(false)} title="Budget">
        <ul class="menu-list bud-menu">
          {editable && <MenuItem icon="coinStack" title="Toewijzen" sub="Klaar om toe te wijzen verdelen" onClick={() => { setMenuOpen(false); setAssignOpen(true); }} />}
          <MenuItem icon="target" title="Doelen voorstellen" sub="Doelen op basis van je uitgaven" onClick={() => { setMenuOpen(false); setSuggOpen(true); }} />
          <MenuItem icon="swap" title="Recente verplaatsingen" sub="Bekijken en ongedaan maken" onClick={() => { setMenuOpen(false); setMovesOpen(true); }} />
          {editable && <MenuItem icon="undo" title="Ongedaan maken" sub="Laatste toewijzing of verplaatsing" onClick={() => { setMenuOpen(false); void undo(); }} />}
          {editable && undoState.value.canRedo && <MenuItem icon="redo" title="Opnieuw" onClick={() => { setMenuOpen(false); void redo(); }} />}
          <MenuItem icon="upload" title="Eerder budget importeren" sub="CSV uit een spreadsheet of YNAB" href="#/import" />
          <MenuItem icon="wallet" title="Rekeningen in je budget" sub="Welke rekeningen meetellen" href="#/accounts" />
          <MenuItem icon="tag" title="Categorieën beheren" sub="Groepen, namen en verbergen" href="#/settings/categories" />
        </ul>
        <div class="bud-menu-toggles">
          <Toggle checked={showBars} onChange={setShowBars} label="Voortgangsbalken tonen" hint="Alleen op dit apparaat" />
        </div>
      </Sheet>
    </Page>
  );
}

function MenuItem(props: { icon: Parameters<typeof Icon>[0]['name']; title: string; sub?: string; onClick?: () => void; href?: string }): JSX.Element {
  const inner = (
    <>
      <span class="menu-icon"><Icon name={props.icon} size={20} /></span>
      <span class="grow">
        <span class="block menu-title">{props.title}</span>
        {props.sub && <small class="muted">{props.sub}</small>}
      </span>
      <Icon name="chevronRight" size={18} class="muted" />
    </>
  );
  return (
    <li>
      {props.href ? <a class="menu-item" href={props.href}>{inner}</a> : <button type="button" class="menu-item bud-menu-btn" onClick={props.onClick}>{inner}</button>}
    </li>
  );
}

function BudgetSkeleton(): JSX.Element {
  return (
    <div class="stack-sm" aria-busy="true" aria-label="Budget laden…">
      <Skeleton h="44px" radius="12px" />
      <Skeleton h="64px" radius="16px" />
      {[0, 1, 2].map((i) => (
        <div class="card" key={i}>
          <Skeleton w="40%" h="0.9em" />
          {[0, 1, 2].map((j) => <div key={j} class="mt-2"><Skeleton w={`${50 + ((i + j) * 13) % 35}%`} h="0.9em" /><Skeleton h="5px" class="mt-1" /></div>)}
        </div>
      ))}
    </div>
  );
}

