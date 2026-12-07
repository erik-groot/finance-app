// Hash route parsing/building. Pure: no window access, so it is unit testable in Node.

export type RouteName =
  | 'dashboard'
  | 'budget'
  | 'transactions'
  | 'reports'
  | 'accounts'
  | 'account'
  | 'import'
  | 'more'
  | 'categories'
  | 'rules'
  | 'bank'
  | 'data'
  | 'appearance'
  | 'notfound';

export type TabName = 'overview' | 'budget' | 'transactions' | 'reports' | 'accounts' | 'more';

export interface Route {
  name: RouteName;
  path: string;                      // normalised, e.g. '/accounts/12'
  params: Record<string, string>;
  query: Record<string, string>;
}

type QueryValue = string | number | boolean | null | undefined;

const ROUTES: Array<{ pattern: string; name: RouteName }> = [
  { pattern: '/', name: 'dashboard' },
  { pattern: '/budget', name: 'budget' },
  { pattern: '/transactions', name: 'transactions' },
  { pattern: '/reports', name: 'reports' },
  { pattern: '/accounts', name: 'accounts' },
  { pattern: '/accounts/:id', name: 'account' },
  { pattern: '/import', name: 'import' },
  { pattern: '/settings', name: 'more' },
  { pattern: '/settings/categories', name: 'categories' },
  { pattern: '/settings/rules', name: 'rules' },
  { pattern: '/settings/bank', name: 'bank' },
  { pattern: '/settings/data', name: 'data' },
  { pattern: '/settings/weergave', name: 'appearance' },
];

/** Parse '#/accounts/12?tab=x' (leading '#' optional). Unknown paths give name 'notfound'. */
export function parseHash(hash: string): Route {
  let s = (hash ?? '').replace(/^#/, '');
  if (!s.startsWith('/')) s = `/${s}`;
  const qIndex = s.indexOf('?');
  const rawPath = qIndex >= 0 ? s.slice(0, qIndex) : s;
  const rawQuery = qIndex >= 0 ? s.slice(qIndex + 1) : '';

  let path = rawPath.replace(/\/{2,}/g, '/');
  if (path.length > 1) path = path.replace(/\/+$/, '');

  const query: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(rawQuery)) query[k] = v;

  const segs = path.split('/').filter(Boolean);
  for (const r of ROUTES) {
    const params = matchPattern(r.pattern, segs);
    if (params) return { name: r.name, path, params, query };
  }
  return { name: 'notfound', path, params: {}, query };
}

function matchPattern(pattern: string, segs: string[]): Record<string, string> | null {
  const pSegs = pattern.split('/').filter(Boolean);
  if (pSegs.length !== segs.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pSegs.length; i++) {
    const p = pSegs[i];
    if (p.startsWith(':')) {
      // Only numeric ids are valid route params in this app
      if (!/^\d+$/.test(segs[i])) return null;
      params[p.slice(1)] = segs[i];
    } else {
      let seg: string;
      try { seg = decodeURIComponent(segs[i]); } catch { return null; }
      if (p !== seg) return null;
    }
  }
  return params;
}

/** Build '#/transactions?accountId=3'. Empty/null/false values are omitted; true becomes '1'. */
export function buildHash(path: string, query: Record<string, QueryValue> = {}): string {
  const p = path.startsWith('/') ? path : `/${path}`;
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === null || v === undefined || v === '' || v === false) continue;
    qs.set(k, v === true ? '1' : String(v));
  }
  const q = qs.toString();
  return `#${p}${q ? `?${q}` : ''}`;
}

/** Which bottom tab / sidebar entry is active for a route. */
export function tabFor(name: RouteName): TabName {
  switch (name) {
    case 'dashboard': return 'overview';
    case 'budget': return 'budget';
    case 'transactions': return 'transactions';
    case 'reports': return 'reports';
    case 'accounts':
    case 'account': return 'accounts';
    default: return 'more';
  }
}

/** Parent route for the header back button (null on top-level pages). */
export function parentOf(route: Route): string | null {
  switch (route.name) {
    case 'account': return '#/accounts';
    case 'accounts':
    case 'import':
    case 'categories':
    case 'rules':
    case 'bank':
    case 'data':
    case 'appearance': return '#/settings';
    default: return null;
  }
}

/** Label of the back link for a parent hash from parentOf ('#/settings' → 'Meer'). */
export function parentLabel(parentHash: string): string {
  switch (parseHash(parentHash).name) {
    case 'more': return 'Meer';
    case 'accounts': return 'Rekeningen';
    case 'dashboard': return 'Overzicht';
    case 'budget': return 'Budget';
    case 'transactions': return 'Transacties';
    case 'reports': return 'Rapporten';
    default: return 'Terug';
  }
}

/** Integer query param or undefined. */
export function intQuery(q: Record<string, string>, key: string): number | undefined {
  const v = q[key];
  if (v == null || v === '' || !/^-?\d+$/.test(v)) return undefined;
  return Number(v);
}
