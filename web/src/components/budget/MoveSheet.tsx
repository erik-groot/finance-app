// Move money / cover overspending (dekken.html): an action sheet. The anchor is the category the sheet was opened
// for (null = Klaar om toe te wijzen). It suggests the other side (for Dekken: the categories with the most room,
// the first preselected, then Klaar om toe te wijzen), shows Beschikbaar → daarna per option, an amount field and
// a verb button that names the result ("Verplaats € 26,20"). "Andere categorie" opens a searchable list.
import type { JSX } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import type { BudgetMonthResponse } from '../../../../shared/types.ts';
import { formatCents } from '../../../../shared/money.ts';
import { fold } from '../../lib/tx.ts';
import { CategoryTile, categoryLabel } from '../CategoryTile.tsx';
import { Icon } from '../icons.tsx';
import { Button, cx, Segmented, Sheet } from '../ui.tsx';
import { moveMoney } from './actions.ts';
import { categoryNeed, centsToEdit, coverSources, evalAmountExpression, findRow, flatRows, needRows, spentCents } from './logic.ts';
import { AmountInput, AmtText } from './parts.tsx';

export type MoveDir = 'to' | 'from';
export interface MoveRequest { anchorId: number | null; dir: MoveDir; amountCents?: number; cover?: boolean }

const RTA_NAME = 'Klaar om toe te wijzen';

/** Searchable list of budget categories with their Beschikbaar; 'Klaar om toe te wijzen' first unless excluded. */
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
      <div class="search-row" role="search">
        <label class="search">
          <Icon name="search" size={18} />
          <input type="search" placeholder="Zoek een categorie" value={q} aria-label="Zoek een categorie" onInput={(e) => setQ((e.currentTarget as HTMLInputElement).value)} />
        </label>
      </div>
      <div class="catpicker-list" role="listbox" aria-label="Categorieën">
        {showRta && (
          <button type="button" role="option" aria-selected={props.value === null ? 'true' : 'false'} class={cx('pick-row', props.value === null && 'is-on')} onClick={() => props.onPick(null)}>
            <CategoryTile icon="wallet" size={28} />
            <span class="pick-name">{RTA_NAME}</span>
            <span class={cx('pick-amt amt', props.m.readyToAssignCents < 0 && 'neg')}>{formatCents(props.m.readyToAssignCents)}</span>
          </button>
        )}
        {groups.map(({ g, rows }) => (
          <div class="pick-group" key={g.id} role="group" aria-label={g.name}>
            <div class="pick-group-name" aria-hidden="true">{g.name}</div>
            {rows.map((c) => (
              <button type="button" role="option" key={c.id} aria-selected={props.value === c.id ? 'true' : 'false'} class={cx('pick-row', props.value === c.id && 'is-on')} onClick={() => props.onPick(c.id)}>
                <CategoryTile name={c.name} color={c.color} size={28} />
                <span class="pick-name">{categoryLabel(c.name)}</span>
                <span class={cx('pick-amt amt', c.availableCents < 0 && 'neg', c.availableCents === 0 && 'amt-zero')}>{formatCents(c.availableCents)}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
      {groups.length === 0 && !showRta && <p class="pick-empty">Geen categorie gevonden voor “{q}”.</p>}
    </div>
  );
}

function nameOf(m: BudgetMonthResponse, id: number | null): string {
  if (id === null) return RTA_NAME;
  return findRow(m, id)?.name ?? 'categorie';
}
const availOf = (m: BudgetMonthResponse, id: number | null) => (id === null ? m.readyToAssignCents : findRow(m, id)?.availableCents ?? 0);

/** One option: tile · name + reason · Beschikbaar → daarna · radio. */
function Choice(props: { m: BudgetMonthResponse; id: number | null; on: boolean; delta: number; reason?: JSX.Element | string | null; warn?: boolean; onPick: () => void }): JSX.Element {
  const row = props.id === null ? null : findRow(props.m, props.id);
  const before = availOf(props.m, props.id);
  const after = before + props.delta;
  return (
    <button type="button" role="radio" aria-checked={props.on ? 'true' : 'false'} class={cx('row choice', props.on && 'is-on')} onClick={props.onPick}>
      {row ? <CategoryTile name={row.name} color={row.color} /> : <CategoryTile icon="wallet" />}
      <span class="row-main">
        <span class="row-title">{row ? categoryLabel(row.name) : RTA_NAME}</span>
        {props.reason && <span class={cx('row-meta', props.warn && 'meta-warn')}>{props.reason}</span>}
      </span>
      <span class="row-trail">
        <span class={cx('row-amt amt', before < 0 && 'neg', before === 0 && 'amt-zero')}>{formatCents(before)}</span>
        <span class={cx('row-note amt', after < 0 && 'neg')}>→ {formatCents(after)}</span>
      </span>
      <span class="radio" aria-hidden="true"><Icon name="check" size={14} /></span>
    </button>
  );
}

/** The sheet body; keyed by the caller so it resets for every new request. */
function MoveForm(props: { m: BudgetMonthResponse; req: MoveRequest; onDone: (fresh: BudgetMonthResponse) => void }): JSX.Element {
  const { m, req } = props;
  const anchor = req.anchorId === null ? null : findRow(m, req.anchorId);
  const [dir, setDir] = useState<MoveDir>(req.dir);
  const needCents = req.amountCents && req.amountCents > 0 ? req.amountCents : null;

  // Suggestions for the other side.
  const sources = useMemo(() => coverSources(m.groups, req.anchorId, needCents ?? 0), [m, req.anchorId, needCents]);
  const targets = useMemo(() => needRows(m.groups).filter((r) => r.id !== req.anchorId && r.availableCents >= 0).slice(0, 2), [m, req.anchorId]);
  const defaultOther = (): number | null | undefined => {
    if (req.dir === 'from') return req.anchorId === null ? targets[0]?.id : null;
    if (sources[0]) return sources[0].row.id;
    if (req.anchorId !== null && m.readyToAssignCents > 0) return null;
    return undefined;
  };
  const [other, setOther] = useState<number | null | undefined>(defaultOther);
  const initialAmount = (o: number | null | undefined): string => {
    if (!needCents) return '';
    // Dekken from a category with less room than the shortfall: take what is there.
    if (dir === 'to' && o !== undefined && o !== null) {
      const room = availOf(m, o);
      if (room > 0 && room < needCents) return centsToEdit(room);
    }
    return centsToEdit(needCents);
  };
  const [raw, setRaw] = useState(() => initialAmount(other));
  const [touched, setTouched] = useState(false);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const amount = raw.trim() === '' ? null : evalAmountExpression(raw);
  const amt = amount !== null && amount > 0 ? amount : 0;

  const pick = (id: number | null) => {
    setOther(id);
    setPicking(false);
    setError(null);
    if (!touched) setRaw(initialAmount(id));
  };

  const from = dir === 'to' ? other : req.anchorId;
  const to = dir === 'to' ? req.anchorId : other;

  const submit = async (e?: Event) => {
    e?.preventDefault();
    if (amount === null || amount <= 0) { setError('Vul een bedrag groter dan nul in'); return; }
    if (other === undefined) { setError(dir === 'to' ? 'Kies waar het geld vandaan komt' : 'Kies waar het geld naartoe gaat'); return; }
    if (from === to) { setError('Kies een andere categorie'); return; }
    setBusy(true);
    setError(null);
    const label = from === null
      ? `${formatCents(amount)} toegewezen aan ${nameOf(m, to ?? null)}`
      : to === null
        ? `${formatCents(amount)} terug naar Klaar om toe te wijzen`
        : `${formatCents(amount)} van ${nameOf(m, from ?? null)} naar ${nameOf(m, to ?? null)}`;
    const fresh = await moveMoney(m.month, from ?? null, to ?? null, amount, label, { onError: setError });
    setBusy(false);
    if (fresh) props.onDone(fresh);
  };

  // Options shown as radio rows (the picked "other" category joins them when it is not a suggestion).
  // Each shows its Beschikbaar before and after the move with the amount in the field.
  const delta = dir === 'to' ? -amt : amt;
  const suggested: Array<{ id: number | null; reason: string | JSX.Element | null; warn?: boolean }> = [];
  if (dir === 'to') {
    sources.forEach((s, i) => {
      const after = s.row.availableCents - amt;
      suggested.push({
        id: s.row.id,
        reason: after < 0 ? 'Te weinig voor dit bedrag' : i === 0 ? 'Meeste ruimte over' : categoryNeed(s.row) > 0 ? 'Heeft zelf nog geld nodig' : null,
        warn: after < 0 || categoryNeed(s.row) > 0,
      });
    });
    if (req.anchorId !== null && m.readyToAssignCents > 0) suggested.push({ id: null, reason: null });
  } else {
    if (req.anchorId !== null) suggested.push({ id: null, reason: 'Terug om opnieuw te verdelen' });
    targets.forEach((r) => suggested.push({ id: r.id, reason: <>Nog <span class="amt">{formatCents(categoryNeed(r))}</span> nodig</> }));
  }
  if (other !== undefined && !suggested.some((s) => s.id === other)) suggested.push({ id: other, reason: null });

  const anchorName = req.anchorId === null ? RTA_NAME : categoryLabel(anchor?.name ?? '');
  const anchorAvail = availOf(m, req.anchorId);
  let foot: JSX.Element | null = null;
  if (amt > 0 && req.cover && anchorAvail < 0) {
    const left = anchorAvail + amt;
    foot = left >= 0
      ? <>Dekt het hele tekort: {anchorName} komt op <span class="amt">{formatCents(left)}</span>.</>
      : <>Dekt <span class="amt">{formatCents(amt)}</span> van het tekort; {anchorName} blijft op <span class="amt">{formatCents(left)}</span>.</>;
  } else if (amt > 0 && other !== undefined) {
    const src = dir === 'to' ? other : req.anchorId;
    const srcAfter = availOf(m, src) - amt;
    const srcName = src === null ? RTA_NAME : categoryLabel(nameOf(m, src));
    foot = srcAfter < 0
      ? <span class="meta-warn">{srcName} komt dan op <span class="amt">{formatCents(srcAfter)}</span>.</span>
      : <>{srcName} houdt <span class="amt">{formatCents(srcAfter)}</span> over.</>;
  }

  return (
    <form class="move-form" onSubmit={submit}>
      <div class="card card-1 row move-anchor">
        {anchor ? <CategoryTile name={anchor.name} color={anchor.color} /> : <CategoryTile icon="wallet" />}
        <span class="row-main">
          <span class="row-line">
            <span class="row-title">{anchorName}</span>
            {anchorAvail < 0
              ? <span class="pill pill-neg"><Icon name="minusCircle" size={14} strokeWidth={2.2} /><span class="amt">{formatCents(anchorAvail)}</span></span>
              : <span class="row-amt amt">{formatCents(anchorAvail)}</span>}
          </span>
          <span class="row-meta">
            {anchor
              ? spentCents(anchor) > 0
                ? <><span class="amt">{formatCents(spentCents(anchor))}</span> van <span class="amt">{formatCents(anchor.carryCents + anchor.assignedCents)}</span> uitgegeven</>
                : 'Beschikbaar'
              : anchorAvail < 0 ? 'Meer toegewezen dan je hebt' : 'Nog te verdelen'}
          </span>
        </span>
      </div>

      {req.anchorId !== null && !req.cover && (
        <Segmented<MoveDir>
          block
          label="Richting"
          value={dir}
          onChange={(d) => { setDir(d); setOther(d === 'from' ? null : sources[0]?.row.id ?? (m.readyToAssignCents > 0 ? null : undefined)); setPicking(false); }}
          options={[{ value: 'to', label: 'Geld erbij' }, { value: 'from', label: 'Geld eraf' }]}
          class="move-dir"
        />
      )}

      <div class="sh-sec"><h3>{dir === 'to' ? 'Haal het geld uit' : 'Zet het geld in'}</h3><span>Beschikbaar → daarna</span></div>
      <section class="card" role="radiogroup" aria-label={dir === 'to' ? 'Haal het geld uit' : 'Zet het geld in'}>
        {suggested.map((s) => (
          <Choice key={String(s.id)} m={m} id={s.id} on={other === s.id} delta={delta} reason={s.reason} warn={s.warn} onPick={() => pick(s.id)} />
        ))}
        <button type="button" class="row more-row" aria-expanded={picking ? 'true' : 'false'} onClick={() => setPicking(!picking)}>
          <CategoryTile icon="list" />
          <span class="row-main"><span class="row-title">Andere categorie</span></span>
          <span class="row-chev" aria-hidden="true"><Icon name={picking ? 'chevronDown' : 'chevronRight'} size={18} /></span>
        </button>
      </section>
      {picking && <BudgetCategoryPicker m={m} value={other} onPick={pick} excludeId={req.anchorId} includeRta={req.anchorId !== null} />}

      <div class="sh-sec"><h3>Bedrag</h3></div>
      <AmountInput variant="capsule" fieldLabel="Verplaatsen" label="Bedrag om te verplaatsen" value={raw} onInput={(v) => { setRaw(v); setTouched(true); }} selectOnFocus onSubmit={() => void submit()} />
      {foot && <p class="cfield-foot">{foot}</p>}
      {error && <p class="field-error" role="alert"><Icon name="alert" size={14} /> <AmtText text={error} /></p>}

      <div class="sh-actions">
        <Button type="submit" variant="ink" size="lg" busy={busy} disabled={amt <= 0 || other === undefined}>
          {amt > 0 ? <>Verplaats <span class="amt">{formatCents(amt)}</span></> : 'Verplaatsen'}
        </Button>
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

  const title = !cur ? '' : cur.cover ? 'Overbesteding dekken' : cur.anchorId === null ? 'Te veel toegewezen oplossen' : 'Geld verplaatsen';
  return (
    <Sheet open={!!cur && !!m} onClose={props.onClose} title={title} class="sheet-action">
      {cur && m && <MoveForm key={`${cur.anchorId}:${step?.n}`} m={m} req={cur} onDone={done} />}
    </Sheet>
  );
}
