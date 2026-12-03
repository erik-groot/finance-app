// Category details: the content of the category sheet (phone) and the inspector (desktop).
// Toegewezen with arithmetic and quick chips, breakdown, target (with editor and snooze), this month's
// transactions, the note and "Verplaatsen".
import type { JSX } from 'preact';
import { useRef, useState } from 'preact/hooks';
import type { BudgetCategoryRow, BudgetMonthResponse, Target, Transaction, TransactionListResponse } from '../../../../shared/types.ts';
import { addMonths, firstDayOfMonth, lastDayOfMonth } from '../../../../shared/dates.ts';
import { apiPath, errorMessage, useQuery } from '../../api.ts';
import { fmtDay, fmtMonth, fmtMonthShort, fmtPct } from '../../lib/format.ts';
import { buildHash } from '../../lib/route.ts';
import { today, toast } from '../../state.ts';
import { Icon } from '../icons.tsx';
import { TxRow } from '../tx.tsx';
import { Amount, Badge, Button, cx, Notice, Spinner, Toggle } from '../ui.tsx';
import { saveNote, setAssigned, setSnooze } from './actions.ts';
import { categoryNeed, centsToEdit, describeTarget, eur, evalAssignInput, findRow, halfNeed, isBeforeStart, targetMet } from './logic.ts';
import { AmountInput, ProgressBar, RowPill } from './parts.tsx';
import { TargetEditor } from './TargetEditor.tsx';
import { useBudgetMonth, useExternalRefresh, useSuggestions } from './useBudget.ts';

export function CategoryDetails(props: {
  m: BudgetMonthResponse;
  row: BudgetCategoryRow;
  groupName: string;
  editable: boolean;
  onMove: (dir: 'to' | 'from') => void;
  onOpenTx: (tx: Transaction) => void;
  inspector?: boolean;
}): JSX.Element {
  const { m, row } = props;
  const isFuture = m.month > m.currentMonth;
  const beforeStart = isBeforeStart(m);
  const prevMonth = addMonths(m.month, -1);
  return (
    <div class={cx('catd', props.inspector && 'catd-inspector')}>
      <div class="catd-hero">
        <RowPill row={row} large />
        {row.hint && <span class={cx('catd-hint', `hint-${row.state}`)}>{row.hint}</span>}
      </div>

      {props.editable ? (
        <AssignField key={`${row.id}:${row.assignedCents}`} m={m} row={row} prevMonth={prevMonth >= m.startMonth ? prevMonth : null} />
      ) : (
        <p class="muted small catd-readonly"><Icon name="info" size={14} /> {beforeStart ? `Je budget begint in ${fmtMonth(m.startMonth)}: alleen bekijken.` : m.month < m.currentMonth ? 'Afgesloten maand: alleen bekijken.' : 'Alleen bekijken.'}</p>
      )}

      <dl class="kv kv-compact catd-kv">
        <div class="kv-row"><dt>Over van {fmtMonth(prevMonth).split(' ')[0]}</dt><dd class="right"><Amount cents={row.carryCents} /></dd></div>
        <div class="kv-row"><dt>Toegewezen in {fmtMonth(m.month).split(' ')[0]}</dt><dd class="right"><Amount cents={row.assignedCents} sign={false} /></dd></div>
        <div class="kv-row">
          <dt>Activiteit</dt>
          <dd class="right">
            {isFuture ? <Amount cents={row.activityCents} /> : (
              <a class="bud-act" href={buildHash('/transactions', { categoryId: row.id, from: firstDayOfMonth(m.month), to: lastDayOfMonth(m.month) })} title="Transacties bekijken"><Amount cents={row.activityCents} /></a>
            )}
          </dd>
        </div>
        <div class="kv-row bud-breakdown-total"><dt>Beschikbaar</dt><dd class="right"><Amount cents={row.availableCents} /></dd></div>
      </dl>

      {props.editable && (
        <div class="btn-row catd-move">
          <Button small icon="swap" onClick={() => props.onMove(row.availableCents < 0 ? 'to' : 'from')}>
            {row.availableCents < 0 ? 'Overbesteding dekken' : 'Verplaatsen'}
          </Button>
        </div>
      )}

      <TargetSection m={m} row={row} editable={!beforeStart && (props.editable || m.month >= m.currentMonth)} />

      {!isFuture && <MonthTransactions m={m} row={row} onOpenTx={props.onOpenTx} />}

      <NoteField key={row.id} row={row} />
    </div>
  );
}

// ---------- assign ----------

function AssignField(props: { m: BudgetMonthResponse; row: BudgetCategoryRow; prevMonth: string | null }): JSX.Element {
  const { m, row } = props;
  const [raw, setRaw] = useState(centsToEdit(row.assignedCents));
  const [busy, setBusy] = useState(false);
  const prev = useBudgetMonth(props.prevMonth);
  const prevRow = findRow(prev.data, row.id);
  const need = categoryNeed(row);
  const cents = evalAssignInput(raw, row.assignedCents);
  const dirty = cents !== null && cents !== row.assignedCents;

  const save = async (value: number | null) => {
    if (value === null) { toast('Dat bedrag begrijp ik niet. Gebruik bijvoorbeeld 250 of 300+25.', 'error'); return; }
    if (value === row.assignedCents) return;
    setBusy(true);
    await setAssigned(m, row.id, value, row.name);
    setBusy(false);
  };

  const chips: Array<{ label: string; value: number; key: string }> = [];
  if (need > 0) {
    chips.push({ key: 'need', label: `+ ${eur(need)} nodig`, value: row.assignedCents + need });
    if (halfNeed(need) < need) chips.push({ key: 'half', label: `Helft (+ ${eur(halfNeed(need))})`, value: row.assignedCents + halfNeed(need) });
  }
  if (prevRow && prevRow.assignedCents !== row.assignedCents && prevRow.assignedCents > 0) {
    chips.push({ key: 'prev', label: `Vorige maand ${eur(prevRow.assignedCents)}`, value: prevRow.assignedCents });
  }
  if (prevRow && -prevRow.activityCents > 0 && -prevRow.activityCents !== row.assignedCents) {
    chips.push({ key: 'spent', label: `Besteed in ${fmtMonthShort(props.prevMonth ?? m.month)} ${eur(-prevRow.activityCents)}`, value: -prevRow.activityCents });
  }

  return (
    <div class="catd-assign">
      <label class="field-label" for={`asg-${row.id}`}>Toegewezen in {fmtMonth(m.month)}</label>
      <div class="catd-assign-row">
        <AmountInput
          id={`asg-${row.id}`}
          value={raw}
          onInput={setRaw}
          currentCents={row.assignedCents}
          onSubmit={() => void save(cents)}
          onCancel={() => setRaw(centsToEdit(row.assignedCents))}
          selectOnFocus
        />
        <Button variant={dirty ? 'primary' : 'secondary'} onClick={() => void save(cents)} busy={busy} disabled={!dirty}>Opslaan</Button>
      </div>
      <small class="hint">Rekenen mag: 300+25, of +25 en -25 om bij te tellen of af te halen.</small>
      {chips.length > 0 && (
        <div class="quick-chips">
          {chips.map((c) => (
            <button type="button" key={c.key} class={cx('quick-chip', c.key === 'need' && 'is-primary')} onClick={() => void save(c.value)} disabled={busy}>{c.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- target ----------

/** Same rule as the server: a monthly target without a day is due "deze maand", not on a date. */
function isDated(t: Target): boolean {
  if (t.type === 'balance') return t.dueDate !== null;
  return (t.cadence ?? 'monthly') !== 'monthly' || t.day !== null;
}

function TargetSection(props: { m: BudgetMonthResponse; row: BudgetCategoryRow; editable: boolean }): JSX.Element {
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

  if (editing) {
    return (
      <section class="catd-section" ref={(el) => { if (el && !scrolled.current) { scrolled.current = true; el.scrollIntoView({ block: 'start', behavior: 'smooth' }); } }}>
        <h3 class="txd-label">{t ? 'Doel bewerken' : 'Doel instellen'}</h3>
        <TargetEditor
          categoryId={row.id}
          categoryName={row.name}
          target={t}
          initial={!t && useSuggestion && suggestion ? suggestion.suggested : null}
          suggestion={suggestion}
          onDone={() => { setEditing(false); setUseSuggestion(false); scrolled.current = false; }}
          onCancel={() => { setEditing(false); setUseSuggestion(false); scrolled.current = false; }}
        />
      </section>
    );
  }

  return (
    <section class="catd-section">
      <div class="catd-section-head">
        <h3 class="txd-label">Doel</h3>
        {t && props.editable && <button type="button" class="link small" onClick={() => setEditing(true)}><Icon name="edit" size={14} /> Bewerken</button>}
      </div>
      {t && p ? (
        <div class="target-card">
          <div class="target-label"><Icon name="target" size={18} /> <span>{p.label || describeTarget(t)}</span></div>
          <ProgressBar row={row} class="env-bar-lg" />
          <div class="target-status">
            {p.expired ? (
              <span>Einddatum{p.dueDate ? ` ${fmtDay(p.dueDate, today.value)}` : ''} verstreken</span>
            ) : p.snoozed ? (
              <span><Icon name="snooze" size={14} />Overgeslagen in {fmtMonth(m.month)}</span>
            ) : p.underfundedCents > 0 ? (
              <span class="hint-underfunded"><Icon name="pie" size={14} />Nog <Amount cents={p.underfundedCents} /> nodig{p.dueDate && isDated(t) ? ` vóór ${fmtDay(p.dueDate, today.value)}` : ' deze maand'}</span>
            ) : targetMet(row) ? (
              <span class="hint-funded"><Icon name="checkCircle" size={14} />Doel gehaald{t.type === 'balance' ? '' : ' voor deze maand'}</span>
            ) : t.type === 'balance' && !t.dueDate ? (
              <span>Geen bedrag per maand nodig</span>
            ) : (
              <span>Deze maand niets nodig</span>
            )}
            <span class="muted">{fmtPct(p.pct)}</span>
          </div>
          {(p.requiredCents > 0 || (p.overallLeftCents ?? 0) > 0 || p.overfundedCents > 0) && (
            <dl class="kv kv-compact">
              {p.requiredCents > 0 && <div class="kv-row"><dt>Nodig in {fmtMonthShort(m.month)}</dt><dd class="right"><Amount cents={p.requiredCents} /></dd></div>}
              {p.overallLeftCents !== null && p.overallLeftCents > 0 && <div class="kv-row"><dt>Nog tot het hele doel</dt><dd class="right"><Amount cents={p.overallLeftCents} /></dd></div>}
              {p.overfundedCents > 0 && <div class="kv-row"><dt>Meer dan nodig</dt><dd class="right"><Amount cents={p.overfundedCents} /></dd></div>}
            </dl>
          )}
          {isCurrent && props.editable && (p.requiredCents > 0 || p.snoozed) && (
            <Toggle checked={p.snoozed} onChange={(v) => void toggleSnooze(v)} disabled={snoozeBusy} label="Deze maand overslaan" hint="Het doel vraagt deze maand niets; volgende maand telt het weer" />
          )}
        </div>
      ) : (
        <div class="target-empty">
          <p class="muted small">Nog geen doel. Met een doel weet je wat deze categorie elke maand nodig heeft.</p>
          {suggestion && props.editable && (
            <div class="suggestion">
              <Icon name="sparkle" size={18} />
              <div class="grow">
                <div><strong>Voorstel:</strong> {describeTarget(suggestion.suggested)}</div>
                <small class="hint">{suggestion.reason}</small>
              </div>
              <Button small onClick={() => { setUseSuggestion(true); setEditing(true); }}>Gebruiken</Button>
            </div>
          )}
          {props.editable && <Button small icon="target" onClick={() => setEditing(true)}>Doel instellen</Button>}
        </div>
      )}
    </section>
  );
}

// ---------- transactions ----------

// Split transactions come back whole (with their lines); TxRow shows the line amount for this category,
// marked "(deel van € 74,80)" (docs/SPLITS.md).

function MonthTransactions(props: { m: BudgetMonthResponse; row: BudgetCategoryRow; onOpenTx: (tx: Transaction) => void }): JSX.Element {
  const from = firstDayOfMonth(props.m.month);
  const to = lastDayOfMonth(props.m.month);
  const q = useQuery<TransactionListResponse>(apiPath('/api/transactions', { categoryId: props.row.id, from, to, limit: 25 }), { live: false, keepPrevious: false });
  useExternalRefresh(q.reload, null, { ignoreBudget: true }); // assigning money does not change the transactions
  const items = q.data?.items ?? [];
  const href = buildHash('/transactions', { categoryId: props.row.id, from, to });
  return (
    <section class="catd-section">
      <div class="catd-section-head">
        <h3 class="txd-label">Transacties in {fmtMonth(props.m.month).split(' ')[0]}</h3>
        {items.length > 0 && <a class="link small" href={href}>Alles <Icon name="chevronRight" size={14} /></a>}
      </div>
      {!q.data ? (
        q.error ? <Notice tone="error">{q.error}</Notice> : <div class="catpicker-loading"><Spinner /> Laden…</div>
      ) : items.length === 0 ? (
        <p class="muted small">Nog geen transacties deze maand.</p>
      ) : (
        <div class="tx-list catd-tx">
          {items.map((tx) => <TxRow key={tx.id} tx={tx} onOpen={props.onOpenTx} showDate forCategoryId={props.row.id} />)}
          {q.data.total > items.length && <a class="link small catd-more" href={href}>Nog {q.data.total - items.length} meer <Icon name="chevronRight" size={14} /></a>}
        </div>
      )}
    </section>
  );
}

// ---------- note ----------

function NoteField(props: { row: BudgetCategoryRow }): JSX.Element {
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
  return (
    <section class="catd-section">
      <label class="field">
        <span class="field-label">Notitie {props.row.hidden && <Badge>verborgen categorie</Badge>}</span>
        <textarea
          class="input"
          rows={2}
          maxLength={2000}
          value={note}
          placeholder="Bijvoorbeeld: verjaardagen, kerst, cadeaus"
          onInput={(e) => setNote((e.currentTarget as HTMLTextAreaElement).value)}
          onBlur={() => void save()}
        />
      </label>
    </section>
  );
}
