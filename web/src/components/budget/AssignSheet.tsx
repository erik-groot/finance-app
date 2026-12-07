// Toewijzen sheet (toewijzen.html), opened from "Toewijzen" on the RTA slab: an action sheet. Three strategies as
// cards, each with the extra amount it takes from Klaar om toe te wijzen (dry runs); an option worth € 0,00 or more
// than is available is disabled with a one-line reason. "Wat er verandert" previews the categories; the verb button
// names the result ("Wijs € 88,00 toe"). "Zelf verdelen" opens the manual assign mode.
import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { AutoAssignResponse, AutoAssignStrategy, BudgetMonthResponse } from '../../../../shared/types.ts';
import { formatCents } from '../../../../shared/money.ts';
import { errorMessage } from '../../api.ts';
import { toast } from '../../state.ts';
import { CategoryTile, categoryLabel } from '../CategoryTile.tsx';
import { Icon, type IconName } from '../icons.tsx';
import { Button, cx, Sheet, Spinner } from '../ui.tsx';
import { autoAssign } from './actions.ts';
import { categoryNeed, findRow, outcomeOfChanges } from './logic.ts';
import { HeroNumber } from './parts.tsx';

interface Option { s: AutoAssignStrategy; label: string; icon: IconName; desc: string }

const OPTIONS: Option[] = [
  { s: 'underfunded', label: 'Nog nodig', icon: 'bolt', desc: 'Vult doelen aan die achterlopen en dekt overbesteding.' },
  { s: 'assigned_last_month', label: 'Als vorige maand', icon: 'history', desc: 'Zet elke categorie op wat je vorige maand toewees.' },
  { s: 'average_spent', label: 'Gemiddeld uitgegeven', icon: 'avg', desc: 'Zet elke categorie op wat je gemiddeld uitgeeft (laatste 12 maanden).' },
];

type Result = AutoAssignResponse | 'error';

/** Why an option cannot be chosen, or null. */
function disabledReason(o: Option, r: Result | undefined, rta: number): string | null {
  if (r === undefined) return null;
  if (r === 'error') return 'niet beschikbaar';
  if (r.changes.length === 0 || r.totalCents === 0) return o.s === 'underfunded' ? 'niets nodig' : 'al gelijk';
  if (r.totalCents > rta) return 'meer dan beschikbaar';
  return null;
}

export function AssignSheet(props: { open: boolean; onClose: () => void; m: BudgetMonthResponse | undefined; onManual: () => void }): JSX.Element {
  return (
    <Sheet open={props.open && !!props.m} onClose={props.onClose} title="Toewijzen" class="sheet-action">
      {props.m && <AssignBody key={`${props.m.month}|${props.m.readyToAssignCents}`} m={props.m} onClose={props.onClose} onManual={props.onManual} />}
    </Sheet>
  );
}

function AssignBody(props: { m: BudgetMonthResponse; onClose: () => void; onManual: () => void }): JSX.Element {
  const { m } = props;
  const rta = m.readyToAssignCents;
  const [results, setResults] = useState<Partial<Record<AutoAssignStrategy, Result>>>({});
  const [sel, setSel] = useState<AutoAssignStrategy | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void Promise.allSettled(OPTIONS.map((o) => autoAssign(m.month, o.s, { dryRun: true }))).then((all) => {
      if (!alive) return;
      const out: Partial<Record<AutoAssignStrategy, Result>> = {};
      all.forEach((r, i) => { out[OPTIONS[i].s] = r.status === 'fulfilled' ? r.value : 'error'; });
      setResults(out);
      setSel((cur) => cur ?? OPTIONS.find((o) => disabledReason(o, out[o.s], rta) === null)?.s ?? null);
    });
    return () => { alive = false; };
  }, [m.month]);

  const loading = Object.keys(results).length === 0;
  const chosen = sel ? results[sel] : undefined;
  const res = chosen && chosen !== 'error' ? chosen : null;
  const outcome = res ? outcomeOfChanges(m, res.changes) : null;
  const option = OPTIONS.find((o) => o.s === sel) ?? OPTIONS[0];

  const apply = async () => {
    if (!sel || !res) return;
    setBusy(true);
    try {
      await autoAssign(m.month, sel);
      props.onClose();
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="assign-sheet">
      <div class="sheet-hero">
        <span class="sh-label">Klaar om toe te wijzen</span>
        <HeroNumber cents={rta} />
      </div>

      <div class="sh-sec"><h3>Hoe wil je toewijzen?</h3><span>komt erbij</span></div>
      <div class="opts" role="radiogroup" aria-label="Manier van toewijzen">
        {OPTIONS.map((o) => {
          const r = results[o.s];
          const reason = disabledReason(o, r, rta);
          const on = sel === o.s;
          const n = r && r !== 'error' ? r.changes.length : 0;
          return (
            <button
              type="button"
              key={o.s}
              role="radio"
              aria-checked={on ? 'true' : 'false'}
              aria-disabled={reason ? 'true' : undefined}
              class={cx('opt', on && 'is-on')}
              onClick={() => { if (!reason && r) setSel(o.s); }}
            >
              <Icon name={o.icon} size={22} />
              <span class="opt-name">{o.label}</span>
              {r === undefined ? <span class="opt-amt"><Spinner size={14} /></span> : (
                <span class="opt-amt amt">{r === 'error' ? '–' : formatCents(r.totalCents, { sign: r.totalCents >= 0 })}</span>
              )}
              <span class="opt-sub">{reason ?? (n === 1 ? '1 categorie' : `${n} categorieën`)}</span>
              <span class="radio" aria-hidden="true"><Icon name="check" size={12} /></span>
            </button>
          );
        })}
      </div>
      <p class="opt-desc">{option.desc}</p>

      {res && res.changes.length > 0 && (
        <>
          <div class="sh-sec"><h3>Wat er verandert</h3><span>{res.changes.length === 1 ? '1 categorie' : `${res.changes.length} categorieën`}</span></div>
          <section class="card">
            {res.changes.slice(0, 8).map((c) => {
              const row = findRow(m, c.categoryId);
              const d = c.toCents - c.fromCents;
              const before = row?.availableCents ?? 0;
              const after = before + d;
              const need = row ? categoryNeed(row) : 0;
              const done = row && need > 0 && d >= need;
              return (
                <div class="chg" key={c.categoryId}>
                  {row ? <CategoryTile name={row.name} color={row.color} /> : <CategoryTile name={c.name} />}
                  <span class="chg-name">{categoryLabel(row?.name ?? c.name)}</span>
                  <span class="chg-amt amt">{formatCents(d, { sign: d > 0 })}</span>
                  <span class="chg-meta">
                    <span class="amt">{formatCents(before)}</span> → <span class="amt to">{formatCents(after)}</span>
                    {done && <> · <span class="ok"><Icon name="check" size={13} />{before < 0 ? 'gedekt' : (row.progress?.overallLeftCents ?? 0) > d ? 'op schema' : 'doel bereikt'}</span></>}
                  </span>
                </div>
              );
            })}
            {res.changes.length > 8 && <div class="tw-more">En nog {res.changes.length - 8} {res.changes.length - 8 === 1 ? 'categorie' : 'categorieën'}</div>}
            {outcome && <div class="tw-total"><span>Daarna nog toe te wijzen</span><b class={cx('amt', outcome.readyToAssignCents < 0 && 'neg')}>{formatCents(outcome.readyToAssignCents)}</b></div>}
          </section>
        </>
      )}
      {!loading && !res && <p class="opt-desc">Er valt nu niets automatisch toe te wijzen. Verdeel het geld zelf.</p>}

      <div class="sh-actions">
        <Button variant="secondary" size="lg" onClick={props.onManual}>Zelf verdelen</Button>
        <Button variant="ink" size="lg" busy={busy} disabled={!res || res.changes.length === 0} onClick={() => void apply()}>
          {res && res.totalCents > 0 ? <>Wijs <span class="amt">{formatCents(res.totalCents)}</span> toe</> : res && res.totalCents < 0 ? <>Zet <span class="amt">{formatCents(-res.totalCents)}</span> terug</> : 'Toewijzen'}
        </Button>
      </div>
    </div>
  );
}
