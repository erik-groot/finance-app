// Transaction rows, day-grouped lists, the category picker and the transaction sheet (DESIGN §6, §8 Transacties).
//
// The transaction sheet is a detail sheet (each row applies at once, no header action) with pushed pages inside
// it: the category picker and the split editor (DESIGN §8: "Split editor = large detent pushed inside it").
// A pushed page renders its own header (<PageHead>: back chevron, title, optional "Gereed"); the sheet's own header
// hides while one is shown (CSS :has in transactions.css). Esc, a scrim tap and a drag down go back one page.
import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  AccountSummary, CategoriesResponse, Category, RuleCondition, RuleField, RuleOperator, SimilarResponse, Transaction, TransactionListResponse, TransactionPatch,
  TransactionPatchResponse,
} from '../../../shared/types.ts';
import { formatCents } from '../../../shared/money.ts';
import { apiPath, errorMessage, request, useQuery } from '../api.ts';
import { lsGetJson, lsSet, today, toast } from '../state.ts';
import { fmtDayRelative, fmtIban, fmtNumber, plural } from '../lib/format.ts';
import { RULE_FIELD_LABELS, RULE_OPERATOR_LABELS, SOURCE_LABELS, learnedRuleText } from '../lib/labels.ts';
import {
  accountLabels, amountForCategory, dayHeading, featuredCategories, groupByDate, groupCategories, heroParts, isSplitTx, partsLabel,
  pushRecent, splitLabel, suggestCategories, weekdayDate, type CategoryFilter,
} from '../lib/tx.ts';
import { CategoryTile, categoryLabel } from './CategoryTile.tsx';
import { Icon, type IconName } from './icons.tsx';
import { AmtText } from './budget/parts.tsx';
import { SplitPartsCard } from './split/parts.tsx';
import { SplitEditor } from './split/SplitEditor.tsx';
import { Amount, Badge, Button, cx, Field, Sheet, Spinner } from './ui.tsx';

/** localStorage key: the categories picked most recently (ids, newest first), shown first in pickers. */
export const LS_RECENT_CATEGORIES = 'fin.recentCategories';

export function recentCategories(): number[] {
  const v = lsGetJson<unknown>(LS_RECENT_CATEGORIES, []);
  return Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x)) : [];
}

export function rememberCategory(id: number): void {
  lsSet(LS_RECENT_CATEGORIES, JSON.stringify(pushRecent(lsGetJson<unknown>(LS_RECENT_CATEGORIES, []), id)));
}

/** Line glyph for a transfer tile: the other account's kind when known. */
export function transferIcon(tx: Transaction, accountsById?: Map<number, AccountSummary>): IconName {
  const other = tx.transferAccountId != null ? accountsById?.get(tx.transferAccountId) : undefined;
  if (other?.type === 'savings') return 'piggyBank';
  if (other?.type === 'credit_card') return 'card';
  return 'arrowsLeftRight';
}

/** The leading tile of a transaction (DESIGN §6 Transaction row). */
export function TxTile(props: { tx: Transaction; size?: 36 | 44; transferIcon?: IconName }): JSX.Element {
  const { tx } = props;
  const size = props.size ?? 36;
  if (tx.isTransfer) return <CategoryTile icon={props.transferIcon ?? 'arrowsLeftRight'} size={size} />;
  if (isSplitTx(tx)) return <CategoryTile icon="split" size={size} />;
  if (tx.categoryId === null) return <CategoryTile uncategorised size={size} />;
  return <CategoryTile name={tx.categoryName} color={tx.categoryColor} size={size} />;
}

// ---------- rows ----------

/**
 * One transaction in a list (DESIGN §6 Transaction row): tile · payee (one line) · meta · amount. Expenses are ink,
 * income green with "+", transfers --ink-2 with ⇄; uncategorised rows say "Kies categorie" in the accent; pending
 * rows "In behandeling" in italics; split rows "Gesplitst · 2" on a neutral split tile (no dots).
 * `forCategoryId` (a list of one category, or 'none' for the uncategorised list) shows a split row's part for that
 * category, with "deel van € 74,80" under it. Without `onOpen` the row is static (rule test results).
 */
export function TxRow(props: {
  tx: Transaction;
  onOpen?: (tx: Transaction) => void;
  showAccount?: boolean;
  showDate?: boolean;
  forCategoryId?: CategoryFilter;
  /** Short account word for the meta line ("Betaal"); default the account name. */
  accountLabel?: string;
  transferIcon?: IconName;
}): JSX.Element {
  const { tx } = props;
  const split = isSplitTx(tx);
  const uncategorized = !split && tx.categoryId === null && !tx.isTransfer;
  const pending = tx.status === 'pending';
  const part = split && props.forCategoryId != null ? amountForCategory(tx, props.forCategoryId) : null;
  const date = props.showDate ? fmtDayRelative(tx.bookingDate, today.value) : null;
  const account = props.showAccount ? props.accountLabel ?? tx.accountName : null;

  let primary: ComponentChildren;
  if (pending) primary = <><Icon name="clock" size={13} />In behandeling</>;
  else if (tx.isTransfer) primary = 'Overboeking';
  else if (split) primary = splitLabel(tx);
  else if (uncategorized) primary = props.onOpen ? <span class="meta-pick">Kies categorie</span> : 'Zonder categorie';
  else primary = categoryLabel(tx.categoryName);
  // "Kies categorie" stands alone (DESIGN mockup); other metas add the date and the account. Those extras are
  // separate tokens: one that does not fit is left out whole (transactions.css .tx-meta), never cut to "· …".
  const extras = [date, uncategorized && !pending ? null : account].filter((x): x is string => !!x);

  const amount = part !== null ? (
    <span class="row-trail">
      <Amount cents={part} variant="flow" class="row-amt" />
      <span class="row-note">deel van <span class="amt">{formatCents(Math.abs(tx.amountCents))}</span></span>
    </span>
  ) : tx.isTransfer ? (
    <span class="row-amt amt amt-transfer"><Icon name="arrowsLeftRightH" size={15} />{formatCents(tx.amountCents)}</span>
  ) : (
    <Amount cents={tx.amountCents} variant="flow" class="row-amt" />
  );

  const inner = (
    <>
      <TxTile tx={tx} transferIcon={props.transferIcon} />
      <span class="row-main">
        <span class="row-title one-line">{tx.payee || 'Onbekend'}</span>
        <span class={cx('row-meta tx-meta', pending && 'meta-pending')}>
          <span class="tx-meta-main">{primary}</span>
          {extras.map((x) => <span key={x} class="tx-meta-opt"> · {x}</span>)}
        </span>
      </span>
      {amount}
    </>
  );
  if (!props.onOpen) return <div class="row trow">{inner}</div>;
  return <button type="button" class="row trow" onClick={() => props.onOpen?.(tx)}>{inner}</button>;
}

/**
 * Day sections (DESIGN §6 Day section): header outside the card ("Vandaag", "Gisteren", "Maandag 16 november")
 * with the day total right (transfers left out, pending included), the day's rows in one grouped card.
 */
export function TxGroups(props: {
  items: Transaction[];
  onOpen: (tx: Transaction) => void;
  showAccount?: boolean;
  forCategoryId?: CategoryFilter;
  accounts?: AccountSummary[];
}): JSX.Element {
  const groups = groupByDate(props.items, { categoryId: props.forCategoryId ?? null });
  const t = today.value;
  const labels = useMemo(() => accountLabels(props.accounts ?? []), [props.accounts]);
  const byId = useMemo(() => new Map((props.accounts ?? []).map((a) => [a.id, a])), [props.accounts]);
  return (
    <div class="tx-groups">
      {groups.map((g) => (
        <section class="tx-day" key={g.date} aria-label={dayHeading(g.date, t)}>
          <h2 class="day-head">
            <span>{dayHeading(g.date, t)}</span>
            {g.totalCents !== 0 && <Amount cents={g.totalCents} sign={g.totalCents > 0} class="day-total" />}
          </h2>
          <div class="card tx-card">
            {g.items.map((tx) => (
              <TxRow
                key={tx.id}
                tx={tx}
                onOpen={props.onOpen}
                showAccount={props.showAccount}
                forCategoryId={props.forCategoryId}
                accountLabel={labels.get(tx.accountId)}
                transferIcon={transferIcon(tx, byId)}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

// ---------- pushed page header (inside a sheet) ----------

/**
 * Header of a page pushed inside a sheet: round back chevron, centred title, optional trailing action
 * ("Gereed"). Sticky at the top of the sheet body. `large` = the sheet takes the large detent while shown.
 * The title takes focus when the page opens (unless the page focuses a field itself), and the body scrolls to the top.
 */
export function PageHead(props: { title: string; backLabel: string; onBack: () => void; action?: ComponentChildren; large?: boolean }): JSX.Element {
  const head = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const body = head.current?.closest('.sheet-body');
    if (body) body.scrollTop = 0;
  }, []);
  useEffect(() => {
    // Runs before the page's own effects (siblings after it), so a search field that autofocuses still wins.
    title.current?.focus({ preventScroll: true });
  }, []);
  return (
    <header ref={head} class={cx('pg-head', props.large && 'pg-large')}>
      <button type="button" class="btn-round" aria-label={`Terug naar ${props.backLabel}`} title={`Terug naar ${props.backLabel}`} onClick={props.onBack}>
        <Icon name="chevronLeft" size={17} strokeWidth={2.2} />
      </button>
      <h2 ref={title} class="pg-title" tabIndex={-1}>{props.title}</h2>
      {props.action ?? <span class="sheet-head-spacer" aria-hidden="true" />}
    </header>
  );
}

// ---------- category picker ----------

/** A fixed option above the categories ("Geen categorie", "Alle categorieën"). */
export interface PickerOption {
  key: string;
  label: string;
  tile: 'uncat' | IconName;
  selected: boolean;
  onPick: () => void;
}

/**
 * Search capsule + category rows grouped under their group names (exactly as stored), a short "featured" list
 * first (suggested for this payee, then recently used), and optional fixed options on top. `before` / `after`
 * render around the list (e.g. a memo field, or the learn switches that stick to the bottom).
 */
export function CategoryPicker(props: {
  categories: CategoriesResponse | undefined;
  value: number | null;
  onPick: (c: Category) => void;
  incoming?: boolean;
  autoFocus?: boolean;
  featured?: number[];
  featuredLabel?: string;
  options?: PickerOption[];
  before?: ComponentChildren;
  after?: ComponentChildren;
}): JSX.Element {
  const [q, setQ] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Only autofocus with a fine pointer: on phones the keyboard would cover the list.
    // preventScroll: the field sits under the sticky page header, so a focus scroll would tuck it under the header.
    if (props.autoFocus && window.matchMedia('(pointer: fine)').matches) inputRef.current?.focus({ preventScroll: true });
  }, []);
  const groups = useMemo(
    () => (props.categories ? groupCategories(props.categories.groups, props.categories.categories, { query: q, includeId: props.value, preferKind: props.incoming ? 'income' : 'expense' }) : []),
    [props.categories, q, props.value, props.incoming],
  );
  const byId = useMemo(() => new Map((props.categories?.categories ?? []).map((c) => [c.id, c])), [props.categories]);
  const featured = (props.featured ?? []).map((id) => byId.get(id)).filter((c): c is Category => !!c && (!c.isHidden || c.id === props.value));
  const options = q === '' ? props.options ?? [] : [];

  const row = (c: Category, meta?: string) => {
    const sel = props.value === c.id;
    return (
      <button type="button" role="option" key={c.id} aria-selected={sel ? 'true' : 'false'} class={cx('row cpick-row', sel && 'is-on')} onClick={() => props.onPick(c)}>
        <CategoryTile name={c.name} color={c.color} />
        <span class="row-main">
          <span class="row-title">{categoryLabel(c.name)}</span>
          {meta && <span class="row-meta">{meta}</span>}
        </span>
        <span class="cpick-trail">
          {c.isHidden && <Badge>verborgen</Badge>}
          <Icon name="check" size={20} strokeWidth={2.4} class="cpick-check" />
        </span>
      </button>
    );
  };

  return (
    <div class="cpick">
      {props.before}
      <label class="search cpick-search">
        <Icon name="search" size={20} />
        <input
          ref={inputRef}
          type="search"
          placeholder="Zoek een categorie"
          value={q}
          onInput={(e) => setQ((e.currentTarget as HTMLInputElement).value)}
          aria-label="Zoek een categorie"
          enterKeyHint="search"
        />
      </label>
      {!props.categories ? (
        <div class="cpick-loading"><Spinner /> Categorieën laden…</div>
      ) : (
        <div class="cpick-list" role="listbox" aria-label="Categorieën">
          {options.length > 0 && (
            <div class="card cpick-card" role="group" aria-label="Opties">
              {options.map((o) => (
                <button type="button" role="option" key={o.key} aria-selected={o.selected ? 'true' : 'false'} class={cx('row cpick-row', o.selected && 'is-on')} onClick={o.onPick}>
                  {o.tile === 'uncat' ? <CategoryTile uncategorised /> : <CategoryTile icon={o.tile} />}
                  <span class="row-main"><span class="row-title">{o.label}</span></span>
                  <span class="cpick-trail"><Icon name="check" size={20} strokeWidth={2.4} class="cpick-check" /></span>
                </button>
              ))}
            </div>
          )}
          {q === '' && featured.length > 0 && (
            <>
              {/* the group's aria-label names it; a heading is not allowed inside a listbox */}
              <div class="list-head" aria-hidden="true">{props.featuredLabel ?? 'Recent gebruikt'}</div>
              <div class="card cpick-card" role="group" aria-label={props.featuredLabel ?? 'Recent gebruikt'}>
                {featured.map((c) => row(c, c.groupName))}
              </div>
            </>
          )}
          {groups.map(({ group, categories }) => (
            <div class="cpick-group" key={group.id} role="presentation">
              <div class="list-head" aria-hidden="true">{group.name}</div>
              <div class="card cpick-card" role="group" aria-label={group.name}>
                {categories.map((c) => row(c))}
              </div>
            </div>
          ))}
        </div>
      )}
      {props.categories && groups.length === 0 && (
        <div class="empty empty-compact">
          <Icon name="search" size={44} strokeWidth={1.5} />
          <h3>Geen categorie gevonden</h3>
          <p>Niets gevonden voor “{q}”.</p>
        </div>
      )}
      {props.after}
    </div>
  );
}

// ---------- transaction sheet ----------

const STATUS_LABELS: Record<Transaction['status'], string> = { booked: 'Geboekt', pending: 'In behandeling' };
const CATEGORY_SOURCE_LABELS: Record<Transaction['categorySource'], string> = { none: 'Geen', rule: 'Via regel', manual: 'Handmatig' };

/** A pushed page registers how to go back; the sheet calls it instead of closing (Esc, scrim, drag). */
export type BackRef = { current: (() => void) | null };

/**
 * Transaction sheet (DESIGN §8): hero, grouped actions (Categorie › picker page, Splitsen › split editor page,
 * Overboeking switch, Notitie), "Technische details" disclosure. Category changes are optimistic, with learning
 * and apply-to-similar. `onUpdated` receives the server's version.
 */
export function TxSheet(props: {
  tx: Transaction | null;
  onClose: () => void;
  onUpdated: (tx: Transaction, info: { updatedSimilar: number }) => void;
}): JSX.Element {
  const open = props.tx !== null;
  const back = useRef<(() => void) | null>(null);
  const close = () => {
    if (back.current) { back.current(); return; }
    props.onClose();
  };
  return (
    <Sheet open={open} onClose={close} title="Transactie" class="txsheet">
      {props.tx && <TxDetail key={props.tx.id} tx={props.tx} onUpdated={props.onUpdated} onClose={props.onClose} backRef={back} />}
    </Sheet>
  );
}

/** The condition "Onthoud" would learn by default: the strongest identifier, or else any text containing the payee. */
export function defaultCondition(tx: Transaction, similar: SimilarResponse | null | undefined): RuleCondition {
  if (similar?.field && similar.value) {
    return { field: similar.field, operator: similar.operator ?? 'equals', value: similar.value, direction: similar.direction };
  }
  const direction = tx.amountCents > 0 ? 'in' : tx.amountCents < 0 ? 'out' : null;
  return { field: 'any_text', operator: 'contains', value: (tx.payee || tx.description).slice(0, 200), direction };
}

/** The transaction's own text for a field: what the value box starts with when the user switches field. */
function fieldValue(tx: Transaction, field: RuleField): string {
  switch (field) {
    case 'creditor_id': return tx.creditorId ?? '';
    case 'counterparty_iban': return tx.counterpartyIban ?? '';
    case 'merchant_key': return tx.merchantKey ?? '';
    case 'counterparty_name': return tx.counterpartyName ?? '';
    case 'description': return tx.description;
    case 'any_text': return tx.payee || tx.description;
  }
}

const REVIEW_FIELDS: RuleField[] = ['creditor_id', 'counterparty_iban', 'merchant_key', 'counterparty_name', 'description', 'any_text'];
const REVIEW_OPERATORS: RuleOperator[] = ['equals', 'starts_with', 'contains'];

function sameCondition(a: RuleCondition, b: RuleCondition): boolean {
  return a.field === b.field && a.operator === b.operator && a.value.trim().toLowerCase() === b.value.trim().toLowerCase() && a.direction === b.direction;
}

/**
 * Review page (pushed after picking a category with "Onthoud" or "Ook vergelijkbare" on): the chosen category, the
 * rule condition (editable: field, comparison, value, direction) and, with "Ook vergelijkbare", the transactions that
 * condition matches, each with a tick. The list follows the edited condition. Going back saves nothing.
 */
function RuleReview(props: {
  tx: Transaction;
  category: Category;
  learn: boolean;
  applySimilar: boolean;
  similar: SimilarResponse | null | undefined;
  onBack: () => void;
  onConfirm: (cond: RuleCondition | undefined, similarIds: number[]) => void;
  accountLabels: Map<number, string> | null;
}): JSX.Element {
  const base = useMemo(() => defaultCondition(props.tx, props.similar), [props.tx, props.similar]);
  const [cond, setCond] = useState<RuleCondition>(base);
  const [editing, setEditing] = useState(false);
  const touched = useRef(false);
  // The default can arrive after the page opened (slow similar request): follow it until the user edits.
  useEffect(() => { if (!touched.current) setCond(base); }, [base]);
  const [unticked, setUnticked] = useState<Set<number>>(new Set());
  // The server's default (GET) already lists what the default condition matches; an edited one is asked for (POST).
  const edited = !props.similar?.field || !sameCondition(cond, base);
  const valid = cond.value.trim() !== '';
  const [custom, setCustom] = useState<{ key: string; data: SimilarResponse | null; error: string | null } | null>(null);
  const key = JSON.stringify(cond);
  useEffect(() => {
    if (!props.applySimilar || !edited || !valid) return;
    let live = true;
    const t = setTimeout(() => {
      request<SimilarResponse>(`/api/transactions/${props.tx.id}/similar`, { method: 'POST', body: { rule: cond } })
        .then((data) => { if (live) setCustom({ key, data, error: null }); })
        .catch((err) => { if (live) setCustom({ key, data: null, error: errorMessage(err) }); });
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [key, props.applySimilar, edited, valid]);

  const list = !edited ? props.similar : custom?.key === key ? custom.data : null;
  const loading = props.applySimilar && valid && edited && custom?.key !== key;
  const listError = edited && custom?.key === key ? custom.error : null;
  const items = list?.items ?? [];
  const ticked = items.filter((t) => !unticked.has(t.id)).length;
  const hidden = (list?.count ?? 0) - items.length;
  const cat = categoryLabel(props.category.name);
  const ruleText = learnedRuleText(cond.field, cond.operator, cond.value.trim(), cond.direction);
  const set = (patch: Partial<RuleCondition>) => {
    touched.current = true;
    setCond((c) => ({ ...c, ...patch }));
  };
  const toggle = (id: number) => setUnticked((u) => {
    const n = new Set(u);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  const confirm = () => props.onConfirm(
    edited && valid ? { ...cond, value: cond.value.trim() } : undefined,
    props.applySimilar && !loading ? items.filter((t) => !unticked.has(t.id)).map((t) => t.id) : [],
  );
  const n = props.applySimilar ? ticked : 0;

  return (
    <div class="txpage simrev">
      <PageHead title="Controleren" backLabel="Categorie" onBack={props.onBack} large />
      <p class="simrev-intro">
        <strong>{props.tx.payee || 'Deze transactie'}</strong> wordt <strong>{cat}</strong>.
      </p>

      <div class="list-head simrev-head">
        <span>{props.learn ? 'Regel voor nieuwe transacties' : 'Vergelijkbaar betekent'}</span>
        <button type="button" class="section-link" onClick={() => setEditing((e) => !e)} aria-expanded={editing}>
          {editing ? 'Klaar' : 'Aanpassen'}
        </button>
      </div>
      <section class="card simrev-rulecard">
        {!editing ? (
          <p class="simrev-rule">{ruleText ?? 'Vul een waarde in'}</p>
        ) : (
          <div class="form simrev-form">
            <div class="form-row">
              <Field label="Als">
                <select class="select" value={cond.field} onChange={(e) => {
                  const f = (e.currentTarget as HTMLSelectElement).value as RuleField;
                  set({ field: f, value: fieldValue(props.tx, f).slice(0, 200) });
                }}>
                  {REVIEW_FIELDS.map((f) => <option key={f} value={f}>{RULE_FIELD_LABELS[f]}</option>)}
                </select>
              </Field>
              <Field label="Voorwaarde">
                <select class="select" value={cond.operator} onChange={(e) => set({ operator: (e.currentTarget as HTMLSelectElement).value as RuleOperator })}>
                  {REVIEW_OPERATORS.map((o) => <option key={o} value={o}>{RULE_OPERATOR_LABELS[o]}</option>)}
                </select>
              </Field>
            </div>
            <Field label="Waarde">
              <input
                class={cx('input', (cond.field === 'counterparty_iban' || cond.field === 'creditor_id') && 'mono')}
                value={cond.value}
                maxLength={200}
                onInput={(e) => set({ value: (e.currentTarget as HTMLInputElement).value })}
              />
            </Field>
            <Field label="Richting">
              <select class="select" value={cond.direction ?? ''} onChange={(e) => {
                const v = (e.currentTarget as HTMLSelectElement).value;
                set({ direction: v === 'in' || v === 'out' ? v : null });
              }}>
                <option value="">Bij en af</option>
                <option value="out">Alleen af (uitgaven)</option>
                <option value="in">Alleen bij (inkomsten)</option>
              </select>
            </Field>
            {edited && <button type="button" class="section-link simrev-reset" onClick={() => setCond(base)}>Terug naar voorstel</button>}
          </div>
        )}
      </section>
      {!props.learn && <p class="list-foot">Er komt geen regel; nieuwe transacties blijven zoals ze zijn.</p>}

      {props.applySimilar && (
        <>
          <div class="list-head simrev-head">
            <span>Ook {cat} maken?</span>
            {items.length > 0 && (
              <button type="button" class="section-link" onClick={() => setUnticked(ticked < items.length ? new Set() : new Set(items.map((t) => t.id)))}>
                {ticked < items.length ? 'Alles aan' : 'Alles uit'}
              </button>
            )}
          </div>
          {loading ? (
            <div class="cpick-loading"><Spinner /> Zoeken…</div>
          ) : listError ? (
            <p class="field-error" role="alert">{listError}</p>
          ) : items.length === 0 ? (
            <p class="list-foot">Geen andere transacties gevonden met deze voorwaarde.</p>
          ) : (
            <ul class="card list simrev-list">
              {items.map((t) => (
                <li key={t.id}>
                  <label class="simrev-row">
                    <input type="checkbox" class="sugg-check" checked={!unticked.has(t.id)} onChange={() => toggle(t.id)} />
                    <TxRow tx={t} showDate showAccount accountLabel={props.accountLabels?.get(t.accountId)} />
                  </label>
                </li>
              ))}
            </ul>
          )}
          {hidden > 0 && <p class="list-foot">En nog {plural(hidden, 'oudere transactie', 'oudere transacties')} die niet worden aangepast.</p>}
          {items.length > 0 && <p class="list-foot">Wat je uitvinkt, houdt zijn huidige categorie. Handmatig gekozen categorieën worden nooit overschreven.</p>}
        </>
      )}
      <div class="cpick-foot simrev-foot">
        <Button variant="primary" icon="check" size="lg" block disabled={(props.learn && !valid) || loading} onClick={confirm}>
          {n > 0 ? `Opslaan voor ${plural(n + 1, 'transactie', 'transacties')}` : props.learn ? 'Opslaan met regel' : 'Alleen deze opslaan'}
        </Button>
      </div>
    </div>
  );
}

type TxPage = 'main' | 'category' | 'similar' | 'split';

function TxDetail(props: {
  tx: Transaction;
  onUpdated: (tx: Transaction, info: { updatedSimilar: number }) => void;
  onClose: () => void;
  backRef: BackRef;
}): JSX.Element {
  const [tx, setTx] = useState(props.tx);
  const [page, setPage] = useState<TxPage>('main');
  // Both off until the user turns them on: a rule or a bulk change is always an explicit choice.
  const [learn, setLearn] = useState(false);
  const [applySimilar, setApplySimilar] = useState(false);
  // The category waiting on the review page (shown when "Onthoud" or "Ook vergelijkbare" is on).
  const [pendingCat, setPendingCat] = useState<Category | null>(null);
  const [saving, setSaving] = useState(false);
  // A failed save is shown in the sheet (a toast can sit behind the keyboard while the note field has focus).
  const [saveError, setSaveError] = useState<string | null>(null);
  const [payee, setPayee] = useState(props.tx.payee);
  const [notes, setNotes] = useState(props.tx.notes ?? '');
  const cats = useQuery<CategoriesResponse>('/api/categories', { live: false });
  const accounts = useQuery<AccountSummary[]>('/api/accounts', { live: false });
  const similar = useQuery<SimilarResponse>(`/api/transactions/${props.tx.id}/similar`, { live: false });
  // Earlier transactions of this payee, for the "Voorgesteld" list (only while the picker is open).
  const history = useQuery<TransactionListResponse>(
    page === 'category' && tx.payee ? apiPath('/api/transactions', { q: tx.payee.slice(0, 200), limit: 100 }) : null,
    { live: false },
  );
  const similarCount = similar.data?.count ?? 0;
  const ruleText = similar.data ? learnedRuleText(similar.data.field, similar.data.operator, similar.data.value, similar.data.direction) : null;
  const returnTo = useRef<TxPage | null>(null);
  const catRow = useRef<HTMLButtonElement>(null);
  const splitRow = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);

  const go = (p: TxPage) => {
    returnTo.current = p === 'main' ? page : null;
    setPage(p);
  };
  // Pushed pages go back on Esc / scrim / drag (the split editor sets its own handler while it is shown).
  props.backRef.current = page === 'category' || page === 'split' ? () => go('main') : page === 'similar' ? () => go('category') : null;
  useEffect(() => () => { props.backRef.current = null; }, []);

  useEffect(() => {
    if (page !== 'main' || !returnTo.current) return;
    const el = returnTo.current === 'category' ? catRow.current : splitRow.current;
    returnTo.current = null;
    el?.focus({ preventScroll: true });
  }, [page]);

  // Auto-grow the note field.
  useLayoutEffect(() => {
    const el = noteRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [notes, page]);

  async function patch(p: TransactionPatch, optimistic: Partial<Transaction>, okText?: string): Promise<void> {
    const before = tx;
    setTx({ ...tx, ...optimistic });
    setSaving(true);
    setSaveError(null);
    try {
      const res = await request<TransactionPatchResponse>(`/api/transactions/${tx.id}`, { method: 'PATCH', body: p });
      setTx(res.transaction);
      props.onUpdated(res.transaction, { updatedSimilar: res.updatedSimilar });
      const extra = res.updatedSimilar > 0 ? ` (en ${plural(res.updatedSimilar, 'vergelijkbare transactie', 'vergelijkbare transacties')})` : '';
      if (okText) toast(`${okText}${extra}`, 'success');
    } catch (err) {
      setTx(before);
      setSaveError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  function pick(c: Category | null) {
    if (c) rememberCategory(c.id);
    // With "Onthoud" or "Ook vergelijkbare" on, the review page comes first: the rule (editable) and what it changes.
    if (c && (learn || applySimilar)) {
      setPendingCat(c);
      setPage('similar');
      return;
    }
    go('main');
    if ((c?.id ?? null) === tx.categoryId) return;
    save(c, false, undefined, []);
  }

  function save(c: Category | null, withRule: boolean, rule: RuleCondition | undefined, similarIds: number[]) {
    void patch(
      { categoryId: c?.id ?? null, learn: c ? withRule : false, applyToSimilar: c !== null && similarIds.length > 0, similarIds, ...(rule ? { rule } : {}) },
      { categoryId: c?.id ?? null, categoryName: c?.name ?? null, categoryColor: c?.color ?? null, categorySource: 'manual' },
      c ? `Gecategoriseerd als ${categoryLabel(c.name)}` : 'Categorie verwijderd',
    );
  }

  function savePayee() {
    const v = payee.trim();
    if (v === tx.payee || (!v && !tx.payee)) return;
    void patch({ payee: v || null }, { payee: v || tx.counterpartyName || tx.description }, 'Naam bijgewerkt');
  }

  function saveNotes() {
    const v = notes.trim();
    if (v === (tx.notes ?? '')) return;
    void patch({ notes: v || null }, { notes: v || null }, 'Notitie opgeslagen');
  }

  const incoming = tx.amountCents > 0;
  const split = isSplitTx(tx);
  const canSplit = !tx.isTransfer && tx.amountCents !== 0;
  const accountsById = useMemo(() => new Map((accounts.data ?? []).map((a) => [a.id, a])), [accounts.data]);
  const accountLabel = useMemo(() => accountLabels(accounts.data ?? []).get(tx.accountId) ?? tx.accountName, [accounts.data, tx.accountId, tx.accountName]);
  const sub = `${weekdayDate(tx.bookingDate, today.value)} · ${accountLabel}`;

  if (page === 'category') {
    const recent = recentCategories();
    const suggested = history.data ? suggestCategories(history.data.items, tx) : [];
    const available = new Set((cats.data?.categories ?? []).filter((c) => !c.isHidden).map((c) => c.id));
    const featured = featuredCategories(suggested, recent, available);
    return (
      <div class="txpage">
        <PageHead title="Categorie" backLabel="Transactie" onBack={() => go('main')} large />
        <CategoryPicker
          categories={cats.data}
          value={tx.categoryId}
          onPick={pick}
          incoming={incoming}
          autoFocus
          featured={featured}
          featuredLabel={suggested.length > 0 ? 'Voorgesteld' : 'Recent gebruikt'}
          options={tx.categoryId !== null ? [{ key: 'none', label: 'Geen categorie', tile: 'uncat', selected: false, onPick: () => pick(null) }] : []}
          after={
            <div class="cpick-foot">
              <section class="card list">
                <label class="lrow">
                  <span class="lrow-text">
                    <span class="lrow-title">Onthoud voor {tx.payee || 'deze tegenpartij'}</span>
                    <span class="lrow-sub one-line">{ruleText ? `Regel: ${ruleText}` : 'Maakt een regel voor nieuwe transacties'} · je kunt hem nog aanpassen</span>
                  </span>
                  <input type="checkbox" role="switch" class="switch" checked={learn} onChange={(e) => setLearn((e.currentTarget as HTMLInputElement).checked)} />
                </label>
                {(
                  <label class="lrow">
                    <span class="lrow-text">
                      <span class="lrow-title">{similarCount > 0 ? `Ook ${plural(similarCount, 'vergelijkbare transactie', 'vergelijkbare transacties')}` : 'Ook vergelijkbare transacties'}</span>
                      <span class="lrow-sub one-line">
                        {similar.data?.field
                          ? `Zelfde ${RULE_FIELD_LABELS[similar.data.field].toLowerCase()}${similar.data.value ? `: ${similar.data.value}` : ''} · je controleert ze eerst`
                          : 'Je controleert ze eerst'}
                      </span>
                    </span>
                    <input type="checkbox" role="switch" class="switch" checked={applySimilar} onChange={(e) => setApplySimilar((e.currentTarget as HTMLInputElement).checked)} />
                  </label>
                )}
              </section>
            </div>
          }
        />
      </div>
    );
  }

  if (page === 'similar' && pendingCat) {
    const c = pendingCat;
    return (
      <RuleReview
        tx={tx}
        category={c}
        learn={learn}
        applySimilar={applySimilar}
        similar={similar.data}
        onBack={() => go('category')}
        onConfirm={(rule, ids) => {
          setPendingCat(null);
          go('main');
          save(c, learn, rule, ids);
        }}
        accountLabels={accounts.data ? accountLabels(accounts.data) : null}
      />
    );
  }

  if (page === 'split') {
    return (
      <SplitEditor
        tx={tx}
        backRef={props.backRef}
        accountLabel={accountLabel}
        onBack={() => go('main')}
        onSaved={(res) => {
          setTx(res.transaction);
          props.onUpdated(res.transaction, { updatedSimilar: 0 });
          go('main');
        }}
        onRefreshed={(fresh) => {
          setTx(fresh);
          props.onUpdated(fresh, { updatedSimilar: 0 });
        }}
        onGone={() => props.onClose()}
      />
    );
  }

  const hp = heroParts(tx.amountCents);
  const rows: Array<[string, string | JSX.Element | null]> = [
    ['Tegenpartij', tx.counterpartyName],
    ['IBAN tegenpartij', tx.counterpartyIban ? fmtIban(tx.counterpartyIban) : null],
    ['Omschrijving', tx.description || null],
    ['Rekening', tx.accountName],
    ['Boekdatum', tx.bookingDate],
    ['Valutadatum', tx.valueDate && tx.valueDate !== tx.bookingDate ? tx.valueDate : null],
    ['Origineel bedrag', tx.originalAmountCents !== null && tx.originalCurrency ? <span class="amt">{fmtNumber(tx.originalAmountCents / 100)} {tx.originalCurrency}</span> : null],
    ['Saldo na transactie', tx.balanceAfterCents !== null ? <Amount cents={tx.balanceAfterCents} variant="balance" /> : null],
    ['Transactiecode', tx.bankCode],
    ['Incassant-ID', tx.creditorId],
    ['Machtigingskenmerk', tx.mandateRef],
    ['Betalingskenmerk', tx.paymentRef],
    ['Herkende winkel', tx.merchantKey],
    ['Bron', SOURCE_LABELS[tx.source]],
    ['Status', STATUS_LABELS[tx.status]],
    ['Categorie ingesteld', CATEGORY_SOURCE_LABELS[tx.categorySource]],
  ];

  return (
    <div class="txd">
      <div class="sheet-hero txd-hero">
        <TxTile tx={tx} size={44} transferIcon={transferIcon(tx, accountsById)} />
        <h3 class="sh-name">{tx.payee || 'Onbekend'}</h3>
        <div class={cx('hero-num amt', incoming && !tx.isTransfer && 'txd-pos')}>
          <span class="cur">{hp.prefix}</span>{hp.whole}<span class="cents">{hp.cents}</span>
        </div>
        <p class="sh-sub">{sub}</p>
        {(tx.status === 'pending' || saving) && (
          <p class="txd-status">
            {tx.status === 'pending' && <span class="meta-pending"><Icon name="clock" size={13} />In behandeling</span>}
            {saving && <span class="txd-saving"><Spinner size={12} /> Opslaan…</span>}
          </p>
        )}
        {saveError && <p class="field-error txd-error" role="alert"><Icon name="alert" size={14} /> <AmtText text={saveError} /></p>}
      </div>

      <section class="card list txd-actions">
        {!split && (
          <button type="button" class="lrow" ref={catRow} onClick={() => go('category')}>
            <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="tag" size={18} /></span>
            <span class="lrow-title">Categorie</span>
            <span class="lrow-value txd-cat">
              {tx.categoryId !== null ? (
                <><CategoryTile name={tx.categoryName} color={tx.categoryColor} size={28} class="tile-xs" /><span>{categoryLabel(tx.categoryName)}</span></>
              ) : (
                <span class="accent">Kies</span>
              )}
            </span>
            <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" size={18} /></span>
          </button>
        )}
        <button type="button" class={cx('lrow', !canSplit && !split && 'is-disabled')} ref={splitRow} disabled={!canSplit && !split} onClick={() => go('split')}>
          <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="split" size={18} /></span>
          <span class="lrow-title">Splitsen</span>
          {split && <span class="lrow-value">{partsLabel(tx.splits.length)}</span>}
          <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" size={18} /></span>
        </button>
        <label class={cx('lrow', split && !tx.isTransfer && 'is-disabled')}>
          <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="arrowsLeftRight" size={18} /></span>
          <span class="lrow-title">Overboeking</span>
          <input
            type="checkbox"
            role="switch"
            class="switch"
            aria-label="Markeer als overboeking tussen eigen rekeningen"
            checked={tx.isTransfer}
            disabled={split && !tx.isTransfer}
            onChange={(e) => {
              const v = (e.currentTarget as HTMLInputElement).checked;
              void patch({ isTransfer: v }, { isTransfer: v }, v ? 'Gemarkeerd als overboeking' : 'Geen overboeking meer');
            }}
          />
        </label>
        <label class="lrow txd-note">
          <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="note" size={18} /></span>
          <textarea
            ref={noteRef}
            class="txd-note-input"
            rows={1}
            value={notes}
            maxLength={2000}
            placeholder="Notitie toevoegen"
            aria-label="Notitie"
            onInput={(e) => setNotes((e.currentTarget as HTMLTextAreaElement).value)}
            onBlur={saveNotes}
          />
        </label>
      </section>
      <p class="list-foot">
        {split
          ? 'Een gesplitste transactie kan geen overboeking zijn. Hef eerst de splitsing op.'
          : 'Een overboeking tussen je eigen rekeningen telt niet mee als uitgave.'}
      </p>

      {split && (
        <>
          <div class="sh-sec"><h3>Verdeling</h3><span>{partsLabel(tx.splits.length)}</span></div>
          <SplitPartsCard tx={tx} onOpen={() => go('split')} />
          {tx.splits.some((l) => l.source === 'rule') && (
            <p class="list-foot">Verdeeld door een regel. Pas je de verdeling aan, dan blijft jouw keuze staan.</p>
          )}
        </>
      )}

      <details class="card list txd-tech">
        <summary class="lrow">
          <span class="lrow-title">Technische details</span>
          <span class="row-chev txd-tech-chev" aria-hidden="true"><Icon name="chevronDown" size={18} /></span>
        </summary>
        <div class="txd-tech-body">
          <label class="field txd-name">
            <span class="field-label">Naam in lijsten</span>
            <input
              class="input"
              value={payee}
              maxLength={200}
              onInput={(e) => setPayee((e.currentTarget as HTMLInputElement).value)}
              onBlur={savePayee}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur(); }}
              enterKeyHint="done"
            />
          </label>
          <dl class="kv">
            {rows.filter(([, v]) => v !== null && v !== '').map(([k, v]) => (
              <div class="kv-row" key={k}><dt>{k}</dt><dd>{v}</dd></div>
            ))}
          </dl>
        </div>
      </details>
    </div>
  );
}
