// Phone layout of the month (DESIGN §6 Budget row, budget.html): a column caption, then per group (stored order,
// name exactly as stored) a header with its Beschikbaar total and a card of budget rows: tile · name ·
// Beschikbaar (amount, or a pill for underfunded/overspent) · 4px bar · data-generated meta line.
// Plus the "Niet gecategoriseerd" envelope and the hidden categories.
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { BudgetCategoryRow, BudgetMonthResponse } from '../../../../shared/types.ts';
import { firstDayOfMonth, lastDayOfMonth } from '../../../../shared/dates.ts';
import { formatCents } from '../../../../shared/money.ts';
import { plural } from '../../lib/format.ts';
import { buildHash } from '../../lib/route.ts';
import { CategoryTile, categoryLabel } from '../CategoryTile.tsx';
import { Icon } from '../icons.tsx';
import { cx, EmptyState } from '../ui.tsx';
import { hiddenRows, progressParts, duePill, rowMeta, type BudgetView, VIEW_LABELS, visibleGroups } from './logic.ts';
import { AvailAmount, BudgetBar, DueTag, MetaLine, rowAriaLabel } from './parts.tsx';

export function BudgetRow(props: {
  row: BudgetCategoryRow;
  month: string;
  editable: boolean;
  dayFraction: number | null;
  showBar: boolean;
  onOpen: (id: number) => void;
  onCover?: (row: BudgetCategoryRow) => void;
  muted?: boolean;
}): JSX.Element {
  const r = props.row;
  const meta = rowMeta(r, { month: props.month, editable: props.editable && !!props.onCover });
  const due = duePill(r, props.month);
  const bar = props.showBar && progressParts(r, props.dayFraction) !== null;
  return (
    <div class={cx('brow', props.muted && 'is-muted-row', !bar && !meta && 'brow-solo')}>
      <CategoryTile name={r.name} color={r.color} />
      <button type="button" class="brow-name" aria-label={rowAriaLabel(r, meta, due)} onClick={() => props.onOpen(r.id)}>
        {categoryLabel(r.name)}
        <DueTag due={due} />
        {r.note && <Icon name="note" size={14} class="brow-note" />}
      </button>
      <AvailAmount row={r} class="brow-amt" />
      {bar && <BudgetBar row={r} dayFraction={props.dayFraction} />}
      {meta && <MetaLine meta={meta} class="brow-meta" onCover={props.onCover ? () => props.onCover?.(r) : undefined} />}
    </div>
  );
}

/** The pseudo-envelope for uncategorised activity on budget accounts (a single-row card above the groups). */
export function UncategorizedRow(props: { m: BudgetMonthResponse; desktop?: boolean }): JSX.Element | null {
  const u = props.m.uncategorized;
  if (u.activityCents === 0 && u.availableCents === 0) return null;
  const href = buildHash('/transactions', { uncategorized: true, from: firstDayOfMonth(props.m.month), to: lastDayOfMonth(props.m.month) });
  const neg = u.availableCents < 0;
  // Laid out like a budget row (title + amount on one line, the meta line under both), so "Zonder categorie"
  // and the pill fit next to each other on a phone; the accent "Indelen" says where the row leads.
  return (
    <a class="card card-1 brow bud-uncat" href={href} aria-label={`Zonder categorie: ${formatCents(u.availableCents)}${u.count > 0 ? `, ${plural(u.count, 'transactie', 'transacties')}` : ''}. Indelen`}>
      <span class="tile tile-uncat" aria-hidden="true">?</span>
      <span class="brow-name">Zonder categorie</span>
      {neg ? (
        <span class="pill pill-neg brow-amt">
          <Icon name="minusCircle" size={14} strokeWidth={2.2} /><span class="amt">{formatCents(u.availableCents)}</span>
        </span>
      ) : <span class={cx('brow-amt amt', u.availableCents === 0 && 'amt-zero')}>{formatCents(u.availableCents)}</span>}
      <span class="brow-meta">{u.count > 0 ? `${plural(u.count, 'transactie', 'transacties')} · ` : ''}<span class="meta-link">Indelen</span></span>
    </a>
  );
}

/** "Categorie │ = tempo t/m vandaag … Beschikbaar"; the pace key only when a row shows the tick. */
export function ColCaption(props: { pace: boolean; right?: string }): JSX.Element {
  return (
    <div class="col-caption" aria-hidden="true">
      <span>Categorie{props.pace && <span class="pace-key"><i />= tempo t/m vandaag</span>}</span>
      <span>{props.right ?? 'Beschikbaar'}</span>
    </div>
  );
}

export function BudgetList(props: {
  m: BudgetMonthResponse;
  view: BudgetView;
  collapsed: number[];
  onToggleGroup: (id: number) => void;
  onOpen: (id: number) => void;
  onCover?: (row: BudgetCategoryRow) => void;
  showBars: boolean;
  editable: boolean;
  dayFraction: number | null;
}): JSX.Element {
  const { m } = props;
  const [showHidden, setShowHidden] = useState(false);
  const groups = visibleGroups(m.groups, props.view);
  const hidden = hiddenRows(m.groups);
  const hiddenTotal = hidden.reduce((s, c) => s + c.availableCents, 0);
  const pace = props.showBars && props.dayFraction !== null
    && groups.some(({ rows }) => rows.some((r) => progressParts(r, props.dayFraction)?.pace != null));

  const rowProps = { month: m.month, editable: props.editable, dayFraction: props.dayFraction, showBar: props.showBars, onOpen: props.onOpen, onCover: props.onCover };
  return (
    <div class="bud-list">
      {groups.length === 0 && (
        props.view === 'all'
          ? <EmptyState icon="tag" title="Nog geen categorieën" actions={<a class="btn-link" href="#/settings/categories">Categorieën beheren</a>}>Maak uitgavencategorieën aan; elke categorie wordt een potje in je budget.</EmptyState>
          : <EmptyState icon="filter" title={`Niets in “${VIEW_LABELS[props.view]}”`}>Geen categorieën die hierbij passen in deze maand.</EmptyState>
      )}
      {groups.length > 0 && <ColCaption pace={pace} />}
      {groups.map(({ group, rows }) => {
        const filtered = props.view !== 'all';
        const open = !props.collapsed.includes(group.id) || filtered;
        return (
          <section class="bud-group" key={group.id} aria-label={group.name}>
            <h3 class="group-head-h">
              <button type="button" class="group-head" aria-expanded={open ? 'true' : 'false'} onClick={() => props.onToggleGroup(group.id)} disabled={filtered}>
                <span class="group-name">{group.name}{!filtered && <Icon name={open ? 'chevronDown' : 'chevronRight'} size={16} />}</span>
                <span class={cx('group-total amt', group.availableCents === 0 && 'amt-zero', group.availableCents < 0 && 'neg')}>{formatCents(group.availableCents)}</span>
              </button>
            </h3>
            {open && (
              rows.length === 0
                ? <p class="bud-group-empty">Geen zichtbare categorieën.</p>
                : <div class="card">{rows.map((r) => <BudgetRow key={r.id} row={r} {...rowProps} />)}</div>
            )}
          </section>
        );
      })}
      {props.view === 'all' && hidden.length > 0 && (
        <section class="bud-group bud-hidden">
          <h3 class="group-head-h">
            <button type="button" class="group-head" aria-expanded={showHidden ? 'true' : 'false'} onClick={() => setShowHidden(!showHidden)}>
              <span class="group-name">Verborgen categorieën ({hidden.length})<Icon name={showHidden ? 'chevronDown' : 'chevronRight'} size={16} /></span>
              <span class={cx('group-total amt', hiddenTotal === 0 && 'amt-zero')}>{formatCents(hiddenTotal)}</span>
            </button>
          </h3>
          {showHidden && <div class="card">{hidden.map((r) => <BudgetRow key={r.id} row={r} {...rowProps} showBar={false} muted />)}</div>}
        </section>
      )}
    </div>
  );
}
