// Budget row on Overzicht (DESIGN.md §8): one single-row card, "Klaar om toe te wijzen € 312,40" with the state
// of the month underneath ("⊖ 1 overbesteed · ◔ 2 nog nodig", or the age of money when nothing needs attention).
// Before the budget is started it invites to start it.
import type { JSX } from 'preact';
import { formatCents } from '../../../../shared/money.ts';
import { plural } from '../../lib/format.ts';
import { Icon } from '../icons.tsx';
import { cx, Skeleton } from '../ui.tsx';
import { budgetHash, rtaState } from './logic.ts';
import { useBudgetMonth, useBudgetSummary } from './useBudget.ts';

export function BudgetRow(): JSX.Element | null {
  const sq = useBudgetSummary();
  const s = sq.data;
  // The month gives the "nog nodig" count (categories short of their target; overspent ones are counted apart).
  const mq = useBudgetMonth(s?.started ? s.month : null);
  if (!s) {
    if (sq.error) return null; // the budget is optional for Overzicht
    return (
      <div class="card card-1 dash-row-skel" aria-busy="true" aria-label="Budget laden…">
        <Skeleton w="36px" h="36px" radius="10px" />
        <span class="grow"><Skeleton w="70%" h="1em" /><Skeleton w="45%" h="0.8em" class="mt-1" /></span>
      </div>
    );
  }
  if (!s.started) {
    return (
      <div class="card card-1">
        <a class="row" href="#/budget">
          <span class="tile tile-neutral" aria-hidden="true"><Icon name="wallet" /></span>
          <span class="row-main">
            <span class="row-title">Budget starten</span>
            <span class="row-meta">Geef elke euro een taak en zie per categorie wat er nog beschikbaar is.</span>
          </span>
          <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" /></span>
        </a>
      </div>
    );
  }
  const st = rtaState(s.readyToAssignCents);
  const overspent = s.overspentCount;
  const underfunded = mq.data?.counts.underfunded ?? 0;
  const title = st === 'negative' ? 'Te veel toegewezen' : st === 'zero' ? 'Alles toegewezen' : 'Klaar om toe te wijzen';
  return (
    <div class="card card-1">
      <a class="row dash-budget" href={budgetHash({ month: s.month })}>
        <span class="tile tile-neutral" aria-hidden="true"><Icon name="wallet" /></span>
        <span class="row-main">
          <span class="row-line">
            <span class="row-title">{title}</span>
            <span class={cx('row-amt amt', st === 'zero' && 'amt-zero', st === 'negative' && 'neg')}>{formatCents(Math.abs(s.readyToAssignCents))}</span>
          </span>
          <span class="row-meta status-line">
            {overspent > 0 && <span class="neg"><Icon name="minusCircle" />{overspent} overbesteed</span>}
            {overspent > 0 && underfunded > 0 && <span class="sep" aria-hidden="true">·</span>}
            {underfunded > 0 && <span class="warn"><Icon name="ring" />{underfunded} nog nodig</span>}
            {overspent === 0 && underfunded === 0 && (
              s.ageOfMoneyDays !== null
                ? <span class="quiet">Leeftijd van je geld {plural(s.ageOfMoneyDays, 'dag', 'dagen')}</span>
                : <span class="quiet">Alles op schema</span>
            )}
          </span>
        </span>
        <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" /></span>
      </a>
    </div>
  );
}
