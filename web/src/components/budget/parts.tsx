// Small budget building blocks (Grafiet & Papier, DESIGN.md §6): generated text, the budget bar, the meta line,
// the Beschikbaar amount/pill, the RTA slab, the RTA breakdown and the amount inputs (with arithmetic).
import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import type { BudgetCategoryRow, BudgetMonthResponse } from '../../../../shared/types.ts';
import { formatCents } from '../../../../shared/money.ts';
import { hideAmounts } from '../../state.ts';
import { Icon } from '../icons.tsx';
import { Amount, cx } from '../ui.tsx';
import {
  activeProgress, amountPreview, type DuePill, autoNeedCents, autoNeedKind, eur, needSplit, splitAmounts, progressParts, type RowMeta, rtaBreakdownRows, rtaVerdict,
  type Seg, segText,
} from './logic.ts';

// ---------- generated text ----------

/**
 * Text that may hold euro amounts from elsewhere (server target labels "€ 45 per maand", suggestion reasons):
 * every amount gets class "amt" (privacy blur), the rest stays plain text.
 */
export function AmtText(props: { text: string }): JSX.Element {
  return <>{splitAmounts(props.text).map((p, i) => (p.amt ? <span class="amt" key={i}>{p.text}</span> : p.text))}</>;
}

/** A short amount inside a label or chip ('€ 150', '€ 12,50': eur()), with class "amt" (privacy blur). */
export function Eur(props: { cents: number }): JSX.Element {
  return <span class="amt">{eur(props.cents)}</span>;
}

/** Renders generated segments; every amount carries class "amt" (privacy blur), also inside text pieces. */
export function Segs(props: { segs: Seg[] }): JSX.Element {
  return (
    <>
      {props.segs.map((s, i) => {
        if (typeof s === 'string') return s.includes('€') ? <AmtText key={i} text={s} /> : s;
        const text = formatCents(s.cents, { sign: s.sign, compact: s.compact });
        return s.strong ? <b class="amt" key={i}>{text}</b> : <span class="amt" key={i}>{text}</span>;
      })}
    </>
  );
}

// ---------- bar + meta ----------

/** 4px budget bar: light spent, dark available, brick overrun, hatched amber still needed; optional pace tick. */
export function BudgetBar(props: { row: BudgetCategoryRow; dayFraction: number | null; class?: string }): JSX.Element | null {
  const p = progressParts(props.row, props.dayFraction);
  if (!p) return null;
  const f = (x: number) => String(Math.round(x * 1000) / 10);
  return (
    <span class={cx('bar', props.class)} aria-hidden="true" style={p.pace !== null ? { '--pace': `${(p.pace * 100).toFixed(1)}%` } : undefined}>
      {p.spent > 0 && <i class="b-spent" style={{ flex: f(p.spent) }} />}
      {p.avail > 0 && <i class="b-avail" style={{ flex: f(p.avail) }} />}
      {p.over > 0 && <i class="b-over" style={{ flex: f(p.over) }} />}
      {p.need > 0 && <i class="b-need" style={{ flex: f(p.need) }} />}
      {p.pace !== null && <b class="b-tick" />}
    </span>
  );
}

/** The meta line under a row. `onCover` turns "Dekken" into a button (it must sit outside the row's own button). */
export function MetaLine(props: { meta: RowMeta; class: string; onCover?: () => void; shortCover?: boolean }): JSX.Element {
  const m = props.meta;
  return (
    <span class={cx(props.class, m.tone === 'ok' && 'meta-ok', m.tone === 'warn' && 'meta-warn', m.tone === 'neg' && 'meta-neg')}>
      {m.icon === 'check' && <Icon name="check" size={13} />}
      {props.shortCover && m.cover ? <><Segs segs={m.segs.slice(0, 1)} /> te veel</> : <Segs segs={m.segs} />}
      {m.cover && props.onCover && (
        <>
          {' · '}
          <button type="button" class="meta-link" onClick={(e) => { e.stopPropagation(); props.onCover?.(); }}>Dekken</button>
        </>
      )}
    </span>
  );
}

// ---------- Beschikbaar ----------

/** Plain amount, or a pill for underfunded (amber, ring) / overspent (brick, minus). Zero is muted text, never a pill. */
export function AvailAmount(props: { row: BudgetCategoryRow; class?: string; onClick?: () => void }): JSX.Element {
  const r = props.row;
  const p = activeProgress(r);
  const text = formatCents(r.availableCents);
  if (r.availableCents < 0 || (p && p.underfundedCents > 0)) {
    const neg = r.availableCents < 0;
    const label = `Beschikbaar ${text}, ${neg ? 'overbesteed' : `nog ${formatCents(p?.underfundedCents ?? 0)} nodig`}`;
    // A native tooltip cannot be blurred: with "Bedragen verbergen" on it only says the state, not the amounts.
    const title = hideAmounts.value ? (neg ? 'Overbesteed' : 'Nog geld nodig voor het doel') : label;
    const inner = (
      <>
        <Icon name={neg ? 'minusCircle' : 'ring'} size={14} strokeWidth={2.2} />
        <span class="amt">{text}</span>
      </>
    );
    const cls = cx('pill', neg ? 'pill-neg' : 'pill-warn', props.class);
    if (props.onClick) {
      return <button type="button" class={cx(cls, 'pill-btn')} aria-label={label} title={title} onClick={(e) => { e.stopPropagation(); props.onClick?.(); }}>{inner}</button>;
    }
    return <span class={cls} role="img" aria-label={label} title={title}>{inner}</span>;
  }
  return <span class={cx('amt', r.availableCents === 0 && 'amt-zero', props.class)}>{text}</span>;
}

/** Hero number with small € and cents (DESIGN §3): "€ 312,40" → € · 312 · ,40. */
export function HeroNumber(props: { cents: number; class?: string }): JSX.Element {
  const s = formatCents(props.cents); // "€ 1.234,56" / "€ -12,00" (with a no-break space)
  const m = /^(€)\s?(-?[\d.]+)(,\d\d)$/.exec(s.replace(/ /g, ' '));
  if (!m) return <div class={cx('hero-num amt', props.class)}>{s}</div>;
  return (
    <div class={cx('hero-num amt', props.class)}>
      <span class="sr-only">{s}</span>
      <span class="cur" aria-hidden="true">{m[1]}</span><span aria-hidden="true">{m[2]}</span><span class="cents" aria-hidden="true">{m[3]}</span>
    </div>
  );
}

// ---------- Ready to Assign slab ----------

/**
 * Graphite RTA slab (DESIGN §8 Budget): label + ⓘ (breakdown), hero number, generated verdict, actions:
 * positive = secondary "Nog nodig € X" (auto-assign, only when something needs money; "Dekken € X" when that is
 * nothing but overspending) + cream "Toewijzen"; zero = no actions; negative = "Te veel toegewezen" with cream "Oplossen".
 */
export function RtaSlab(props: {
  m: BudgetMonthResponse;
  editable: boolean;
  desktop?: boolean;
  onInfo: () => void;
  onAssign: () => void;
  onAutoNeed: () => void;
  onFix: () => void;
  busy?: boolean;
}): JSX.Element {
  const { m } = props;
  const v = rtaVerdict(m);
  const auto = autoNeedCents(m);
  // "Nog nodig" means a target shortfall everywhere on this screen (segment, badge, verdict); the same auto-assign
  // with only overspending to fill is called what it does.
  const cover = autoNeedKind(needSplit(m.groups)) === 'cover';
  const actions = props.editable && v.state !== 'zero' ? (
    <div class="slab-actions">
      {v.state === 'positive' && auto > 0 && (
        <button
          type="button"
          class="btn btn-on-slab"
          onClick={props.onAutoNeed}
          disabled={props.busy}
          aria-label={cover ? `Overbesteding dekken uit Klaar om toe te wijzen: ${formatCents(auto)}` : `Nog nodig automatisch toewijzen: ${formatCents(auto)}`}
        >
          <Icon name="bolt" size={18} />{cover ? 'Dekken' : 'Nog nodig'} <span class="amt">{formatCents(auto)}</span>
        </button>
      )}
      <button type="button" class="btn btn-cream" onClick={v.state === 'negative' ? props.onFix : props.onAssign}>
        {v.state === 'negative' ? 'Oplossen' : 'Toewijzen'}
      </button>
    </div>
  ) : null;
  const info = (
    <button type="button" class="slab-icon" aria-label="Hoe komt dit bedrag tot stand?" title="Hoe komt dit bedrag tot stand?" onClick={props.onInfo}>
      <Icon name="info" size={21} />
    </button>
  );
  return (
    <section class={cx('slab rta-slab', `rta-${v.state}`, props.desktop && 'rta-desk', !actions && 'no-actions')} aria-label={v.label}>
      <div class="slab-head">
        <span class="slab-label">{v.label}</span>
        {!props.desktop && info}
      </div>
      {props.desktop && info}
      <div class="rta-body">
        <HeroNumber cents={v.state === 'negative' ? m.readyToAssignCents : m.readyToAssignCents} />
        <p class="slab-verdict" aria-live="polite"><Segs segs={v.segs} /></p>
      </div>
      {actions}
    </section>
  );
}

/** "Hoe komt dit bedrag tot stand?" lines for the RTA of a month (docs/BUDGET.md §4). */
export function RtaBreakdown(props: { m: BudgetMonthResponse; flat?: boolean }): JSX.Element {
  const { m } = props;
  return (
    <dl class={cx('bud-lines', !props.flat && 'card')}>
      {rtaBreakdownRows(m).map((r) => (
        <div class="bud-line" key={r.key}>
          <dt>{r.label}{r.sub && <small><AmtText text={r.sub} /></small>}</dt>
          <dd><Amount cents={r.cents} sign={r.cents > 0} class={cx(r.cents === 0 && 'amt-zero')} /></dd>
        </div>
      ))}
      <div class="bud-line is-total">
        <dt>Klaar om toe te wijzen</dt>
        <dd><Amount cents={m.readyToAssignCents} /></dd>
      </div>
    </dl>
  );
}

/** One label/amount line (inspector summaries). */
export function SummaryLine(props: { label: ComponentChildren; cents: number; strong?: boolean; sign?: boolean; sub?: ComponentChildren }): JSX.Element {
  return (
    <div class={cx('bud-line', props.strong && 'is-total')}>
      <dt>{props.label}{props.sub && <small>{props.sub}</small>}</dt>
      <dd><Amount cents={props.cents} sign={props.sign && props.cents > 0} class={cx(props.cents === 0 && !props.strong && 'amt-zero')} /></dd>
    </div>
  );
}

// ---------- amount inputs with arithmetic ----------

/**
 * Euro input that understands Dutch decimals and simple sums ('300+25', '1.200-150'; with currentCents '+25'
 * and '-25' work on the current amount, the untouched prefill means no change). Shows the result while typing,
 * so a subtraction is never silent. Enter submits, Esc cancels. `variant`: 'capsule' (52px field with a label,
 * sheets and inspector), 'inline' (38px table field), default = the plain input (also used by the split editor).
 */
export function AmountInput(props: {
  value: string;
  onInput: (raw: string) => void;
  currentCents?: number | null;
  onSubmit?: () => void;
  onCancel?: () => void;
  onBlur?: () => void;
  autoFocus?: boolean;
  selectOnFocus?: boolean;
  compact?: boolean;
  id?: string;
  label?: string;
  disabled?: boolean;
  placeholder?: string;
  variant?: 'capsule' | 'inline';
  /** Visible label of the capsule field ("In december"). */
  fieldLabel?: string;
}): JSX.Element {
  const ref = useRef<HTMLInputElement>(null);
  const { cents, invalid, showResult } = amountPreview(props.value, props.currentCents ?? null);
  useEffect(() => {
    if (props.autoFocus && ref.current) {
      ref.current.focus();
      if (props.selectOnFocus) ref.current.select();
    }
  }, []);
  const input = (
    <input
      ref={ref}
      id={props.id}
      class={props.variant ? 'amt' : 'input'}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      enterKeyHint="done"
      aria-label={props.label}
      aria-invalid={invalid ? 'true' : undefined}
      placeholder={props.placeholder ?? '0,00'}
      value={props.value}
      disabled={props.disabled}
      // The capsule field sizes its input to the text, so the € sits right before the digits (field-sizing is not
      // in Safari yet); tabular digits are 1ch wide.
      style={props.variant === 'capsule' ? { width: `${textCh(props.value || props.placeholder || '0,00')}ch` } : undefined}
      onInput={(e) => props.onInput((e.currentTarget as HTMLInputElement).value)}
      onFocus={(e) => { if (props.selectOnFocus) (e.currentTarget as HTMLInputElement).select(); }}
      onBlur={props.onBlur}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); props.onSubmit?.(); }
        else if (e.key === 'Escape' && props.onCancel) { e.preventDefault(); e.stopPropagation(); props.onCancel(); }
      }}
    />
  );
  const result = showResult && cents !== null ? <span class="amount-result" aria-live="polite">= <Amount cents={cents} /></span> : null;
  if (props.variant === 'capsule') {
    return (
      <div class={cx('amount-capsule', invalid && 'is-invalid')}>
        <label class="cfield">
          <span class="cfield-label">{props.fieldLabel ?? props.label}</span>
          <span class="cfield-value"><span class="cur" aria-hidden="true">€</span>{input}</span>
        </label>
        {result}
      </div>
    );
  }
  if (props.variant === 'inline') {
    return (
      <span class={cx('amount-inline', invalid && 'is-invalid')}>
        <label class="field-sm"><span class="cur" aria-hidden="true">€</span>{input}</label>
        {result}
      </span>
    );
  }
  return (
    <div class={cx('money-input', 'amount-input', invalid && 'is-invalid', props.compact && 'amount-input-compact')}>
      <span class="money-prefix" aria-hidden="true">€</span>
      {input}
      {result}
    </div>
  );
}

/** Approximate width of an amount in ch (tabular digits are 1ch; separators are narrow), for the capsule input. */
function textCh(text: string): number {
  let w = 0.3;
  for (const c of text) w += /\d/.test(c) ? 1 : /[.,]/.test(c) ? 0.45 : 0.8;
  return Math.round(w * 100) / 100;
}

/** aria label for a whole budget row: name, Beschikbaar and the meta line. */
export function rowAriaLabel(row: BudgetCategoryRow, meta: RowMeta | null, due: DuePill | null = null): string {
  return [row.name, due?.label ?? '', `beschikbaar ${formatCents(row.availableCents)}`, meta ? segText(meta.segs) : ''].filter(Boolean).join(', ');
}

/** The small date pill after a category name ('6e', '23 sep'): when the fixed cost or true expense is due. */
export function DueTag(props: { due: DuePill | null }): JSX.Element | null {
  if (!props.due) return null;
  // A plain space before the pill (no margin): when the pill wraps to the next line it starts flush with the name.
  return <>{' '}<span class="due-tag" title={props.due.label} aria-hidden="true">{props.due.text}</span></>;
}
