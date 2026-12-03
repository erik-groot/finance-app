// Transacties: debounced search, filter chips (kept in the hash), day-grouped list with day totals,
// infinite scroll (pages of 100), totals for the filtered set, and the detail sheet. With a category filter (or
// "Niet gecategoriseerd"), split rows show (and the day totals count) only their lines in that category (or
// their lines without a category), like the totals bar.
import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AccountSummary, CategoriesResponse, Transaction, TransactionListResponse } from '../../../shared/types.ts';
import { isValidDate } from '../../../shared/dates.ts';
import { apiPath, dataVersion, errorMessage, invalidate, peekCache, request, setCache, useQuery } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { CategoryPicker, TxGroups, TxSheet } from '../components/tx.tsx';
import { Amount, Button, Chip, EmptyState, ErrorState, LinkButton, Sheet, SkeletonRows } from '../components/ui.tsx';
import { useDebounced, useInView } from '../hooks.ts';
import { fmtDateMedium, plural } from '../lib/format.ts';
import { ACCOUNT_TYPE_LABELS } from '../lib/labels.ts';
import { matchPeriod, PERIOD_LABELS, periodRange, type PeriodKey } from '../lib/periods.ts';
import { buildHash, intQuery } from '../lib/route.ts';
import { Page } from '../page.tsx';
import { navigate, today } from '../state.ts';

const PAGE = 100;

type Kind = 'income' | 'expense' | 'transfer';

interface Filters {
  accountId?: number;
  categoryId?: number;
  uncategorized?: boolean;
  kind?: Kind;
  q?: string;
  from?: string;
  to?: string;
}

function filtersFrom(query: Record<string, string>): Filters {
  const kind = query.kind === 'income' || query.kind === 'expense' || query.kind === 'transfer' ? query.kind : undefined;
  return {
    accountId: intQuery(query, 'accountId'),
    categoryId: intQuery(query, 'categoryId'),
    uncategorized: query.uncategorized === '1' || query.uncategorized === 'true' || undefined,
    kind,
    q: query.q?.trim() || undefined,
    from: isValidDate(query.from) ? query.from : undefined,
    to: isValidDate(query.to) ? query.to : undefined,
  };
}

interface ListState {
  key: string;
  items: Transaction[];
  total: number;
  incomeCents: number;
  expenseCents: number;
  loading: boolean;
  error: string | null;
  loaded: boolean;
}

export function Transactions(props: { query: Record<string, string> }): JSX.Element {
  const filters = filtersFrom(props.query);
  const setFilters = (patch: Partial<Filters>) => {
    const next = { ...filters, ...patch };
    navigate(buildHash('/transactions', next as Record<string, string | number | boolean | undefined>), { replace: true });
  };

  // Search: local input state, debounced into the hash
  const [search, setSearch] = useState(filters.q ?? '');
  const debounced = useDebounced(search, 300);
  useEffect(() => {
    if ((debounced.trim() || undefined) !== filters.q) setFilters({ q: debounced.trim() || undefined });
  }, [debounced]);
  useEffect(() => {
    // External navigation (e.g. a link with ?q=) updates the input
    if ((filters.q ?? '') !== search.trim()) setSearch(filters.q ?? '');
  }, [filters.q]);

  const basePath = apiPath('/api/transactions', { ...filters });
  const version = dataVersion.value;
  const [list, setList] = useState<ListState>(() => {
    const cached = peekCache<TransactionListResponse>(`${basePath}#p0`);
    return { key: basePath, items: cached?.items ?? [], total: cached?.total ?? 0, incomeCents: cached?.incomeCents ?? 0, expenseCents: cached?.expenseCents ?? 0, loading: true, error: null, loaded: !!cached };
  });
  const seq = useRef(0);
  const listRef = useRef(list);
  listRef.current = list;

  async function load(reset: boolean): Promise<void> {
    const cur = listRef.current;
    const sameKey = cur.key === basePath;
    if (!reset && (cur.loading || cur.items.length >= cur.total)) return;
    const mySeq = ++seq.current;
    const offset = reset ? 0 : cur.items.length;
    // A refresh of the same filter keeps everything that was already loaded (up to the API max)
    const limit = reset ? (sameKey ? Math.min(500, Math.max(PAGE, cur.items.length)) : PAGE) : PAGE;
    if (reset && !sameKey) {
      const cached = peekCache<TransactionListResponse>(`${basePath}#p0`);
      setList({ key: basePath, items: cached?.items ?? [], total: cached?.total ?? 0, incomeCents: cached?.incomeCents ?? 0, expenseCents: cached?.expenseCents ?? 0, loading: true, error: null, loaded: !!cached });
    } else {
      setList((s) => ({ ...s, loading: true, error: null }));
    }
    try {
      const res = await request<TransactionListResponse>(apiPath('/api/transactions', { ...filters, limit, offset }));
      if (mySeq !== seq.current) return;
      if (offset === 0) setCache(`${basePath}#p0`, () => ({ ...res, items: res.items.slice(0, PAGE) }));
      setList((s) => ({
        key: basePath,
        items: offset === 0 ? res.items : [...s.items, ...res.items.filter((t) => !s.items.some((x) => x.id === t.id))],
        total: res.total,
        incomeCents: res.incomeCents,
        expenseCents: res.expenseCents,
        loading: false,
        error: null,
        loaded: true,
      }));
    } catch (err) {
      if (mySeq !== seq.current) return;
      setList((s) => ({ ...s, loading: false, error: errorMessage(err) }));
    }
  }

  useEffect(() => { void load(true); }, [basePath, version]);

  const hasMore = list.loaded && list.items.length < list.total;
  const sentinel = useInView(() => void load(false), hasMore && !list.loading && !list.error);

  const accounts = useQuery<AccountSummary[]>('/api/accounts');
  const cats = useQuery<CategoriesResponse>('/api/categories');
  const [sheet, setSheet] = useState<null | 'account' | 'category' | 'period'>(null);
  const [openTx, setOpenTx] = useState<Transaction | null>(null);

  const account = accounts.data?.find((a) => a.id === filters.accountId);
  const category = cats.data?.categories.find((c) => c.id === filters.categoryId);
  const t = today.value;
  const period = matchPeriod(filters.from, filters.to, t);
  const periodLabel = filters.from || filters.to
    ? period ? PERIOD_LABELS[period] : `${filters.from ? fmtDateMedium(filters.from) : '…'} – ${filters.to ? fmtDateMedium(filters.to) : '…'}`
    : 'Periode';
  const anyFilter = Object.values(filters).some((v) => v !== undefined);
  const multiAccount = (accounts.data?.length ?? 0) > 1;

  const onUpdated = (tx: Transaction, info: { updatedSimilar: number }) => {
    setList((s) => ({ ...s, items: s.items.map((x) => (x.id === tx.id ? tx : x)) }));
    setOpenTx(tx);
    if (info.updatedSimilar > 0) invalidate();
  };

  return (
    <Page>
      <div class="filters">
        <div class="search-field search-main">
          <Icon name="search" size={18} />
          <input
            type="search"
            class="input"
            placeholder="Zoek op naam, omschrijving of notitie"
            value={search}
            onInput={(e) => setSearch((e.currentTarget as HTMLInputElement).value)}
            aria-label="Zoeken in transacties"
            enterKeyHint="search"
          />
        </div>
        <div class="chips" role="toolbar" aria-label="Filters">
          <Chip active={!!filters.from || !!filters.to} icon="calendar" onClick={() => setSheet('period')} onRemove={filters.from || filters.to ? () => setFilters({ from: undefined, to: undefined }) : undefined}>
            {periodLabel}
          </Chip>
          {multiAccount || filters.accountId ? (
            <Chip active={!!filters.accountId} icon="wallet" onClick={() => setSheet('account')} onRemove={filters.accountId ? () => setFilters({ accountId: undefined }) : undefined}>
              {account?.name ?? 'Rekening'}
            </Chip>
          ) : null}
          <Chip active={!!filters.categoryId} color={category?.color} icon={category ? undefined : 'tag'} onClick={() => setSheet('category')} onRemove={filters.categoryId ? () => setFilters({ categoryId: undefined }) : undefined}>
            {category?.name ?? 'Categorie'}
          </Chip>
          {(['income', 'expense', 'transfer'] as const).map((k) => (
            <Chip key={k} active={filters.kind === k} onClick={() => setFilters({ kind: filters.kind === k ? undefined : k })}>
              {k === 'income' ? 'Inkomsten' : k === 'expense' ? 'Uitgaven' : 'Overboekingen'}
            </Chip>
          ))}
          <Chip active={!!filters.uncategorized} onClick={() => setFilters({ uncategorized: filters.uncategorized ? undefined : true, categoryId: undefined })}>
            Niet gecategoriseerd
          </Chip>
          {anyFilter && <button type="button" class="link chips-clear" onClick={() => { setSearch(''); navigate('#/transactions', { replace: true }); }}>Wis filters</button>}
        </div>
      </div>

      {list.loaded && list.items.length > 0 && (
        <div class="totals-bar" aria-live="polite">
          <span>{plural(list.total, 'transactie', 'transacties')}</span>
          <span class="totals-amounts">
            <span>In <Amount cents={Math.abs(list.incomeCents)} class="amt-pos" /></span>
            <span>Uit <Amount cents={Math.abs(list.expenseCents)} /></span>
          </span>
        </div>
      )}

      {!list.loaded ? (
        list.error ? <ErrorState message={list.error} onRetry={() => void load(true)} /> : <div class="card card-flush"><SkeletonRows rows={8} /></div>
      ) : list.items.length === 0 ? (
        anyFilter ? (
          <EmptyState icon="search" title="Geen transacties gevonden" actions={<Button onClick={() => { setSearch(''); navigate('#/transactions', { replace: true }); }}>Filters wissen</Button>}>
            Probeer een andere zoekterm of minder filters.
          </EmptyState>
        ) : (
          <EmptyState
            icon="list"
            title="Nog geen transacties"
            actions={<><LinkButton href="#/import" variant="primary" icon="upload">Importeren</LinkButton><LinkButton href="#/settings/bank" icon="bank">Bank koppelen</LinkButton></>}
          >
            Importeer een CSV-export van de Rabobank of koppel je betaalrekening om je transacties hier te zien.
          </EmptyState>
        )
      ) : (
        <div class={list.loading && list.items.length > 0 && list.key === basePath ? 'is-refreshing-soft' : undefined}>
          <TxGroups
            items={list.items}
            onOpen={setOpenTx}
            showAccount={multiAccount && !filters.accountId}
            forCategoryId={filters.categoryId ?? (filters.uncategorized ? 'none' : undefined)}
          />
          {hasMore && (
            <div class="load-more" ref={sentinel}>
              {list.error ? <ErrorState compact message={list.error} onRetry={() => void load(false)} /> : <Button onClick={() => void load(false)} busy={list.loading}>Meer laden</Button>}
            </div>
          )}
          {!hasMore && list.items.length > 20 && <p class="list-end muted">Dat waren ze allemaal.</p>}
        </div>
      )}

      <Sheet open={sheet === 'account'} onClose={() => setSheet(null)} title="Rekening">
        <div class="option-list">
          <button type="button" class="option" aria-pressed={!filters.accountId ? 'true' : 'false'} onClick={() => { setFilters({ accountId: undefined }); setSheet(null); }}>
            <span class="grow">Alle rekeningen</span>{!filters.accountId && <Icon name="check" size={18} />}
          </button>
          {(accounts.data ?? []).map((a) => (
            <button type="button" key={a.id} class="option" aria-pressed={filters.accountId === a.id ? 'true' : 'false'} onClick={() => { setFilters({ accountId: a.id }); setSheet(null); }}>
              <span class="grow"><span class="block">{a.name}</span><small class="muted">{ACCOUNT_TYPE_LABELS[a.type]}{a.isArchived ? ' · gearchiveerd' : ''}</small></span>
              {filters.accountId === a.id && <Icon name="check" size={18} />}
            </button>
          ))}
        </div>
      </Sheet>

      <Sheet open={sheet === 'category'} onClose={() => setSheet(null)} title="Categorie">
        <CategoryPicker
          categories={cats.data}
          value={filters.categoryId ?? null}
          autoFocus
          onPick={(c) => { setFilters(c ? { categoryId: c.id, uncategorized: undefined } : { categoryId: undefined, uncategorized: true }); setSheet(null); }}
        />
      </Sheet>

      <PeriodSheet
        open={sheet === 'period'}
        onClose={() => setSheet(null)}
        from={filters.from}
        to={filters.to}
        onApply={(from, to) => { setFilters({ from, to }); setSheet(null); }}
      />

      <TxSheet tx={openTx} onClose={() => setOpenTx(null)} onUpdated={onUpdated} />
    </Page>
  );
}

function PeriodSheet(props: { open: boolean; onClose: () => void; from?: string; to?: string; onApply: (from?: string, to?: string) => void }): JSX.Element {
  const t = today.value;
  const [from, setFrom] = useState(props.from ?? '');
  const [to, setTo] = useState(props.to ?? '');
  useEffect(() => { if (props.open) { setFrom(props.from ?? ''); setTo(props.to ?? ''); } }, [props.open]);
  const active = matchPeriod(props.from, props.to, t);
  const presets = useMemo(() => (Object.keys(PERIOD_LABELS) as PeriodKey[]), []);
  const invalid = !!from && !!to && from > to;
  return (
    <Sheet
      open={props.open}
      onClose={props.onClose}
      title="Periode"
      footer={<Button variant="primary" disabled={invalid} onClick={() => props.onApply(from || undefined, to || undefined)}>Toepassen</Button>}
    >
      <div class="option-list">
        {presets.map((k) => {
          const r = periodRange(k, t);
          const isActive = active === k && !!(props.from || props.to || k === 'all');
          return (
            <button type="button" key={k} class="option" aria-pressed={isActive ? 'true' : 'false'} onClick={() => props.onApply(r.from ?? undefined, r.to ?? undefined)}>
              <span class="grow">{PERIOD_LABELS[k]}</span>
              {isActive && <Icon name="check" size={18} />}
            </button>
          );
        })}
      </div>
      <div class="custom-range">
        <h3 class="txd-label">Zelf kiezen</h3>
        <div class="form-row">
          <label class="field"><span class="field-label">Van</span><input class="input" type="date" value={from} max={to || undefined} onInput={(e) => setFrom((e.currentTarget as HTMLInputElement).value)} /></label>
          <label class="field"><span class="field-label">Tot en met</span><input class="input" type="date" value={to} min={from || undefined} onInput={(e) => setTo((e.currentTarget as HTMLInputElement).value)} /></label>
        </div>
        {invalid && <p class="field-error">De begindatum ligt na de einddatum.</p>}
      </div>
    </Sheet>
  );
}
