// Small budget building blocks: the Available pill, progress bar, RTA banner, breakdown and amount input.
import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import type { BudgetCategoryRow, BudgetMonthResponse, EnvelopeState } from '../../../../shared/types.ts';
import { formatCents } from '../../../../shared/money.ts';
import { Icon, type IconName } from '../icons.tsx';
import { Amount, cx } from '../ui.tsx';
import { amountPreview, progressParts, rtaBreakdownRows, rtaState, targetMet } from './logic.ts';

// ---------- Available pill ----------

const STATE_WORDS: Record<EnvelopeState, string> = {
  overspent: 'overbesteed',
  underfunded: 'nog niet genoeg toegewezen',
  funded: 'op schema',
  zero: 'leeg',
};

function pillIcon(state: EnvelopeState, snoozed: boolean, met: boolean): IconName {
  if (state === 'overspent') return 'alert';
  if (state === 'underfunded') return 'pie';
  if (snoozed) return 'snooze';
  if (state === 'funded') return met ? 'checkCircle' : 'check';
  return 'minusCircle';
}

/** Coloured Available amount. Colour always comes with an icon (meaning never relies on colour alone). */
export function EnvPill(props: {
  cents: number;
  state: EnvelopeState;
  snoozed?: boolean;
  met?: boolean;
  large?: boolean;
  onClick?: (e: MouseEvent) => void;
  label?: string;
}): JSX.Element {
  const icon = pillIcon(props.state, !!props.snoozed, !!props.met);
  const cls = cx('env-pill', `env-${props.state}`, props.large && 'env-pill-lg', props.onClick && 'is-button');
  const aria = `${props.label ?? 'Beschikbaar'} ${formatCents(props.cents)}, ${props.snoozed ? 'doel overgeslagen' : STATE_WORDS[props.state]}`;
  const inner = (
    <>
      <Icon name={icon} size={props.large ? 16 : 13} strokeWidth={2.2} />
      <Amount cents={props.cents} />
    </>
  );
  if (props.onClick) {
    return <button type="button" class={cls} aria-label={aria} title={aria} onClick={(e) => { e.stopPropagation(); props.onClick?.(e); }}>{inner}</button>;
  }
  return <span class={cls} role="img" aria-label={aria} title={aria}>{inner}</span>;
}

export function RowPill(props: { row: BudgetCategoryRow; large?: boolean; onClick?: (e: MouseEvent) => void }): JSX.Element {
  const r = props.row;
  return <EnvPill cents={r.availableCents} state={r.state} snoozed={!!r.progress?.snoozed} met={targetMet(r)} large={props.large} onClick={props.onClick} />;
}

// ---------- progress bar ----------

export function ProgressBar(props: { row: BudgetCategoryRow; class?: string }): JSX.Element | null {
  const p = progressParts(props.row);
  if (!p) return null;
  const pct = (f: number) => `${Math.max(0, Math.min(100, f * 100)).toFixed(2)}%`;
  return (
    <span class={cx('env-bar', `tone-${p.tone}`, props.class)} aria-hidden="true">
      {p.spent > 0 && <span class="env-bar-spent" style={{ width: pct(p.spent) }} />}
      {p.left > 0 && <span class="env-bar-left" style={{ width: pct(p.left) }} />}
      {p.over > 0 && <span class="env-bar-over" style={{ width: pct(p.over) }} />}
    </span>
  );
}

// ---------- Ready to Assign ----------

/** Full-width RTA banner with three states: positive (Toewijzen), zero (Alles toegewezen), negative (Oplossen). */
export function RtaBanner(props: { cents: number; onAssign?: () => void; onFix?: () => void; compact?: boolean; disabled?: boolean }): JSX.Element {
  const s = rtaState(props.cents);
  const click = s === 'positive' ? props.onAssign : s === 'negative' ? props.onFix : undefined;
  const body = (
    <>
      <span class="rta-icon" aria-hidden="true"><Icon name={s === 'negative' ? 'alert' : s === 'zero' ? 'checkCircle' : 'coinStack'} size={20} /></span>
      <span class="rta-text">
        {s === 'negative' ? (
          <>
            <span class="rta-label">Je hebt te veel toegewezen</span>
            <span class="rta-amount"><Amount cents={-props.cents} proportional /></span>
          </>
        ) : (
          <>
            <span class="rta-label">{s === 'zero' ? 'Alles toegewezen' : 'Klaar om toe te wijzen'}</span>
            <span class="rta-amount"><Amount cents={props.cents} proportional /></span>
          </>
        )}
      </span>
      {click && !props.disabled && (
        <span class="rta-cta">{s === 'negative' ? 'Oplossen' : 'Toewijzen'} <Icon name="chevronRight" size={16} strokeWidth={2.2} /></span>
      )}
    </>
  );
  const cls = cx('rta', `rta-${s}`, props.compact && 'rta-compact');
  if (click && !props.disabled) return <button type="button" class={cls} onClick={click}>{body}</button>;
  return <div class={cls} role="status">{body}</div>;
}

/** "Hoe komt dit bedrag tot stand?" lines for the RTA of a month (docs/BUDGET.md §4). */
export function RtaBreakdown(props: { m: BudgetMonthResponse }): JSX.Element {
  const { m } = props;
  return (
    <dl class="kv kv-compact bud-breakdown">
      {rtaBreakdownRows(m).map((r) => (
        <div class="kv-row" key={r.key}>
          <dt>{r.label}{r.sub && <small class="block hint">{r.sub}</small>}</dt>
          <dd class="right"><Amount cents={r.cents} sign={r.cents > 0} /></dd>
        </div>
      ))}
      <div class="kv-row bud-breakdown-total">
        <dt>Klaar om toe te wijzen</dt>
        <dd class="right"><Amount cents={m.readyToAssignCents} /></dd>
      </div>
    </dl>
  );
}

// ---------- amount input with arithmetic ----------

/**
 * Euro input that understands Dutch decimals and simple sums ('300+25', '1.200-150'; with currentCents '+25'
 * and '-25' work on the current amount, the untouched prefill means no change). Shows the result while typing,
 * so a subtraction is never silent. Enter submits, Esc cancels.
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
}): JSX.Element {
  const ref = useRef<HTMLInputElement>(null);
  const { cents, invalid, showResult } = amountPreview(props.value, props.currentCents ?? null);
  useEffect(() => {
    if (props.autoFocus && ref.current) {
      ref.current.focus();
      if (props.selectOnFocus) ref.current.select();
    }
  }, []);
  return (
    <div class={cx('money-input', 'amount-input', invalid && 'is-invalid', props.compact && 'amount-input-compact')}>
      <span class="money-prefix" aria-hidden="true">€</span>
      <input
        ref={ref}
        id={props.id}
        class="input"
        type="text"
        inputMode="decimal"
        autoComplete="off"
        enterKeyHint="done"
        aria-label={props.label}
        aria-invalid={invalid ? 'true' : undefined}
        placeholder={props.placeholder ?? '0,00'}
        value={props.value}
        disabled={props.disabled}
        onInput={(e) => props.onInput((e.currentTarget as HTMLInputElement).value)}
        onFocus={(e) => { if (props.selectOnFocus) (e.currentTarget as HTMLInputElement).select(); }}
        onBlur={props.onBlur}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); props.onSubmit?.(); }
          else if (e.key === 'Escape' && props.onCancel) { e.preventDefault(); e.stopPropagation(); props.onCancel(); }
        }}
      />
      {showResult && cents !== null && <span class="amount-result" aria-live="polite">= <Amount cents={cents} /></span>}
    </div>
  );
}

// ---------- misc ----------

export function SummaryLine(props: { label: ComponentChildren; cents: number; strong?: boolean; sign?: boolean; sub?: ComponentChildren }): JSX.Element {
  return (
    <div class={cx('kv-row', props.strong && 'bud-breakdown-total')}>
      <dt>{props.label}{props.sub && <small class="block hint">{props.sub}</small>}</dt>
      <dd class="right"><Amount cents={props.cents} sign={props.sign && props.cents > 0} /></dd>
    </div>
  );
}
