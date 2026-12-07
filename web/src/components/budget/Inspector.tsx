// Desktop inspector (sticky right column, paper cards with a bottom fade; desktop-budget.html). One category
// selected: the category details. Nothing selected: month summary, RTA breakdown, Doelen, Automatisch toewijzen
// with amounts, Vooruit toegewezen (brick alert for a negative future month).
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { AutoAssignStrategy, BudgetCategoryRow, BudgetMonthResponse, Transaction } from '../../../../shared/types.ts';
import { addMonths } from '../../../../shared/dates.ts';
import { formatCents } from '../../../../shared/money.ts';
import { fmtMonth, plural } from '../../lib/format.ts';
import { Icon } from '../icons.tsx';
import { cx } from '../ui.tsx';
import { AutoMenu, AutoPreview, useAutoAmounts } from './AutoAssign.tsx';
import { CategoryDetails } from './CategoryDetails.tsx';
import { budgetHash, futureShortfall, groupOf, isBeforeStart, needSplit, STRATEGIES, strategyAllowed } from './logic.ts';
import { RtaBreakdown, SummaryLine } from './parts.tsx';

export function Inspector(props: {
  m: BudgetMonthResponse;
  row: BudgetCategoryRow | null;
  editable: boolean;
  onClose: () => void;
  onMove: (row: BudgetCategoryRow, dir: 'to' | 'from') => void;
  onOpenTx: (tx: Transaction) => void;
}): JSX.Element {
  const { m, row } = props;
  const g = row ? groupOf(m, row.id) : null;
  return (
    <aside class="bud-inspector insp" aria-label={row ? `Details van ${row.name}` : 'Overzicht van de maand'}>
      <div class="insp-scroll">
        {row ? (
          <CategoryDetails key={row.id} m={m} row={row} groupName={g?.name ?? ''} editable={props.editable} onMove={(dir) => props.onMove(row, dir)} onOpenTx={props.onOpenTx} onClose={props.onClose} inspector />
        ) : (
          <MonthSummary m={m} editable={props.editable} />
        )}
      </div>
      <div class="insp-fade" aria-hidden="true" />
    </aside>
  );
}

function MonthSummary(props: { m: BudgetMonthResponse; editable: boolean }): JSX.Element {
  const { m } = props;
  const [preview, setPreview] = useState<AutoAssignStrategy | null>(null);
  const amounts = useAutoAmounts(m, props.editable && preview === null);
  const shortfall = futureShortfall(m);
  const futureTotal = m.future.reduce((s, f) => s + f.assignedCents, 0);
  const prev = addMonths(m.month, -1);
  const strategies = STRATEGIES.filter((s) => (s !== 'reduce_overfunding' || m.counts.overfunded > 0) && strategyAllowed(s, m));
  const beforeStart = isBeforeStart(m);
  const word = (mo: string) => fmtMonth(mo).split(' ')[0];
  // Same split as the segments and the slab: "Nog nodig" is what targets miss, overspending has its own line.
  const need = needSplit(m.groups);

  return (
    <>
      <section class="card ip">
        <h3 class="ip-h">Beschikbaar in {word(m.month)}</h3>
        <div class="ip-avail">
          <div><span class="ip-label">Alle categorieën samen</span><div class={cx('ip-num amt', m.totals.availableCents < 0 && 'neg')}>{formatCents(m.totals.availableCents)}</div></div>
        </div>
        <dl class="bud-lines">
          <SummaryLine label={`Over van ${word(prev)}`} cents={m.totals.carryCents} />
          <SummaryLine label="Toegewezen" cents={m.totals.assignedCents} sign />
          <SummaryLine label="Activiteit" cents={m.totals.activityCents} sign />
        </dl>
      </section>

      <section class="card ip">
        <h3 class="ip-h">Klaar om toe te wijzen</h3>
        {beforeStart ? (
          <>
            <p class="ip-empty">Telt vanaf {fmtMonth(m.startMonth)}: daar staat je startsaldo.</p>
            <a class="section-link" href={budgetHash({ month: m.startMonth })}>Naar {fmtMonth(m.startMonth)}<Icon name="chevronRight" size={16} /></a>
          </>
        ) : <RtaBreakdown m={m} flat />}
      </section>

      <section class="card ip">
        <h3 class="ip-h">Doelen</h3>
        <dl class="bud-lines">
          <SummaryLine label="Wat een maand kost" cents={m.costToBeMeCents} sub="Alle doelen van deze maand samen" />
          <SummaryLine label="Nog nodig" cents={need.shortCents} sub={need.shortRows.length > 0 ? plural(need.shortRows.length, 'categorie', 'categorieën') : undefined} />
          {need.overRows.length > 0 && <SummaryLine label="Overbesteed" cents={need.overCents} sub={plural(need.overRows.length, 'categorie', 'categorieën')} />}
          {m.ageOfMoneyDays !== null && (
            <div class="bud-line"><dt>Leeftijd van je geld</dt><dd>{plural(m.ageOfMoneyDays, 'dag', 'dagen')}</dd></div>
          )}
        </dl>
      </section>

      {props.editable && (
        <section class="card ip">
          <h3 class="ip-h">Automatisch toewijzen</h3>
          {preview ? (
            <AutoPreview m={m} strategy={preview} onApplied={() => setPreview(null)} onCancel={() => setPreview(null)} />
          ) : (
            <AutoMenu m={m} amounts={amounts} onPick={setPreview} strategies={strategies} />
          )}
        </section>
      )}

      {m.future.length > 0 && (
        <section class="card ip">
          <h3 class="ip-h">Vooruit toegewezen</h3>
          {shortfall && (
            <p class="ip-alert">
              <Icon name="minusCircle" size={16} />
              <span>Te veel toegewezen in {fmtMonth(shortfall.month)}: Klaar om toe te wijzen is daar <span class="amt">{formatCents(shortfall.readyToAssignCents)}</span>. <a class="meta-link" href={budgetHash({ month: shortfall.month })}>Bekijken</a></span>
            </p>
          )}
          <ul class="future-list">
            {m.future.map((f) => (
              <li key={f.month}>
                <a class="future-row" href={budgetHash({ month: f.month })}>
                  <span class="future-main">
                    <span>{fmtMonth(f.month)}</span>
                    <small><span class="amt">{formatCents(f.assignedCents)}</span> toegewezen</small>
                  </span>
                  <span class={cx('future-rta', f.readyToAssignCents < 0 && 'neg')}>
                    <small>Klaar om toe te wijzen</small>
                    <span>{f.readyToAssignCents < 0 && <Icon name="minusCircle" size={13} />} <span class="amt">{formatCents(f.readyToAssignCents)}</span></span>
                  </span>
                </a>
              </li>
            ))}
            <li class="future-total"><span>Totaal vooruit</span><span class="amt">{formatCents(futureTotal)}</span></li>
          </ul>
        </section>
      )}
    </>
  );
}
