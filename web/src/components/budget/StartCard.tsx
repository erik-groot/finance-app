// Onboarding: shown when the budget has not been started. Pick a start month (the opening balance of the
// budget accounts becomes Klaar om toe te wijzen) or import an earlier budget.
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { AccountSummary } from '../../../../shared/types.ts';
import { addDays, firstDayOfMonth, monthOf } from '../../../../shared/dates.ts';
import { errorMessage, useQuery } from '../../api.ts';
import { accountMeta, splitAccountName } from '../../lib/accounts.ts';
import { fmtDateMedium, fmtMonth } from '../../lib/format.ts';
import { navigate, today, toast } from '../../state.ts';
import { Icon } from '../icons.tsx';
import { Amount, Button, Card, Disclosure, Field, Notice, Skeleton } from '../ui.tsx';
import { startBudget } from './actions.ts';
import { BudgetImport } from './BudgetImport.tsx';
import { budgetHash, startMonthOptions } from './logic.ts';

export function StartCard(): JSX.Element {
  const t = today.value;
  const [month, setMonth] = useState(monthOf(t));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const accounts = useQuery<AccountSummary[]>('/api/accounts');
  const active = (accounts.data ?? []).filter((a) => !a.isArchived);
  const onBudget = active.filter((a) => a.onBudget);
  const tracking = active.filter((a) => !a.onBudget);
  const total = onBudget.reduce((s, a) => s + a.balanceCents, 0);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await startBudget(month);
      toast(`Budget gestart in ${fmtMonth(month)}`, 'success');
      // A start next month: open that month (the current one has nothing to show yet).
      if (month > monthOf(today.value)) navigate(budgetHash({ month }), { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="stack bud-start">
      <Card>
        <div class="bud-start-hero">
          <span class="empty-icon"><Icon name="envelope" size={28} /></span>
          <h2 class="bud-start-title">Geef elke euro een taak</h2>
          <p class="muted">
            Met een budget verdeel je het geld dat je nu hebt over potjes: boodschappen, vaste lasten, vakantie.
            Uitgaven gaan van het juiste potje af, en wat over is schuift door naar volgende maand.
          </p>
        </div>
        <div class="form">
          <Field label="Startmaand" hint={`Het saldo van je budgetrekeningen op ${fmtDateMedium(addDays(firstDayOfMonth(month), -1))} wordt je eerste “Klaar om toe te wijzen”. Transacties vanaf ${fmtDateMedium(firstDayOfMonth(month))} tellen mee.`}>
            <select class="select" value={month} onChange={(e) => setMonth((e.currentTarget as HTMLSelectElement).value)}>
              {startMonthOptions(t, 24).map((mo) => <option key={mo} value={mo}>{fmtMonth(mo)}{mo === monthOf(t) ? ' (deze maand)' : ''}</option>)}
            </select>
          </Field>
          {error && <Notice tone="error">{error}</Notice>}
          <div class="form-actions">
            <Button variant="primary" icon="check" busy={busy} onClick={() => void start()}>Budget starten</Button>
          </div>
        </div>
      </Card>

      <Card title="Rekeningen in je budget" action={<a class="link" href="#/accounts">Rekeningen <Icon name="chevronRight" size={14} /></a>}>
        {!accounts.data ? (
          accounts.error ? <Notice tone="error">{accounts.error}</Notice> : <Skeleton h="60px" radius="12px" />
        ) : onBudget.length === 0 ? (
          <Notice tone="warning" title="Nog geen budgetrekeningen">Importeer eerst een CSV van je betaalrekening, of zet bij een rekening “In budget” aan.</Notice>
        ) : (
          <>
            <ul class="type-list">
              {onBudget.map((a) => {
                // Like every account row: the stored name without its trailing masked number, then bank or type and "··1864".
                const meta = accountMeta(a);
                return (
                  <li key={a.id}>
                    <span class="grow type-name">
                      <a class="link" href={`#/accounts/${a.id}`}>{meta.title}</a>
                      <small>{meta.lead}{meta.mask && <> <span class="mask amt">{meta.mask}</span></>}</small>
                    </span>
                    <Amount cents={a.balanceCents} variant="balance" />
                  </li>
                );
              })}
              <li class="bud-start-total"><span class="grow">Nu samen</span><Amount cents={total} variant="balance" /></li>
            </ul>
            {tracking.length > 0 && (
              <p class="muted small mt-1">Buiten het budget (alleen bijhouden): {tracking.map((a) => splitAccountName(a.name).label).join(', ')}. Geld dat daarheen gaat telt als uitgave in een categorie.</p>
            )}
          </>
        )}
      </Card>

      <Disclosure summary="Eerder budget importeren (CSV)" icon="upload">
        <BudgetImport />
      </Disclosure>
    </div>
  );
}
