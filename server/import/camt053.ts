// ISO 20022 CAMT.053 bank statement (Document/BkToCstmrStmt/Stmt), versions .001.02 through .001.13.
// Per statement: the account IBAN, closing balances (CLBD, else CLAV) and one transaction per entry.
// A batch entry with several TxDtls that each carry their own amount becomes one transaction per
// TxDtls (only when those amounts add up to the entry amount, so balances stay consistent).
import { createHash } from 'node:crypto';
import { ImportError, type NormalizedTx, type ParsedAccountData, type ParsedImport } from '../contracts.ts';
import type { TxStatus } from '../../shared/types.ts';
import { accountNameForIban, collapse, normalizeIban, parseDate, rowIssues } from './common.ts';
import { parseCents, parseDecimalNumber } from './numbers.ts';
import { XmlError, allAt, at, child, childrenNamed, findAll, parseXml, textAt, toPlain, type XmlElement } from './xml.ts';

type Direction = 'CRDT' | 'DBIT';

const HEAD = 64 * 1024;

/** Cheap check on the first part of the text: is this a CAMT.053 statement? */
export function looksLikeCamt053(text: string): boolean {
  return /<(?:[\w.-]+:)?BkToCstmrStmt[\s>/]/.test(text.slice(0, HEAD));
}

/** Recognises the related CAMT.052 / CAMT.054 messages so the user gets a precise error. */
export function otherCamtKind(text: string): string | null {
  const head = text.slice(0, HEAD);
  if (/<(?:[\w.-]+:)?BkToCstmrAcctRpt[\s>/]/.test(head)) return 'CAMT.052 (rekeningrapport)';
  if (/<(?:[\w.-]+:)?BkToCstmrDbtCdtNtfctn[\s>/]/.test(head)) return 'CAMT.054 (notificatie)';
  return null;
}

/** 'NOTPROVIDED' and empty values are treated as absent. */
function ref(v: string | null): string | null {
  if (!v) return null;
  return v.toUpperCase() === 'NOTPROVIDED' || v.toUpperCase() === 'NONREF' ? null : v;
}

function dateOf(el: XmlElement | null): string | null {
  const v = textAt(el, 'Dt') ?? textAt(el, 'DtTm');
  return v ? parseDate(v) : null;
}

/** Amount element (<Amt Ccy="EUR">12.34</Amt>) as non-negative cents. */
function amountOf(el: XmlElement | null): { cents: number; currency: string | null } | null {
  if (!el) return null;
  const cents = parseCents(el.text.trim(), '.');
  if (cents === null) return null;
  return { cents: Math.abs(cents), currency: el.attrs.Ccy?.trim().toUpperCase() || null };
}

function direction(el: XmlElement | null): Direction | null {
  const v = textAt(el, 'CdtDbtInd')?.toUpperCase();
  return v === 'CRDT' || v === 'DBIT' ? v : null;
}

/** Bank transaction code: the proprietary code when present (closest to Rabobank's CSV 'Code'), else Domain/Family/SubFamily. */
function bankCodeOf(el: XmlElement | null): string | null {
  const bk = child(el, 'BkTxCd');
  if (!bk) return null;
  const prtry = textAt(bk, 'Prtry/Cd');
  if (prtry) return prtry;
  const parts = [textAt(bk, 'Domn/Cd'), textAt(bk, 'Domn/Fmly/Cd'), textAt(bk, 'Domn/Fmly/SubFmlyCd')].filter((p): p is string => !!p);
  return parts.length ? parts.join('/') : null;
}

/** Entry status: older versions use <Sts>BOOK</Sts>, newer <Sts><Cd>BOOK</Cd></Sts>. */
function statusOf(ntry: XmlElement): string {
  const sts = child(ntry, 'Sts');
  if (!sts) return 'BOOK';
  return (textAt(sts, 'Cd') ?? textAt(sts, 'Prtry') ?? sts.text.trim()).toUpperCase() || 'BOOK';
}

/** SEPA creditor identifier of the creditor party (Id/PrvtId/Othr with scheme 'SEPA', or CdtrSchmeId). */
function creditorIdOf(td: XmlElement | null): string | null {
  if (!td) return null;
  const rp = child(td, 'RltdPties');
  const parties = [child(rp, 'Cdtr'), at(rp, 'Cdtr/Pty'), child(rp, 'UltmtCdtr'), at(rp, 'UltmtCdtr/Pty')];
  for (const p of parties) {
    for (const othr of [...allAt(p, 'Id/PrvtId/Othr'), ...allAt(p, 'Id/OrgId/Othr')]) {
      const scheme = (textAt(othr, 'SchmeNm/Prtry') ?? textAt(othr, 'SchmeNm/Cd') ?? '').toUpperCase();
      if (scheme === 'SEPA') {
        const id = textAt(othr, 'Id');
        if (id) return id;
      }
    }
  }
  for (const el of findAll(td, 'CdtrSchmeId')) {
    const id = textAt(el, 'Id/PrvtId/Othr/Id') ?? textAt(el, 'Id/OrgId/Othr/Id');
    if (id) return id;
  }
  return null;
}

interface Details {
  counterpartyName: string | null;
  counterpartyIban: string | null;
  description: string;
  creditorId: string | null;
  mandateRef: string | null;
  paymentRef: string | null;
  endToEndId: string | null;
  acctSvcrRef: string | null;
  bankCode: string | null;
  originalAmountCents: number | null;
  originalCurrency: string | null;
  fxRate: number | null;
}

/**
 * Reads counterparty, remittance and references from a TxDtls element (or null), with entry-level
 * fallbacks. `dir` decides which party is the counterparty: Cdtr for money out, Dbtr for money in.
 */
function detailsOf(td: XmlElement | null, ntry: XmlElement, dir: Direction, accountCurrency: string): Details {
  const party = dir === 'DBIT' ? 'Cdtr' : 'Dbtr';
  const rp = child(td, 'RltdPties');
  const p = child(rp, party);
  const counterpartyName =
    textAt(p, 'Nm') ?? textAt(p, 'Pty/Nm') ?? textAt(rp, `Ultmt${party}/Nm`) ?? textAt(rp, `Ultmt${party}/Pty/Nm`);
  const counterpartyIban = normalizeIban(textAt(rp, `${party}Acct/Id/IBAN`) ?? textAt(rp, `${party}Acct/Id/Othr/Id`));

  const rmt = child(td, 'RmtInf');
  const ustrd = collapse(childrenNamed(rmt, 'Ustrd').map((u) => u.text).join(' '));
  const structuredRef = allAt(rmt, 'Strd/CdtrRefInf/Ref').map((r) => r.text.trim()).find(Boolean) ?? null;
  const description =
    ustrd || structuredRef || collapse(textAt(td, 'AddtlTxInf') ?? '') || collapse(textAt(ntry, 'AddtlNtryInf') ?? '');

  const refs = child(td, 'Refs');
  const endToEndId = ref(textAt(refs, 'EndToEndId'));

  // Foreign currency: the instructed amount when it differs from the account currency.
  let originalAmountCents: number | null = null;
  let originalCurrency: string | null = null;
  let fxRate: number | null = null;
  const amtDtls = child(td, 'AmtDtls') ?? child(ntry, 'AmtDtls');
  const instd = amountOf(at(amtDtls, 'InstdAmt/Amt'));
  if (instd && instd.currency && instd.currency !== accountCurrency) {
    originalAmountCents = dir === 'DBIT' ? -instd.cents : instd.cents;
    originalCurrency = instd.currency;
    const rate =
      textAt(amtDtls, 'InstdAmt/CcyXchg/XchgRate') ?? textAt(amtDtls, 'TxAmt/CcyXchg/XchgRate') ?? textAt(amtDtls, 'CntrValAmt/CcyXchg/XchgRate');
    fxRate = rate ? parseDecimalNumber(rate, '.') : null;
  }

  return {
    counterpartyName: counterpartyName ? collapse(counterpartyName) : null,
    counterpartyIban,
    description,
    creditorId: creditorIdOf(td),
    mandateRef: ref(textAt(refs, 'MndtId')),
    paymentRef: structuredRef ?? endToEndId,
    endToEndId,
    acctSvcrRef: ref(textAt(refs, 'AcctSvcrRef')),
    bankCode: bankCodeOf(td) ?? bankCodeOf(ntry),
    originalAmountCents,
    originalCurrency,
    fxRate,
  };
}

/** Amount of one TxDtls in the account currency, or null when it has none of its own. */
function txAmountOf(td: XmlElement, accountCurrency: string): number | null {
  const a = amountOf(at(td, 'AmtDtls/TxAmt/Amt')) ?? amountOf(child(td, 'Amt'));
  if (!a || (a.currency && a.currency !== accountCurrency)) return null;
  return a.cents;
}

interface Group {
  data: ParsedAccountData;
  /** externalId -> content signature, for in-file duplicate detection. */
  seen: Map<string, string>;
  hashCount: Map<string, number>;
  balances: Map<string, { prio: number; cents: number }>;
}

const EXCLUDE_DETAILS: ReadonlySet<string> = new Set(['NtryDtls']);

export function parseCamt053(text: string): ParsedImport {
  let roots: XmlElement[];
  try {
    roots = parseXml(text);
  } catch (err) {
    if (err instanceof XmlError) throw new ImportError(`Het XML-bestand is beschadigd of onvolledig: ${err.message}.`);
    throw err;
  }
  const statements = roots.flatMap((r) => findAll(r, 'BkToCstmrStmt')).flatMap((b) => childrenNamed(b, 'Stmt'));
  if (!statements.length) {
    throw new ImportError('Geen rekeningafschrift (BkToCstmrStmt/Stmt) gevonden. Dit lijkt geen CAMT.053-bestand te zijn.');
  }

  const issues = rowIssues('Boeking');
  const warnings: string[] = [];
  const groups = new Map<string, Group>();
  let entryNo = 0;
  let rowsTotal = 0;
  let duplicates = 0;
  let infoEntries = 0;
  let unsplit = 0;

  for (const stmt of statements) {
    const acct = child(stmt, 'Acct');
    const iban = normalizeIban(textAt(acct, 'Id/IBAN') ?? textAt(acct, 'Id/Othr/Id'));
    const entries = childrenNamed(stmt, 'Ntry');
    if (!iban) {
      warnings.push(`Een afschrift zonder rekeningnummer (IBAN) is overgeslagen (${entries.length} boeking(en)).`);
      rowsTotal += entries.length;
      continue;
    }
    const currency =
      textAt(acct, 'Ccy')?.toUpperCase() ?? amountOf(at(entries[0] ?? null, 'Amt'))?.currency ?? amountOf(at(childrenNamed(stmt, 'Bal')[0] ?? null, 'Amt'))?.currency ?? 'EUR';

    let group = groups.get(iban);
    if (!group) {
      group = {
        data: {
          ref: { kind: 'iban', key: iban, type: 'checking', currency, name: accountNameForIban(iban), iban },
          transactions: [],
          balances: [],
        },
        seen: new Map(),
        hashCount: new Map(),
        balances: new Map(),
      };
      groups.set(iban, group);
    }
    const g = group;

    // Closing balances. CLBD (booked) wins over CLAV (available) on the same date; a later statement
    // in the file wins over an earlier one.
    for (const bal of childrenNamed(stmt, 'Bal')) {
      const code = (textAt(bal, 'Tp/CdOrPrtry/Cd') ?? textAt(bal, 'Tp/CdOrPrtry/Prtry') ?? '').toUpperCase();
      const prio = code === 'CLBD' ? 2 : code === 'CLAV' ? 1 : 0;
      if (!prio) continue;
      const amt = amountOf(child(bal, 'Amt'));
      const date = dateOf(child(bal, 'Dt'));
      const dir = direction(bal) ?? 'CRDT';
      if (!amt || !date) {
        warnings.push(`Een eindsaldo (${code}) zonder geldig bedrag of datum is overgeslagen.`);
        continue;
      }
      const cur = g.balances.get(date);
      if (!cur || prio >= cur.prio) g.balances.set(date, { prio, cents: dir === 'DBIT' ? -amt.cents : amt.cents });
    }

    const push = (tx: NormalizedTx, signature: string, hashBase: string | null) => {
      if (hashBase !== null) {
        // No bank reference: content hash, numbered per identical entry (two equal coffees stay two rows).
        const n = (g.hashCount.get(hashBase) ?? 0) + 1;
        g.hashCount.set(hashBase, n);
        tx.externalId = `${tx.externalId}#${n}`;
      } else {
        const prev = g.seen.get(tx.externalId);
        if (prev !== undefined) {
          if (prev === signature) {
            duplicates++;
            return;
          }
          // Same bank reference with different content: keep both, numbered by file order.
          let n = 2;
          while (g.seen.has(`${tx.externalId}#${n}`)) n++;
          tx.externalId = `${tx.externalId}#${n}`;
        }
      }
      g.seen.set(tx.externalId, signature);
      g.data.transactions.push(tx);
      rowsTotal++;
    };

    for (const ntry of entries) {
      entryNo++;
      const sts = statusOf(ntry);
      if (sts === 'INFO') {
        infoEntries++;
        continue;
      }
      const status: TxStatus = sts === 'PDNG' || sts === 'FUTR' ? 'pending' : 'booked';
      const amt = amountOf(child(ntry, 'Amt'));
      const dir = direction(ntry);
      const bookingDate = dateOf(child(ntry, 'BookgDt')) ?? dateOf(child(ntry, 'ValDt'));
      if (!amt || !dir || !bookingDate) {
        rowsTotal++;
        issues.skip(entryNo, !amt ? 'ongeldig of ontbrekend bedrag' : !dir ? 'onbekende richting (CdtDbtInd)' : 'geen boekdatum');
        continue;
      }
      const valueDate = dateOf(child(ntry, 'ValDt'));
      const entryCurrency = amt.currency ?? currency;
      const entryRef = ref(textAt(ntry, 'AcctSvcrRef'));
      const entryCents = dir === 'DBIT' ? -amt.cents : amt.cents;
      const idPrefix = status === 'pending' ? 'camtp' : 'camt';
      const txDetails = allAt(ntry, 'NtryDtls/TxDtls');

      // Split a batch entry when every TxDtls has its own amount and the amounts add up.
      let split: Array<{ td: XmlElement; cents: number; dir: Direction }> | null = null;
      if (txDetails.length > 1) {
        const parts = txDetails.map((td) => {
          const c = txAmountOf(td, entryCurrency);
          const d = direction(td) ?? dir;
          return c === null ? null : { td, cents: d === 'DBIT' ? -c : c, dir: d };
        });
        if (parts.every((p) => p !== null)) {
          const ok = parts as Array<{ td: XmlElement; cents: number; dir: Direction }>;
          if (ok.reduce((s, p) => s + p.cents, 0) === entryCents) split = ok;
          else unsplit++;
        }
      }

      const makeTx = (d: Details, cents: number, raw: unknown, idHint: string | null, index: number): void => {
        let externalId: string;
        let hashBase: string | null = null;
        if (idHint) externalId = `${idPrefix}:${idHint}`;
        else {
          hashBase = [bookingDate, cents, d.counterpartyIban ?? '', d.counterpartyName ?? '', d.description, d.endToEndId ?? '', index].join('|');
          externalId = `${idPrefix}h:${createHash('sha256').update(hashBase).digest('hex').slice(0, 16)}`;
        }
        const tx: NormalizedTx = {
          externalId,
          bookingDate,
          valueDate,
          amountCents: cents,
          currency: entryCurrency,
          originalAmountCents: d.originalAmountCents,
          originalCurrency: d.originalCurrency,
          fxRate: d.fxRate,
          description: d.description,
          counterpartyName: d.counterpartyName,
          counterpartyIban: d.counterpartyIban,
          creditorId: d.creditorId,
          mandateRef: d.mandateRef,
          paymentRef: d.paymentRef,
          bankCode: d.bankCode,
          balanceAfterCents: null,
          sequence: null,
          status,
          raw,
        };
        push(tx, [bookingDate, cents, d.description, d.counterpartyIban ?? '', d.counterpartyName ?? ''].join('|'), hashBase);
      };

      if (split) {
        const entryRaw = toPlain(ntry, EXCLUDE_DETAILS);
        split.forEach((p, k) => {
          const d = detailsOf(p.td, ntry, p.dir, entryCurrency);
          // Prefer the transaction's own bank reference, else '<entry ref>:<n>', else a content hash.
          const own = d.acctSvcrRef && d.acctSvcrRef !== entryRef ? d.acctSvcrRef : null;
          const idHint = own ?? (entryRef ? `${entryRef}:${k + 1}` : null);
          makeTx(d, p.cents, { Ntry: entryRaw, TxDtls: toPlain(p.td) }, idHint, k);
        });
        continue;
      }

      let d: Details;
      if (txDetails.length <= 1) {
        d = detailsOf(txDetails[0] ?? null, ntry, dir, entryCurrency);
      } else {
        // Batch without individual amounts: one transaction for the whole entry. Counterparty fields
        // are kept only when every TxDtls agrees.
        const all = txDetails.map((td) => detailsOf(td, ntry, dir, entryCurrency));
        const same = <K extends keyof Details>(k: K): Details[K] | null => (all.every((x) => x[k] === all[0][k]) ? all[0][k] : null);
        d = {
          counterpartyName: same('counterpartyName'),
          counterpartyIban: same('counterpartyIban'),
          description: collapse(textAt(ntry, 'AddtlNtryInf') ?? '') || same('description') || `Verzamelboeking (${txDetails.length} transacties)`,
          creditorId: same('creditorId'),
          mandateRef: same('mandateRef'),
          paymentRef: same('paymentRef'),
          endToEndId: null,
          acctSvcrRef: null,
          bankCode: bankCodeOf(ntry) ?? same('bankCode'),
          originalAmountCents: null,
          originalCurrency: null,
          fxRate: null,
        };
      }
      makeTx(d, entryCents, toPlain(ntry), entryRef ?? d.acctSvcrRef, 0);
    }
  }

  const accounts: ParsedAccountData[] = [];
  for (const g of groups.values()) {
    g.data.balances = [...g.balances.entries()]
      .map(([date, b]) => ({ date, balanceCents: b.cents }))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    accounts.push(g.data);
  }

  rowsTotal += duplicates;
  if (duplicates) warnings.push(`${duplicates} dubbele boeking(en) in het bestand genegeerd (zelfde bankreferentie).`);
  if (infoEntries) warnings.push(`${infoEntries} informatieve boeking(en) (status INFO) overgeslagen.`);
  if (unsplit) warnings.push(`${unsplit} verzamelboeking(en) als één transactie geïmporteerd, omdat de deelbedragen niet optellen tot het totaal.`);
  warnings.push(...issues.toWarnings());
  if (rowsTotal === 0) warnings.push('Geen boekingen gevonden in dit afschrift.');
  return { format: 'camt053', accounts, warnings, rowsTotal };
}
