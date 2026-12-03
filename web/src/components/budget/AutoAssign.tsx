// Automatisch toewijzen: strategy menu, preview (dry run) and apply. Used by assign mode and the inspector.
import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { AutoAssignResponse, AutoAssignStrategy, BudgetMonthResponse } from '../../../../shared/types.ts';
import { errorMessage } from '../../api.ts';
import { fmtMonth } from '../../lib/format.ts';
import { Icon } from '../icons.tsx';
import { Amount, Button, cx, Notice, Spinner } from '../ui.tsx';
import { autoAssign } from './actions.ts';
import { outcomeOfChanges, STRATEGIES, STRATEGY_HINTS, STRATEGY_LABELS, strategyAllowed } from './logic.ts';

/** Preview of one strategy with a confirm button. Runs the dry run on mount. */
export function AutoPreview(props: {
  m: BudgetMonthResponse;
  strategy: AutoAssignStrategy;
  categoryIds?: number[];
  onApplied: () => void;
  onCancel: () => void;
}): JSX.Element {
  const [res, setRes] = useState<AutoAssignResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    setRes(null);
    setError(null);
    autoAssign(props.m.month, props.strategy, { categoryIds: props.categoryIds, dryRun: true })
      .then((r) => { if (alive) setRes(r); })
      .catch((err: unknown) => { if (alive) setError(errorMessage(err)); });
    return () => { alive = false; };
  }, [props.m.month, props.strategy, props.categoryIds?.join(',')]);

  const apply = async () => {
    setBusy(true);
    try {
      await autoAssign(props.m.month, props.strategy, { categoryIds: props.categoryIds });
      props.onApplied();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const changes = res?.changes ?? [];
  // Klaar om toe te wijzen after applying, with money assigned ahead taken into account (docs/BUDGET.md §4).
  const outcome = res ? outcomeOfChanges(props.m, changes) : null;
  const after = outcome?.readyToAssignCents ?? null;
  const later = outcome?.futureShortfall ?? null;
  return (
    <div class="auto-preview">
      <div class="auto-preview-head">
        <strong>{STRATEGY_LABELS[props.strategy]}</strong>
        <small class="hint">{STRATEGY_HINTS[props.strategy]}</small>
      </div>
      {error ? (
        <Notice tone="error">{error}</Notice>
      ) : !res ? (
        <div class="catpicker-loading"><Spinner /> Voorstel berekenen…</div>
      ) : changes.length === 0 ? (
        <p class="muted small">Hier valt niets te doen: alle bedragen kloppen al.</p>
      ) : (
        <>
          <ul class="auto-changes">
            {changes.map((c) => (
              <li key={c.categoryId}>
                <span class="auto-name truncate">{c.name}</span>
                <Amount cents={c.toCents - c.fromCents} sign class={cx('auto-delta', c.toCents < c.fromCents && 'is-muted')} />
                <span class="auto-from-to">Toegewezen <Amount cents={c.fromCents} /> <Icon name="chevronRight" size={12} /> <Amount cents={c.toCents} /></span>
              </li>
            ))}
          </ul>
          <dl class="kv kv-compact">
            <div class="kv-row"><dt>{res.totalCents >= 0 ? 'Totaal toe te wijzen' : 'Terug naar Klaar om toe te wijzen'}</dt><dd class="right"><Amount cents={Math.abs(res.totalCents)} /></dd></div>
            {after !== null && <div class="kv-row"><dt>Klaar om toe te wijzen daarna</dt><dd class={cx('right', after < 0 && 'amt-neg')}><Amount cents={after} /></dd></div>}
          </dl>
          {after !== null && after < 0 && <Notice tone="warning">Daarna is Klaar om toe te wijzen negatief: je hebt dan meer toegewezen dan je hebt.</Notice>}
          {after !== null && after >= 0 && later && (
            <Notice tone="warning" title={`Tekort in ${fmtMonth(later.month)}`}>
              Je hebt vooruit toegewezen: deze maand blijft op <Amount cents={after} />, maar Klaar om toe te wijzen in {fmtMonth(later.month)} zakt naar <Amount cents={later.readyToAssignCents} />.
            </Notice>
          )}
          {props.strategy === 'reset_assigned' && <Notice tone="warning">Alles wat deze maand is toegewezen gaat terug. Uitgaven die al gedaan zijn worden dan overbesteding.</Notice>}
        </>
      )}
      <div class="form-actions">
        <Button small onClick={props.onCancel}>Terug</Button>
        <Button small variant="primary" icon="check" busy={busy} disabled={!res || changes.length === 0} onClick={() => void apply()}>
          {res && res.totalCents < 0 ? 'Terugzetten' : 'Toewijzen'}
        </Button>
      </div>
    </div>
  );
}

/** List of strategies (optionally with amounts) that opens a preview. */
export function AutoMenu(props: {
  m: BudgetMonthResponse;
  amounts?: Partial<Record<AutoAssignStrategy, number | null>>;
  onPick: (s: AutoAssignStrategy) => void;
  strategies?: AutoAssignStrategy[];
}): JSX.Element {
  const list = props.strategies ?? STRATEGIES;
  return (
    <ul class="auto-menu">
      {list.map((s) => {
        const amt = props.amounts?.[s];
        const known = props.amounts !== undefined && s in props.amounts;
        const disabled = known && amt === 0; // null = the dry run failed: still clickable, the preview shows why
        return (
          <li key={s}>
            <button type="button" class="auto-item" onClick={() => props.onPick(s)} disabled={disabled}>
              <span class="grow">
                <span class="block auto-item-label">{STRATEGY_LABELS[s]}</span>
                <small class="hint">{STRATEGY_HINTS[s]}</small>
              </span>
              {known ? (amt == null || amt === 0 ? <span class="muted small">–</span> : <Amount cents={amt} sign={amt > 0} class="auto-item-amt" />) : props.amounts ? <Spinner size={12} /> : <Icon name="chevronRight" size={16} class="muted" />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// ---------- amounts on the buttons (desktop inspector) ----------

const amountCache = new Map<string, Partial<Record<AutoAssignStrategy, number | null>>>();

/**
 * Net change per strategy for the whole month (dry runs, fetched together after the month settles).
 * `key` must change whenever the month's numbers change.
 */
export function useAutoAmounts(m: BudgetMonthResponse | undefined, enabled: boolean): Partial<Record<AutoAssignStrategy, number | null>> | undefined {
  const key = m ? `${m.month}|${m.readyToAssignCents}|${m.totals.assignedCents}|${m.totals.activityCents}|${m.underfundedTotalCents}` : '';
  const [state, setState] = useState<{ key: string; amounts: Partial<Record<AutoAssignStrategy, number | null>> } | null>(null);
  useEffect(() => {
    if (!m || !enabled) return;
    const hit = amountCache.get(key);
    if (hit) { setState({ key, amounts: hit }); return; }
    let alive = true;
    const t = setTimeout(() => {
      const list = STRATEGIES.filter((s) => strategyAllowed(s, m));
      void Promise.allSettled(list.map((s) => autoAssign(m.month, s, { dryRun: true }))).then((results) => {
        if (!alive) return;
        const amounts: Partial<Record<AutoAssignStrategy, number | null>> = {};
        results.forEach((r, i) => {
          amounts[list[i]] = r.status === 'fulfilled' ? (r.value.changes.length > 0 ? r.value.totalCents : 0) : null;
        });
        amountCache.set(key, amounts);
        if (amountCache.size > 20) amountCache.delete(amountCache.keys().next().value as string);
        setState({ key, amounts });
      });
    }, 350);
    return () => { alive = false; clearTimeout(t); };
  }, [key, enabled]);
  if (!m || !enabled) return undefined;
  return state && state.key === key ? state.amounts : {};
}
