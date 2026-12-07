// Small UI building blocks shared by all views.
import type { ButtonHTMLAttributes, ComponentChildren, JSX } from 'preact';
import { signal } from '@preact/signals';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { formatCents, parseEuroInput } from '../../../shared/money.ts';
import { calmCategoryColor } from '../lib/colors.ts';
import { sheetClosed, sheetOpened, topSheet } from '../lib/sheet-stack.ts';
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

/**
 * Paper card (r22). pad=false or list=true → no padding (a grouped list of .row / .lrow children);
 * single=true → single-row card (r20, attention rows and banners).
 */
export function Card(props: {
  title?: ComponentChildren;
  action?: ComponentChildren;
  children: ComponentChildren;
  class?: string;
  pad?: boolean;
  list?: boolean;
  single?: boolean;
  id?: string;
}): JSX.Element {
  return (
    <section class={cx('card', props.pad === false && 'card-flush', props.list && 'list', props.single && 'card-1', props.class)} id={props.id}>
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

// ---------- buttons ----------

/**
 * Button variants (DESIGN §2, §6): primary = ink capsule (alias 'ink'), secondary = sunken, ghost = accent text,
 * danger = brick text on sunken (alias 'destructive'), cream / on-slab = on the graphite slab, accent = rare
 * accent fill, link = text link. size 'sm' = 32 high (44px hit area), 'lg' = 50 high (sheet footers).
 */
export type ButtonVariant = 'primary' | 'ink' | 'secondary' | 'ghost' | 'danger' | 'destructive' | 'cream' | 'on-slab' | 'accent' | 'link';

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'icon' | 'size' | 'type' | 'disabled'> & {
  variant?: ButtonVariant;
  icon?: IconName;
  busy?: boolean;
  small?: boolean;
  size?: 'sm' | 'md' | 'lg';
  block?: boolean;
  type?: 'button' | 'submit';
  disabled?: boolean;
};

function buttonClass(variant: ButtonVariant, size: 'sm' | 'md' | 'lg', block: boolean | undefined): string {
  if (variant === 'link') return cx('btn-link', block && 'btn-block');
  return cx('btn', `btn-${variant}`, size === 'sm' && 'btn-sm', size === 'lg' && 'btn-lg', block && 'btn-block');
}

export function Button(props: ButtonProps): JSX.Element {
  const { variant = 'secondary', icon, busy, small, size, block, children, class: klass, type = 'button', disabled, ...rest } = props;
  const sz = size ?? (small ? 'sm' : 'md');
  return (
    <button
      {...rest}
      type={type}
      class={cx(buttonClass(variant, sz, block), busy && 'is-busy', klass as string)}
      disabled={disabled || busy}
      aria-busy={busy ? 'true' : undefined}
    >
      {busy ? <Spinner /> : icon ? <Icon name={icon} size={sz === 'sm' ? 16 : 18} /> : null}
      {children && <span>{children}</span>}
    </button>
  );
}

/** Icon-only button (44px). round = 36px sunken circle (sheet close, small actions). */
export function IconButton(props: {
  icon: IconName;
  label: string;
  onClick?: (e: MouseEvent) => void;
  class?: string;
  pressed?: boolean;
  disabled?: boolean;
  round?: boolean;
}): JSX.Element {
  return (
    <button
      type="button"
      class={cx(props.round ? 'btn-round' : 'icon-btn', props.class)}
      aria-label={props.label}
      title={props.label}
      aria-pressed={props.pressed === undefined ? undefined : props.pressed ? 'true' : 'false'}
      onClick={props.onClick}
      disabled={props.disabled}
    >
      <Icon name={props.icon} size={props.round ? 17 : 20} />
    </button>
  );
}

/** Link styled as a button (in-app hash routes or downloads). */
export function LinkButton(props: {
  href: string;
  children: ComponentChildren;
  variant?: ButtonVariant;
  icon?: IconName;
  small?: boolean;
  size?: 'sm' | 'md' | 'lg';
  block?: boolean;
  download?: boolean | string;
  external?: boolean;
}): JSX.Element {
  const { variant = 'secondary' } = props;
  return (
    <a
      href={props.href}
      class={buttonClass(variant, props.size ?? (props.small ? 'sm' : 'md'), props.block)}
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
      {props.icon && <div class="empty-icon"><Icon name={props.icon} size={props.compact ? 32 : 44} strokeWidth={1.5} /></div>}
      <h3 class="empty-title">{props.title}</h3>
      {props.children && <div class="empty-text">{props.children}</div>}
      {props.actions && <div class="empty-actions">{props.actions}</div>}
    </div>
  );
}

export function ErrorState(props: { message: string; onRetry?: () => void; compact?: boolean }): JSX.Element {
  return (
    <div class={cx('error-state', props.compact && 'error-compact')} role="alert">
      <span class="tile tile-neg" aria-hidden="true"><Icon name="alert" size={20} /></span>
      <div class="error-text">
        <strong>Dit lukte niet</strong>
        <span>{props.message}</span>
      </div>
      {props.onRetry && <Button small icon="refresh" onClick={props.onRetry}>Opnieuw</Button>}
    </div>
  );
}

/**
 * Attention-row style notice (DESIGN §6): a single-row paper card with a tinted 36px tile
 * (warning = amber ⚠, error = brick, success = green ✓, info = accent ⓘ), a 17/600 title and a short reason.
 */
export function Notice(props: { tone?: 'info' | 'warning' | 'error' | 'success'; title?: string; children?: ComponentChildren; action?: ComponentChildren; onClose?: () => void; icon?: IconName }): JSX.Element {
  const tone = props.tone ?? 'info';
  const icon: IconName = props.icon ?? (tone === 'success' ? 'checkCircle' : tone === 'info' ? 'info' : tone === 'error' ? 'minusCircle' : 'alert');
  const tile = tone === 'success' ? 'tile-pos' : tone === 'info' ? 'tile-accent' : tone === 'error' ? 'tile-neg' : 'tile-warn';
  return (
    <div class={cx('notice', `notice-${tone}`)} role={tone === 'error' ? 'alert' : 'status'}>
      <span class={cx('tile', tile)} aria-hidden="true"><Icon name={icon} size={20} /></span>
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

/** Small round colour mark. Stored hex colours are shown as their calm chart fill (DESIGN §2), never raw. */
export function Dot(props: { color: string | null | undefined; size?: number }): JSX.Element {
  const s = props.size ?? 10;
  const calm = calmCategoryColor(props.color);
  const style: Record<string, string> = { width: `${s}px`, height: `${s}px` };
  if (calm) { style['--dot-l'] = calm.light.fill; style['--dot-d'] = calm.dark.fill; } else style.background = props.color || 'var(--ink-3)';
  return <span class={cx('dot', calm && 'dot-calm')} style={style} aria-hidden="true" />;
}

/** Status pill (DESIGN §6): only for underfunded (warn) / overspent (neg), always with a shape. Never for zero. */
export function Pill(props: { tone: 'warn' | 'neg' | 'pos' | 'neutral'; icon?: IconName; children: ComponentChildren; label?: string; class?: string }): JSX.Element {
  const icon: IconName | undefined = props.icon ?? (props.tone === 'warn' ? 'ring' : props.tone === 'neg' ? 'minusCircle' : props.tone === 'pos' ? 'check' : undefined);
  return (
    <span class={cx('pill', `pill-${props.tone}`, props.class)}>
      {icon && <Icon name={icon} size={14} strokeWidth={2.2} />}
      {/* aria-label is ignored on a plain span: the label goes in as hidden text instead of the visible words */}
      {props.label ? <><span aria-hidden="true">{props.children}</span><span class="sr-only">{props.label}</span></> : props.children}
    </span>
  );
}

/** Section title (Title 2) outside a card, with an optional accent link on the right. */
export function SectionHead(props: { title: ComponentChildren; link?: { href: string; label: string }; id?: string }): JSX.Element {
  return (
    <div class="section-head">
      <h2 class="section-title" id={props.id}>{props.title}</h2>
      {props.link && <a class="section-link" href={props.link.href}>{props.link.label}<Icon name="chevronRight" size={16} /></a>}
    </div>
  );
}

// ---------- controls ----------

/**
 * Segmented control (DESIGN §6): --sunken track, selected segment on paper. Counts show as small badges only
 * when > 0 (tone 'warn' amber, 'neg' brick). block = full width with equal segments (Budget, Transacties);
 * default = content width (scrolls when long). Max 3 segments on a phone when they carry counts.
 */
/**
 * Keyboard for a radiogroup of buttons (ARIA radio pattern): one tab stop (the checked radio, else the first), and
 * the arrow keys, Home and End move to another radio and check it. Pass to the group's onKeyDown; give each radio
 * `tabIndex={radioTabIndex(checked, index, anyChecked)}`.
 */
export function radioGroupKeys(e: KeyboardEvent): void {
  const group = e.currentTarget as HTMLElement;
  const radios = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')];
  const i = radios.indexOf(document.activeElement as HTMLButtonElement);
  if (i < 0 || radios.length < 2) return;
  const next = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (i + 1) % radios.length
    : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (i - 1 + radios.length) % radios.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? radios.length - 1 : null;
  if (next === null) return;
  e.preventDefault();
  radios[next].focus();
  radios[next].click();
}
export const radioTabIndex = (checked: boolean, index: number, anyChecked: boolean): number => (checked || (!anyChecked && index === 0) ? 0 : -1);

export function Segmented<T extends string>(props: {
  value: T;
  options: Array<{ value: T; label: string; count?: number; tone?: 'warn' | 'neg'; disabled?: boolean }>;
  onChange: (v: T) => void;
  label: string;
  small?: boolean;
  block?: boolean;
  class?: string;
}): JSX.Element {
  return (
    <div class={cx('seg segmented', props.block ? 'seg-eq' : 'seg-inline', props.small && 'seg-sm', props.class)} role="radiogroup" aria-label={props.label} onKeyDown={radioGroupKeys}>
      {props.options.map((o, i) => (
        <button
          type="button"
          key={o.value}
          role="radio"
          aria-checked={o.value === props.value ? 'true' : 'false'}
          tabIndex={radioTabIndex(o.value === props.value, i, props.options.some((x) => x.value === props.value))}
          disabled={o.disabled}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
          {o.count !== undefined && o.count > 0 && <span class={cx('seg-count', o.tone)}>{o.count}</span>}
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

// ---------- sheet / dialog ----------

const DESKTOP_MQ = '(min-width: 900px)';
const matches = (q: string): boolean => typeof matchMedia === 'function' && matchMedia(q).matches;

/** Remove the page scroll lock unless another sheet is still open (nested sheets, e.g. the split editor). */
function releaseScrollLock(self: HTMLDialogElement | null): void {
  const others = [...document.querySelectorAll<HTMLDialogElement>('dialog.sheet[open]')].some((d) => d !== self);
  if (!others) document.documentElement.classList.remove('modal-open');
}

/**
 * Where toasts render while a sheet is open: the toast slot inside the topmost open <dialog> (null = no sheet,
 * toasts stay in the shell). showModal() puts the dialog in the browser's top layer and makes the rest of the page
 * inert, so a toast in the page would sit under the sheet, unclickable and silent for a screen reader.
 * A sheet leaves the list as soon as it starts closing, so a "saved" toast is not carried away with it.
 */
export const toastHost = signal<HTMLElement | null>(null);
let openSheets: HTMLElement[] = [];
function trackSheet(slot: HTMLElement | null, isOpen: boolean): void {
  if (!slot) return;
  openSheets = isOpen ? sheetOpened(openSheets, slot) : sheetClosed(openSheets, slot);
  toastHost.value = topSheet(openSheets);
}

interface SheetContent {
  title: ComponentChildren;
  subtitle?: ComponentChildren;
  children: ComponentChildren;
  footer?: ComponentChildren;
  action?: ComponentChildren;
}

/**
 * Modal built on <dialog> (DESIGN §6 Sheet). Phone: inset 8px r47 panel over an unblurred scrim, slides in
 * (400ms) and out (250ms, before dialog.close()), drag down on the grabber/header to dismiss. Desktop: centred
 * r26 dialog. Header: round close on the left, centred title (+ subtitle), optional trailing `action`
 * (e.g. "Gereed" on edit sheets). `footer` = full-width buttons at the bottom (action sheets).
 * detent 'large' = tall sheet (forms, editors). Children only mount while open (and during the exit).
 * Esc and a scrim tap call onClose; the page behind is scroll-locked (html.modal-open).
 */
export function Sheet(props: {
  open: boolean;
  onClose: () => void;
  title: ComponentChildren;
  children: ComponentChildren;
  footer?: ComponentChildren;
  wide?: boolean;
  subtitle?: ComponentChildren;
  action?: ComponentChildren;
  detent?: 'medium' | 'large';
  class?: string;
}): JSX.Element | null {
  const ref = useRef<HTMLDialogElement>(null);
  const toastSlot = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const { open } = props;
  const onCloseRef = useRef(props.onClose);
  onCloseRef.current = props.onClose;
  const openRef = useRef(open);
  openRef.current = open;
  const [closing, setClosing] = useState(false);
  const [, rerender] = useState(0);
  const prevOpen = useRef(false);
  const last = useRef<SheetContent | null>(null);
  if (open) last.current = { title: props.title, subtitle: props.subtitle, children: props.children, footer: props.footer, action: props.action };
  // While the exit animation runs, keep rendering the last content (also in the very render where `open`
  // turns false, so the children are not unmounted and remounted).
  const exiting = !open && (closing || prevOpen.current);
  const content: SheetContent | null = open || exiting ? last.current : null;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drag = useRef<{ id: number; y0: number; t0: number; dy: number } | null>(null);

  const finishClose = () => {
    timer.current = null;
    const d = ref.current;
    if (!d) return;
    d.classList.remove('is-closing');
    d.style.transform = '';
    d.style.transition = '';
    if (d.open) d.close();
    releaseScrollLock(d);
    trackSheet(toastSlot.current, false);
    setClosing(false);
  };

  useLayoutEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open) {
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      d.classList.remove('is-closing', 'is-dragging');
      d.style.transform = '';
      d.style.transition = '';
      if (!d.open) d.showModal();
      document.documentElement.classList.add('modal-open');
      trackSheet(toastSlot.current, true);
      setClosing(false);
    } else if (d.open && !timer.current) {
      // Exit animation first, then close (the content stays rendered meanwhile).
      trackSheet(toastSlot.current, false);
      setClosing(true);
      d.classList.remove('is-dragging');
      d.style.transition = '';
      d.style.transform = '';
      d.classList.add('is-closing');
      const ms = matches('(prefers-reduced-motion: reduce)') || matches(DESKTOP_MQ) ? 170 : 260;
      timer.current = setTimeout(finishClose, ms);
    } else if (!open && !d.open && prevOpen.current && !timer.current) {
      // Already closed natively (e.g. the browser closed it): drop the content we kept for an exit.
      prevOpen.current = false;
      rerender((n) => n + 1);
    }
    prevOpen.current = open;
  }, [open]);

  useEffect(() => {
    const slot = toastSlot.current;
    return () => {
      if (timer.current) clearTimeout(timer.current);
      const d = ref.current;
      if (d?.open) d.close();
      releaseScrollLock(d);
      trackSheet(slot, false);
    };
  }, []);

  // ---- drag down to dismiss (phone; grabber + header) ----
  const onPointerDown = (e: PointerEvent) => {
    const d = ref.current;
    if (!d || !openRef.current || e.button !== 0 || matches(DESKTOP_MQ)) return;
    if ((e.target as Element).closest('button, a, input, select, textarea, [role="button"]')) return;
    drag.current = { id: e.pointerId, y0: e.clientY, t0: performance.now(), dy: 0 };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent) => {
    const g = drag.current;
    const d = ref.current;
    if (!g || !d || e.pointerId !== g.id) return;
    const raw = e.clientY - g.y0;
    g.dy = raw > 0 ? raw : raw / 6; // a little resistance upwards
    if (Math.abs(raw) > 3) d.classList.add('is-dragging');
    d.style.transform = `translateY(${g.dy}px)`;
  };
  const snapBack = () => {
    const d = ref.current;
    if (!d) return;
    d.classList.remove('is-dragging');
    d.style.transition = 'transform 300ms var(--ease-sheet)';
    d.style.transform = '';
    setTimeout(() => { if (d.style.transform === '') d.style.transition = ''; }, 320);
  };
  const onPointerUp = (e: PointerEvent) => {
    const g = drag.current;
    const d = ref.current;
    if (!g || !d || e.pointerId !== g.id) return;
    drag.current = null;
    const dt = Math.max(1, performance.now() - g.t0);
    const velocity = g.dy / dt; // px per ms
    const far = g.dy > Math.min(140, d.offsetHeight * 0.25);
    if (far || (velocity > 0.6 && g.dy > 24)) {
      onCloseRef.current();
      // If the owner keeps the sheet open (e.g. asks for confirmation), spring back.
      setTimeout(() => { if (openRef.current) snapBack(); }, 80);
    } else if (g.dy !== 0) {
      snapBack();
    } else {
      d.classList.remove('is-dragging');
    }
  };
  const onPointerCancel = () => { if (drag.current) { drag.current = null; snapBack(); } };
  const dragProps = { onPointerDown, onPointerMove, onPointerUp, onPointerCancel };

  return (
    <dialog
      ref={ref}
      class={cx('sheet', props.wide && 'sheet-wide', props.detent === 'large' && 'sheet-large', props.class)}
      aria-labelledby={titleId}
      onClose={() => {
        releaseScrollLock(ref.current);
        if (!ref.current?.open) trackSheet(toastSlot.current, false);
        if (openRef.current) onCloseRef.current();
      }}
      onCancel={(e) => { e.preventDefault(); if (openRef.current) onCloseRef.current(); }}
      onClick={(e) => { if (e.target === ref.current && openRef.current) onCloseRef.current(); }}
    >
      {content && (
        <div class="sheet-panel">
          <div class="sheet-grabber" aria-hidden="true" {...dragProps} />
          <header class="sheet-head" {...dragProps}>
            <IconButton icon="x" label="Sluiten" round onClick={() => { if (openRef.current) onCloseRef.current(); }} />
            <div class="sheet-titles">
              <h2 id={titleId} class="sheet-title">{content.title}</h2>
              {content.subtitle && <div class="sheet-subtitle">{content.subtitle}</div>}
            </div>
            {content.action ?? <span class="sheet-head-spacer" aria-hidden="true" />}
          </header>
          <div class="sheet-body">{content.children}</div>
          {content.footer && <footer class="sheet-foot">{content.footer}</footer>}
        </div>
      )}
      {/* Toasts render here while this is the topmost open sheet (toastHost; app.tsx Toasts). */}
      <div ref={toastSlot} class="sheet-toasts" />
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
