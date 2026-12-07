// Assign mode (YNAB's Nov 2026 flow): RTA counts down at the top, Automatisch with a preview, per group
// "Groep vullen", per category '+ € X' / 'Helft' / an amount, and auto-advance to the next category in need.
import type { JSX } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { AutoAssignStrategy, BudgetCategoryRow, BudgetMonthResponse } from '../../../../shared/types.ts';
import { errorMessage } from '../../api.ts';
import { fmtMonth } from '../../lib/format.ts';
import { Icon } from '../icons.tsx';
import { CategoryTile, categoryLabel } from '../CategoryTile.tsx';
import { Amount, Button, cx, IconButton, Segmented, Sheet } from '../ui.tsx';
import { autoAssign, setAssigned, undo } from './actions.ts';
import { AutoMenu, AutoPreview } from './AutoAssign.tsx';
import { categoryNeed, centsToEdit, evalAssignInput, flatRows, groupNeed, halfNeed, nextNeedId, rtaState } from './logic.ts';
import { AmountInput, AmtText, AvailAmount, Eur } from './parts.tsx';
import { scrollBehavior } from './useBudget.ts';

type Filter = 'need' | 'all';

export function AssignMode(props: { open: boolean; onClose: () => void; m: BudgetMonthResponse | undefined }): JSX.Element {
  const m = props.m;
  const rta = m?.readyToAssignCents ?? 0;
  return (
    <Sheet
      open={props.open && !!m}
      onClose={props.onClose}
      wide
      title="Toewijzen"
      subtitle={m ? (
        <span class={cx('as-countdown', `as-${rtaState(rta)}`)} aria-live="polite">
          <span>{rta < 0 ? 'Te veel toegewezen in ' : 'Nog toe te wijzen in '}{fmtMonth(m.month)}</span>
          <Amount cents={Math.abs(rta)} />
        </span>
      ) : undefined}
      footer={
        <>
          <IconButton icon="undo" label="Laatste wijziging ongedaan maken" onClick={() => void undo()} />
          <span class="grow" />
          <Button variant="primary" icon="check" onClick={props.onClose}>Klaar</Button>
        </>
      }
    >
      {m && <AssignBody key={m.month} m={m} onClose={props.onClose} />}
    </Sheet>
  );
}

function AssignBody(props: { m: BudgetMonthResponse; onClose: () => void }): JSX.Element {
  const { m } = props;
  const all = useMemo(() => flatRows(m.groups), [m]);
  const anyNeed = all.some((r) => categoryNeed(r) > 0);
  const [filter, setFilter] = useState<Filter>(anyNeed ? 'need' : 'all');
  const [activeId, setActiveId] = useState<number | null>(() => nextNeedId(all, null) ?? all[0]?.id ?? null);
  const [kept, setKept] = useState<number | null>(null); // keeps the row just assigned visible in the 'need' filter
  const [auto, setAuto] = useState<'menu' | AutoAssignStrategy | null>(null);
  const [busyGroup, setBusyGroup] = useState<number | null>(null);
  // A failure is shown inline where it happened (a toast would sit behind the keyboard while the amount field has
  // focus): `row-<id>` under that category, `group-<id>` under the group head.
  const [error, setError] = useState<{ at: string; text: string } | null>(null);

  useEffect(() => {
    if (activeId === null) return;
    const el = document.getElementById(`as-${activeId}`);
    el?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
  }, [activeId]);

  const groups = m.groups
    .map((g) => ({ g, rows: g.categories.filter((c) => !c.hidden && (filter === 'all' || categoryNeed(c) > 0 || c.id === activeId || c.id === kept)) }))
    .filter((x) => x.rows.length > 0);

  const assign = async (row: BudgetCategoryRow, value: number | null) => {
    if (value === null) { setError({ at: `row-${row.id}`, text: 'Dat bedrag begrijp ik niet. Gebruik bijvoorbeeld 250 of +25.' }); return; }
    setError(null);
    setKept(row.id);
    const fresh = await setAssigned(m, row.id, value, row.name, { onError: (text) => setError({ at: `row-${row.id}`, text }) });
    if (!fresh) return;
    const next = nextNeedId(flatRows(fresh.groups), row.id);
    setActiveId(next ?? row.id);
  };

  const fillGroup = async (groupId: number, ids: number[]) => {
    setBusyGroup(groupId);
    setError(null);
    try {
      await autoAssign(m.month, 'underfunded', { categoryIds: ids });
    } catch (err) {
      setError({ at: `group-${groupId}`, text: errorMessage(err) });
    } finally {
      setBusyGroup(null);
    }
  };

  if (auto === 'menu') {
    return (
      <div class="as-auto">
        <p class="muted small">Kies hoe je automatisch wilt toewijzen. Je ziet eerst wat er verandert.</p>
        <AutoMenu m={m} onPick={setAuto} strategies={['underfunded', 'assigned_last_month', 'spent_last_month', 'average_assigned', 'average_spent', 'reduce_overfunding']} />
        <div class="form-actions"><Button small onClick={() => setAuto(null)}>Terug</Button></div>
      </div>
    );
  }
  if (auto) {
    return <div class="as-auto"><AutoPreview m={m} strategy={auto} onApplied={() => setAuto(null)} onCancel={() => setAuto('menu')} /></div>;
  }

  // Everything that needs money: target shortfalls and overspent categories. Not called "Nog nodig": on the budget
  // screen that is the segment for target shortfalls only (its badge would not match this count).
  const needCount = all.filter((r) => categoryNeed(r) > 0).length;
  return (
    <div class="as-body">
      <div class="as-tools">
        <Segmented<Filter>
          small
          label="Toon"
          value={filter}
          onChange={setFilter}
          options={[{ value: 'need', label: `Tekort (${needCount})` }, { value: 'all', label: 'Alles' }]}
        />
        <Button small icon="wand" onClick={() => setAuto('menu')}>Automatisch</Button>
      </div>
      {m.readyToAssignCents === 0 && <p class="as-done"><Icon name="checkCircle" size={18} /> Alles toegewezen. Elke euro heeft een taak.</p>}
      {groups.length === 0 && (
        <p class="muted center pad">{filter === 'need' ? 'Geen categorieën met een tekort.' : 'Geen categorieën.'}</p>
      )}
      {groups.map(({ g, rows }) => {
        const need = groupNeed(g);
        const ids = g.categories.filter((c) => !c.hidden && categoryNeed(c) > 0).map((c) => c.id);
        return (
          <section class="as-group" key={g.id}>
            <header class="as-group-head">
              <span class="as-group-name">{g.name}</span>
              {ids.length > 1 && m.readyToAssignCents >= need && (
                <Button small variant="ghost" icon="plus" busy={busyGroup === g.id} onClick={() => void fillGroup(g.id, ids)}>Groep vullen <Eur cents={need} /></Button>
              )}
            </header>
            {error?.at === `group-${g.id}` && <InlineError text={error.text} />}
            <div class="as-rows">
              {rows.map((r) => (
                <AssignRow key={r.id} row={r} error={error?.at === `row-${r.id}` ? error.text : null} active={r.id === activeId} onActivate={() => { setError(null); setActiveId(r.id); }} onAssign={(v) => void assign(r, v)} onSkip={() => setActiveId(nextNeedId(flatRows(m.groups), r.id))} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function InlineError(props: { text: string }): JSX.Element {
  return <p class="field-error as-error" role="alert"><Icon name="alert" size={14} /> <AmtText text={props.text} /></p>;
}

function AssignRow(props: { row: BudgetCategoryRow; error: string | null; active: boolean; onActivate: () => void; onAssign: (v: number | null) => void; onSkip: () => void }): JSX.Element {
  const r = props.row;
  const need = categoryNeed(r);
  const half = halfNeed(need);
  const [raw, setRaw] = useState(centsToEdit(r.assignedCents));
  useEffect(() => { setRaw(centsToEdit(r.assignedCents)); }, [r.assignedCents, props.active]);
  const value = evalAssignInput(raw, r.assignedCents);
  return (
    <div id={`as-${r.id}`} class={cx('as-row', props.active && 'is-active')}>
      <div class="as-row-main">
        <button type="button" class="as-row-btn" onClick={props.onActivate} aria-expanded={props.active ? 'true' : 'false'}>
          <CategoryTile name={r.name} color={r.color} size={28} />
          <span class="grow as-row-text">
            <span class="block as-name">{categoryLabel(r.name)}</span>
            <small class={cx('hint', need > 0 && `hint-${r.state}`)}>
              {need > 0 ? <><Eur cents={need} /> nodig</> : r.hint ? <AmtText text={r.hint} /> : <>Toegewezen <Eur cents={r.assignedCents} /></>}
            </small>
          </span>
        </button>
        {need > 0 && !props.active && (
          <button type="button" class="quick-chip is-primary as-plus" onClick={() => props.onAssign(r.assignedCents + need)}><span>+ <Eur cents={need} /></span></button>
        )}
        <AvailAmount row={r} class="as-avail" />
      </div>
      {props.active && (
        <div class="as-controls">
          <div class="as-input">
            <AmountInput value={raw} onInput={setRaw} currentCents={r.assignedCents} label={`Toegewezen aan ${r.name}`} compact onSubmit={() => props.onAssign(value)} selectOnFocus />
            <Button small variant="primary" onClick={() => props.onAssign(value)} disabled={value === r.assignedCents}>Opslaan</Button>
          </div>
          <div class="quick-chips">
            {need > 0 && <button type="button" class="quick-chip is-primary" onClick={() => props.onAssign(r.assignedCents + need)}><span>+ <Eur cents={need} /></span></button>}
            {need > 1 && <button type="button" class="quick-chip" onClick={() => props.onAssign(r.assignedCents + half)}><span>Helft (+ <Eur cents={half} />)</span></button>}
            <button type="button" class="quick-chip" onClick={props.onSkip}>Volgende <Icon name="chevronRight" size={14} /></button>
          </div>
        </div>
      )}
      {props.error && <InlineError text={props.error} />}
    </div>
  );
}
