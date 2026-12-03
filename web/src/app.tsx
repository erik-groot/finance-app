// App shell: sidebar (wide) / bottom tab bar (phone), header with privacy toggle, offline banner,
// update toast, toasts, confirm dialog and the routed view.
import type { JSX } from 'preact';
import { useEffect } from 'preact/hooks';
import { toggleHideAmounts } from './api.ts';
import { Icon, type IconName } from './components/icons.tsx';
import { Button, cx, IconButton, Sheet } from './components/ui.tsx';
import { fmtRelativeTime } from './lib/format.ts';
import { parentOf, tabFor, type RouteName, type TabName } from './lib/route.ts';
import { confirmRequest, dismissToast, hideAmounts, offline, route, toasts, updateReady } from './state.ts';
import { applyUpdate } from './sw-register.ts';
import { titleOverride } from './page.tsx';
import { AccountDetail } from './views/AccountDetail.tsx';
import { Accounts } from './views/Accounts.tsx';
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
  notfound: 'Niet gevonden',
};

// Phone tab bar: Rekeningen lives under Meer (and the dashboard card) so Budget can sit second, like YNAB's Plan.
const TABS: Array<{ tab: TabName; href: string; label: string; icon: IconName }> = [
  { tab: 'overview', href: '#/', label: 'Overzicht', icon: 'home' },
  { tab: 'budget', href: '#/budget', label: 'Budget', icon: 'envelope' },
  { tab: 'transactions', href: '#/transactions', label: 'Transacties', icon: 'list' },
  { tab: 'reports', href: '#/reports', label: 'Rapporten', icon: 'chart' },
  { tab: 'more', href: '#/settings', label: 'Meer', icon: 'more' },
];

const SIDEBAR_MAIN: Array<{ tab: TabName; href: string; label: string; icon: IconName }> = [
  { tab: 'overview', href: '#/', label: 'Overzicht', icon: 'home' },
  { tab: 'budget', href: '#/budget', label: 'Budget', icon: 'envelope' },
  { tab: 'transactions', href: '#/transactions', label: 'Transacties', icon: 'list' },
  { tab: 'reports', href: '#/reports', label: 'Rapporten', icon: 'chart' },
  { tab: 'accounts', href: '#/accounts', label: 'Rekeningen', icon: 'wallet' },
];

const SIDEBAR_MORE: Array<{ name: RouteName; href: string; label: string; icon: IconName }> = [
  { name: 'import', href: '#/import', label: 'Importeren', icon: 'upload' },
  { name: 'categories', href: '#/settings/categories', label: 'Categorieën', icon: 'tag' },
  { name: 'rules', href: '#/settings/rules', label: 'Regels', icon: 'sparkle' },
  { name: 'bank', href: '#/settings/bank', label: 'Bankkoppeling', icon: 'bank' },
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
    default: return <NotFound />;
  }
}

function NotFound(): JSX.Element {
  return (
    <div class="empty">
      <div class="empty-icon"><Icon name="info" size={28} /></div>
      <h3 class="empty-title">Deze pagina bestaat niet</h3>
      <div class="empty-actions"><a class="btn btn-primary" href="#/">Naar het overzicht</a></div>
    </div>
  );
}

export function App(): JSX.Element {
  const r = route.value;
  const activeTab = tabFor(r.name);
  const phoneTab: TabName = activeTab === 'accounts' ? 'more' : activeTab; // Rekeningen sits under Meer on phones
  const title = titleOverride.value ?? TITLES[r.name];
  const parent = parentOf(r);

  useEffect(() => {
    document.title = r.name === 'dashboard' ? 'Financiën' : `${title} · Financiën`;
  }, [title, r.name]);

  return (
    <div class="shell">
      <a class="skip-link" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Naar de inhoud</a>
      <nav class="sidebar" aria-label="Hoofdmenu">
        <a class="brand" href="#/">
          <img src="/icons/favicon.svg" width="28" height="28" alt="" />
          <span>Financiën</span>
        </a>
        <ul class="side-nav">
          {SIDEBAR_MAIN.map((t) => (
            <li key={t.tab}>
              <a href={t.href} class={cx('side-link', activeTab === t.tab && 'is-active')} aria-current={activeTab === t.tab ? 'page' : undefined}>
                <Icon name={t.icon} /> <span>{t.label}</span>
              </a>
            </li>
          ))}
        </ul>
        <div class="side-heading">Beheer</div>
        <ul class="side-nav">
          {SIDEBAR_MORE.map((t) => (
            <li key={t.name}>
              <a href={t.href} class={cx('side-link', r.name === t.name && 'is-active')} aria-current={r.name === t.name ? 'page' : undefined}>
                <Icon name={t.icon} /> <span>{t.label}</span>
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <div class="main-col">
        <header class="topbar">
          <div class="topbar-inner">
            {parent ? (
              <a class="icon-btn back-btn" href={parent} aria-label="Terug"><Icon name="back" size={22} /></a>
            ) : null}
            <h1 class="page-title truncate">{title}</h1>
            <div class="topbar-actions">
              <IconButton
                icon={hideAmounts.value ? 'eyeOff' : 'eye'}
                label={hideAmounts.value ? 'Bedragen tonen' : 'Bedragen verbergen'}
                pressed={hideAmounts.value}
                onClick={() => void toggleHideAmounts()}
              />
            </div>
          </div>
        </header>
        {offline.value && <OfflineBanner cachedAt={offline.value.cachedAt} />}
        <main id="main" class="content" tabIndex={-1}>
          <View />
        </main>
      </div>

      <nav class="tabbar" aria-label="Tabbladen">
        {TABS.map((t) => (
          <a key={t.tab} href={t.href} class={cx('tab', phoneTab === t.tab && 'is-active')} aria-current={phoneTab === t.tab ? 'page' : undefined}>
            <Icon name={t.icon} size={22} strokeWidth={phoneTab === t.tab ? 2.1 : 1.75} />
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

function Toasts(): JSX.Element {
  return (
    <div class="toasts" aria-live="polite" aria-atomic="false">
      {toasts.value.map((t) => (
        <div key={t.id} class={cx('toast', `toast-${t.kind}`)} role={t.kind === 'error' ? 'alert' : 'status'}>
          <Icon name={t.kind === 'error' ? 'alert' : t.kind === 'success' ? 'check' : 'info'} size={18} />
          <span class="toast-text">{t.text}</span>
          {t.action && <button type="button" class="toast-action" onClick={() => { t.action?.run(); dismissToast(t.id); }}>{t.action.label}</button>}
          <button type="button" class="toast-close" aria-label="Sluiten" onClick={() => dismissToast(t.id)}><Icon name="x" size={16} /></button>
        </div>
      ))}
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
