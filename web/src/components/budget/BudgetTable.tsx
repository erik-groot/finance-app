// Desktop layout of the month (≥ 1280px, desktop-budget.html): a grid table (kit .tcap / .ghead / .trw) with an
// inline-editable Toegewezen (Enter saves, Esc cancels, blur saves), Activiteit linking to the transactions and
// the Beschikbaar pill opening the move/cover sheet. Rows keep their ids (bt-<id>) for keyboard navigation.
import type { JSX } from 'preact';
import { useRef, useState } from 'preact/hooks';
import type { BudgetCategoryRow, BudgetMonthResponse } from '../../../../shared/types.ts';
import { firstDayOfMonth, lastDayOfMonth } from '../../../../shared/dates.ts';
import { formatCents } from '../../../../shared/money.ts';
import { buildHash } from '../../lib/route.ts';
import { CategoryTile, categoryLabel } from '../CategoryTile.tsx';
import { Icon } from '../icons.tsx';
import { Amount, cx, EmptyState } from '../ui.tsx';
import { setAssigned } from './actions.ts';
import { centsToEdit, evalAssignInput, groupSummary, duePill, hiddenRows, progressParts, rowMeta, type BudgetView, type MetaKind, VIEW_LABELS, visibleGroups } from './logic.ts';
import { AmountInput, AvailAmount, BudgetBar, DueTag, MetaLine, rowAriaLabel } from './parts.tsx';

/** Meta lines the number columns already say (spent of assigned, assigned this month, carry, refunds). */
const DESK_HIDDEN_META: MetaKind[] = ['spent', 'assigned', 'carry', 'received'];

export function BudgetTable(props: {
  m: BudgetMonthResponse;
  view: BudgetView;
  collapsed: number[];
  onToggleGroup: (id: number) => void;
  selectedId: number | null;
  onSelect: (id: number | null) => void;
  editingId: number | null;
  onEdit: (id: number | null) => void;
  editable: boolean;
  onPill: (row: BudgetCategoryRow) => void;
  onCover: (row: BudgetCategoryRow) => void;
  showBars: boolean;
  dayFraction: number | null;
}): JSX.Element {
  const { m } = props;
  const [showHidden, setShowHidden] = useState(false);
  const groups = visibleGroups(m.groups, props.view);
  const hidden = hiddenRows(m.groups);
  const range = { from: firstDayOfMonth(m.month), to: lastDayOfMonth(m.month) };
  const isFuture = m.month > m.currentMonth;
  const pace = props.showBars && props.dayFraction !== null
    && groups.some(({ rows }) => rows.some((r) => progressParts(r, props.dayFraction)?.pace != null));

  const row = (r: BudgetCategoryRow, muted = false) => {
    const selected = props.selectedId === r.id;
    const editing = props.editingId === r.id && props.editable;
    const meta = rowMeta(r, { month: m.month, editable: props.editable });
    const due = duePill(r, m.month);
    const showMeta = meta && !DESK_HIDDEN_META.includes(meta.kind);
    // Only when there is a bar to draw (BudgetBar renders null for paid and empty rows): an empty .trw-sub would
    // push the name up in a row without bar and meta.
    const bar = props.showBars && !muted && progressParts(r, props.dayFraction) ? <BudgetBar row={r} dayFraction={props.dayFraction} /> : null;
    return (
      <div key={r.id} id={`bt-${r.id}`} role="row" class={cx('trw', muted && 'is-muted-row')} aria-current={selected ? 'true' : undefined} onClick={() => props.onSelect(r.id)}>
        <CategoryTile name={r.name} color={r.color} />
        <span class="trw-main" role="rowheader">
          <button type="button" class="trw-name" aria-label={rowAriaLabel(r, meta, due)} onClick={(e) => { e.stopPropagation(); props.onSelect(r.id); }}>
            {categoryLabel(r.name)}
            <DueTag due={due} />
            {r.note && <Icon name="note" size={14} class="brow-note" />}
          </button>
          {(bar || showMeta) && (
            <span class="trw-sub">
              {bar}
              {showMeta && meta && <MetaLine meta={meta} class="trw-meta" shortCover onCover={props.editable ? () => props.onCover(r) : undefined} />}
            </span>
          )}
        </span>
        <span class="num trw-asg" role="cell" onClick={(e) => { if (props.editable) { e.stopPropagation(); props.onSelect(r.id); props.onEdit(r.id); } }}>
          {editing ? (
            <InlineAssign m={m} row={r} onDone={() => props.onEdit(null)} />
          ) : (
            <button type="button" class={cx('asg-btn amt', r.assignedCents === 0 && 'amt-zero')} disabled={!props.editable} aria-label={`Toegewezen aan ${r.name}: ${formatCents(r.assignedCents)}. Wijzigen`} tabIndex={-1}>
              {formatCents(r.assignedCents)}
            </button>
          )}
        </span>
        <span class="num" role="cell">
          {isFuture || r.activityCents === 0 ? <Amount cents={r.activityCents} class={cx(r.activityCents === 0 && 'amt-zero')} /> : (
            <a class="act-link" href={buildHash('/transactions', { categoryId: r.id, ...range })} onClick={(e) => e.stopPropagation()} title="Transacties bekijken"><Amount cents={r.activityCents} /></a>
          )}
        </span>
        <span class="num trw-avail" role="cell">
          <AvailAmount row={r} onClick={props.editable && (r.availableCents < 0 || r.availableCents > 0) ? () => props.onPill(r) : undefined} />
        </span>
      </div>
    );
  };

  const groupHead = (key: string, name: string, open: boolean, toggle: () => void, disabled: boolean, nums: [number, number, number] | null, meta: string | null) => (
    <div class={cx('ghead', !open && 'collapsed')} role="row" key={key}>
      <span class="ghead-title" role="rowheader">
        <button type="button" class="group-name" aria-expanded={open ? 'true' : 'false'} onClick={toggle} disabled={disabled}>
          {name}
          {!disabled && <Icon name={open ? 'chevronDown' : 'chevronRight'} size={16} />}
        </button>
        {!open && meta && <span class="g-meta">{meta}</span>}
      </span>
      {nums ? nums.map((c, i) => <span key={i} role="cell" class={cx('num amt', c === 0 && 'amt-zero')}>{formatCents(c)}</span>) : null}
    </div>
  );

  return (
    <div class="bud-tablecard tcol" role="table" aria-label="Budget per categorie">
      <div class="tcap" role="row">
        <span role="columnheader">Categorie{pace && <span class="pace-key" aria-hidden="true"><i />= tempo t/m vandaag</span>}</span>
        <span class="num" role="columnheader">Toegewezen</span>
        <span class="num" role="columnheader">Activiteit</span>
        <span class="num" role="columnheader">Beschikbaar</span>
      </div>
      {groups.map(({ group, rows }) => {
        const filtered = props.view !== 'all';
        const open = !props.collapsed.includes(group.id) || filtered;
        return (
          <div role="rowgroup" key={group.id} class="tgroup">
            {groupHead(`h${group.id}`, group.name, open, () => props.onToggleGroup(group.id), filtered, [group.assignedCents, group.activityCents, group.availableCents], groupSummary(rows))}
            {open && rows.length > 0 && <div class="card">{rows.map((r) => row(r))}</div>}
          </div>
        );
      })}
      {props.view === 'all' && hidden.length > 0 && (
        <div role="rowgroup" class="tgroup">
          {groupHead('hidden', `Verborgen categorieën (${hidden.length})`, showHidden, () => setShowHidden(!showHidden), false, null, null)}
          {showHidden && <div class="card">{hidden.map((r) => row(r, true))}</div>}
        </div>
      )}
      {groups.length === 0 && (
        <EmptyState icon={props.view === 'all' ? 'tag' : 'filter'} title={props.view === 'all' ? 'Nog geen categorieën' : `Niets in “${VIEW_LABELS[props.view]}”`}>
          {props.view === 'all' ? <a class="btn-link" href="#/settings/categories">Categorieën beheren</a> : 'Geen categorieën die hierbij passen in deze maand.'}
        </EmptyState>
      )}
    </div>
  );
}

function InlineAssign(props: { m: BudgetMonthResponse; row: BudgetCategoryRow; onDone: () => void }): JSX.Element {
  const { row } = props;
  const [raw, setRaw] = useState(centsToEdit(row.assignedCents));
  const closed = useRef(false); // a ref: blur can fire while the input unmounts after Esc/Enter
  const commit = () => {
    if (closed.current) return;
    closed.current = true;
    const v = evalAssignInput(raw, row.assignedCents);
    props.onDone();
    if (v !== null && v !== row.assignedCents) void setAssigned(props.m, row.id, v, row.name);
  };
  return (
    <span class="bud-inline" onClick={(e) => e.stopPropagation()}>
      <AmountInput
        variant="inline"
        value={raw}
        onInput={setRaw}
        currentCents={row.assignedCents}
        label={`Toegewezen aan ${row.name}`}
        autoFocus
        selectOnFocus
        onSubmit={commit}
        onBlur={commit}
        onCancel={() => { closed.current = true; props.onDone(); }}
      />
    </span>
  );
}
