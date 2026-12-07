// Split editor (docs/SPLITS.md, DESIGN §8 Transacties): a page pushed inside the transaction sheet (large detent)
// that divides one transaction over existing categories. Summary card with one muted allocation bar and
// "Alles verdeeld" / "Nog te verdelen"; parts with their category tile and an inline 38px amount field (arithmetic
// allowed: 30-4,95); "Deel toevoegen"; "Onthoud deze verdeling" (creates a rule); "Gereed" saves; "Splitsing
// opheffen". Tapping a part's category pushes a picker page with the part's memo and "Deel verwijderen".
import type { JSX } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { CategoriesResponse, Category, SplitInput, Transaction, TransactionPatchResponse } from '../../../../shared/types.ts';
import { formatCents } from '../../../../shared/money.ts';
import { errorMessage, invalidate, mutate, request, useQuery } from '../../api.ts';
import { today, toast } from '../../state.ts';
import { amountWidthCh, partsLabel, sharePct, weekdayDate } from '../../lib/tx.ts';
import { AmtText } from '../budget/parts.tsx';
import { CategoryTile, categoryLabel } from '../CategoryTile.tsx';
import { Icon } from '../icons.tsx';
import { CategoryPicker, PageHead, recentCategories, rememberCategory, type BackRef } from '../tx.tsx';
import { Amount, Button, cx, Notice } from '../ui.tsx';
import { AllocBar } from './parts.tsx';
import { addLine, checkSplit, fillRemainder, initialLines, lineCents, removeLine, rescaleDraft, txSign, type SplitLineDraft } from './logic.ts';
import { saveSplit } from './save.ts';

const MAX_LINES = 50; // same limit as the server

/** True when the text is a sum ('30-4,95'), so the part shows its result. */
const isExpression = (raw: string): boolean => /\d\s*[-+*/x×]\s*[\d(]/i.test(raw.trim());

/**
 * Mount while shown: the state starts fresh from the transaction each time. `onSaved` receives the server's
 * response (the transaction with its new split, and a remembered rule if any). When the server refuses a save,
 * the transaction is fetched again: `onRefreshed` gets the current version (its amount may have changed: a pending
 * row that booked for another amount), `onGone` is called when it no longer exists (a pending row the bank replaced).
 * `backRef`: the sheet's back handler (Esc, scrim, drag), set to this page's back while it is shown.
 */
export function SplitEditor(props: {
  tx: Transaction;
  backRef: BackRef;
  onBack: () => void;
  onSaved: (res: TransactionPatchResponse) => void;
  onRefreshed?: (tx: Transaction) => void;
  onGone?: () => void;
  accountLabel?: string;
}): JSX.Element {
  const [tx, setTx] = useState(props.tx);
  const cats = useQuery<CategoriesResponse>('/api/categories', { live: false });
  const [initial] = useState<SplitLineDraft[]>(() => initialLines(props.tx));
  const [lines, setLines] = useState<SplitLineDraft[]>(initial);
  const [amountNote, setAmountNote] = useState<string | null>(null);
  const [part, setPart] = useState<number | null>(null);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);

  props.backRef.current = part !== null ? () => setPart(null) : props.onBack;
  useEffect(() => () => { props.backRef.current = null; }, []);

  const catById = useMemo(() => new Map((cats.data?.categories ?? []).map((c) => [c.id, c])), [cats.data]);
  // A split line cannot use a transfer category (the server refuses it), so the picker leaves those out.
  const pickable = useMemo<CategoriesResponse | undefined>(() => (cats.data
    ? { groups: cats.data.groups.filter((g) => g.kind !== 'transfer'), categories: cats.data.categories.filter((c) => c.kind !== 'transfer') }
    : undefined), [cats.data]);
  const check = checkSplit(lines, tx.amountCents);
  const sign = txSign(tx.amountCents);
  const shown = check.remainderCents * sign; // positive = still to divide, in the direction the user types
  const balanced = check.remainderCents === 0;
  const payee = tx.payee || 'deze tegenpartij';
  const incoming = tx.amountCents > 0;
  // A template needs a category on every line, every line the same way as the transaction and a share for each
  // line, so the server does not remember other splits (check.rememberProblem says why).
  const canRemember = check.rememberProblem === null;
  const dirty = remember || JSON.stringify(lines.map((l) => [l.categoryId, l.raw.trim(), l.memo.trim()])) !== JSON.stringify(initial.map((l) => [l.categoryId, l.raw.trim(), l.memo.trim()]));

  const update = (key: number, patch: Partial<SplitLineDraft>) => {
    setError(null);
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  async function put(body: SplitInput, kind: 'save' | 'remove'): Promise<void> {
    setBusy(kind);
    setError(null);
    try {
      const r = await saveSplit({ mutate, request, invalidate, errorMessage }, tx, body, payee);
      if (r.ok) {
        toast(r.message, r.tone, r.tone === 'info' ? { ms: 5000 } : undefined);
        props.onSaved(r.res);
        return;
      }
      if (r.gone) {
        toast(r.error, 'info', { ms: 6000 });
        if (props.onGone) props.onGone();
        else props.onBack();
        return;
      }
      setError(r.error);
      const fresh = r.fresh;
      if (fresh) {
        props.onRefreshed?.(fresh);
        if (fresh.amountCents !== tx.amountCents) {
          // The amount changed since the editor opened (a pending row that booked for another amount).
          setLines((ls) => rescaleDraft(ls, tx.amountCents, fresh));
          setAmountNote(`Het bedrag is gewijzigd van ${formatCents(Math.abs(tx.amountCents))} naar ${formatCents(Math.abs(fresh.amountCents))}. De delen zijn omgerekend; controleer ze en kies opnieuw Gereed.`);
          setError(null);
        }
        setTx(fresh);
      }
    } finally {
      setBusy(null);
    }
  }

  const save = () => {
    if (!dirty && tx.isSplit) { props.onBack(); return; }
    if (check.problem) { setError(check.problem); return; }
    void put({ lines: check.lines, remember: remember && canRemember }, 'save');
  };

  // ---- part page: category + memo of one part ----
  const partIndex = part === null ? -1 : lines.findIndex((l) => l.key === part);
  if (part !== null && partIndex >= 0) {
    const line = lines[partIndex];
    const available = new Set((pickable?.categories ?? []).filter((c) => !c.isHidden).map((c) => c.id));
    const recent = recentCategories().filter((id) => available.has(id)).slice(0, 5);
    const pick = (c: Category | null) => {
      if (c) rememberCategory(c.id);
      update(line.key, { categoryId: c?.id ?? null });
      setPart(null);
    };
    return (
      <div class="txpage">
        <PageHead title={`Deel ${partIndex + 1}`} backLabel="Splitsen" onBack={() => setPart(null)} large />
        <CategoryPicker
          categories={pickable}
          value={line.categoryId}
          incoming={incoming}
          onPick={pick}
          featured={recent}
          featuredLabel="Recent gebruikt"
          options={line.categoryId !== null ? [{ key: 'none', label: 'Geen categorie', tile: 'uncat', selected: false, onPick: () => pick(null) }] : []}
          before={
            <div class="part-head">
              <label class="cfield part-memo">
                <span class="cfield-label">Notitie</span>
                <input
                  value={line.memo}
                  maxLength={200}
                  placeholder="Optioneel"
                  aria-label={`Notitie bij deel ${partIndex + 1}`}
                  onInput={(e) => update(line.key, { memo: (e.currentTarget as HTMLInputElement).value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur(); }}
                  enterKeyHint="done"
                />
              </label>
              {lines.length > 1 && (
                <Button variant="destructive" block class="part-remove" icon="trash" onClick={() => { setError(null); setLines((ls) => removeLine(ls, line.key)); setPart(null); }}>
                  Deel verwijderen
                </Button>
              )}
            </div>
          }
        />
      </div>
    );
  }

  // ---- editor ----
  const parts = lines.map((l) => {
    const c = lineCents(l.raw, tx.amountCents);
    const cat = l.categoryId !== null ? catById.get(l.categoryId) : undefined;
    return { line: l, cents: c, cat };
  });
  const allocLabel = `Verdeling: ${parts.filter((p) => p.cents).map((p) => `${p.cat ? categoryLabel(p.cat.name) : 'zonder categorie'} ${sharePct(p.cents ?? 0, tx.amountCents)}%`).join(', ') || 'nog niets verdeeld'}`;
  const shares = parts.filter((p) => p.cents).map((p) => sharePct(p.cents ?? 0, tx.amountCents));

  return (
    <div class="txpage split-editor">
      <PageHead
        title="Splitsen"
        backLabel="Transactie"
        onBack={props.onBack}
        large
        action={
          <Button variant="ink" size="sm" busy={busy === 'save'} disabled={busy === 'remove' || (dirty && check.problem !== null) || (!dirty && !tx.isSplit)} onClick={save}>
            Gereed
          </Button>
        }
      />

      <section class="card split-sum">
        <div class="sum-top">
          <span class="sum-payee">{tx.payee || 'Onbekend'}</span>
          <Amount cents={tx.amountCents} variant="flow" class="sum-amt" />
        </div>
        <p class="sum-meta">{weekdayDate(tx.bookingDate, today.value)} · {props.accountLabel ?? tx.accountName}</p>
        <AllocBar
          label={allocLabel}
          restCents={shown}
          parts={parts.map((p) => ({ key: p.line.key, cents: p.cents ?? 0, color: p.cat?.color ?? null, label: p.cat?.name ?? '' }))}
        />
        <div class={cx('sum-rest', balanced ? 'is-ok' : shown > 0 ? 'is-warn' : 'is-neg')} role="status" aria-live="polite">
          <span class="rest-label">
            <Icon name={balanced ? 'checkCircle' : shown > 0 ? 'ring' : 'minusCircle'} size={18} />
            {balanced ? 'Alles verdeeld' : shown > 0 ? 'Nog te verdelen' : 'Te veel verdeeld'}
          </span>
          {!balanced && lines.length > 0 && (
            <button type="button" class="rest-fill" onClick={() => { setError(null); setLines((ls) => fillRemainder(ls, tx.amountCents)); }}>
              Verdeel rest
            </button>
          )}
          <Amount cents={Math.abs(shown)} class={cx('rest-amt', balanced && 'amt-zero')} />
        </div>
      </section>

      <div class="sh-sec"><h3>Verdeling</h3><span>{partsLabel(lines.length)}</span></div>
      <section class="card split-lines">
        {parts.map(({ line: l, cents, cat }, i) => {
          const invalid = check.invalidKeys.includes(l.key);
          const name = cat ? categoryLabel(cat.name) : l.categoryId !== null ? 'Categorie' : null;
          return (
            <div class={cx('sline', invalid && 'is-invalid')} key={l.key}>
              {cat ? <CategoryTile name={cat.name} color={cat.color} /> : <CategoryTile uncategorised />}
              <button type="button" class="sline-cat" onClick={() => setPart(l.key)} aria-label={`Deel ${i + 1}: ${name ?? 'zonder categorie'}. Categorie of notitie wijzigen`}>
                <span class={cx('sline-name', !name && 'is-empty')}>{name ?? 'Kies categorie'}</span>
                <span class="sline-meta">
                  {invalid ? <span class="neg">Bedrag klopt niet</span> : (
                    <>
                      <span class="amt">{sharePct(cents ?? 0, tx.amountCents)}%</span>
                      {isExpression(l.raw) && cents !== null && <> · = <Amount cents={Math.abs(cents)} /></>}
                    </>
                  )}
                  {l.memo.trim() && <> · {l.memo.trim()}</>}
                </span>
              </button>
              <label class={cx('field-sm amt sline-amt', invalid && 'is-invalid')}>
                <span class="cur" aria-hidden="true">€</span>
                <input
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  enterKeyHint="done"
                  placeholder="0,00"
                  value={l.raw}
                  style={{ '--len': amountWidthCh(l.raw) }}
                  aria-label={`Bedrag deel ${i + 1}`}
                  aria-invalid={invalid ? 'true' : undefined}
                  onFocus={(e) => (e.currentTarget as HTMLInputElement).select()}
                  onInput={(e) => update(l.key, { raw: (e.currentTarget as HTMLInputElement).value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.currentTarget as HTMLInputElement).blur(); } }}
                />
              </label>
            </div>
          );
        })}
        <button
          type="button"
          class="sline-add"
          disabled={lines.length >= MAX_LINES}
          onClick={() => { setError(null); setLines((ls) => addLine(ls, tx.amountCents)); }}
        >
          <span class="add-ico" aria-hidden="true"><Icon name="plus" size={20} strokeWidth={2} /></span>Deel toevoegen
        </button>
      </section>
      <p class="list-foot">
        Tik op een categorie om die te wijzigen. {sign < 0
          ? 'Bedragen zijn afschrijvingen; typ een minteken voor een deel dat terugkomt.'
          : 'Bedragen zijn bijschrijvingen; typ een minteken voor een deel dat afgaat.'} Rekenen mag: 30-4,95.
      </p>

      {/* generated sentences may name amounts ("… van € 74,80 naar € 80,00"): AmtText gives each class "amt" */}
      {amountNote && <div class="split-note"><Notice tone="warning"><AmtText text={amountNote} /></Notice></div>}
      {error ? (
        <p class="field-error split-error" role="alert"><AmtText text={error} /></p>
      ) : dirty && check.problem && balanced ? (
        <p class="list-foot split-hint"><AmtText text={check.problem} /></p>
      ) : check.warning && check.problem === null ? (
        <p class="list-foot split-hint"><AmtText text={check.warning} /></p>
      ) : null}

      <section class="card list split-remember">
        <label class={cx('lrow', !canRemember && 'is-disabled')}>
          <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="rules" size={18} /></span>
          <span class="lrow-text">
            <span class="lrow-title">Onthoud deze verdeling</span>
            <span class="lrow-sub">voor {payee}</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            class="switch"
            aria-label={`Onthoud deze verdeling voor ${payee}`}
            checked={remember && canRemember}
            disabled={!canRemember}
            onChange={(e) => setRemember((e.currentTarget as HTMLInputElement).checked)}
          />
        </label>
      </section>
      <p class="list-foot">
        {canRemember
          ? <>Maakt een regel: volgende betalingen aan {payee} worden dan vanzelf verdeeld (<span class="amt">{shares.join(' · ')}%</span>).</>
          : check.rememberProblem}
      </p>

      {tx.isSplit && (
        <>
          <Button variant="destructive" block class="split-unsplit" busy={busy === 'remove'} disabled={busy === 'save'} onClick={() => void put({ lines: [] }, 'remove')}>
            Splitsing opheffen
          </Button>
          <p class="sh-caption">De transactie wordt weer één geheel, zonder categorie.</p>
        </>
      )}
    </div>
  );
}
