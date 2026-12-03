// Transaction rows, day-grouped lists, the category picker and the transaction detail sheet.
import type { JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  CategoriesResponse, Category, SimilarResponse, Transaction, TransactionPatch, TransactionPatchResponse,
} from '../../../shared/types.ts';
import { formatCents } from '../../../shared/money.ts';
import { errorMessage, request, useQuery } from '../api.ts';
import { today, toast } from '../state.ts';
import { fmtDateLong, fmtDayRelative, fmtIban, fmtNumber, plural } from '../lib/format.ts';
import { RULE_FIELD_LABELS, SOURCE_LABELS } from '../lib/labels.ts';
import { amountForCategory, groupByDate, groupCategories, initials, isSplitTx, splitLabel, type CategoryFilter } from '../lib/tx.ts';
import { Icon } from './icons.tsx';
import { SplitDots, SplitLinesView } from './split/parts.tsx';
import { SplitSheet } from './split/SplitEditor.tsx';
import { Amount, Badge, cx, Dot, Sheet, Spinner, Toggle } from './ui.tsx';

// ---------- rows ----------

/**
 * One transaction in a list. Split rows show "Gesplitst · n" with category dots instead of a category.
 * `forCategoryId` (a list of one category, like the budget's category sheet, or 'none' for the uncategorised
 * list) shows a split row's line amount for that category, marked "(deel van € 74,80)".
 */
export function TxRow(props: { tx: Transaction; onOpen?: (tx: Transaction) => void; showAccount?: boolean; showDate?: boolean; forCategoryId?: CategoryFilter }): JSX.Element {
  const { tx } = props;
  const split = isSplitTx(tx);
  const uncategorized = !split && tx.categoryId === null && !tx.isTransfer;
  const part = split && props.forCategoryId != null ? amountForCategory(tx, props.forCategoryId) : null;
  return (
    <button type="button" class={cx('tx-row', part !== null && 'has-part')} onClick={() => props.onOpen?.(tx)}>
      <span class={cx('tx-avatar', tx.isTransfer && 'is-transfer')} style={tx.categoryColor && !tx.isTransfer && !split ? { '--av': tx.categoryColor } as Record<string, string> : undefined} aria-hidden="true">
        {tx.isTransfer ? <Icon name="swap" size={16} /> : initials(tx.payee)}
      </span>
      <span class="tx-main">
        <span class="tx-payee truncate">{tx.payee || 'Onbekend'}</span>
        <span class="tx-meta truncate">
          {tx.isTransfer ? (
            <span>Overboeking</span>
          ) : split ? (
            <span class="tx-split"><SplitDots tx={tx} />{splitLabel(tx)}</span>
          ) : uncategorized ? (
            <span class="tx-uncat">Niet gecategoriseerd</span>
          ) : (
            <span class="tx-cat"><Dot color={tx.categoryColor} size={7} />{tx.categoryName}</span>
          )}
          {props.showDate && <span> · {fmtDayRelative(tx.bookingDate, today.value)}</span>}
          {props.showAccount && <span> · {tx.accountName}</span>}
          {tx.status === 'pending' && <span> · <em>In afwachting</em></span>}
        </span>
      </span>
      {part !== null ? (
        <span class="tx-amounts">
          <Amount cents={part} variant="flow" class="tx-amount" />
          <small class="tx-part">(deel van <span class="amt">{formatCents(Math.abs(tx.amountCents))}</span>)</small>
        </span>
      ) : (
        <Amount cents={tx.amountCents} variant="flow" class={cx('tx-amount', tx.isTransfer && 'is-muted')} />
      )}
    </button>
  );
}

export function TxGroups(props: { items: Transaction[]; onOpen: (tx: Transaction) => void; showAccount?: boolean; forCategoryId?: CategoryFilter }): JSX.Element {
  const groups = groupByDate(props.items, { categoryId: props.forCategoryId ?? null });
  const t = today.value;
  return (
    <div class="tx-groups">
      {groups.map((g) => (
        <section class="tx-day" key={g.date}>
          <header class="tx-day-head">
            <h3>{fmtDayRelative(g.date, t)}</h3>
            {g.totalCents !== 0 && <Amount cents={g.totalCents} variant="flow" class="tx-day-total" />}
          </header>
          <div class="tx-day-items">
            {g.items.map((tx) => <TxRow key={tx.id} tx={tx} onOpen={props.onOpen} showAccount={props.showAccount} forCategoryId={props.forCategoryId} />)}
          </div>
        </section>
      ))}
    </div>
  );
}

// ---------- category picker ----------

export function CategoryPicker(props: {
  categories: CategoriesResponse | undefined;
  value: number | null;
  onPick: (c: Category | null) => void;
  incoming?: boolean;
  autoFocus?: boolean;
}): JSX.Element {
  const [q, setQ] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Only autofocus with a fine pointer: on phones the keyboard would cover the list.
    if (props.autoFocus && window.matchMedia('(pointer: fine)').matches) inputRef.current?.focus();
  }, []);
  const groups = useMemo(
    () => (props.categories ? groupCategories(props.categories.groups, props.categories.categories, { query: q, includeId: props.value, preferKind: props.incoming ? 'income' : 'expense' }) : []),
    [props.categories, q, props.value, props.incoming],
  );
  return (
    <div class="catpicker">
      <div class="search-field">
        <Icon name="search" size={18} />
        <input
          ref={inputRef}
          type="search"
          class="input"
          placeholder="Zoek een categorie"
          value={q}
          onInput={(e) => setQ((e.currentTarget as HTMLInputElement).value)}
          aria-label="Zoek een categorie"
          enterKeyHint="search"
        />
      </div>
      {!props.categories ? (
        <div class="catpicker-loading"><Spinner /> Categorieën laden…</div>
      ) : (
        <div class="catpicker-list" role="listbox" aria-label="Categorieën">
          {q === '' && (
            <button type="button" role="option" aria-selected={props.value === null ? 'true' : 'false'} class={cx('cat-option', props.value === null && 'is-selected')} onClick={() => props.onPick(null)}>
              <Dot color="var(--track-strong)" /> <span>Geen categorie</span>
              {props.value === null && <Icon name="check" size={16} class="cat-check" />}
            </button>
          )}
          {groups.map(({ group, categories }) => (
            <div class="cat-group" key={group.id} role="group" aria-label={group.name}>
              <div class="cat-group-name">{group.name}</div>
              {categories.map((c) => (
                <button
                  type="button"
                  role="option"
                  key={c.id}
                  aria-selected={props.value === c.id ? 'true' : 'false'}
                  class={cx('cat-option', props.value === c.id && 'is-selected')}
                  onClick={() => props.onPick(c)}
                >
                  <Dot color={c.color} /> <span>{c.name}</span>
                  {c.isHidden && <Badge>verborgen</Badge>}
                  {props.value === c.id && <Icon name="check" size={16} class="cat-check" />}
                </button>
              ))}
            </div>
          ))}
          {groups.length === 0 && <p class="muted pad">Geen categorie gevonden voor “{q}”.</p>}
        </div>
      )}
    </div>
  );
}

// ---------- detail sheet ----------

const STATUS_LABELS: Record<Transaction['status'], string> = { booked: 'Geboekt', pending: 'In afwachting' };
const CATEGORY_SOURCE_LABELS: Record<Transaction['categorySource'], string> = { none: 'Geen', rule: 'Via regel', manual: 'Handmatig' };

/**
 * Transaction details with category assignment (optimistic), learning, apply-to-similar,
 * transfer flag, payee rename and notes. `onUpdated` receives the server's version.
 */
export function TxSheet(props: {
  tx: Transaction | null;
  onClose: () => void;
  onUpdated: (tx: Transaction, info: { updatedSimilar: number }) => void;
}): JSX.Element {
  const open = props.tx !== null;
  return (
    <Sheet open={open} onClose={props.onClose} title={props.tx?.payee || 'Transactie'} subtitle={props.tx ? fmtDateLong(props.tx.bookingDate) : undefined}>
      {props.tx && <TxDetail key={props.tx.id} tx={props.tx} onUpdated={props.onUpdated} onClose={props.onClose} />}
    </Sheet>
  );
}

function TxDetail(props: { tx: Transaction; onUpdated: (tx: Transaction, info: { updatedSimilar: number }) => void; onClose: () => void }): JSX.Element {
  const [tx, setTx] = useState(props.tx);
  const [picking, setPicking] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const [learn, setLearn] = useState(true);
  const [applySimilar, setApplySimilar] = useState(true);
  const [saving, setSaving] = useState(false);
  const [payee, setPayee] = useState(props.tx.payee);
  const [notes, setNotes] = useState(props.tx.notes ?? '');
  const cats = useQuery<CategoriesResponse>('/api/categories', { live: false });
  const similar = useQuery<SimilarResponse>(`/api/transactions/${props.tx.id}/similar`, { live: false });
  const similarCount = similar.data?.count ?? 0;

  async function patch(p: TransactionPatch, optimistic: Partial<Transaction>, okText?: string): Promise<void> {
    const before = tx;
    setTx({ ...tx, ...optimistic });
    setSaving(true);
    try {
      const res = await request<TransactionPatchResponse>(`/api/transactions/${tx.id}`, { method: 'PATCH', body: p });
      setTx(res.transaction);
      props.onUpdated(res.transaction, { updatedSimilar: res.updatedSimilar });
      const extra = res.updatedSimilar > 0 ? ` (en ${plural(res.updatedSimilar, 'vergelijkbare transactie', 'vergelijkbare transacties')})` : '';
      if (okText) toast(`${okText}${extra}`, 'success');
    } catch (err) {
      setTx(before);
      toast(errorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  function pick(c: Category | null) {
    setPicking(false);
    if ((c?.id ?? null) === tx.categoryId) return;
    void patch(
      { categoryId: c?.id ?? null, learn: c ? learn : false, applyToSimilar: c ? applySimilar && similarCount > 0 : false },
      { categoryId: c?.id ?? null, categoryName: c?.name ?? null, categoryColor: c?.color ?? null, categorySource: 'manual' },
      c ? `Gecategoriseerd als ${c.name}` : 'Categorie verwijderd',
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
      <div class="txd-hero">
        <Amount cents={tx.amountCents} variant="flow" class="txd-amount" proportional />
        <div class="txd-badges">
          {tx.status === 'pending' && <Badge tone="warning">In afwachting</Badge>}
          {tx.isTransfer && <Badge tone="info">Overboeking</Badge>}
          {tx.source === 'manual' && <Badge>Handmatig</Badge>}
          {saving && <span class="muted small"><Spinner size={12} /> Opslaan…</span>}
        </div>
      </div>

      <section class="txd-section">
        <div class="txd-section-head">
          <h3 class="txd-label">{split ? `Gesplitst over ${tx.splits.length} regels` : 'Categorie'}</h3>
          {(canSplit || split) && (
            <button type="button" class="link small txd-split-btn" onClick={() => { setPicking(false); setSplitting(true); }}>
              <Icon name={split ? 'edit' : 'layers'} size={14} /> {split ? 'Verdeling bewerken' : 'Splitsen'}
            </button>
          )}
        </div>
        {split ? (
          <SplitLinesView tx={tx} />
        ) : (
          <>
            <button type="button" class={cx('cat-current', picking && 'is-open')} onClick={() => setPicking(!picking)} aria-expanded={picking ? 'true' : 'false'}>
              <Dot color={tx.categoryColor ?? 'var(--track-strong)'} />
              <span class="grow">{tx.categoryName ?? (tx.isTransfer ? 'Overboeking (geen categorie)' : 'Kies een categorie')}</span>
              <Icon name="chevronDown" size={16} />
            </button>
            {picking && (
              <div class="cat-pick-panel">
                <div class="cat-pick-options">
                  <Toggle checked={learn} onChange={setLearn} label="Onthoud voor de toekomst" hint="Maakt een regel zodat nieuwe transacties automatisch deze categorie krijgen" />
                  {similarCount > 0 && (
                    <Toggle
                      checked={applySimilar}
                      onChange={setApplySimilar}
                      label={`Ook toepassen op ${plural(similarCount, 'vergelijkbare transactie', 'vergelijkbare transacties')}`}
                      hint={similar.data?.field ? `Zelfde ${RULE_FIELD_LABELS[similar.data.field].toLowerCase()}${similar.data.value ? `: ${similar.data.value}` : ''}` : undefined}
                    />
                  )}
                </div>
                <CategoryPicker categories={cats.data} value={tx.categoryId} onPick={pick} incoming={incoming} autoFocus />
              </div>
            )}
          </>
        )}
      </section>

      <section class="txd-section">
        <Toggle
          checked={tx.isTransfer}
          onChange={(v) => void patch({ isTransfer: v }, { isTransfer: v }, v ? 'Gemarkeerd als overboeking' : 'Geen overboeking meer')}
          label="Overboeking tussen eigen rekeningen"
          hint={split ? 'Een gesplitste transactie kan geen overboeking zijn. Hef eerst de splitsing op.' : 'Telt niet mee als inkomsten of uitgaven'}
          disabled={split && !tx.isTransfer}
        />
      </section>

      <section class="txd-section">
        <label class="field">
          <span class="field-label">Weergavenaam</span>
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
        <label class="field">
          <span class="field-label">Notitie</span>
          <textarea
            class="input"
            rows={2}
            value={notes}
            maxLength={2000}
            placeholder="Bijvoorbeeld: gedeeld met huisgenoot"
            onInput={(e) => setNotes((e.currentTarget as HTMLTextAreaElement).value)}
            onBlur={saveNotes}
          />
        </label>
      </section>

      <section class="txd-section">
        <h3 class="txd-label">Details</h3>
        <dl class="kv">
          {rows.filter(([, v]) => v !== null && v !== '').map(([k, v]) => (
            <div class="kv-row" key={k}><dt>{k}</dt><dd>{v}</dd></div>
          ))}
        </dl>
      </section>

      {splitting && (
        <SplitSheet
          tx={tx}
          onClose={() => setSplitting(false)}
          onSaved={(res) => {
            setTx(res.transaction);
            props.onUpdated(res.transaction, { updatedSimilar: 0 });
          }}
          onRefreshed={(fresh) => {
            setTx(fresh);
            props.onUpdated(fresh, { updatedSimilar: 0 });
          }}
          onGone={() => {
            setSplitting(false);
            props.onClose();
          }}
        />
      )}
    </div>
  );
}
