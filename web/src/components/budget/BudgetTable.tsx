// Desktop layout of the month: a table with inline-editable Toegewezen (Enter saves, Esc cancels),
// Activiteit linking to the transactions and the Available pill opening the move/cover sheet.
import type { JSX } from 'preact';
import { useRef, useState } from 'preact/hooks';
import type { BudgetCategoryRow, BudgetMonthResponse } from '../../../../shared/types.ts';
import { firstDayOfMonth, lastDayOfMonth } from '../../../../shared/dates.ts';
import { buildHash } from '../../lib/route.ts';
import { Icon } from '../icons.tsx';
import { Amount, cx, Dot, EmptyState } from '../ui.tsx';
import { setAssigned } from './actions.ts';
import { centsToEdit, evalAssignInput, hiddenRows, type BudgetView, VIEW_LABELS, visibleGroups } from './logic.ts';
import { AmountInput, ProgressBar, RowPill } from './parts.tsx';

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
  showBars: boolean;
}): JSX.Element {
  const { m } = props;
  const [showHidden, setShowHidden] = useState(false);
  const groups = visibleGroups(m.groups, props.view);
  const hidden = hiddenRows(m.groups);
  const range = { from: firstDayOfMonth(m.month), to: lastDayOfMonth(m.month) };
  const isFuture = m.month > m.currentMonth;

  const row = (r: BudgetCategoryRow, muted = false) => {
    const selected = props.selectedId === r.id;
    const editing = props.editingId === r.id && props.editable;
    return (
      <tr key={r.id} id={`bt-${r.id}`} class={cx('bud-trow', selected && 'is-selected', muted && 'is-muted-row')} onClick={() => props.onSelect(r.id)} aria-selected={selected ? 'true' : 'false'}>
        <th scope="row" class="bud-tcat">
          <span class="bud-tname">
            <Dot color={r.color} />
            <span class="truncate">{r.name}</span>
            {r.note && <Icon name="note" size={13} class="muted" label="Heeft een notitie" />}
          </span>
          {props.showBars && <ProgressBar row={r} />}
          {r.hint && <span class={cx('bud-hint', `hint-${r.state}`)}>{r.hint}</span>}
        </th>
        <td class="num bud-tasg" onClick={(e) => { if (props.editable) { e.stopPropagation(); props.onSelect(r.id); props.onEdit(r.id); } }}>
          {editing ? (
            <InlineAssign m={m} row={r} onDone={() => props.onEdit(null)} />
          ) : (
            <button type="button" class="bud-asg-btn" disabled={!props.editable} aria-label={`Toegewezen aan ${r.name} wijzigen`} tabIndex={-1}>
              <Amount cents={r.assignedCents} />
            </button>
          )}
        </td>
        <td class="num">
          {isFuture || r.activityCents === 0 ? <Amount cents={r.activityCents} class={cx(r.activityCents === 0 && 'is-muted')} /> : (
            <a class="bud-act" href={buildHash('/transactions', { categoryId: r.id, ...range })} onClick={(e) => e.stopPropagation()}><Amount cents={r.activityCents} /></a>
          )}
        </td>
        <td class="num bud-tavail">
          <RowPill row={r} onClick={props.editable ? () => props.onPill(r) : undefined} />
        </td>
      </tr>
    );
  };

  return (
    <div class="card card-flush bud-tablecard">
      <table class="table bud-table">
        <thead>
          <tr>
            <th scope="col">Categorie</th>
            <th scope="col" class="num">Toegewezen</th>
            <th scope="col" class="num">Activiteit</th>
            <th scope="col" class="num">Beschikbaar</th>
          </tr>
        </thead>
        {groups.map(({ group, rows }) => {
          const open = !props.collapsed.includes(group.id) || props.view !== 'all';
          return (
            <tbody key={group.id} class="bud-tgroup">
              <tr class="bud-tgroup-head">
                <th scope="rowgroup">
                  <button type="button" class="bud-tgroup-btn" aria-expanded={open ? 'true' : 'false'} onClick={() => props.onToggleGroup(group.id)} disabled={props.view !== 'all'}>
                    <Icon name="chevronDown" size={15} class={cx('bud-caret', !open && 'is-closed')} />
                    <span>{group.name}</span>
                  </button>
                </th>
                <td class="num"><Amount cents={group.assignedCents} /></td>
                <td class="num"><Amount cents={group.activityCents} /></td>
                <td class="num"><Amount cents={group.availableCents} class={cx(group.availableCents < 0 && 'amt-neg')} /></td>
              </tr>
              {open && rows.map((r) => row(r))}
            </tbody>
          );
        })}
        {props.view === 'all' && hidden.length > 0 && (
          <tbody class="bud-tgroup">
            <tr class="bud-tgroup-head">
              <th scope="rowgroup" colSpan={3}>
                <button type="button" class="bud-tgroup-btn" aria-expanded={showHidden ? 'true' : 'false'} onClick={() => setShowHidden(!showHidden)}>
                  <Icon name="chevronDown" size={15} class={cx('bud-caret', !showHidden && 'is-closed')} />
                  <span>Verborgen categorieën ({hidden.length})</span>
                </button>
              </th>
              <td class="num"><Amount cents={hidden.reduce((s, c) => s + c.availableCents, 0)} /></td>
            </tr>
            {showHidden && hidden.map((r) => row(r, true))}
          </tbody>
        )}
      </table>
      {groups.length === 0 && (
        <EmptyState compact icon={props.view === 'all' ? 'tag' : 'filter'} title={props.view === 'all' ? 'Nog geen categorieën' : `Niets in “${VIEW_LABELS[props.view]}”`}>
          {props.view === 'all' ? <a class="link" href="#/settings/categories">Categorieën beheren</a> : 'Geen categorieën die hierbij passen in deze maand.'}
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
    <div class="bud-inline" onClick={(e) => e.stopPropagation()}>
      <AmountInput
        value={raw}
        onInput={setRaw}
        currentCents={row.assignedCents}
        label={`Toegewezen aan ${row.name}`}
        compact
        autoFocus
        selectOnFocus
        onSubmit={commit}
        onBlur={commit}
        onCancel={() => { closed.current = true; props.onDone(); }}
      />
    </div>
  );
}
