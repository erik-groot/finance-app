// Page wrapper and the page-header API used by views (design/IMPLEMENTATION.md "Foundation API").
//
// The shell (app.tsx) renders the header for every route: on phones the large title block, the glass toolbar
// capsule (privacy eye + page actions), the back link and the inline title that fades in after scrolling; on
// desktop the sticky page toolbar (title left, actions right). Views describe their header with
// usePageHeader({...}); without it the route's default title is shown. useTitle(...) keeps working.
import { createPortal, Fragment, type ComponentChildren, type JSX } from 'preact';
import { signal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Icon, type IconName } from './components/icons.tsx';
import { cx } from './components/ui.tsx';

/** Views may override the header title (e.g. the account name on the detail page). */
export const titleOverride = signal<string | null>(null);

export function useTitle(title: string | null | undefined): void {
  useEffect(() => {
    titleOverride.value = title ?? null;
    return () => { titleOverride.value = null; };
  }, [title]);
}

export interface PageHeaderOptions {
  /** Large title, inline title and document title. Default: the route's title. */
  title?: string;
  /** Custom content for the large title (e.g. a month button with a chevron). The text stays `title`. */
  largeTitle?: ComponentChildren;
  /** Line(s) under the large title (15px --ink-2). Pass a fragment with <span class="amt"> for money. */
  subtitle?: ComponentChildren;
  /** Trailing control in the title row: month steppers, a period chip. Paper, never glass. */
  titleAccessory?: ComponentChildren;
  /** Centred title after 24px of scroll (phone). Default: `title`. */
  inlineTitle?: string;
  /** Small line under the inline title, e.g. <><span class="amt">€ 312,40</span> toe te wijzen</>. */
  inlineSubtitle?: ComponentChildren;
  /** Extra buttons inside the glass capsule, before the privacy eye: <ToolbarButton/>, <ToolbarMenu/>. */
  actions?: ComponentChildren;
  /** Paper controls left of the capsule in the desktop page toolbar (e.g. a .mswitch). Hidden on phones. */
  desktopActions?: ComponentChildren;
  /** false = no capsule (Meer, Weergave: no amounts, no menu; their privacy switch lives in the list). */
  toolbar?: boolean;
  /** Override the back link ({ href, label }), or null to hide it. Default: parentOf(route). */
  back?: { href: string; label: string } | null;
}

interface StoredHeader extends PageHeaderOptions { owner: object }

/** Current page header (set by the mounted view). Read by the shell only. */
export const pageHeader = signal<StoredHeader | null>(null);

/**
 * Describe the page header for the current screen. Call once, at the top of the view component, on every
 * render (the options may contain JSX that closes over the view's state). Only the shell re-renders.
 */
export function usePageHeader(opts: PageHeaderOptions): void {
  const owner = useRef<object>({});
  useLayoutEffect(() => {
    pageHeader.value = { ...opts, owner: owner.current };
  });
  useLayoutEffect(() => () => {
    if (pageHeader.peek()?.owner === owner.current) pageHeader.value = null;
  }, []);
}

/** Content column. `wide` for dashboards and tables (desktop max 1220px), default for lists (760px). */
export function Page(props: { children: ComponentChildren; wide?: boolean; class?: string }): JSX.Element {
  return <div class={cx('page', props.wide && 'page-wide', props.class)}>{props.children}</div>;
}

// ---------- toolbar capsule parts ----------

/** A round button inside the glass toolbar capsule (pass via usePageHeader({ actions })). */
export function ToolbarButton(props: {
  icon: IconName;
  label: string;
  onClick?: (e: MouseEvent) => void;
  href?: string;
  pressed?: boolean;
  disabled?: boolean;
}): JSX.Element {
  if (props.href && !props.disabled) {
    return (
      <a class="tb-btn" href={props.href} aria-label={props.label} title={props.label}>
        <Icon name={props.icon} size={22} />
      </a>
    );
  }
  return (
    <button
      type="button"
      class="tb-btn"
      aria-label={props.label}
      title={props.label}
      aria-pressed={props.pressed === undefined ? undefined : props.pressed ? 'true' : 'false'}
      aria-disabled={props.disabled ? 'true' : undefined}
      onClick={(e) => { if (!props.disabled) props.onClick?.(e); }}
    >
      <Icon name={props.icon} size={22} />
    </button>
  );
}

/** Thin divider between capsule buttons. */
export function ToolbarSep(): JSX.Element {
  return <span class="tb-sep" aria-hidden="true" />;
}

export interface MenuItem {
  label: string;
  icon?: IconName;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Draw a separator above this item. */
  separated?: boolean;
}

/**
 * Ellipsis button in the capsule that opens a temporary glass menu (the one temporary glass layer).
 * Closes on selection, outside tap and Esc; focus returns to the button.
 */
export function ToolbarMenu(props: { label?: string; items: MenuItem[]; icon?: IconName }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const label = props.label ?? 'Menu';

  const toggle = () => {
    if (!open) {
      // The menu is portalled to <body> (a backdrop-filter ancestor would trap it), so place it under the capsule.
      const anchor = (btn.current?.closest('.toolcap') ?? btn.current)?.getBoundingClientRect();
      if (anchor) setPos({ top: Math.round(anchor.bottom + 8), right: Math.max(8, Math.round(window.innerWidth - anchor.right)) });
    }
    setOpen((o) => !o);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !btn.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); btn.current?.focus(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>('.menu-item-g:not([aria-disabled="true"])') ?? [])];
        if (items.length === 0) return;
        e.preventDefault();
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
        items[next].focus();
      }
    };
    // A route change (back gesture, keyboard shortcut) closes it too: the shell reuses this component across
    // routes at the same place in the capsule, so its open state would otherwise carry over to the next page.
    const onRoute = () => setOpen(false);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    addEventListener('hashchange', onRoute);
    requestAnimationFrame(() => menu.current?.querySelector<HTMLButtonElement>('.menu-item-g')?.focus());
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
      removeEventListener('hashchange', onRoute);
    };
  }, [open]);

  return (
    <>
      <button
        ref={btn}
        type="button"
        class="tb-btn"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open ? 'true' : 'false'}
        onClick={toggle}
      >
        <Icon name={props.icon ?? 'ellipsis'} size={22} />
      </button>
      {open && createPortal(
        // --menu-top places the menu and caps its height to the room below (components.css .glass-menu); a long
        // menu (Budget: up to 12 items) scrolls inside .menu-scroll in landscape, at large text sizes and on small phones.
        <div ref={menu} class="glass glass-menu" role="menu" aria-label={label} style={pos ? { '--menu-top': `${pos.top}px`, right: `${pos.right}px` } : undefined}>
          <div class="menu-scroll" role="presentation">
            {props.items.map((it, i) => (
              <Fragment key={it.label}>
                {it.separated && i > 0 && <div class="menu-sep" role="separator" />}
                <button
                  type="button"
                  role="menuitem"
                  class={cx('menu-item-g', it.danger && 'is-danger')}
                  aria-disabled={it.disabled ? 'true' : undefined}
                  onClick={() => {
                    if (it.disabled) return;
                    setOpen(false);
                    btn.current?.focus();
                    it.onSelect();
                  }}
                >
                  <span>{it.label}</span>
                  {it.icon && <Icon name={it.icon} size={20} />}
                </button>
              </Fragment>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
