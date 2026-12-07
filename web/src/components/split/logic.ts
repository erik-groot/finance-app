// Pure helpers for split transactions (docs/SPLITS.md): the split editor's lines, the remainder, validation,
// and the rule template in percent. Messages call split parts "delen"; "regel" only means a categorisation rule
// (DESIGN §9b). No DOM and no signals, so everything here is unit testable in Node.
//
// Sign handling: the editor shows amounts in the transaction's own direction. For an outflow of € 74,80 the
// user types "12,40" and the line becomes -1240 cents; an explicit minus ("-5") books that line the other way
// (a mixed split, like a deposit refund inside a grocery bill). For money in, typed amounts stay positive.
import type { RuleSplitLine, SplitInput, Transaction } from '../../../../shared/types.ts';
import { formatCents } from '../../../../shared/money.ts';
import { centsToEdit, evalAmountExpression } from '../budget/logic.ts';

export const PPM = 1_000_000;

// ---------- transaction split editor ----------

export interface SplitLineDraft {
  key: number;                 // stable list key
  categoryId: number | null;
  raw: string;                 // amount as typed, in the transaction's direction ('' = empty line)
  memo: string;
}

/** -1 for money out, +1 for money in (a zero amount counts as money in). */
export function txSign(amountCents: number): 1 | -1 {
  return amountCents < 0 ? -1 : 1;
}

/** Typed text -> signed cents for this transaction. '' is 0; null when the text is not an amount. */
export function lineCents(raw: string, amountCents: number): number | null {
  const t = raw.trim();
  if (t === '') return 0;
  const v = evalAmountExpression(t, null);
  if (v === null) return null;
  const c = v * txSign(amountCents);
  return c === 0 ? 0 : c; // no -0
}

/** Signed line cents -> the text the editor shows ('' for 0). */
export function lineRaw(cents: number, amountCents: number): string {
  return cents === 0 ? '' : centsToEdit(cents * txSign(amountCents));
}

/**
 * Lines the editor opens with: the existing split, or line 1 = the current category with the full amount
 * plus an empty second line (a split needs at least two).
 */
export function initialLines(tx: Pick<Transaction, 'amountCents' | 'categoryId' | 'isSplit' | 'splits'>): SplitLineDraft[] {
  if (tx.isSplit && tx.splits.length > 0) {
    return tx.splits.map((s, i) => ({ key: i + 1, categoryId: s.categoryId, raw: lineRaw(s.amountCents, tx.amountCents), memo: s.memo ?? '' }));
  }
  return [
    { key: 1, categoryId: tx.categoryId, raw: lineRaw(tx.amountCents, tx.amountCents), memo: '' },
    { key: 2, categoryId: null, raw: '', memo: '' },
  ];
}

export function nextKey(lines: Array<{ key: number }>): number {
  return lines.reduce((m, l) => Math.max(m, l.key), 0) + 1;
}

/** Signed amount still to divide (amount - Σ valid lines). Invalid lines count as 0. */
export function remainderCents(lines: SplitLineDraft[], amountCents: number): number {
  let sum = 0;
  for (const l of lines) sum += lineCents(l.raw, amountCents) ?? 0;
  return amountCents - sum;
}

/** "Verdeel rest": the last line takes whatever makes the sum exact. */
export function fillRemainder(lines: SplitLineDraft[], amountCents: number): SplitLineDraft[] {
  if (lines.length === 0) return lines;
  const last = lines[lines.length - 1];
  const others = remainderCents(lines.slice(0, -1), amountCents);
  return [...lines.slice(0, -1), { ...last, raw: lineRaw(others, amountCents) }];
}

/** "+ Regel": a new line, prefilled with the remainder when there is still money to divide. */
export function addLine(lines: SplitLineDraft[], amountCents: number): SplitLineDraft[] {
  const r = remainderCents(lines, amountCents);
  const prefill = r !== 0 && Math.sign(r) === txSign(amountCents) ? lineRaw(r, amountCents) : '';
  return [...lines, { key: nextKey(lines), categoryId: null, raw: prefill, memo: '' }];
}

export function removeLine(lines: SplitLineDraft[], key: number): SplitLineDraft[] {
  return lines.filter((l) => l.key !== key);
}

export interface SplitCheck {
  remainderCents: number;       // signed like the transaction
  invalidKeys: number[];        // lines whose amount is not a number
  nonZero: number;              // lines that will be saved
  uncategorized: number;        // non-zero lines without a category
  /** A non-zero line goes the other way than the transaction (a refund inside a payment). */
  mixedSign: boolean;
  /** First reason the split cannot be saved yet (null = ready). */
  problem: string | null;
  /** Shown but does not block saving. */
  warning: string | null;
  /** Why "Onthoud deze verdeling" cannot make a rule of these lines (null = it can). */
  rememberProblem: string | null;
  /** The payload lines (empty and zero lines dropped). */
  lines: SplitInput['lines'];
}

/** Round n / d to the nearest integer, halves away from zero (d > 0). Same as the server's template math. */
function roundDiv(n: bigint, d: bigint): bigint {
  const a = n < 0n ? -n : n;
  const q = (a * 2n + d) / (2n * d);
  return n < 0n ? -q : q;
}

/**
 * Template shares (ppm) for line amounts, exactly as the server's sharesFromAmounts computes them for "remember":
 * share = round(line × 1 000 000 / total), the last line takes the remainder. Null when that is not a valid
 * template (total 0, a line the other way, or a line too small for a share of at least 1 ppm).
 */
export function templateShares(amounts: number[], total: number): number[] | null {
  if (total === 0 || amounts.length < 2) return null;
  const neg = total < 0;
  const t = BigInt(Math.abs(total));
  const shares = amounts.map((a) => Number(roundDiv(BigInt(neg ? -a : a) * BigInt(PPM), t)));
  const last = shares.length - 1;
  shares[last] = PPM - shares.slice(0, last).reduce((s, x) => s + x, 0);
  return shares.every((x) => Number.isSafeInteger(x) && x > 0) ? shares : null;
}

/** Validate the editor: remainder 0, at least 2 non-zero lines, every amount readable. */
export function checkSplit(lines: SplitLineDraft[], amountCents: number): SplitCheck {
  const invalidKeys: number[] = [];
  const out: SplitInput['lines'] = [];
  let uncategorized = 0;
  for (const l of lines) {
    const c = lineCents(l.raw, amountCents);
    if (c === null) { invalidKeys.push(l.key); continue; }
    if (c === 0) continue;
    if (l.categoryId === null) uncategorized++;
    out.push({ categoryId: l.categoryId, amountCents: c, memo: l.memo.trim() || null });
  }
  const rem = remainderCents(lines, amountCents);
  let problem: string | null = null;
  if (invalidKeys.length > 0) {
    const pos = lines.findIndex((l) => l.key === invalidKeys[0]) + 1;
    problem = `Het bedrag van deel ${pos} klopt niet. Gebruik bijvoorbeeld 12,50 of 30-4,95.`;
  } else if (out.length < 2) {
    problem = 'Verdeel het bedrag over minstens twee delen.';
  } else if (rem !== 0) {
    const shown = rem * txSign(amountCents);
    problem = shown > 0 ? `Er is nog ${formatCents(shown)} te verdelen.` : `Er is ${formatCents(-shown)} te veel verdeeld.`;
  }
  const warning = uncategorized > 0
    ? `${uncategorized === 1 ? '1 deel heeft' : `${uncategorized} delen hebben`} geen categorie en ${uncategorized === 1 ? 'telt' : 'tellen'} als zonder categorie.`
    : null;
  const mixedSign = out.some((l) => Math.sign(l.amountCents) !== txSign(amountCents));
  // The server only remembers a split it can turn into a template (docs/SPLITS.md rule 7): every line with a
  // category, all lines the same way as the transaction, and every line big enough for a share.
  const rememberProblem = uncategorized > 0
    ? 'Kan alleen als elk deel een categorie heeft'
    : mixedSign
      ? 'Een verdeling met een deel dat de andere kant op gaat kan niet onthouden worden'
      : problem === null && templateShares(out.map((l) => l.amountCents), amountCents) === null
        ? 'Een deel is te klein om in een regel te onthouden'
        : null;
  return { remainderCents: rem, invalidKeys, nonZero: out.length, uncategorized, mixedSign, problem, warning, rememberProblem, lines: out };
}

/**
 * The transaction's amount changed while the editor was open (a pending row that booked for another amount):
 * scale the typed lines proportionally to the new amount, the last non-zero line taking the remainder when the
 * lines were balanced (as the server rescales a split, docs/SPLITS.md rule 6). Unreadable lines stay as typed.
 * With a change of direction (or an old amount of 0) the editor starts over from `fresh`.
 */
export function rescaleDraft(
  lines: SplitLineDraft[], oldAmountCents: number, fresh: Pick<Transaction, 'amountCents' | 'categoryId' | 'isSplit' | 'splits'>,
): SplitLineDraft[] {
  const next = fresh.amountCents;
  if (next === oldAmountCents) return lines;
  if (oldAmountCents === 0 || next === 0 || txSign(oldAmountCents) !== txSign(next)) return initialLines(fresh);
  const cents = lines.map((l) => lineCents(l.raw, oldAmountCents));
  const balanced = cents.every((c) => c !== null) && cents.reduce<number>((s, c) => s + (c ?? 0), 0) === oldAmountCents;
  const scaled = cents.map((c) => (c === null || c === 0 ? c : Number(roundDiv(BigInt(c) * BigInt(Math.abs(next)), BigInt(Math.abs(oldAmountCents))))));
  if (balanced) {
    let last = -1;
    scaled.forEach((c, i) => { if (c !== null && c !== 0) last = i; });
    if (last >= 0) scaled[last] = next - scaled.reduce<number>((s, c, i) => (i === last ? s : s + (c ?? 0)), 0);
  }
  return lines.map((l, i) => (scaled[i] === null ? l : { ...l, raw: lineRaw(scaled[i]!, next) }));
}

// ---------- rule template (shares in %) ----------

export interface ShareDraft {
  key: number;
  categoryId: number | null;
  raw: string;                  // percent as typed: '25', '15,88'
  /** The share this line had when the form opened, and the text it was shown as; kept while the text is unchanged. */
  origPpm?: number;
  origRaw?: string;
}

/** '15,88' / '15.88' / '16,58%' -> 1588 (hundredths of a percent). Null when invalid or more than 2 decimals. */
export function parsePct(raw: string): number | null {
  const t = raw.trim().replace(/\s|%/g, '').replace(',', '.');
  if (!/^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(t)) return null;
  const v = Math.round(Number(t) * 100);
  return Number.isSafeInteger(v) ? v : null;
}

/** Hundredths of a percent -> '15,88'. */
export function fmtPctEdit(hundredths: number): string {
  const neg = hundredths < 0;
  const a = Math.abs(hundredths);
  return `${neg ? '-' : ''}${Math.floor(a / 100)},${String(a % 100).padStart(2, '0')}`;
}

/** Parts per million -> '16,58%' for lists (whole percentages without decimals: '25%'). */
export function fmtShare(ppm: number): string {
  const s = (ppm / 10_000).toLocaleString('nl-NL', { maximumFractionDigits: 2, minimumFractionDigits: 0 });
  return `${s}%`;
}

/**
 * An existing template -> editable lines in %, rounded to 2 decimals. Every share shows as at least 0,01 (a learned
 * share can be a few ppm), and the rounding difference goes to the largest share, so no line shows 0,00 or a
 * negative percentage and the lines still add up to 100,00.
 */
export function sharesFromRule(split: RuleSplitLine[]): ShareDraft[] {
  const h = split.map((l) => Math.max(1, Math.round(l.share / 100)));
  let largest = 0;
  split.forEach((l, i) => { if (l.share > split[largest].share) largest = i; });
  if (split.length > 0) h[largest] += 10_000 - h.reduce((s, x) => s + x, 0);
  return split.map((l, i) => {
    const raw = fmtPctEdit(h[i]);
    return { key: i + 1, categoryId: l.categoryId, raw, origPpm: l.share, origRaw: raw };
  });
}

/** Two empty lines for a new template. */
export function emptyShares(): ShareDraft[] {
  return [{ key: 1, categoryId: null, raw: '' }, { key: 2, categoryId: null, raw: '' }];
}

/** Σ of the readable percentages, in hundredths. */
export function shareTotal(lines: ShareDraft[]): number {
  return lines.reduce((s, l) => s + (parsePct(l.raw) ?? 0), 0);
}

/** "Verdeel rest" for shares: the last line takes 100% minus the others. */
export function fillShareRemainder(lines: ShareDraft[]): ShareDraft[] {
  if (lines.length === 0) return lines;
  const others = shareTotal(lines.slice(0, -1));
  const last = lines[lines.length - 1];
  return [...lines.slice(0, -1), { ...last, raw: others >= 10_000 ? '' : fmtPctEdit(10_000 - others) }];
}

/** The line still shows the text it opened with, so it keeps its original share. */
function unchanged(l: ShareDraft): boolean {
  return l.origPpm !== undefined && l.raw.trim() === l.origRaw;
}

/**
 * Convert the lines to a template in parts per million. Lines whose text is unchanged keep their original
 * share (no precision lost on re-save, and a share below 0,005% that shows as 0,01 stays valid); only edited
 * lines are parsed and checked. The shown percentages must add up to 100,00; the last line takes the rounding
 * so Σ is exactly 1 000 000 (with every line unchanged that is the original template).
 * Returns an error text instead when the lines are not a valid template.
 */
export function sharesToRuleSplit(lines: ShareDraft[]): { split: RuleSplitLine[] } | { error: string } {
  const used = lines.filter((l) => l.categoryId !== null || l.raw.trim() !== '');
  if (used.length < 2) return { error: 'Verdeel over minstens twee categorieën.' };
  for (let i = 0; i < used.length; i++) {
    const l = used[i];
    if (l.categoryId === null) return { error: `Kies een categorie voor regel ${i + 1}.` };
    if (unchanged(l)) continue;
    if (l.raw.trim() === '') return { error: `Vul een percentage in voor regel ${i + 1}.` };
    const h = parsePct(l.raw);
    if (h === null) return { error: `Het percentage op regel ${i + 1} klopt niet. Gebruik maximaal twee decimalen, bijvoorbeeld 15,88.` };
    if (h <= 0) return { error: `Regel ${i + 1} heeft geen aandeel. Vul een percentage in of verwijder de regel.` };
  }
  const total = shareTotal(used);
  if (total !== 10_000) return { error: `De verdeling telt op tot ${fmtPctEdit(total)}% in plaats van 100,00%.` };
  const ppm = used.map((l) => (unchanged(l) ? l.origPpm! : (parsePct(l.raw) ?? 0) * 100));
  const head = ppm.slice(0, -1).reduce((s, v) => s + v, 0);
  ppm[ppm.length - 1] = PPM - head;
  if (ppm.some((v) => v <= 0)) return { error: 'De verdeling klopt niet. Controleer de percentages.' };
  return { split: used.map((l, i) => ({ categoryId: l.categoryId as number, share: ppm[i] })) };
}
