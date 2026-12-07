// Category details (categorie.html, desktop-budget.html inspector): the body of the category sheet (phone, an
// edit sheet confirmed with "Gereed") and the inspector cards (desktop). Hero (tile, name, Beschikbaar, pill),
// breakdown, Toewijzen (capsule field with arithmetic + quick amounts that say what a tap does), the target with a
// progress ring, this month's activity and the note.
import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { BudgetCategoryRow, BudgetMonthResponse, Target, Transaction, TransactionListResponse } from '../../../../shared/types.ts';
import { addDays, addMonths, daysBetween, firstDayOfMonth, lastDayOfMonth } from '../../../../shared/dates.ts';
import { formatCents } from '../../../../shared/money.ts';
import { apiPath, errorMessage, useQuery } from '../../api.ts';
import { fmtDateMedium, fmtMonth, fmtMonthShort, plural } from '../../lib/format.ts';
import { buildHash } from '../../lib/route.ts';
import { today, toast } from '../../state.ts';
import { CategoryTile, categoryLabel } from '../CategoryTile.tsx';
import { Icon } from '../icons.tsx';
import { TxRow } from '../tx.tsx';
import { Amount, cx, Notice, Spinner, Toggle } from '../ui.tsx';
import { autoAssign, saveNote, setAssigned, setSnooze } from './actions.ts';
import {
  activeProgress, categoryNeed, centsToEdit, describeTarget, evalAssignInput, findRow, isBeforeStart, isDatedTarget, shortDue, targetMet,
} from './logic.ts';
import { AmountInput, AmtText, HeroNumber } from './parts.tsx';
import { TargetEditor } from './TargetEditor.tsx';
import { scrollBehavior, useBudgetMonth, useExternalRefresh, useSuggestions } from './useBudget.ts';

/** Saves what is typed in the Toewijzen field (the sheet's "Gereed" calls it before closing). */
export type CommitRef = { current: (() => Promise<void>) | null };

const monthWord = (month: string) => fmtMonth(month).split(' ')[0];

export function CategoryDetails(props: {
  m: BudgetMonthResponse;
  row: BudgetCategoryRow;
  groupName: string;
  editable: boolean;
  onMove: (dir: 'to' | 'from') => void;
  onOpenTx: (tx: Transaction) => void;
  inspector?: boolean;
  onClose?: () => void;
  commitRef?: CommitRef;
}): JSX.Element {
  const { m, row } = props;
  const isFuture = m.month > m.currentMonth;
  const beforeStart = isBeforeStart(m);
  const prevMonth = addMonths(m.month, -1);
  const p = activeProgress(row);
  const neg = row.availableCents < 0;
  const desk = !!props.inspector;
  const moveLabel = neg ? 'Dekken' : 'Verplaatsen';
  const onMove = () => props.onMove(neg ? 'to' : 'from');

  const pill = neg ? (
    <span class="pill pill-neg"><Icon name="minusCircle" size={14} strokeWidth={2.2} /><span><span class="amt">{formatCents(-row.availableCents)}</span> te veel uitgegeven</span></span>
  ) : p && p.underfundedCents > 0 && row.target ? (
    <span class="pill pill-warn"><Icon name="ring" size={14} strokeWidth={2.2} /><span>Nog <span class="amt">{formatCents(p.underfundedCents)}</span>{desk ? '' : <> nodig{p.dueDate && isDatedTarget(row.target) ? ` vóór ${shortDue(p.dueDate, m.month)}` : ''}</>}</span></span>
  ) : null;

  const breakdown = desk ? (
    <dl class="ip-break">
      <div><dt>Over van {monthWord(prevMonth)}</dt><dd class={cx('amt', row.carryCents === 0 && 'amt-zero')}>{formatCents(row.carryCents)}</dd></div>
      <div><dt>Toegewezen in {monthWord(m.month)}</dt><dd class={cx('amt', row.assignedCents === 0 && 'amt-zero')}>{formatCents(row.assignedCents, { sign: true })}</dd></div>
      <div><dt>Activiteit</dt><dd class={cx('amt', row.activityCents === 0 && 'amt-zero')}><ActivityAmount m={m} row={row} /></dd></div>
    </dl>
  ) : (
    <dl class="card breakdown" aria-label="Opbouw van het beschikbare bedrag">
      <div><dt>Over van {monthWord(prevMonth)}</dt><dd class={cx('amt', row.carryCents === 0 && 'amt-zero')}>{formatCents(row.carryCents)}</dd></div>
      <div><dt>Toegewezen</dt><dd class={cx('amt', row.assignedCents === 0 && 'amt-zero')}>{formatCents(row.assignedCents, { sign: true })}</dd></div>
      <div><dt>Activiteit</dt><dd class={cx('amt', row.activityCents === 0 && 'amt-zero')}><ActivityAmount m={m} row={row} /></dd></div>
    </dl>
  );

  const readonly = (
    <p class="catd-readonly"><Icon name="lock" size={15} /> {beforeStart ? `Je budget begint in ${fmtMonth(m.startMonth)}: alleen bekijken.` : m.month < m.currentMonth ? 'Afgesloten maand: alleen bekijken.' : 'Alleen bekijken.'}</p>
  );
  const assign = props.editable ? (
    <AssignField key={`${row.id}:${row.assignedCents}`} m={m} row={row} prevMonth={prevMonth >= m.startMonth ? prevMonth : null} desk={desk} commitRef={props.commitRef} />
  ) : readonly;
  const target = <TargetSection m={m} row={row} desk={desk} editable={!beforeStart && (props.editable || m.month >= m.currentMonth)} />;
  const tx = !isFuture ? <MonthTransactions m={m} row={row} desk={desk} onOpenTx={props.onOpenTx} /> : null;

  if (desk) {
    return (
      <>
        <section class="card ip">
          <div class="ip-head">
            <CategoryTile name={row.name} color={row.color} size={44} />
            <div class="ip-titles">
              <h2 class="ip-title">{categoryLabel(row.name)}</h2>
              <p class="ip-sub">{props.groupName}{row.hidden ? ' · verborgen' : ''}</p>
            </div>
            <div class="ip-head-btns">
              {props.editable && (
                <button type="button" class="btn-round" aria-label={neg ? 'Overbesteding dekken' : 'Geld verplaatsen'} title={neg ? 'Overbesteding dekken' : 'Geld verplaatsen'} onClick={onMove}>
                  <Icon name="arrowsLeftRight" size={18} />
                </button>
              )}
              {props.onClose && (
                <button type="button" class="btn-round" aria-label="Sluiten (Esc)" title="Sluiten (Esc)" onClick={props.onClose}><Icon name="x" size={18} /></button>
              )}
            </div>
          </div>
          <div class="ip-avail">
            <div><span class="ip-label">Beschikbaar</span><div class={cx('ip-num amt', neg && 'neg')}>{formatCents(row.availableCents)}</div></div>
            {pill}
          </div>
          {breakdown}
        </section>
        {target}
        <section class="card ip">
          <div class="ip-h-row"><h3 class="ip-h">Toewijzen in {monthWord(m.month)}</h3>{props.editable && <button type="button" class="section-link" onClick={onMove}>{moveLabel}</button>}</div>
          {assign}
        </section>
        <NoteField key={row.id} row={row} desk />
        {tx}
      </>
    );
  }

  return (
    <div class="catd">
      <div class="sheet-hero">
        <CategoryTile name={row.name} color={row.color} size={44} />
        <h3 class="sh-name">{categoryLabel(row.name)}</h3>
        <p class="sh-sub">{props.groupName} · beschikbaar in {monthWord(m.month)}</p>
        <HeroNumber cents={row.availableCents} class={cx(neg && 'neg')} />
        {pill}
      </div>
      {breakdown}
      <div class="sh-sec"><h3>Toewijzen</h3>{props.editable && <button type="button" onClick={onMove}>{moveLabel}</button>}</div>
      {assign}
      {target}
      {tx}
      <NoteField key={row.id} row={row} />
    </div>
  );
}

function ActivityAmount(props: { m: BudgetMonthResponse; row: BudgetCategoryRow }): JSX.Element {
  const { m, row } = props;
  if (m.month > m.currentMonth || row.activityCents === 0) return <>{formatCents(row.activityCents)}</>;
  return (
    <a class="act-link" href={buildHash('/transactions', { categoryId: row.id, from: firstDayOfMonth(m.month), to: lastDayOfMonth(m.month) })} title="Transacties bekijken">
      {formatCents(row.activityCents)}
    </a>
  );
}

// ---------- assign ----------

const averageCache = new Map<string, number | null>();

/** Average spending of a category as Assigned (auto-assign "Gemiddeld besteed" dry run for this one category). */
function useAverageSpent(m: BudgetMonthResponse, row: BudgetCategoryRow): number | null {
  const key = `${m.month}|${row.id}|${row.assignedCents}`;
  const [value, setValue] = useState<number | null>(averageCache.get(key) ?? null);
  useEffect(() => {
    if (averageCache.has(key)) { setValue(averageCache.get(key) ?? null); return; }
    let alive = true;
    autoAssign(m.month, 'average_spent', { categoryIds: [row.id], dryRun: true })
      .then((res) => {
        const ch = res.changes.find((c) => c.categoryId === row.id);
        const v = ch ? ch.toCents : null;
        averageCache.set(key, v);
        if (averageCache.size > 60) averageCache.delete(averageCache.keys().next().value as string);
        if (alive) setValue(v);
      })
      .catch(() => { /* no average: the quick amount is left out */ });
    return () => { alive = false; };
  }, [key]);
  return value;
}

function AssignField(props: { m: BudgetMonthResponse; row: BudgetCategoryRow; prevMonth: string | null; desk: boolean; commitRef?: CommitRef }): JSX.Element {
  const { m, row } = props;
  const [raw, setRaw] = useState(centsToEdit(row.assignedCents));
  const [busy, setBusy] = useState(false);
  const prev = useBudgetMonth(props.prevMonth);
  const prevRow = findRow(prev.data, row.id);
  const average = useAverageSpent(m, row);
  const need = categoryNeed(row);
  const cents = evalAssignInput(raw, row.assignedCents);
  const saving = useRef(false);

  const save = async (value: number | null) => {
    if (value === null) { toast('Dat bedrag begrijp ik niet. Gebruik bijvoorbeeld 250 of 300+25.', 'error'); return; }
    if (value === row.assignedCents || saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      await setAssigned(m, row.id, value, row.name);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  // "Gereed" saves what is typed (an untouched or invalid field is left alone).
  if (props.commitRef) props.commitRef.current = async () => { if (cents !== null && cents !== row.assignedCents) await save(cents); };
  useEffect(() => () => { if (props.commitRef) props.commitRef.current = null; }, []);

  const quick: Array<{ key: string; label: string; icon?: boolean; cents: number; sign: boolean; value: number; aria: string }> = [];
  if (need > 0) quick.push({ key: 'need', label: 'Nog nodig', icon: true, cents: need, sign: true, value: row.assignedCents + need, aria: `Nog nodig: ${formatCents(need)} erbij, wordt ${formatCents(row.assignedCents + need)}` });
  if (prevRow && prevRow.assignedCents > 0) quick.push({ key: 'prev', label: 'Vorige maand', cents: prevRow.assignedCents, sign: false, value: prevRow.assignedCents, aria: `Zet op vorige maand: ${formatCents(prevRow.assignedCents)}` });
  if (average !== null && average > 0) quick.push({ key: 'avg', label: 'Gemiddeld', cents: average, sign: false, value: average, aria: `Zet op gemiddeld uitgegeven: ${formatCents(average)}` });
  if (quick.length < 3 && prevRow && -prevRow.activityCents > 0) {
    const spent = -prevRow.activityCents;
    quick.push({ key: 'spent', label: `Besteed in ${fmtMonthShort(props.prevMonth ?? m.month)}`, cents: spent, sign: false, value: spent, aria: `Zet op wat je vorige maand uitgaf: ${formatCents(spent)}` });
  }
  const shown = quick.slice(0, 3);
  const hasNeed = shown.some((q) => q.key === 'need');
  const foot = hasNeed
    ? shown.length > 1
      ? <>Nog nodig komt erbij (samen <span class="amt">{formatCents(row.assignedCents + need)}</span>); {shown.length === 2 ? 'de andere vervangt' : 'de andere twee vervangen'} het bedrag.</>
      : <>Nog nodig komt erbij (samen <span class="amt">{formatCents(row.assignedCents + need)}</span>).</>
    : <>Rekenen mag: 300+25, of +25 en -25 om bij te tellen of af te halen.</>;

  return (
    <div class={cx('catd-assign', busy && 'is-busy')}>
      <AmountInput
        variant="capsule"
        id={`asg-${row.id}`}
        fieldLabel={props.desk ? 'Toegewezen' : `In ${monthWord(m.month)}`}
        label={`Toegewezen aan ${row.name} in ${monthWord(m.month)}`}
        value={raw}
        onInput={setRaw}
        currentCents={row.assignedCents}
        onSubmit={() => void save(cents)}
        onBlur={props.desk ? () => { if (cents !== null && cents !== row.assignedCents) void save(cents); } : undefined}
        onCancel={() => setRaw(centsToEdit(row.assignedCents))}
        selectOnFocus
      />
      {shown.length > 0 && (
        <div class={cx('quick-amts', shown.length < 3 && `quick-amts-${shown.length}`)} role="group" aria-label="Snel toewijzen">
          {shown.map((q) => (
            <button
              type="button"
              key={q.key}
              aria-label={q.aria}
              disabled={busy || q.value === row.assignedCents}
              // The inspector saves the field on blur. Keep the focus in it while a quick amount is clicked: otherwise
              // that save starts on mousedown, disables this button, and the click (the amount you chose) is lost.
              onMouseDown={props.desk ? (e) => e.preventDefault() : undefined}
              onClick={() => { setRaw(centsToEdit(q.value)); void save(q.value); }}
            >
              <small>{q.icon && <Icon name="bolt" size={13} />}{q.label}</small>
              <span class="amt">{formatCents(q.cents, { sign: q.sign })}</span>
            </button>
          ))}
        </div>
      )}
      {!props.desk && <p class="cfield-foot">{foot}</p>}
    </div>
  );
}

// ---------- target ----------

function arc(from: number, to: number): string {
  const pt = (f: number) => {
    const a = 2 * Math.PI * f;
    return `${(32 + 27 * Math.sin(a)).toFixed(2)} ${(32 - 27 * Math.cos(a)).toFixed(2)}`;
  };
  return `M${pt(from)}A27 27 0 ${to - from > 0.5 ? 1 : 0} 1 ${pt(to)}`;
}

/** Progress ring (kit 20d): funded arc in --bar-avail, the share still needed as hatched amber. */
export function TargetRing(props: { pct: number; need: boolean }): JSX.Element {
  const pct = Math.max(0, Math.min(1, props.pct));
  const gap = 0.03;
  return (
    <div class="ring-wrap" role="img" aria-label={`${Math.round(pct * 100)}% van het doel`}>
      <svg class="ring" viewBox="0 0 64 64" aria-hidden="true">
        <circle class="r-track" cx="32" cy="32" r="27" />
        {props.need && pct < 1 - gap * 2 && <path class="r-need" d={arc(Math.min(0.97, pct + gap), 1 - gap)} />}
        {pct >= 0.999 ? <circle class="r-fill" cx="32" cy="32" r="27" /> : pct > 0.01 ? <path class="r-fill" d={arc(0, pct)} /> : null}
      </svg>
      <span class="ring-pct amt">{Math.round(pct * 100)}%</span>
    </div>
  );
}

function targetTitle(t: Target, label: string, month: string): ComponentChildren {
  if ((t.type === 'balance' || t.cadence === 'yearly' || t.cadence === 'custom') && t.dueDate) {
    return <><span class="amt">{formatCents(t.amountCents)}</span> vóór {shortDue(t.dueDate, month)}</>;
  }
  return <AmtText text={label || describeTarget(t)} />;
}

function weeksLeft(due: string | null): string | null {
  if (!due) return null;
  const d = daysBetween(today.value, due);
  if (d < 0) return null;
  if (d < 14) return d === 0 ? 'Vandaag' : `Nog ${plural(d, 'dag', 'dagen')}`;
  return `Nog ${Math.round(d / 7)} weken`;
}

function TargetSection(props: { m: BudgetMonthResponse; row: BudgetCategoryRow; editable: boolean; desk: boolean }): JSX.Element {
  const { m, row } = props;
  const [editing, setEditing] = useState(false);
  const [useSuggestion, setUseSuggestion] = useState(false);
  const [snoozeBusy, setSnoozeBusy] = useState(false);
  const scrolled = useRef(false); // scroll the editor into view once when it opens
  const sugg = useSuggestions(!row.target);
  const suggestion = sugg.data?.find((s) => s.categoryId === row.id) ?? null;
  const p = row.progress;
  const t = row.target;
  const isCurrent = m.month === m.currentMonth;

  const toggleSnooze = async (v: boolean) => {
    setSnoozeBusy(true);
    try {
      await setSnooze(row.id, m.month, v);
      toast(v ? `Doel van ${row.name} overgeslagen voor ${fmtMonth(m.month)}` : 'Doel telt weer mee', 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setSnoozeBusy(false);
    }
  };

  const head = (
    <div class={props.desk ? 'ip-h-row' : 'sh-sec'}>
      <h3 class={props.desk ? 'ip-h' : undefined}>{editing ? (t ? 'Doel wijzigen' : 'Doel instellen') : 'Doel'}</h3>
      {!editing && props.editable && <button type="button" class={props.desk ? 'section-link' : undefined} onClick={() => setEditing(true)}>{t ? 'Wijzigen' : 'Instellen'}</button>}
    </div>
  );
  const wrap = (children: ComponentChildren) => (props.desk ? <section class="card ip">{head}{children}</section> : <>{head}{children}</>);

  if (editing) {
    return wrap(
      <div class={cx('catd-editor', !props.desk && 'card')} ref={(el) => { if (el && !scrolled.current && !props.desk) { scrolled.current = true; el.scrollIntoView({ block: 'start', behavior: scrollBehavior() }); } }}>
        <TargetEditor
          categoryId={row.id}
          categoryName={row.name}
          target={t}
          initial={!t && useSuggestion && suggestion ? suggestion.suggested : null}
          suggestion={suggestion}
          onDone={() => { setEditing(false); setUseSuggestion(false); scrolled.current = false; }}
          onCancel={() => { setEditing(false); setUseSuggestion(false); scrolled.current = false; }}
        />
      </div>,
    );
  }

  if (!t || !p) {
    // Empty slot (kit "Empty slot"): dashed tile, one line on what a target does or the suggestion, one text button.
    const offer = suggestion && props.editable ? suggestion : null;
    return wrap(
      <div class={cx('target-empty', !props.desk && 'card', offer && 'has-offer')}>
        <div class="row slot">
          <span class="tile tile-slot" aria-hidden="true"><Icon name="target" size={20} /></span>
          <span class="row-main">
            <span class="row-title">{offer ? <>Voorstel: <AmtText text={describeTarget(offer.suggested)} /></> : 'Nog geen doel'}</span>
            <span class="row-meta">{offer ? <AmtText text={offer.reason} /> : 'Met een doel weet je wat deze categorie elke maand nodig heeft.'}</span>
          </span>
          {offer && <button type="button" class="btn-link" onClick={() => { setUseSuggestion(true); setEditing(true); }}>Gebruiken</button>}
        </div>
      </div>,
    );
  }

  const under = !p.snoozed && !p.expired && p.underfundedCents > 0;
  const met = targetMet(row);
  const savingTarget = t.type === 'balance' || t.cadence === 'yearly' || t.cadence === 'custom';
  const sub = savingTarget && t.amountCents > 0
    ? <><span class="amt">{formatCents(Math.max(0, row.availableCents))}</span> van <span class="amt">{formatCents(t.amountCents)}</span> opzij gezet</>
    : p.requiredCents > 0
      ? <><span class="amt">{formatCents(row.assignedCents + (t.behavior === 'refill' ? row.carryCents : 0))}</span> van <span class="amt">{formatCents(p.requiredCents)}</span> deze maand</>
      : null;
  const left = savingTarget ? weeksLeft(p.dueDate ?? t.dueDate) : null;
  return wrap(
    <section class={cx('target-card', !props.desk && 'card')}>
      <div class="target-main">
        <TargetRing pct={p.pct} need={under} />
        <div class="target-text">
          <span class="target-title">{targetTitle(t, p.label, m.month)}</span>
          {p.expired ? <span class="target-line">Einddatum{p.dueDate ? ` ${fmtDateMedium(p.dueDate)}` : ''} verstreken</span>
            : p.snoozed ? <span class="target-line"><Icon name="snooze" size={13} />Deze maand overgeslagen</span>
            : under ? <span class="target-line meta-warn"><Icon name="ring" size={13} />Nog <span class="amt">{formatCents(p.underfundedCents)}</span> nodig</span>
            : met ? <span class="target-line meta-ok"><Icon name="check" size={13} />{savingTarget ? 'Doel bereikt' : 'Op schema deze maand'}</span>
            : <span class="target-line">Deze maand niets nodig</span>}
          {sub && <span class="target-line">{sub}</span>}
          {left && <span class="target-line">{left}</span>}
        </div>
      </div>
      {isCurrent && props.editable && (p.requiredCents > 0 || p.snoozed) && (
        <div class="target-snooze">
          <Toggle checked={p.snoozed} onChange={(v) => void toggleSnooze(v)} disabled={snoozeBusy} label="Deze maand overslaan" hint="Het doel vraagt deze maand niets; volgende maand telt het weer" />
        </div>
      )}
    </section>,
  );
}

// ---------- transactions ----------

// Split transactions come back whole (with their lines); TxRow shows the line amount for this category,
// marked "deel van € 74,80" (docs/SPLITS.md).

function MonthTransactions(props: { m: BudgetMonthResponse; row: BudgetCategoryRow; desk: boolean; onOpenTx: (tx: Transaction) => void }): JSX.Element {
  const from = firstDayOfMonth(props.m.month);
  const to = lastDayOfMonth(props.m.month);
  const q = useQuery<TransactionListResponse>(apiPath('/api/transactions', { categoryId: props.row.id, from, to, limit: 25 }), { live: false, keepPrevious: false });
  useExternalRefresh(q.reload, null, { ignoreBudget: true }); // assigning money does not change the transactions
  const items = q.data?.items ?? [];
  const empty = !!q.data && items.length === 0;
  // Nothing this month: show the last charge before it ("Vorige afschrijving 27 feb · € -241,80").
  const last = useQuery<TransactionListResponse>(empty ? apiPath('/api/transactions', { categoryId: props.row.id, to: addDays(from, -1), limit: 1 }) : null, { live: false });
  const prevTx = last.data?.items[0] ?? null;
  const href = buildHash('/transactions', { categoryId: props.row.id, from, to });
  const title = props.desk ? 'Transacties' : `Activiteit in ${monthWord(props.m.month)}`;
  const head = (
    <div class={props.desk ? 'ip-h-row' : 'sh-sec'}>
      <h3 class={props.desk ? 'ip-h' : undefined}>{title}</h3>
      {items.length > 0 && <a class={props.desk ? 'section-link' : undefined} href={href}>Alle transacties</a>}
    </div>
  );
  const body = !q.data ? (
    q.error ? <Notice tone="error">{q.error}</Notice> : <div class="catd-loading"><Spinner /> Laden…</div>
  ) : empty ? (
    <section class="card">
      <div class="row act-empty">
        <span class="tile tile-neutral" aria-hidden="true"><Icon name="calendar" size={20} /></span>
        <span class="row-main">
          <span class="row-title">Nog geen uitgaven deze maand</span>
          {prevTx && <span class="row-meta">Vorige afschrijving {fmtDateMedium(prevTx.bookingDate).replace(/ \d{4}$/, '')} · <Amount cents={prevTx.amountCents} /></span>}
        </span>
      </div>
    </section>
  ) : (
    <section class="card catd-tx">
      {items.map((tx) => <TxRow key={tx.id} tx={tx} onOpen={props.onOpenTx} showDate forCategoryId={props.row.id} />)}
      {q.data.total > items.length && <a class="row catd-more" href={href}><span class="row-title accent">Nog {q.data.total - items.length} meer</span><span class="row-chev"><Icon name="chevronRight" size={18} /></span></a>}
    </section>
  );
  if (props.desk) return <section class="card ip ip-tx-card">{head}{body}</section>;
  return <>{head}{body}</>;
}

// ---------- note ----------

function NoteField(props: { row: BudgetCategoryRow; desk?: boolean }): JSX.Element {
  const [note, setNote] = useState(props.row.note ?? '');
  const [saved, setSaved] = useState(props.row.note ?? '');
  const save = async () => {
    const v = note.trim();
    if (v === saved.trim()) return;
    try {
      await saveNote(props.row.id, v || null);
      setSaved(v);
      toast('Notitie opgeslagen', 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
  };
  const field = (
    <textarea
      class="note-input"
      rows={2}
      maxLength={2000}
      value={note}
      aria-label={`Notitie bij ${props.row.name}`}
      placeholder="Bijvoorbeeld: aanslag komt eind januari"
      onInput={(e) => setNote((e.currentTarget as HTMLTextAreaElement).value)}
      onBlur={() => void save()}
    />
  );
  if (props.desk) {
    return <section class="card ip"><div class="ip-h-row"><h3 class="ip-h">Notitie</h3></div>{field}</section>;
  }
  return (
    <>
      <div class="sh-sec"><h3>Notitie</h3>{props.row.hidden && <span>verborgen categorie</span>}</div>
      {field}
    </>
  );
}
