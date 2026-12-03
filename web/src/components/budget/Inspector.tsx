// Desktop inspector (sticky right column). Nothing selected: month summary, RTA breakdown, Wat een maand kost,
// Automatisch toewijzen with amounts, Vooruit toegewezen (red alert for a negative future month), age of money.
// One category selected: the category details.
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { AutoAssignStrategy, BudgetCategoryRow, BudgetMonthResponse, Transaction } from '../../../../shared/types.ts';
import { addMonths } from '../../../../shared/dates.ts';
import { fmtMonth, plural } from '../../lib/format.ts';
import { Icon } from '../icons.tsx';
import { Amount, cx, Dot, IconButton, Notice } from '../ui.tsx';
import { AutoMenu, AutoPreview, useAutoAmounts } from './AutoAssign.tsx';
import { CategoryDetails } from './CategoryDetails.tsx';
import { budgetHash, futureShortfall, groupOf, isBeforeStart, STRATEGIES, strategyAllowed } from './logic.ts';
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
  if (row) {
    const g = groupOf(m, row.id);
    return (
      <aside class="bud-inspector" aria-label={`Details van ${row.name}`}>
        <div class="card insp-card">
          <header class="insp-head">
            <Dot color={row.color} size={12} />
            <div class="grow">
              <h2 class="insp-title truncate">{row.name}</h2>
              <small class="muted">{g?.name ?? ''} · {fmtMonth(m.month)}</small>
            </div>
            <IconButton icon="x" label="Sluiten (Esc)" onClick={props.onClose} />
          </header>
          <CategoryDetails key={row.id} m={m} row={row} groupName={g?.name ?? ''} editable={props.editable} onMove={(dir) => props.onMove(row, dir)} onOpenTx={props.onOpenTx} inspector />
        </div>
      </aside>
    );
  }
  return (
    <aside class="bud-inspector" aria-label="Overzicht van de maand">
      <MonthSummary m={m} editable={props.editable} />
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

  return (
    <div class="stack-sm">
      <section class="card insp-card">
        <h2 class="insp-section-title">Beschikbaar in {fmtMonth(m.month).split(' ')[0]}</h2>
        <dl class="kv kv-compact">
          <SummaryLine label={`Over van ${fmtMonth(prev).split(' ')[0]}`} cents={m.totals.carryCents} />
          <SummaryLine label="Toegewezen" cents={m.totals.assignedCents} sign />
          <SummaryLine label="Activiteit" cents={m.totals.activityCents} sign />
          <SummaryLine label="Beschikbaar" cents={m.totals.availableCents} strong />
        </dl>
      </section>

      {beforeStart ? (
        <section class="card insp-card">
          <h2 class="insp-section-title">Klaar om toe te wijzen</h2>
          <p class="muted small">Telt vanaf {fmtMonth(m.startMonth)}: daar staat je startsaldo.</p>
          <a class="link small" href={budgetHash({ month: m.startMonth })}>Naar {fmtMonth(m.startMonth)} <Icon name="chevronRight" size={14} /></a>
        </section>
      ) : (
        <section class="card insp-card">
          <h2 class="insp-section-title">Klaar om toe te wijzen</h2>
          <RtaBreakdown m={m} />
        </section>
      )}

      <section class="card insp-card">
        <h2 class="insp-section-title">Doelen</h2>
        <dl class="kv kv-compact">
          <SummaryLine label="Wat een maand kost" cents={m.costToBeMeCents} sub="Alle doelen van deze maand samen" />
          <SummaryLine label="Nog nodig" cents={m.underfundedTotalCents} sub={m.counts.underfunded > 0 ? plural(m.counts.underfunded, 'categorie', 'categorieën') : undefined} />
          {m.ageOfMoneyDays !== null && (
            <div class="kv-row"><dt>Leeftijd van je geld</dt><dd class="right">{plural(m.ageOfMoneyDays, 'dag', 'dagen')}</dd></div>
          )}
        </dl>
      </section>

      {props.editable && (
        <section class="card insp-card">
          <h2 class="insp-section-title"><Icon name="wand" size={16} /> Automatisch toewijzen</h2>
          {preview ? (
            <AutoPreview m={m} strategy={preview} onApplied={() => setPreview(null)} onCancel={() => setPreview(null)} />
          ) : (
            <AutoMenu m={m} amounts={amounts} onPick={setPreview} strategies={strategies} />
          )}
        </section>
      )}

      {m.future.length > 0 && (
        <section class="card insp-card">
          <h2 class="insp-section-title">Vooruit toegewezen</h2>
          {shortfall && (
            <Notice tone="error" title={`Te veel toegewezen in ${fmtMonth(shortfall.month)}`} action={<a class="link" href={budgetHash({ month: shortfall.month })}>Naar {fmtMonth(shortfall.month).split(' ')[0]} <Icon name="chevronRight" size={14} /></a>}>
              Klaar om toe te wijzen is daar <Amount cents={shortfall.readyToAssignCents} />.
            </Notice>
          )}
          <ul class="future-list">
            {m.future.map((f) => (
              <li key={f.month}>
                <a class="future-row" href={budgetHash({ month: f.month })}>
                  <span class="future-main">
                    <span class="block">{fmtMonth(f.month)}</span>
                    <small class="muted"><Amount cents={f.assignedCents} /> toegewezen</small>
                  </span>
                  <span class={cx('future-rta', f.readyToAssignCents < 0 && 'amt-neg')}>
                    <small class="muted">Klaar om toe te wijzen</small>
                    <span>{f.readyToAssignCents < 0 && <Icon name="alert" size={13} />} <Amount cents={f.readyToAssignCents} /></span>
                  </span>
                </a>
              </li>
            ))}
            <li class="future-total"><span class="grow">Totaal vooruit</span><Amount cents={futureTotal} /></li>
          </ul>
        </section>
      )}
    </div>
  );
}
