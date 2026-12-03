// Phone layout of the month: one card per group (collapsible, with the group's Beschikbaar), rows with
// Dot + name + Available pill + progress bar + hint, the "Niet gecategoriseerd" envelope and hidden categories.
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { BudgetCategoryRow, BudgetMonthResponse } from '../../../../shared/types.ts';
import { firstDayOfMonth, lastDayOfMonth } from '../../../../shared/dates.ts';
import { plural } from '../../lib/format.ts';
import { buildHash } from '../../lib/route.ts';
import { Icon } from '../icons.tsx';
import { Amount, cx, Dot, EmptyState } from '../ui.tsx';
import { hiddenRows, type BudgetView, VIEW_LABELS, visibleGroups } from './logic.ts';
import { EnvPill, ProgressBar, RowPill } from './parts.tsx';

export function CategoryRowButton(props: { row: BudgetCategoryRow; onOpen: (id: number) => void; showBar: boolean; muted?: boolean }): JSX.Element {
  const r = props.row;
  return (
    <button type="button" class={cx('bud-row', props.muted && 'is-muted-row')} onClick={() => props.onOpen(r.id)}>
      <span class="bud-row-top">
        <Dot color={r.color} />
        <span class="bud-name truncate">{r.name}</span>
        {r.note && <Icon name="note" size={13} class="muted bud-note-icon" label="Heeft een notitie" />}
        <RowPill row={r} />
      </span>
      {props.showBar && <ProgressBar row={r} />}
      {r.hint && <span class={cx('bud-hint', `hint-${r.state}`)}>{r.hint}</span>}
    </button>
  );
}

/** The pseudo-envelope for uncategorised activity on budget accounts. */
export function UncategorizedRow(props: { m: BudgetMonthResponse }): JSX.Element | null {
  const u = props.m.uncategorized;
  if (u.activityCents === 0 && u.availableCents === 0) return null;
  const href = buildHash('/transactions', { uncategorized: true, from: firstDayOfMonth(props.m.month), to: lastDayOfMonth(props.m.month) });
  const state = u.availableCents < 0 ? 'overspent' : u.availableCents > 0 ? 'funded' : 'zero';
  return (
    <a class="bud-uncat" href={href}>
      <span class="bud-uncat-icon" aria-hidden="true"><Icon name="alert" size={16} /></span>
      <span class="grow">
        <span class="block bud-name">Niet gecategoriseerd</span>
        <small class="hint">{u.count > 0 ? `${plural(u.count, 'transactie', 'transacties')} zonder categorie` : 'Zonder categorie'} · nu indelen</small>
      </span>
      <EnvPill cents={u.availableCents} state={state} />
      <Icon name="chevronRight" size={16} class="muted" />
    </a>
  );
}

export function BudgetList(props: {
  m: BudgetMonthResponse;
  view: BudgetView;
  collapsed: number[];
  onToggleGroup: (id: number) => void;
  onOpen: (id: number) => void;
  showBars: boolean;
}): JSX.Element {
  const { m } = props;
  const [showHidden, setShowHidden] = useState(false);
  const groups = visibleGroups(m.groups, props.view);
  const hidden = hiddenRows(m.groups);
  const hiddenTotal = hidden.reduce((s, c) => s + c.availableCents, 0);

  return (
    <div class="bud-list">
      {props.view === 'all' && <UncategorizedRow m={m} />}
      {groups.length === 0 && (
        props.view === 'all'
          ? <EmptyState compact icon="tag" title="Nog geen categorieën" actions={<a class="btn btn-secondary btn-sm" href="#/settings/categories">Categorieën beheren</a>}>Maak uitgavencategorieën aan; elke categorie wordt een potje in je budget.</EmptyState>
          : <EmptyState compact icon="filter" title={`Niets in “${VIEW_LABELS[props.view]}”`}>Geen categorieën die hierbij passen in deze maand.</EmptyState>
      )}
      {groups.map(({ group, rows }) => {
        const open = !props.collapsed.includes(group.id) || props.view !== 'all';
        return (
          <section class="card card-flush bud-group" key={group.id}>
            <button type="button" class="bud-group-head" aria-expanded={open ? 'true' : 'false'} onClick={() => props.onToggleGroup(group.id)} disabled={props.view !== 'all'}>
              <Icon name="chevronDown" size={16} class={cx('bud-caret', !open && 'is-closed')} />
              <span class="bud-group-name truncate">{group.name}</span>
              <span class="bud-group-total">
                <small>Beschikbaar</small>
                <Amount cents={group.availableCents} class={cx(group.availableCents < 0 && 'amt-neg')} />
              </span>
            </button>
            {open && (
              <div class="bud-rows">
                {rows.length === 0 ? <p class="muted small pad">Geen zichtbare categorieën.</p> : rows.map((r) => <CategoryRowButton key={r.id} row={r} onOpen={props.onOpen} showBar={props.showBars} />)}
              </div>
            )}
          </section>
        );
      })}
      {props.view === 'all' && hidden.length > 0 && (
        <section class={cx('bud-hidden', showHidden && 'card card-flush')}>
          <button type="button" class="bud-hidden-toggle" aria-expanded={showHidden ? 'true' : 'false'} onClick={() => setShowHidden(!showHidden)}>
            <Icon name={showHidden ? 'eye' : 'eyeOff'} size={16} />
            <span class="grow">Verborgen categorieën ({hidden.length}) · <Amount cents={hiddenTotal} /></span>
            <Icon name="chevronDown" size={16} class={cx('bud-caret', !showHidden && 'is-closed')} />
          </button>
          {showHidden && <div class="bud-rows">{hidden.map((r) => <CategoryRowButton key={r.id} row={r} onOpen={props.onOpen} showBar={false} muted />)}</div>}
        </section>
      )}
    </div>
  );
}
