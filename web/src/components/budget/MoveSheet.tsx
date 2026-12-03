// Move money / cover overspending. The anchor is the category the sheet was opened for (null = Klaar om toe
// te wijzen); the picker chooses the other side and shows each category's Beschikbaar.
import type { JSX } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import type { BudgetCategoryRow, BudgetMonthResponse } from '../../../../shared/types.ts';
import { formatCents } from '../../../../shared/money.ts';
import { fmtMonth } from '../../lib/format.ts';
import { fold } from '../../lib/tx.ts';
import { Icon } from '../icons.tsx';
import { Amount, Button, cx, Dot, Field, Segmented, Sheet } from '../ui.tsx';
import { moveMoney } from './actions.ts';
import { centsToEdit, evalAmountExpression, findRow, flatRows } from './logic.ts';
import { AmountInput } from './parts.tsx';

export type MoveDir = 'to' | 'from';
export interface MoveRequest { anchorId: number | null; dir: MoveDir; amountCents?: number; cover?: boolean }

const RTA_NAME = 'Klaar om toe te wijzen';

/** Picker of budget categories with their Beschikbaar; 'Klaar om toe te wijzen' first unless excluded. */
export function BudgetCategoryPicker(props: {
  m: BudgetMonthResponse;
  value: number | null | undefined;      // undefined = nothing picked, null = RTA
  onPick: (id: number | null) => void;
  excludeId?: number | null;             // the anchor (null excludes RTA)
  includeRta?: boolean;
}): JSX.Element {
  const [q, setQ] = useState('');
  const query = fold(q);
  const groups = useMemo(() => props.m.groups
    .map((g) => ({ g, rows: g.categories.filter((c) => c.id !== props.excludeId && (!c.hidden || c.availableCents !== 0) && (query === '' || fold(c.name).includes(query) || fold(g.name).includes(query))) }))
    .filter((x) => x.rows.length > 0), [props.m, props.excludeId, query]);
  const showRta = props.includeRta !== false && props.excludeId !== null && (query === '' || fold(RTA_NAME).includes(query));
  return (
    <div class="catpicker">
      <div class="search-field">
        <Icon name="search" size={18} />
        <input type="search" class="input" placeholder="Zoek een categorie" value={q} aria-label="Zoek een categorie" onInput={(e) => setQ((e.currentTarget as HTMLInputElement).value)} />
      </div>
      <div class="catpicker-list" role="listbox" aria-label="Categorieën">
        {showRta && (
          <button type="button" role="option" aria-selected={props.value === null ? 'true' : 'false'} class={cx('cat-option', 'bud-pick', props.value === null && 'is-selected')} onClick={() => props.onPick(null)}>
            <span class="bud-pick-rta" aria-hidden="true"><Icon name="coinStack" size={14} /></span>
            <span class="grow">{RTA_NAME}</span>
            <Amount cents={props.m.readyToAssignCents} class={cx('bud-pick-amt', props.m.readyToAssignCents < 0 && 'amt-neg')} />
          </button>
        )}
        {groups.map(({ g, rows }) => (
          <div class="cat-group" key={g.id} role="group" aria-label={g.name}>
            <div class="cat-group-name">{g.name}</div>
            {rows.map((c) => (
              <button type="button" role="option" key={c.id} aria-selected={props.value === c.id ? 'true' : 'false'} class={cx('cat-option', 'bud-pick', props.value === c.id && 'is-selected')} onClick={() => props.onPick(c.id)}>
                <Dot color={c.color} />
                <span class="grow truncate">{c.name}</span>
                <Amount cents={c.availableCents} class={cx('bud-pick-amt', c.availableCents < 0 && 'amt-neg', c.availableCents === 0 && 'is-muted')} />
              </button>
            ))}
          </div>
        ))}
        {groups.length === 0 && !showRta && <p class="muted pad">Geen categorie gevonden voor “{q}”.</p>}
      </div>
    </div>
  );
}

function nameOf(m: BudgetMonthResponse, id: number | null): string {
  if (id === null) return RTA_NAME;
  return findRow(m, id)?.name ?? 'categorie';
}

/** The sheet body; keyed by the caller so it resets for every new request. */
function MoveForm(props: { m: BudgetMonthResponse; req: MoveRequest; onDone: (fresh: BudgetMonthResponse) => void; onClose: () => void }): JSX.Element {
  const { m, req } = props;
  const anchor = req.anchorId === null ? null : findRow(m, req.anchorId);
  const [dir, setDir] = useState<MoveDir>(req.dir);
  const [raw, setRaw] = useState(req.amountCents && req.amountCents > 0 ? centsToEdit(req.amountCents) : '');
  const amount = raw.trim() === '' ? null : evalAmountExpression(raw);
  const defaultOther = (): number | null | undefined => {
    if (req.anchorId === null) return undefined;
    if (req.dir === 'to' && req.amountCents && m.readyToAssignCents >= req.amountCents) return null;
    if (req.dir === 'from') return null;
    return undefined;
  };
  const [other, setOther] = useState<number | null | undefined>(defaultOther);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const anchorName = nameOf(m, req.anchorId);

  const submit = async (e?: Event) => {
    e?.preventDefault();
    if (amount === null || amount <= 0) { setError('Vul een bedrag groter dan nul in'); return; }
    if (other === undefined) { setError(dir === 'to' ? 'Kies waar het geld vandaan komt' : 'Kies waar het geld naartoe gaat'); return; }
    const from = dir === 'to' ? other : req.anchorId;
    const to = dir === 'to' ? req.anchorId : other;
    if (from === to) { setError('Kies een andere categorie'); return; }
    setBusy(true);
    setError(null);
    const label = from === null
      ? `${formatCents(amount)} toegewezen aan ${nameOf(m, to)}`
      : to === null
        ? `${formatCents(amount)} terug naar Klaar om toe te wijzen`
        : `${formatCents(amount)} van ${nameOf(m, from)} naar ${nameOf(m, to)}`;
    const fresh = await moveMoney(m.month, from, to, amount, label);
    setBusy(false);
    if (fresh) props.onDone(fresh);
  };

  const otherRow: BudgetCategoryRow | null = other === undefined || other === null ? null : findRow(m, other);
  return (
    <form class="form move-form" onSubmit={submit}>
      {anchor && (
        <div class="move-anchor">
          <Dot color={anchor.color} />
          <span class="grow truncate">{anchor.name}</span>
          <span class="muted small">Beschikbaar</span>
          <Amount cents={anchor.availableCents} class={cx(anchor.availableCents < 0 && 'amt-neg')} />
        </div>
      )}
      {req.anchorId !== null && (
        <Segmented<MoveDir>
          label="Richting"
          value={dir}
          onChange={(d) => { setDir(d); if (other === req.anchorId) setOther(undefined); }}
          options={[{ value: 'to', label: `Naar ${anchorName}` }, { value: 'from', label: `Uit ${anchorName}` }]}
        />
      )}
      <Field label="Bedrag">
        <AmountInput value={raw} onInput={setRaw} label="Bedrag" autoFocus={!req.amountCents} selectOnFocus onSubmit={() => void submit()} />
      </Field>
      <div class="field">
        <span class="field-label">
          {dir === 'to' ? 'Van' : 'Naar'}
          {other !== undefined && <span class="move-picked"> · {other === null ? RTA_NAME : otherRow?.name}</span>}
        </span>
        <BudgetCategoryPicker m={m} value={other} onPick={setOther} excludeId={req.anchorId} />
      </div>
      {error && <p class="field-error" role="alert"><Icon name="alert" size={14} /> {error}</p>}
      <div class="form-actions">
        <Button onClick={props.onClose}>Annuleren</Button>
        <Button type="submit" variant="primary" busy={busy} icon="swap">Verplaatsen</Button>
      </div>
    </form>
  );
}

/** Move sheet. With `cover`, it walks through every overspent category (YNAB's "Dekken" flow). */
export function MoveSheet(props: { m: BudgetMonthResponse | undefined; req: MoveRequest | null; onClose: () => void }): JSX.Element {
  // Later steps of the cover flow override the request the sheet was opened with.
  const [override, setOverride] = useState<{ base: MoveRequest; req: MoveRequest; n: number } | null>(null);
  const step = props.req ? (override && override.base === props.req ? override : { base: props.req, req: props.req, n: 0 }) : null;
  const m = props.m;
  const cur = step?.req ?? null;

  const done = (fresh: BudgetMonthResponse) => {
    if (cur?.cover) {
      const next = flatRows(fresh.groups, true).find((r) => r.availableCents < 0);
      if (next) {
        if (props.req) setOverride({ base: props.req, req: { anchorId: next.id, dir: 'to', amountCents: -next.availableCents, cover: true }, n: (step?.n ?? 0) + 1 });
        return;
      }
    }
    props.onClose();
  };

  const anchor = cur && m && cur.anchorId !== null ? findRow(m, cur.anchorId) : null;
  const title = !cur ? '' : cur.cover ? 'Overbesteding dekken' : cur.anchorId === null ? 'Te veel toegewezen oplossen' : 'Geld verplaatsen';
  const subtitle = cur?.cover && anchor ? `${anchor.name}: ${formatCents(anchor.availableCents)}` : cur?.anchorId === null ? 'Haal geld terug uit een categorie' : m ? fmtMonth(m.month) : undefined;
  return (
    <Sheet open={!!cur && !!m} onClose={props.onClose} title={title} subtitle={subtitle}>
      {cur && m && <MoveForm key={`${cur.anchorId}:${step?.n}`} m={m} req={cur} onDone={done} onClose={props.onClose} />}
    </Sheet>
  );
}
