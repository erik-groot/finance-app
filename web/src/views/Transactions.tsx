// Transacties (DESIGN §8): large title with the count and In/Uit totals of the filtered set, search capsule + round
// filter button (filter sheet: account, category, kind, period; active filters as removable chips), segmented
// Alles / In / Uit, a review row for uncategorised transactions, day sections with day totals, infinite scroll
// (pages of 100) and the transaction sheet. Filters live in the hash (#/transactions?accountId=&categoryId=…).
// With a category filter (or "Zonder categorie"), split rows show (and the day totals count) only their parts in
// that category (or their parts without a category), like the totals.
import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AccountSummary, CategoriesResponse, Transaction, TransactionListResponse } from '../../../shared/types.ts';
import { isValidDate } from '../../../shared/dates.ts';
import { apiPath, dataVersion, errorMessage, invalidate, peekCache, request, setCache, useQuery } from '../api.ts';
import { CategoryTile, categoryLabel } from '../components/CategoryTile.tsx';
import { Icon, type IconName } from '../components/icons.tsx';
import { CategoryPicker, PageHead, TxGroups, TxSheet, type BackRef } from '../components/tx.tsx';
import { Amount, Button, Chip, cx, EmptyState, ErrorState, LinkButton, Segmented, Sheet, SkeletonRows, Spinner } from '../components/ui.tsx';
import { useDebounced, useInView } from '../hooks.ts';
import { fmtDateMedium, plural } from '../lib/format.ts';
import { ACCOUNT_TYPE_LABELS } from '../lib/labels.ts';
import { matchPeriod, PERIOD_LABELS, periodRange, type PeriodKey } from '../lib/periods.ts';
import { buildHash, intQuery } from '../lib/route.ts';
import { sheetFilterCount, type TxFilters, type TxKind } from '../lib/tx.ts';
import { Page, ToolbarMenu, usePageHeader } from '../page.tsx';
import { navigate, today } from '../state.ts';

const PAGE = 100;

function filtersFrom(query: Record<string, string>): TxFilters {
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

type Direction = 'all' | 'in' | 'out' | 'transfer';
const DIRECTION_KIND: Record<Direction, TxKind | undefined> = { all: undefined, in: 'income', out: 'expense', transfer: 'transfer' };

const ACCOUNT_ICONS: Partial<Record<AccountSummary['type'], IconName>> = {
  checking: 'wallet', savings: 'piggyBank', credit_card: 'card', investment: 'trend', loan: 'landmark',
};

export function Transactions(props: { query: Record<string, string> }): JSX.Element {
  const filters = filtersFrom(props.query);
  const setFilters = (patch: Partial<TxFilters>) => {
    const next = { ...filters, ...patch };
    navigate(buildHash('/transactions', next as Record<string, string | number | boolean | undefined>), { replace: true });
  };
  const clearSheetFilters = () => setFilters({ accountId: undefined, categoryId: undefined, uncategorized: undefined, kind: filters.kind === 'transfer' ? undefined : filters.kind, from: undefined, to: undefined });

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
  // The review row: how many transactions without a category match the search, account and period.
  const reviewable = !filters.categoryId && !filters.uncategorized && filters.kind !== 'transfer';
  const uncat = useQuery<TransactionListResponse>(
    reviewable ? apiPath('/api/transactions', { accountId: filters.accountId, q: filters.q, from: filters.from, to: filters.to, uncategorized: true, limit: 1 }) : null,
  );
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterStart, setFilterStart] = useState<FilterPage>('main');
  const [openTx, setOpenTx] = useState<Transaction | null>(null);

  const account = accounts.data?.find((a) => a.id === filters.accountId);
  const category = cats.data?.categories.find((c) => c.id === filters.categoryId);
  const t = today.value;
  const period = matchPeriod(filters.from, filters.to, t);
  const periodLabel = filters.from || filters.to
    ? period ? PERIOD_LABELS[period] : `${filters.from ? fmtDateMedium(filters.from) : '…'} – ${filters.to ? fmtDateMedium(filters.to) : '…'}`
    : null;
  const anyFilter = Object.values(filters).some((v) => v !== undefined);
  const sheetCount = sheetFilterCount(filters);
  const multiAccount = (accounts.data?.length ?? 0) > 1;
  const direction: Direction = filters.kind === 'income' ? 'in' : filters.kind === 'expense' ? 'out' : filters.kind === 'transfer' ? 'transfer' : 'all';
  const clearAll = () => { setSearch(''); navigate('#/transactions', { replace: true }); };
  const openFilters = (start: FilterPage = 'main') => { setFilterStart(start); setFilterOpen(true); };

  const onUpdated = (tx: Transaction, info: { updatedSimilar: number }) => {
    setList((s) => ({ ...s, items: s.items.map((x) => (x.id === tx.id ? tx : x)) }));
    setOpenTx(tx);
    if (info.updatedSimilar > 0) invalidate();
    else uncat.reload();
  };

  const countText = list.loaded ? plural(list.total, 'transactie', 'transacties') : null;
  usePageHeader({
    title: 'Transacties',
    subtitle: list.loaded && list.total > 0 ? (
      <span class="tx-sub" aria-live="polite">
        <span class="tx-sub-count">{countText}</span>
        <span class="tx-sub-sep" aria-hidden="true"> · </span>
        {/* With In or Uit selected only that side is shown (the other one is € 0,00 by definition). */}
        <span class="tx-sub-totals">
          {filters.kind !== 'expense' && (
            <>In <Amount cents={Math.abs(list.incomeCents)} sign={list.incomeCents !== 0} class={list.incomeCents !== 0 ? 'amt-pos' : 'amt-zero'} /></>
          )}
          {filters.kind !== 'income' && filters.kind !== 'expense' && <span class="tx-sep" aria-hidden="true">·</span>}
          {filters.kind !== 'income' && <>Uit <Amount cents={Math.abs(list.expenseCents)} /></>}
        </span>
      </span>
    ) : list.loaded ? <span class="tx-sub">{countText}</span> : undefined,
    inlineSubtitle: countText ?? undefined,
    actions: (
      <ToolbarMenu
        items={[
          { label: 'Filters', icon: 'sliders', onSelect: () => openFilters() },
          { label: 'Zonder categorie', icon: 'tag', onSelect: () => setFilters({ uncategorized: true, categoryId: undefined, kind: filters.kind === 'transfer' ? undefined : filters.kind }) },
          { label: 'Filters wissen', icon: 'x', onSelect: clearAll, disabled: !anyFilter },
          { label: 'Importeren', icon: 'upload', onSelect: () => navigate('#/import'), separated: true },
          { label: 'Regels', icon: 'rules', onSelect: () => navigate('#/settings/rules') },
        ]}
      />
    ),
  });

  // Active filters as removable chips. Every chip opens what it filters on (so it carries a caret); × removes it.
  const chipLabel = (label: ComponentChildren, tile?: JSX.Element) => (
    <>{tile}<span class="tx-chip-label">{label}</span><Icon name="chevronDown" size={14} class="chip-caret" /></>
  );
  const chips: JSX.Element[] = [];
  if (filters.accountId !== undefined) {
    chips.push(<Chip key="acc" active onClick={() => openFilters()} onRemove={() => setFilters({ accountId: undefined })}>{chipLabel(account?.name ?? 'Rekening')}</Chip>);
  }
  if (filters.categoryId !== undefined) {
    const tile = category ? <CategoryTile name={category.name} color={category.color} size={28} class="tile-xs" /> : undefined;
    chips.push(<Chip key="cat" active onClick={() => openFilters('category')} onRemove={() => setFilters({ categoryId: undefined })}>{chipLabel(category ? categoryLabel(category.name) : 'Categorie', tile)}</Chip>);
  }
  if (filters.uncategorized) {
    chips.push(<Chip key="uncat" active onClick={() => openFilters('category')} onRemove={() => setFilters({ uncategorized: undefined })}>{chipLabel('Zonder categorie')}</Chip>);
  }
  if (filters.kind === 'transfer') {
    chips.push(<Chip key="kind" active onClick={() => openFilters()} onRemove={() => setFilters({ kind: undefined })}>{chipLabel('Overboekingen')}</Chip>);
  }
  if (periodLabel) {
    chips.push(<Chip key="per" active onClick={() => openFilters('period')} onRemove={() => setFilters({ from: undefined, to: undefined })}>{chipLabel(periodLabel)}</Chip>);
  }

  const uncatCount = reviewable ? uncat.data?.total ?? 0 : 0;

  return (
    <Page class="tx-page">
      <div class="tx-controls">
        <div class="search-row" role="search">
          <label class="search">
            <Icon name="search" size={20} />
            <input
              type="search"
              placeholder="Zoek in transacties"
              value={search}
              onInput={(e) => setSearch((e.currentTarget as HTMLInputElement).value)}
              onKeyDown={(e) => { if (e.key === 'Escape' && search) { e.preventDefault(); setSearch(''); } }}
              aria-label="Zoek in transacties"
              enterKeyHint="search"
            />
            {search && (
              <button type="button" class="search-clear" aria-label="Zoekterm wissen" onClick={() => setSearch('')}>
                <Icon name="x" size={14} strokeWidth={2.6} />
              </button>
            )}
          </label>
          <button
            type="button"
            class="filter-btn hit"
            aria-label={sheetCount > 0 ? `Filters (${sheetCount} actief)` : 'Filters'}
            aria-haspopup="dialog"
            aria-pressed={sheetCount > 0 ? 'true' : 'false'}
            onClick={() => openFilters()}
          >
            <Icon name="sliders" size={21} />
            {sheetCount > 0 && <span class="filter-count" aria-hidden="true">{sheetCount}</span>}
          </button>
        </div>
        <Segmented<Direction>
          block
          class="tx-seg"
          label="Richting"
          value={direction}
          options={[{ value: 'all', label: 'Alles' }, { value: 'in', label: 'In' }, { value: 'out', label: 'Uit' }]}
          onChange={(v) => setFilters({ kind: DIRECTION_KIND[v] })}
        />
      </div>

      {chips.length > 0 && (
        <div class="chips tx-chips" role="toolbar" aria-label="Actieve filters">
          {chips}
          {chips.length > 1 && <button type="button" class="btn-link chips-clear" onClick={clearSheetFilters}>Wis alles</button>}
        </div>
      )}

      {uncatCount > 0 && (
        <div class="card card-1 row tx-review">
          <CategoryTile uncategorised />
          <span class="row-main"><span class="row-title one-line">{uncatCount.toLocaleString('nl-NL')} zonder categorie</span></span>
          <button type="button" class="btn btn-sm btn-secondary" onClick={() => setFilters({ uncategorized: true, categoryId: undefined, kind: filters.kind === 'transfer' ? undefined : filters.kind })}>
            Bekijken
          </button>
        </div>
      )}

      {!list.loaded ? (
        list.error ? <ErrorState message={list.error} onRetry={() => void load(true)} /> : <div class="card tx-card tx-skel"><SkeletonRows rows={8} /></div>
      ) : list.items.length === 0 ? (
        anyFilter ? (
          <EmptyState icon="search" title="Geen transacties" actions={<Button variant="link" onClick={clearAll}>Filters wissen</Button>}>
            Niets gevonden voor deze zoekterm of filters.
          </EmptyState>
        ) : (
          <EmptyState
            icon="list"
            title="Nog geen transacties"
            actions={<><LinkButton href="#/import" variant="primary" icon="upload">Importeren</LinkButton><LinkButton href="#/settings/bank" icon="landmark">Bank koppelen</LinkButton></>}
          >
            Importeer een CSV-export van de Rabobank of koppel je betaalrekening om je transacties hier te zien.
          </EmptyState>
        )
      ) : (
        <div class={cx('tx-list-wrap', list.loading && list.items.length > 0 && list.key === basePath && 'is-refreshing-soft')}>
          <TxGroups
            items={list.items}
            onOpen={setOpenTx}
            accounts={accounts.data}
            showAccount={multiAccount && !filters.accountId}
            forCategoryId={filters.categoryId ?? (filters.uncategorized ? 'none' : undefined)}
          />
          {hasMore && (
            <div class="list-more" ref={sentinel}>
              {list.error ? (
                <ErrorState compact message={list.error} onRetry={() => void load(false)} />
              ) : list.loading ? (
                <span class="list-more-line" role="status"><Spinner size={14} />Oudere transacties laden</span>
              ) : (
                <button type="button" class="btn-link" onClick={() => void load(false)}>Meer laden</button>
              )}
            </div>
          )}
          {!hasMore && list.items.length > 20 && <p class="list-end">Dat waren ze allemaal.</p>}
        </div>
      )}

      <FilterSheet
        open={filterOpen}
        start={filterStart}
        onClose={() => setFilterOpen(false)}
        filters={filters}
        setFilters={setFilters}
        onClear={clearSheetFilters}
        accounts={accounts.data}
        categories={cats.data}
        periodLabel={periodLabel}
      />

      <TxSheet tx={openTx} onClose={() => setOpenTx(null)} onUpdated={onUpdated} />
    </Page>
  );
}

// ---------- filter sheet ----------

type FilterPage = 'main' | 'category' | 'period';

/**
 * Filters (applied at once, so no header action): account, category (pushed picker page), kind, period
 * (pushed page with presets and a custom range). Esc / scrim / drag go back from a pushed page.
 */
function FilterSheet(props: {
  open: boolean;
  start: FilterPage;
  onClose: () => void;
  filters: TxFilters;
  setFilters: (p: Partial<TxFilters>) => void;
  onClear: () => void;
  accounts: AccountSummary[] | undefined;
  categories: CategoriesResponse | undefined;
  periodLabel: string | null;
}): JSX.Element {
  const back = useRef<(() => void) | null>(null) as BackRef;
  const [page, setPage] = useState<FilterPage>('main');
  useEffect(() => { if (props.open) setPage(props.start); }, [props.open]);
  back.current = page !== 'main' && props.open ? () => setPage('main') : null;
  const close = () => {
    if (back.current) { back.current(); return; }
    props.onClose();
  };
  const { filters, setFilters } = props;
  const category = props.categories?.categories.find((c) => c.id === filters.categoryId);
  const count = sheetFilterCount(filters);
  const pickCategory = (patch: Partial<TxFilters>) => { setFilters(patch); setPage('main'); };

  return (
    <Sheet open={props.open} onClose={close} title="Filters" class="tx-filters">
      {page === 'category' ? (
        <div class="txpage">
          <PageHead title="Categorie" backLabel="Filters" onBack={() => setPage('main')} large />
          <CategoryPicker
            categories={props.categories}
            value={filters.categoryId ?? null}
            autoFocus
            onPick={(c) => pickCategory({ categoryId: c.id, uncategorized: undefined })}
            options={[
              { key: 'all', label: 'Alle categorieën', tile: 'tag', selected: !filters.categoryId && !filters.uncategorized, onPick: () => pickCategory({ categoryId: undefined, uncategorized: undefined }) },
              { key: 'none', label: 'Zonder categorie', tile: 'uncat', selected: !!filters.uncategorized, onPick: () => pickCategory({ categoryId: undefined, uncategorized: true }) },
            ]}
          />
        </div>
      ) : page === 'period' ? (
        <PeriodPage from={filters.from} to={filters.to} onBack={() => setPage('main')} onApply={(from, to) => { setFilters({ from, to }); setPage('main'); }} />
      ) : (
        <div class="tx-filter-main">
          {(props.accounts?.length ?? 0) > 1 || filters.accountId !== undefined ? (
            <>
              <h3 class="list-head">Rekening</h3>
              <section class="card list" role="radiogroup" aria-label="Rekening">
                <SelRow label="Alle rekeningen" icon="list" on={filters.accountId === undefined} onPick={() => setFilters({ accountId: undefined })} />
                {(props.accounts ?? []).map((a) => (
                  <SelRow
                    key={a.id}
                    label={a.name}
                    sub={`${ACCOUNT_TYPE_LABELS[a.type]}${a.isArchived ? ' · gearchiveerd' : ''}`}
                    icon={ACCOUNT_ICONS[a.type] ?? 'wallet'}
                    on={filters.accountId === a.id}
                    onPick={() => setFilters({ accountId: a.id })}
                  />
                ))}
              </section>
            </>
          ) : null}

          <h3 class="list-head">Categorie en periode</h3>
          <section class="card list">
            <button type="button" class="lrow" onClick={() => setPage('category')}>
              <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="tag" size={18} /></span>
              <span class="lrow-title">Categorie</span>
              <span class="lrow-value tx-fval">
                {category ? <><CategoryTile name={category.name} color={category.color} size={28} class="tile-xs" /><span>{categoryLabel(category.name)}</span></>
                  : filters.uncategorized ? 'Zonder categorie' : 'Alle'}
              </span>
              <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" size={18} /></span>
            </button>
            <button type="button" class="lrow" onClick={() => setPage('period')}>
              <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="calendar" size={18} /></span>
              <span class="lrow-title">Periode</span>
              <span class="lrow-value tx-fval">{props.periodLabel ?? 'Alles'}</span>
              <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" size={18} /></span>
            </button>
          </section>

          <h3 class="list-head">Soort</h3>
          <section class="card list" role="radiogroup" aria-label="Soort">
            <SelRow label="Alles" on={!filters.kind} onPick={() => setFilters({ kind: undefined })} />
            <SelRow label="Inkomsten" on={filters.kind === 'income'} onPick={() => setFilters({ kind: 'income' })} />
            <SelRow label="Uitgaven" on={filters.kind === 'expense'} onPick={() => setFilters({ kind: 'expense' })} />
            <SelRow label="Overboekingen" sub="Tussen je eigen rekeningen" on={filters.kind === 'transfer'} onPick={() => setFilters({ kind: 'transfer' })} />
          </section>

          {count > 0 && (
            <div class="sh-actions">
              <Button variant="destructive" size="lg" onClick={props.onClear}>{count === 1 ? 'Filter wissen' : `${count} filters wissen`}</Button>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

/** A radio row with a check (kit `.lrow.sel`). */
function SelRow(props: { label: string; sub?: string; icon?: IconName; on: boolean; onPick: () => void }): JSX.Element {
  return (
    <button type="button" role="radio" aria-checked={props.on ? 'true' : 'false'} class={cx('lrow sel', props.on && 'is-on')} onClick={props.onPick}>
      {props.icon && <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name={props.icon} size={18} /></span>}
      <span class="sel-text">
        <span class="sel-title">{props.label}</span>
        {props.sub && <span class="sel-sub">{props.sub}</span>}
      </span>
      <Icon name="check" size={22} strokeWidth={2.4} class="sel-check" />
    </button>
  );
}

function PeriodPage(props: { from?: string; to?: string; onBack: () => void; onApply: (from?: string, to?: string) => void }): JSX.Element {
  const t = today.value;
  const [from, setFrom] = useState(props.from ?? '');
  const [to, setTo] = useState(props.to ?? '');
  const active = matchPeriod(props.from, props.to, t);
  const presets = useMemo(() => (Object.keys(PERIOD_LABELS) as PeriodKey[]), []);
  const invalid = !!from && !!to && from > to;
  return (
    <div class="txpage">
      <PageHead
        title="Periode"
        backLabel="Filters"
        onBack={props.onBack}
        action={<Button variant="ink" size="sm" disabled={invalid || (!from && !to)} onClick={() => props.onApply(from || undefined, to || undefined)}>Gereed</Button>}
      />
      <section class="card list" role="radiogroup" aria-label="Periode">
        {presets.map((k) => {
          const r = periodRange(k, t);
          const isActive = active === k && !!(props.from || props.to || k === 'all');
          return <SelRow key={k} label={PERIOD_LABELS[k]} on={isActive} onPick={() => props.onApply(r.from ?? undefined, r.to ?? undefined)} />;
        })}
      </section>
      <h3 class="list-head">Zelf kiezen</h3>
      <section class="card tx-range">
        <label class="tx-range-row">
          <span>Van</span>
          <input class="input" type="date" value={from} max={to || undefined} onInput={(e) => setFrom((e.currentTarget as HTMLInputElement).value)} />
        </label>
        <label class="tx-range-row">
          <span>Tot en met</span>
          <input class="input" type="date" value={to} min={from || undefined} onInput={(e) => setTo((e.currentTarget as HTMLInputElement).value)} />
        </label>
      </section>
      {invalid ? <p class="field-error tx-range-err">De begindatum ligt na de einddatum.</p> : <p class="list-foot">Kies een begin, een einde of allebei en tik op Gereed.</p>}
    </div>
  );
}
