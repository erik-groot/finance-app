// Budget card on Overzicht: RTA (three states), overspent pill, top 3 "Nog nodig", next month funded, age of money.
import type { JSX } from 'preact';
import type { BudgetSummary } from '../../../../shared/types.ts';
import { useQuery } from '../../api.ts';
import { fmtMonth, fmtPct, plural } from '../../lib/format.ts';
import { Icon } from '../icons.tsx';
import { Amount, Card, cx, Dot, Skeleton } from '../ui.tsx';
import { SUMMARY_PATH } from './actions.ts';
import { budgetHash, rtaState } from './logic.ts';

export function BudgetCard(props: { class?: string }): JSX.Element | null {
  const q = useQuery<BudgetSummary>(SUMMARY_PATH);
  const s = q.data;
  const link = <a class="link" href="#/budget">Budget <Icon name="chevronRight" size={14} /></a>;
  if (!s) {
    if (q.error) return null; // the budget API is optional for the dashboard
    return <Card title="Budget" class={props.class}><Skeleton h="56px" radius="12px" /><Skeleton w="70%" class="mt-1" /></Card>;
  }
  if (!s.started) {
    return (
      <Card title="Budget" action={link} class={props.class}>
        <p class="muted small">Geef elke euro een taak: verdeel je geld over potjes en zie per categorie wat er nog beschikbaar is.</p>
        <div class="btn-row"><a class="btn btn-primary btn-sm" href="#/budget"><Icon name="envelope" size={16} /><span>Budget starten</span></a></div>
      </Card>
    );
  }
  const st = rtaState(s.readyToAssignCents);
  return (
    <Card title={`Budget ${fmtMonth(s.month).split(' ')[0]}`} action={link} class={cx('dash-budget', props.class)}>
      <a class={cx('rta', `rta-${st}`, 'rta-compact', 'rta-link')} href={budgetHash({ month: s.month })}>
        <span class="rta-icon" aria-hidden="true"><Icon name={st === 'negative' ? 'alert' : st === 'zero' ? 'checkCircle' : 'coinStack'} size={18} /></span>
        <span class="rta-text">
          <span class="rta-label">{st === 'negative' ? 'Te veel toegewezen' : st === 'zero' ? 'Alles toegewezen' : 'Klaar om toe te wijzen'}</span>
          <span class="rta-amount"><Amount cents={Math.abs(s.readyToAssignCents)} proportional /></span>
        </span>
        {st !== 'zero' && <span class="rta-cta" aria-label={st === 'negative' ? 'Oplossen' : 'Toewijzen'}><Icon name="chevronRight" size={18} /></span>}
      </a>
      {s.overspentCount > 0 && (
        <a class="pill-link pill-danger dash-budget-pill" href={budgetHash({ month: s.month, view: 'overspent' })}>
          <span class="pill-count">{s.overspentCount}</span>
          {s.overspentCount === 1 ? 'categorie' : 'categorieën'} overbesteed · <Amount cents={s.overspentCents} />
          <Icon name="chevronRight" size={16} />
        </a>
      )}
      {s.topUnderfunded.length > 0 && (
        <div class="dash-budget-need">
          <div class="dash-budget-sub">
            <span>Nog nodig</span>
            <Amount cents={s.underfundedTotalCents} />
          </div>
          <ul class="type-list">
            {s.topUnderfunded.slice(0, 3).map((c) => (
              <li key={c.categoryId}>
                <Dot color={c.color} size={8} />
                <a class="grow truncate dash-budget-cat" href={budgetHash({ month: s.month, cat: c.categoryId })}>{c.name}</a>
                <span class="env-pill env-underfunded"><Icon name="pie" size={13} strokeWidth={2.2} /><Amount cents={c.underfundedCents} /></span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div class="dash-budget-foot">
        {s.nextMonthFundedPct !== null && (
          <div class="dash-budget-next">
            <span class="small">Volgende maand {fmtPct(Math.max(0, Math.min(1, s.nextMonthFundedPct)))} gevuld</span>
            <span class="env-bar tone-pos" aria-hidden="true"><span class="env-bar-left" style={{ width: `${Math.round(Math.max(0, Math.min(1, s.nextMonthFundedPct)) * 100)}%` }} /></span>
          </div>
        )}
        {s.ageOfMoneyDays !== null && <span class="muted small">Leeftijd van je geld: {plural(s.ageOfMoneyDays, 'dag', 'dagen')}</span>}
      </div>
    </Card>
  );
}
