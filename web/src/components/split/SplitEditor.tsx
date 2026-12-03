// Split editor sheet (docs/SPLITS.md, UI): divide one transaction over several categories, opened from the
// transaction sheet ("Splitsen"). Lines with a category, an amount (with arithmetic) and an optional memo, a live
// "Nog te verdelen" counter, "Verdeel rest", "Onthoud deze verdeling voor <payee>" and "Splitsing opheffen".
import type { JSX } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { CategoriesResponse, Category, SplitInput, Transaction, TransactionPatchResponse } from '../../../../shared/types.ts';
import { formatCents } from '../../../../shared/money.ts';
import { errorMessage, invalidate, mutate, request, useQuery } from '../../api.ts';
import { toast } from '../../state.ts';
import { AmountInput } from '../budget/parts.tsx';
import { Icon } from '../icons.tsx';
import { CategoryPicker } from '../tx.tsx';
import { Amount, Button, cx, Dot, IconButton, Notice, Sheet, Toggle } from '../ui.tsx';
import { addLine, checkSplit, fillRemainder, initialLines, removeLine, rescaleDraft, txSign, type SplitLineDraft } from './logic.ts';
import { saveSplit } from './save.ts';

const MAX_LINES = 50; // same limit as the server

/**
 * Mount while open (`{splitting && <SplitSheet … />}`): the state starts fresh from the transaction each time.
 * `onSaved` receives the server's response (the transaction with its new split, and a remembered rule if any).
 * When the server refuses a save, the transaction is fetched again: `onRefreshed` gets the current version (its
 * amount may have changed: a pending row that booked for another amount), `onGone` is called when it no longer
 * exists (a pending row the bank replaced).
 */
export function SplitSheet(props: {
  tx: Transaction;
  onClose: () => void;
  onSaved: (res: TransactionPatchResponse) => void;
  onRefreshed?: (tx: Transaction) => void;
  onGone?: () => void;
}): JSX.Element {
  const [tx, setTx] = useState(props.tx);
  const cats = useQuery<CategoriesResponse>('/api/categories', { live: false });
  const [lines, setLines] = useState<SplitLineDraft[]>(() => initialLines(props.tx));
  const [amountNote, setAmountNote] = useState<string | null>(null);
  const [picking, setPicking] = useState<number | null>(null);
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Closing this sheet removes the page scroll lock, but the transaction sheet underneath is still open.
  useEffect(() => () => {
    requestAnimationFrame(() => {
      if (document.querySelector('dialog.sheet[open]')) document.documentElement.classList.add('modal-open');
    });
  }, []);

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

  const update = (key: number, patch: Partial<SplitLineDraft>) => {
    setError(null);
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const pick = (key: number, c: Category | null) => {
    update(key, { categoryId: c?.id ?? null });
    setPicking(null);
  };

  async function put(body: SplitInput, kind: 'save' | 'remove'): Promise<void> {
    setBusy(kind);
    setError(null);
    try {
      const r = await saveSplit({ mutate, request, invalidate, errorMessage }, tx, body, payee);
      if (r.ok) {
        props.onSaved(r.res);
        toast(r.message, r.tone, r.tone === 'info' ? { ms: 5000 } : undefined);
        props.onClose();
        return;
      }
      if (r.gone) {
        toast(r.error, 'info', { ms: 6000 });
        if (props.onGone) props.onGone();
        else props.onClose();
        return;
      }
      setError(r.error);
      const fresh = r.fresh;
      if (fresh) {
        props.onRefreshed?.(fresh);
        if (fresh.amountCents !== tx.amountCents) {
          // The amount changed since the sheet opened (a pending row that booked for another amount).
          setLines((ls) => rescaleDraft(ls, tx.amountCents, fresh));
          setAmountNote(`Het bedrag is gewijzigd van ${formatCents(Math.abs(tx.amountCents))} naar ${formatCents(Math.abs(fresh.amountCents))}. De regels zijn omgerekend; controleer ze en sla opnieuw op.`);
          setError(null);
        }
        setTx(fresh);
      }
    } finally {
      setBusy(null);
    }
  }

  const save = () => {
    if (check.problem) { setError(check.problem); return; }
    void put({ lines: check.lines, remember: remember && canRemember }, 'save');
  };

  const footer = (
    <div class="split-foot">
      <div class={cx('split-rest', balanced ? 'is-ok' : 'is-off')} role="status" aria-live="polite">
        <Icon name={balanced ? 'checkCircle' : 'alert'} size={16} />
        <span class="split-rest-label">{shown < 0 ? 'Te veel verdeeld' : 'Nog te verdelen'}</span>
        <Amount cents={Math.abs(shown)} class="split-rest-amt" />
        {!balanced && lines.length > 0 && (
          <button type="button" class="link small split-fill" onClick={() => { setError(null); setLines((ls) => fillRemainder(ls, tx.amountCents)); }}>
            Verdeel rest
          </button>
        )}
      </div>
      {error ? (
        <p class="field-error split-error" role="alert">{error}</p>
      ) : check.problem && balanced ? (
        <p class="hint split-error">{check.problem}</p>
      ) : null}
      <div class="split-actions">
        <Button variant="ghost" onClick={props.onClose} disabled={busy !== null}>Annuleren</Button>
        <Button variant="primary" busy={busy === 'save'} disabled={check.problem !== null || busy === 'remove'} onClick={save}>Opslaan</Button>
      </div>
    </div>
  );

  return (
    <Sheet
      open
      onClose={props.onClose}
      title={tx.isSplit ? 'Splitsing bewerken' : 'Transactie splitsen'}
      subtitle={<>{payee} · <Amount cents={tx.amountCents} variant="flow" /></>}
      footer={footer}
    >
      <div class="split-editor">
        <p class="muted small split-intro">
          {sign < 0
            ? 'Bedragen zijn afschrijvingen. Typ een minteken voor een deel dat juist terugkomt.'
            : 'Bedragen zijn bijschrijvingen. Typ een minteken voor een deel dat juist afgaat.'}
          {' '}Rekenen mag: 30-4,95.
        </p>
        <ol class="split-lines">
          {lines.map((l, i) => {
            const cat = l.categoryId !== null ? catById.get(l.categoryId) : undefined;
            const invalid = check.invalidKeys.includes(l.key);
            const open = picking === l.key;
            return (
              <li class={cx('split-line', invalid && 'is-invalid')} key={l.key}>
                <div class="split-line-row">
                  <button
                    type="button"
                    class={cx('split-cat', open && 'is-open', l.categoryId === null && 'is-empty')}
                    aria-expanded={open ? 'true' : 'false'}
                    onClick={() => setPicking(open ? null : l.key)}
                  >
                    <Dot color={cat?.color ?? 'var(--track-strong)'} />
                    <span class="split-cat-name">{cat?.name ?? (l.categoryId !== null ? 'Categorie' : 'Kies categorie')}</span>
                    <Icon name="chevronDown" size={14} />
                  </button>
                  <div class="split-amt">
                    <AmountInput
                      compact
                      value={l.raw}
                      onInput={(raw) => update(l.key, { raw })}
                      label={`Bedrag regel ${i + 1}`}
                      selectOnFocus
                      onSubmit={save}
                    />
                  </div>
                  <IconButton icon="x" label={`Regel ${i + 1} verwijderen`} class="split-remove" disabled={lines.length <= 1} onClick={() => { setError(null); setLines((ls) => removeLine(ls, l.key)); if (open) setPicking(null); }} />
                </div>
                <input
                  class="input split-memo"
                  value={l.memo}
                  maxLength={200}
                  placeholder="Notitie (optioneel)"
                  aria-label={`Notitie regel ${i + 1}`}
                  onInput={(e) => update(l.key, { memo: (e.currentTarget as HTMLInputElement).value })}
                />
                {open && (
                  <div class="cat-pick-panel split-pick">
                    <CategoryPicker categories={pickable} value={l.categoryId} incoming={incoming} autoFocus onPick={(c) => pick(l.key, c)} />
                  </div>
                )}
              </li>
            );
          })}
        </ol>
        <div class="split-add">
          <Button small icon="plus" disabled={lines.length >= MAX_LINES} onClick={() => { setError(null); setLines((ls) => addLine(ls, tx.amountCents)); }}>Regel</Button>
          <span class="muted small">Totaal <Amount cents={Math.abs(tx.amountCents)} /></span>
        </div>

        {amountNote && <Notice tone="warning">{amountNote}</Notice>}
        {check.warning && check.problem === null && <Notice tone="warning">{check.warning}</Notice>}

        <div class="split-options">
          <Toggle
            checked={remember && canRemember}
            onChange={setRemember}
            disabled={!canRemember}
            label={`Onthoud deze verdeling voor ${payee}`}
            hint={canRemember
              ? `Nieuwe transacties van ${payee} worden in dezelfde verhouding verdeeld (${formatCents(Math.abs(tx.amountCents))} = 100%)`
              : check.rememberProblem ?? undefined}
          />
        </div>

        {tx.isSplit && (
          <div class="split-remove-all">
            <Button variant="ghost" icon="trash" busy={busy === 'remove'} disabled={busy === 'save'} onClick={() => void put({ lines: [] }, 'remove')}>
              Splitsing opheffen
            </Button>
            <small class="hint">De transactie wordt weer één regel, zonder categorie.</small>
          </div>
        )}
      </div>
    </Sheet>
  );
}
