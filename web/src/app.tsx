// App shell (Grafiet & Papier, DESIGN.md §5, §8): floating glass tab bar with a sliding lens and a transparent
// top bar with the glass toolbar capsule on phones; a floating inset graphite sidebar and a sticky page toolbar
// on desktop. Plus the offline banner, update toast, toasts, confirm sheet and the routed view.
// Views describe their header with usePageHeader() (page.tsx); the shell renders it.
import { createPortal, type JSX } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { BankStatus, ImportRecord, SyncRunInfo } from '../../shared/types.ts';
import { errorMessage, mutate, toggleHideAmounts, useQuery } from './api.ts';
import { AmtText } from './components/budget/parts.tsx';
import { Icon, type IconName } from './components/icons.tsx';
import { Button, cx, Sheet, toastHost } from './components/ui.tsx';
import { DESKTOP_QUERY, useMediaQuery, useScrolledClass } from './hooks.ts';
import { fmtMoment } from './lib/accounts.ts';
import { fmtRelativeTime, fmtTime } from './lib/format.ts';
import { parentLabel, parentOf, tabFor, type RouteName, type TabName } from './lib/route.ts';
import { pageHeader, titleOverride } from './page.tsx';
import { confirmRequest, dismissToast, hideAmounts, offline, route, toast, toasts, today, updateReady } from './state.ts';
import { applyUpdate } from './sw-register.ts';
import { AccountDetail } from './views/AccountDetail.tsx';
import { Accounts } from './views/Accounts.tsx';
import { Appearance } from './views/Appearance.tsx';
import { Budget } from './views/Budget.tsx';
import { Bank } from './views/Bank.tsx';
import { Categories } from './views/Categories.tsx';
import { Dashboard } from './views/Dashboard.tsx';
import { Data } from './views/Data.tsx';
import { Import } from './views/Import.tsx';
import { More } from './views/More.tsx';
import { Reports } from './views/Reports.tsx';
import { Rules } from './views/Rules.tsx';
import { Transactions } from './views/Transactions.tsx';

const TITLES: Record<RouteName, string> = {
  dashboard: 'Overzicht',
  budget: 'Budget',
  transactions: 'Transacties',
  reports: 'Rapporten',
  accounts: 'Rekeningen',
  account: 'Rekening',
  import: 'Importeren',
  more: 'Meer',
  categories: 'Categorieën',
  rules: 'Regels',
  bank: 'Bankkoppeling',
  data: 'Gegevens',
  appearance: 'Weergave',
  notfound: 'Niet gevonden',
};

// Phone tab bar: Rekeningen lives under Meer (and the dashboard card) so Budget can sit second, like YNAB's Plan.
const TABS: Array<{ tab: TabName; href: string; label: string; icon: IconName }> = [
  { tab: 'overview', href: '#/', label: 'Overzicht', icon: 'house' },
  { tab: 'budget', href: '#/budget', label: 'Budget', icon: 'wallet' },
  { tab: 'transactions', href: '#/transactions', label: 'Transacties', icon: 'arrowsLeftRight' },
  { tab: 'reports', href: '#/reports', label: 'Rapporten', icon: 'chartBar' },
  { tab: 'more', href: '#/settings', label: 'Meer', icon: 'ellipsisCircle' },
];

const SIDEBAR_MAIN: Array<{ tab: TabName; href: string; label: string; icon: IconName }> = [
  { tab: 'overview', href: '#/', label: 'Overzicht', icon: 'house' },
  { tab: 'budget', href: '#/budget', label: 'Budget', icon: 'wallet' },
  { tab: 'transactions', href: '#/transactions', label: 'Transacties', icon: 'arrowsLeftRight' },
  { tab: 'reports', href: '#/reports', label: 'Rapporten', icon: 'chartBar' },
  { tab: 'accounts', href: '#/accounts', label: 'Rekeningen', icon: 'landmark' },
];

// "Beheer" in Meer's order (DESIGN §8 Desktop).
const SIDEBAR_MORE: Array<{ name: RouteName; href: string; label: string; icon: IconName }> = [
  { name: 'import', href: '#/import', label: 'Importeren', icon: 'trayIn' },
  { name: 'bank', href: '#/settings/bank', label: 'Bankkoppeling', icon: 'link' },
  { name: 'categories', href: '#/settings/categories', label: 'Categorieën', icon: 'tag' },
  { name: 'rules', href: '#/settings/rules', label: 'Regels', icon: 'rules' },
  { name: 'appearance', href: '#/settings/weergave', label: 'Weergave', icon: 'contrast' },
  { name: 'data', href: '#/settings/data', label: 'Gegevens', icon: 'database' },
];

function View(): JSX.Element {
  const r = route.value;
  switch (r.name) {
    case 'dashboard': return <Dashboard />;
    case 'budget': return <Budget query={r.query} />;
    case 'transactions': return <Transactions query={r.query} />;
    case 'reports': return <Reports query={r.query} />;
    case 'accounts': return <Accounts />;
    case 'account': return <AccountDetail id={Number(r.params.id)} key={r.params.id} />;
    case 'import': return <Import />;
    case 'more': return <More />;
    case 'categories': return <Categories />;
    case 'rules': return <Rules query={r.query} />;
    case 'bank': return <Bank query={r.query} />;
    case 'data': return <Data />;
    case 'appearance': return <Appearance />;
    default: return <NotFound />;
  }
}

function NotFound(): JSX.Element {
  return (
    <div class="empty">
      <Icon name="info" size={44} strokeWidth={1.5} />
      <h3>Deze pagina bestaat niet</h3>
      <p>Het adres klopt niet (meer).</p>
      <a class="btn-link" href="#/">Naar het overzicht<Icon name="chevronRight" size={16} /></a>
    </div>
  );
}

export function App(): JSX.Element {
  const r = route.value;
  const activeTab = tabFor(r.name);
  const phoneTab: TabName = activeTab === 'accounts' ? 'more' : activeTab; // Rekeningen sits under Meer on phones
  const tabIndex = Math.max(0, TABS.findIndex((t) => t.tab === phoneTab));
  useScrolledClass(24);

  return (
    <div class="shell">
      <a class="skip-link" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Naar de inhoud</a>
      <Sidebar activeTab={activeTab} routeName={r.name} />
      <TopEdges />

      <div class="main-col">
        <main id="main" class="content" tabIndex={-1}>
          {offline.value && <OfflineBanner cachedAt={offline.value.cachedAt} />}
          <PageHead />
          <View />
        </main>
      </div>

      <div class="bottom-fade" aria-hidden="true" />
      <nav class="glass tabbar" aria-label="Tabbladen" style={{ '--tab': String(tabIndex) }}>
        <span class="tab-lens" aria-hidden="true" />
        {TABS.map((t) => (
          <a key={t.tab} href={t.href} class="tab" aria-current={phoneTab === t.tab ? 'page' : undefined}>
            <Icon name={t.icon} size={26} />
            <span>{t.label}</span>
          </a>
        ))}
      </nav>

      <UpdateToast />
      <Toasts />
      <ConfirmHost />
    </div>
  );
}

// ---------- header ----------

function useHeaderModel() {
  const r = route.value;
  const h = pageHeader.value;
  const title = h?.title ?? titleOverride.value ?? TITLES[r.name];
  const parent = parentOf(r);
  const back = h && h.back !== undefined ? h.back : parent ? { href: parent, label: parentLabel(parent) } : null;
  return { r, h, title, back };
}

/** Large title block (phone) / sticky page toolbar (desktop), with the toolbar capsule and back link. */
function PageHead(): JSX.Element {
  const { r, h, title, back } = useHeaderModel();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  // On desktop everything under Meer is in the sidebar, so only deeper pages (an account) get a back button.
  const showBack = back && !(desktop && back.href === '#/settings');
  const showToolbar = h?.toolbar !== false;

  useEffect(() => {
    document.title = r.name === 'dashboard' ? 'Financiën' : `${title} · Financiën`;
  }, [title, r.name]);

  const eye = (
    <button
      type="button"
      class="tb-btn"
      aria-label="Bedragen verbergen"
      title={hideAmounts.value ? 'Bedragen tonen' : 'Bedragen verbergen'}
      aria-pressed={hideAmounts.value ? 'true' : 'false'}
      onClick={() => void toggleHideAmounts()}
    >
      <Icon name={hideAmounts.value ? 'eyeOff' : 'eye'} size={22} />
    </button>
  );
  const sep = h?.actions ? <span class="tb-sep" aria-hidden="true" /> : null;

  return (
    <header class={cx('page-head', showBack && 'has-back')}>
      {showBack && (
        <a class="nav-back" href={back.href} aria-label={`Terug naar ${back.label}`}>
          <Icon name="chevronLeft" size={28} strokeWidth={2.1} />
          <span>{back.label}</span>
        </a>
      )}
      <div class="ph-titles">
        <div class="title-row">
          <h1 class="large-title">{h?.largeTitle ?? title}</h1>
          {h?.titleAccessory && <div class="title-acc">{h.titleAccessory}</div>}
        </div>
        {h?.subtitle && <p class="subtitle">{h.subtitle}</p>}
      </div>
      {(showToolbar || h?.desktopActions) && (
        <div class="ph-actions">
          {h?.desktopActions && <div class="ph-desk-actions">{h.desktopActions}</div>}
          {showToolbar && (
            <div class="glass toolcap" role="toolbar" aria-label="Acties">
              {/* Kit order: phone = eye | menu (kit §toolbar); desktop = page actions (undo, redo, menu) | eye. */}
              {desktop ? <>{h?.actions}{sep}{eye}</> : <>{eye}{sep}{h?.actions}</>}
            </div>
          )}
        </div>
      )}
    </header>
  );
}

/** Phone-only fixed decoration: scroll edge, inline title (after 24px), and the short edge under a back link. */
function TopEdges(): JSX.Element {
  const { h, title, back } = useHeaderModel();
  const inline = h?.inlineTitle ?? title;
  // A long inline title (e.g. "Rabo Spaarrekening") would run into the back label: then the label fades out
  // while the inline title shows (html.nav-tight), leaving the chevron, like iOS. Desktop hides the inline title.
  // Otherwise the title block keeps clear of a back label wider than its default 112px inset ("‹ Rapporten"), on
  // both sides so it stays centred; a long inline subtitle then truncates before the label instead of touching it.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const check = () => {
      const b = document.querySelector<HTMLElement>('.topbar-title b');
      const nb = document.querySelector<HTMLElement>('.nav-back');
      const tight = !!(b && nb && b.scrollWidth > 0 && (innerWidth - b.scrollWidth) / 2 < nb.getBoundingClientRect().right + 8);
      root.classList.toggle('nav-tight', tight);
      // .nav-back starts 6px from the (safe) left edge; .topbar-title adds the safe areas itself.
      const inset = nb && !tight ? Math.ceil(6 + nb.offsetWidth + 8) : 0;
      if (inset > 112) root.style.setProperty('--title-inset', `${inset}px`);
      else root.style.removeProperty('--title-inset');
    };
    check();
    // PageHead sits deeper in the tree and may commit its back link after this effect: look again next frame.
    const raf = requestAnimationFrame(check);
    addEventListener('resize', check);
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener('resize', check);
      root.classList.remove('nav-tight');
      root.style.removeProperty('--title-inset');
    };
  }, [inline, back?.label]);
  return (
    <>
      {back && <div class="nav-edge" aria-hidden="true" />}
      <div class="scroll-edge" aria-hidden="true" />
      <div class="topbar-title" aria-hidden="true">
        <b>{inline}</b>
        {h?.inlineSubtitle && <small>{h.inlineSubtitle}</small>}
      </div>
    </>
  );
}

// ---------- desktop sidebar ----------

function Sidebar(props: { activeTab: TabName; routeName: RouteName }): JSX.Element {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  return (
    <nav class="sidebar" aria-label="Hoofdmenu">
      <a class="sb-brand" href="#/">
        <span class="sb-mark" aria-hidden="true"><Icon name="trend" size={19} strokeWidth={2.1} /></span>
        <span class="sb-name">Financiën</span>
      </a>
      <ul class="sb-nav">
        {SIDEBAR_MAIN.map((t) => (
          <li key={t.tab}>
            <a href={t.href} class="sb-item" aria-current={props.activeTab === t.tab ? 'page' : undefined}>
              <Icon name={t.icon} size={20} /><span>{t.label}</span>
            </a>
          </li>
        ))}
      </ul>
      <h2 class="sb-head">Beheer</h2>
      <ul class="sb-nav">
        {SIDEBAR_MORE.map((t) => (
          <li key={t.name}>
            <a href={t.href} class="sb-item" aria-current={props.routeName === t.name ? 'page' : undefined}>
              <Icon name={t.icon} size={20} /><span>{t.label}</span>
            </a>
          </li>
        ))}
      </ul>
      {desktop ? <SyncStatus /> : null}
    </nav>
  );
}

/** "Vandaag", "Gisteren", "3 dec" or "3 dec 2025" for a timestamp (browser time zone), as in Meer's status line. */
function dayLabel(iso: string): string {
  const s = fmtMoment(iso, today.value).replace(/ \d\d:\d\d$/, '');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * "Bijgewerkt om 07:15 · Vandaag · Rabobank" from the bank connection. Without one it shows the newest import
 * ("Laatste import om 10:03 · 3 dec"), like the status line in Meer (lib/accounts.ts statusLine); else nothing.
 */
function SyncStatus(): JSX.Element {
  const q = useQuery<BankStatus>('/api/bank/status');
  const imports = useQuery<ImportRecord[]>('/api/imports');
  const [busy, setBusy] = useState(false);
  const conns = (q.data?.connections ?? []).filter((c) => c.lastSyncAt);
  if (conns.length === 0) {
    const newest = (imports.data ?? []).reduce<ImportRecord | null>((a, b) => (!a || Date.parse(b.createdAt) > Date.parse(a.createdAt) ? b : a), null);
    if (!newest) return <div class="sb-spacer" />;
    return (
      <div class="sb-foot" role="status">
        <span class="sb-dot" aria-hidden="true" />
        <span class="sb-sync" title={`Laatste import ${fmtRelativeTime(newest.createdAt)}`}>
          <b>Laatste import om {fmtTime(newest.createdAt)}</b>
          <small>{dayLabel(newest.createdAt)} · {newest.format === 'camt053' ? 'CAMT.053' : 'Rabobank'}</small>
        </span>
      </div>
    );
  }
  const latest = conns.reduce((a, b) => (Date.parse(b.lastSyncAt!) > Date.parse(a.lastSyncAt!) ? b : a));
  const active = q.data?.connections.some((c) => c.status === 'active') ?? false;
  const iso = latest.lastSyncAt!;
  const day = dayLabel(iso);
  const ok = active && latest.status === 'active' && !latest.lastError;

  const sync = async () => {
    setBusy(true);
    try {
      const runs = await mutate<SyncRunInfo[]>('POST', '/api/bank/sync');
      const failed = runs.filter((run) => run.status === 'error' || run.status === 'rate_limited');
      const added = runs.reduce((n, run) => n + run.newTransactions, 0);
      if (failed.length > 0) toast(failed[0].message ?? 'Bijwerken is niet gelukt', 'error');
      else toast(added > 0 ? `${added} nieuwe ${added === 1 ? 'transactie' : 'transacties'} opgehaald` : 'Alles is bijgewerkt', 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="sb-foot" role="status">
      <span class={cx('sb-dot', !ok && 'is-warn')} aria-hidden="true" />
      <span class="sb-sync" title={`Laatst bijgewerkt ${fmtRelativeTime(iso)}`}>
        <b>Bijgewerkt om {fmtTime(iso)}</b>
        <small>{day} · {latest.aspspName}</small>
      </span>
      {active && (
        <button type="button" class={cx('sb-btn', busy && 'is-busy')} aria-label="Nu bijwerken" title="Nu bijwerken" disabled={busy} onClick={() => void sync()}>
          <Icon name="refresh" size={18} />
        </button>
      )}
    </div>
  );
}

// ---------- banners, toasts, confirm ----------

function OfflineBanner(props: { cachedAt: string | null }): JSX.Element {
  return (
    <div class="offline-banner" role="status">
      <Icon name="cloudOff" size={16} />
      <span>
        {props.cachedAt ? <>Offline: laatst bijgewerkt {fmtRelativeTime(props.cachedAt)}</> : 'Offline: geen verbinding met de server'}
      </span>
    </div>
  );
}

function UpdateToast(): JSX.Element | null {
  if (!updateReady.value) return null;
  return (
    <div class="update-toast" role="status">
      <Icon name="sparkle" size={18} />
      <span>Nieuwe versie beschikbaar</span>
      <Button small variant="primary" onClick={applyUpdate}>Vernieuwen</Button>
    </div>
  );
}

/**
 * The toast stack. Normally a fixed element in the shell. While a sheet is open it moves into that sheet's
 * <dialog> (toastHost, ui.tsx): a modal dialog sits in the browser's top layer and makes the rest of the page inert,
 * so toasts left in the shell would be covered by the sheet (phone) or dimmed under the scrim (desktop), with a
 * dead "Ongedaan maken" button and nothing announced. Changing host remounts the stack.
 */
function Toasts(): JSX.Element {
  const host = toastHost.value;
  return host ? createPortal(<ToastStack inSheet />, host) : <ToastStack />;
}

function ToastStack(props: { inSheet?: boolean }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  // Inside a sheet the stack is a manual popover: that puts it in the top layer above the dialog, in its usual
  // place on screen, untouched by the sheet's own transform (drag, enter) and overflow clip. Being a descendant of
  // the dialog it stays clickable and in the accessibility tree. Without popover support (Safari < 17) it stays a
  // fixed child of the dialog, which is above the sheet too.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !props.inSheet || typeof el.showPopover !== 'function') return;
    try {
      el.setAttribute('popover', 'manual');
      el.showPopover();
    } catch {
      el.removeAttribute('popover');
    }
  }, []);
  // Two live regions (they exist before a toast is added, which is what gets announced reliably): errors are
  // assertive so they interrupt, the rest polite. The toasts carry no role of their own, so nothing is read twice.
  const item = (t: (typeof toasts.value)[number]) => (
    <div key={t.id} class={cx('toast', `toast-${t.kind}`)}>
      <Icon name={t.kind === 'error' ? 'alert' : t.kind === 'success' ? 'checkCircle' : 'info'} size={18} />
      <span class="toast-text"><AmtText text={t.text} /></span>
      {t.action && <button type="button" class="toast-action" onClick={() => { t.action?.run(); dismissToast(t.id); }}>{t.action.label}</button>}
      <button type="button" class="toast-close" aria-label="Sluiten" onClick={() => dismissToast(t.id)}><Icon name="x" size={16} /></button>
    </div>
  );
  return (
    <div ref={ref} class="toasts">
      <div class="toast-lane" aria-live="assertive" aria-atomic="false">{toasts.value.filter((t) => t.kind === 'error').map(item)}</div>
      <div class="toast-lane" aria-live="polite" aria-atomic="false">{toasts.value.filter((t) => t.kind !== 'error').map(item)}</div>
    </div>
  );
}

function ConfirmHost(): JSX.Element {
  const req = confirmRequest.value;
  const close = (ok: boolean) => {
    req?.resolve(ok);
    confirmRequest.value = null;
  };
  return (
    <Sheet
      open={req !== null}
      onClose={() => close(false)}
      title={req?.title ?? ''}
      footer={
        <>
          <Button onClick={() => close(false)}>Annuleren</Button>
          <Button variant={req?.danger ? 'danger' : 'primary'} onClick={() => close(true)}>{req?.confirmLabel ?? 'Doorgaan'}</Button>
        </>
      }
    >
      {req?.message && <p class="confirm-text">{req.message}</p>}
    </Sheet>
  );
}
