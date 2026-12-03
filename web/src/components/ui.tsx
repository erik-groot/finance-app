// Small UI building blocks shared by all views.
import type { ButtonHTMLAttributes, ComponentChildren, JSX } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { formatCents, parseEuroInput } from '../../../shared/money.ts';
import { PALETTE } from '../lib/labels.ts';
import { Icon, type IconName } from './icons.tsx';

const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ');
export { cx };

// ---------- amounts ----------

/**
 * Money with tabular numerals and privacy blur.
 * - flow: transaction-like amounts; income (>0) green with '+', expenses in the normal text colour.
 * - balance: account balances; negative balances in a muted red.
 * - plain: no colouring.
 */
export function Amount(props: {
  cents: number;
  variant?: 'flow' | 'balance' | 'plain';
  compact?: boolean;
  sign?: boolean;
  class?: string;
  proportional?: boolean;
}): JSX.Element {
  const { cents, variant = 'plain' } = props;
  const sign = props.sign ?? variant === 'flow';
  const tone = variant === 'flow' ? (cents > 0 ? 'amt-pos' : '') : variant === 'balance' ? (cents < 0 ? 'amt-neg' : '') : '';
  return (
    <span class={cx('amt', tone, props.proportional && 'amt-prop', props.class)}>
      {formatCents(cents, { compact: props.compact, sign })}
    </span>
  );
}

// ---------- layout ----------

export function Card(props: {
  title?: ComponentChildren;
  action?: ComponentChildren;
  children: ComponentChildren;
  class?: string;
  pad?: boolean;
  id?: string;
}): JSX.Element {
  return (
    <section class={cx('card', props.pad === false && 'card-flush', props.class)} id={props.id}>
      {(props.title || props.action) && (
        <header class="card-head">
          {props.title && <h2 class="card-title">{props.title}</h2>}
          {props.action && <div class="card-action">{props.action}</div>}
        </header>
      )}
      {props.children}
    </section>
  );
}

export function PageIntro(props: { children: ComponentChildren }): JSX.Element {
  return <p class="page-intro">{props.children}</p>;
}

// ---------- buttons ----------

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'icon' | 'size' | 'type' | 'disabled'> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  icon?: IconName;
  busy?: boolean;
  small?: boolean;
  type?: 'button' | 'submit';
  disabled?: boolean;
};

export function Button(props: ButtonProps): JSX.Element {
  const { variant = 'secondary', icon, busy, small, children, class: klass, type = 'button', disabled, ...rest } = props;
  return (
    <button
      {...rest}
      type={type}
      class={cx('btn', `btn-${variant}`, small && 'btn-sm', busy && 'is-busy', klass as string)}
      disabled={disabled || busy}
      aria-busy={busy ? 'true' : undefined}
    >
      {busy ? <Spinner /> : icon ? <Icon name={icon} size={small ? 16 : 18} /> : null}
      {children && <span>{children}</span>}
    </button>
  );
}

export function IconButton(props: {
  icon: IconName;
  label: string;
  onClick?: (e: MouseEvent) => void;
  class?: string;
  pressed?: boolean;
  disabled?: boolean;
}): JSX.Element {
  return (
    <button
      type="button"
      class={cx('icon-btn', props.class)}
      aria-label={props.label}
      title={props.label}
      aria-pressed={props.pressed === undefined ? undefined : props.pressed ? 'true' : 'false'}
      onClick={props.onClick}
      disabled={props.disabled}
    >
      <Icon name={props.icon} size={20} />
    </button>
  );
}

/** Link styled as a button (in-app hash routes or downloads). */
export function LinkButton(props: {
  href: string;
  children: ComponentChildren;
  variant?: 'primary' | 'secondary' | 'ghost';
  icon?: IconName;
  small?: boolean;
  download?: boolean | string;
  external?: boolean;
}): JSX.Element {
  const { variant = 'secondary' } = props;
  return (
    <a
      href={props.href}
      class={cx('btn', `btn-${variant}`, props.small && 'btn-sm')}
      download={props.download === true ? '' : props.download || undefined}
      target={props.external ? '_blank' : undefined}
      rel={props.external ? 'noopener noreferrer' : undefined}
    >
      {props.icon && <Icon name={props.icon} size={props.small ? 16 : 18} />}
      <span>{props.children}</span>
    </a>
  );
}

export function Spinner(props: { size?: number }): JSX.Element {
  const s = props.size ?? 16;
  return <span class="spinner" style={{ width: `${s}px`, height: `${s}px` }} aria-hidden="true" />;
}

// ---------- states ----------

export function Skeleton(props: { w?: string; h?: string; class?: string; radius?: string }): JSX.Element {
  return <span class={cx('skel', props.class)} style={{ width: props.w ?? '100%', height: props.h ?? '1em', borderRadius: props.radius }} aria-hidden="true" />;
}

export function SkeletonRows(props: { rows?: number }): JSX.Element {
  const n = props.rows ?? 5;
  return (
    <div class="skel-rows" aria-busy="true" aria-label="Laden…">
      {Array.from({ length: n }, (_, i) => (
        <div class="skel-row" key={i}>
          <Skeleton w="36px" h="36px" radius="12px" />
          <div class="skel-lines">
            <Skeleton w={`${55 + ((i * 17) % 30)}%`} h="0.9em" />
            <Skeleton w={`${30 + ((i * 11) % 20)}%`} h="0.75em" />
          </div>
          <Skeleton w="72px" h="0.9em" />
        </div>
      ))}
    </div>
  );
}

export function EmptyState(props: {
  icon?: IconName;
  title: string;
  children?: ComponentChildren;
  actions?: ComponentChildren;
  compact?: boolean;
}): JSX.Element {
  return (
    <div class={cx('empty', props.compact && 'empty-compact')}>
      {props.icon && <div class="empty-icon"><Icon name={props.icon} size={props.compact ? 22 : 28} /></div>}
      <h3 class="empty-title">{props.title}</h3>
      {props.children && <div class="empty-text">{props.children}</div>}
      {props.actions && <div class="empty-actions">{props.actions}</div>}
    </div>
  );
}

export function ErrorState(props: { message: string; onRetry?: () => void; compact?: boolean }): JSX.Element {
  return (
    <div class={cx('error-state', props.compact && 'error-compact')} role="alert">
      <Icon name="alert" size={20} />
      <div class="error-text">
        <strong>Dit lukte niet</strong>
        <span>{props.message}</span>
      </div>
      {props.onRetry && <Button small icon="refresh" onClick={props.onRetry}>Opnieuw</Button>}
    </div>
  );
}

export function Notice(props: { tone?: 'info' | 'warning' | 'error' | 'success'; title?: string; children?: ComponentChildren; action?: ComponentChildren; onClose?: () => void }): JSX.Element {
  const tone = props.tone ?? 'info';
  const icon: IconName = tone === 'success' ? 'check' : tone === 'info' ? 'info' : 'alert';
  return (
    <div class={cx('notice', `notice-${tone}`)} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon name={icon} size={18} class="notice-icon" />
      <div class="notice-body">
        {props.title && <strong class="notice-title">{props.title}</strong>}
        {props.children && <div class="notice-text">{props.children}</div>}
        {props.action && <div class="notice-actions">{props.action}</div>}
      </div>
      {props.onClose && <IconButton icon="x" label="Sluiten" class="notice-close" onClick={props.onClose} />}
    </div>
  );
}

export function Badge(props: { tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info'; children: ComponentChildren; title?: string }): JSX.Element {
  return <span class={cx('badge', `badge-${props.tone ?? 'neutral'}`)} title={props.title}>{props.children}</span>;
}

export function Dot(props: { color: string | null | undefined; size?: number }): JSX.Element {
  const s = props.size ?? 10;
  return <span class="dot" style={{ background: props.color || 'var(--muted)', width: `${s}px`, height: `${s}px` }} aria-hidden="true" />;
}

// ---------- controls ----------

export function Segmented<T extends string>(props: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (v: T) => void;
  label: string;
  small?: boolean;
}): JSX.Element {
  return (
    <div class={cx('segmented', props.small && 'segmented-sm')} role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          type="button"
          key={o.value}
          role="radio"
          aria-checked={o.value === props.value ? 'true' : 'false'}
          class={cx('seg', o.value === props.value && 'is-active')}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Chip(props: {
  active?: boolean;
  onClick?: () => void;
  onRemove?: () => void;
  children: ComponentChildren;
  color?: string | null;
  icon?: IconName;
}): JSX.Element {
  return (
    <span class={cx('chip', props.active && 'is-active')}>
      <button type="button" class="chip-main" aria-pressed={props.active ? 'true' : 'false'} onClick={props.onClick}>
        {props.color && <Dot color={props.color} size={8} />}
        {props.icon && <Icon name={props.icon} size={15} />}
        <span>{props.children}</span>
        {props.onClick && !props.onRemove && <Icon name="chevronDown" size={14} class="chip-caret" />}
      </button>
      {props.onRemove && (
        <button type="button" class="chip-x" aria-label="Filter verwijderen" onClick={props.onRemove}>
          <Icon name="x" size={14} />
        </button>
      )}
    </span>
  );
}

export function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; label: ComponentChildren; hint?: ComponentChildren; disabled?: boolean }): JSX.Element {
  const id = useId();
  return (
    <div class={cx('toggle-row', props.disabled && 'is-disabled')}>
      <label for={id} class="toggle-label">
        <span>{props.label}</span>
        {props.hint && <small class="hint">{props.hint}</small>}
      </label>
      <input
        id={id}
        type="checkbox"
        role="switch"
        class="switch"
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => props.onChange((e.currentTarget as HTMLInputElement).checked)}
      />
    </div>
  );
}

export function Field(props: { label: ComponentChildren; hint?: ComponentChildren; error?: string | null; children: ComponentChildren; class?: string }): JSX.Element {
  return (
    <label class={cx('field', props.class)}>
      <span class="field-label">{props.label}</span>
      {props.children}
      {props.error ? <small class="field-error">{props.error}</small> : props.hint ? <small class="hint">{props.hint}</small> : null}
    </label>
  );
}

/** Euro amount input that accepts Dutch notation ("1.234,56"). Calls onChange with cents or null. */
export function MoneyInput(props: { value: string; onInput: (raw: string) => void; placeholder?: string; autoFocus?: boolean; required?: boolean; id?: string; allowNegative?: boolean }): JSX.Element {
  const valid = props.value.trim() === '' || parseEuroInput(props.value) !== null;
  return (
    <div class={cx('money-input', !valid && 'is-invalid')}>
      <span class="money-prefix" aria-hidden="true">€</span>
      <input
        id={props.id}
        class="input"
        type="text"
        inputMode="decimal"
        autoComplete="off"
        placeholder={props.placeholder ?? '0,00'}
        value={props.value}
        required={props.required}
        autoFocus={props.autoFocus}
        aria-invalid={valid ? undefined : 'true'}
        onInput={(e) => props.onInput((e.currentTarget as HTMLInputElement).value)}
      />
    </div>
  );
}

export function ColorPicker(props: { value: string | null; onChange: (c: string) => void; label?: string }): JSX.Element {
  return (
    <div class="swatches" role="radiogroup" aria-label={props.label ?? 'Kleur'}>
      {PALETTE.map((c) => (
        <button
          type="button"
          key={c}
          role="radio"
          aria-checked={props.value?.toLowerCase() === c ? 'true' : 'false'}
          aria-label={c}
          class={cx('swatch', props.value?.toLowerCase() === c && 'is-active')}
          style={{ background: c }}
          onClick={() => props.onChange(c)}
        >
          {props.value?.toLowerCase() === c && <Icon name="check" size={14} strokeWidth={2.5} />}
        </button>
      ))}
    </div>
  );
}

// ---------- sheet / dialog ----------

/**
 * Modal built on <dialog>: a bottom sheet on phones, a centred dialog on wider screens.
 * Children only mount while open. Esc and a backdrop tap close it.
 */
export function Sheet(props: {
  open: boolean;
  onClose: () => void;
  title: ComponentChildren;
  children: ComponentChildren;
  footer?: ComponentChildren;
  wide?: boolean;
  subtitle?: ComponentChildren;
}): JSX.Element | null {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { open, onClose } = props;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      document.documentElement.classList.add('modal-open');
    } else if (!open && d.open) {
      d.close();
    }
    if (!open) document.documentElement.classList.remove('modal-open');
  }, [open]);

  useEffect(() => () => document.documentElement.classList.remove('modal-open'), []);

  return (
    <dialog
      ref={ref}
      class={cx('sheet', props.wide && 'sheet-wide')}
      aria-labelledby={titleId}
      onClose={() => { document.documentElement.classList.remove('modal-open'); if (open) onClose(); }}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
    >
      {open && (
        <div class="sheet-panel">
          <div class="sheet-grabber" aria-hidden="true" />
          <header class="sheet-head">
            <div class="sheet-titles">
              <h2 id={titleId} class="sheet-title">{props.title}</h2>
              {props.subtitle && <div class="sheet-subtitle">{props.subtitle}</div>}
            </div>
            <IconButton icon="x" label="Sluiten" onClick={onClose} />
          </header>
          <div class="sheet-body">{props.children}</div>
          {props.footer && <footer class="sheet-foot">{props.footer}</footer>}
        </div>
      )}
    </dialog>
  );
}

/** Collapsible section with a native <details>. */
export function Disclosure(props: { summary: ComponentChildren; children: ComponentChildren; open?: boolean; icon?: IconName }): JSX.Element {
  return (
    <details class="disclosure" open={props.open}>
      <summary>
        {props.icon && <Icon name={props.icon} size={18} />}
        <span class="disclosure-title">{props.summary}</span>
        <Icon name="chevronDown" size={16} class="disclosure-caret" />
      </summary>
      <div class="disclosure-body">{props.children}</div>
    </details>
  );
}

/** Copy text to the clipboard with a short confirmation state. */
export function CopyButton(props: { text: string; label?: string }): JSX.Element {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.text);
    } catch {
      // Fallback for older WebKit / insecure contexts
      const ta = document.createElement('textarea');
      ta.value = props.text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch { /* ignore */ }
      ta.remove();
    }
    setDone(true);
    setTimeout(() => setDone(false), 1800);
  };
  return (
    <Button small icon={done ? 'check' : 'copy'} onClick={copy}>
      {done ? 'Gekopieerd' : props.label ?? 'Kopiëren'}
    </Button>
  );
}
