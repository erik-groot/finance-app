// "Eerder budget importeren": upload a CSV (Year,Month,Category Group,Category,Assigned or a YNAB plan export)
// to POST /api/budget/import. Used on the Import page and in the budget start card.
import type { JSX } from 'preact';
import { useId, useRef, useState } from 'preact/hooks';
import type { BudgetImportResponse } from '../../../../shared/types.ts';
import { monthOf } from '../../../../shared/dates.ts';
import { errorMessage, request } from '../../api.ts';
import { fmtMonth, plural } from '../../lib/format.ts';
import { today } from '../../state.ts';
import { Icon } from '../icons.tsx';
import { Notice, Spinner } from '../ui.tsx';
import { budgetChanged } from './actions.ts';
import { budgetHash } from './logic.ts';

const MAX_BYTES = 10 * 1024 * 1024;

export function BudgetImport(props: { onImported?: (r: BudgetImportResponse) => void; showFormat?: boolean }): JSX.Element {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BudgetImportResponse | null>(null);

  const upload = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    setResult(null);
    if (f.size > MAX_BYTES) { setError('Bestand is groter dan 10 MB'); return; }
    if (!/\.(csv|txt|tsv)$/i.test(f.name)) { setError('Kies een .csv-bestand'); return; }
    setBusy(true);
    try {
      const res = await request<BudgetImportResponse>('/api/budget/import', {
        method: 'POST',
        raw: await f.arrayBuffer(),
        headers: { 'Content-Type': 'text/csv', 'X-Filename': encodeURIComponent(f.name) },
      });
      setResult(res);
      budgetChanged();
      props.onImported?.(res);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <div class="bud-import">
      {props.showFormat !== false && (
        <p class="muted small">
          Een CSV met de kolommen <code>Year</code>, <code>Month</code>, <code>Category Group</code>, <code>Category</code> en <code>Assigned</code>,
          of de plan-export van YNAB. Toegewezen bedragen vervangen wat er voor die maanden al stond; ontbrekende categorieën worden aangemaakt.
        </p>
      )}
      <input ref={inputRef} id={id} type="file" accept=".csv,.txt,.tsv,text/csv" class="sr-only" onChange={(e) => void upload((e.currentTarget as HTMLInputElement).files?.[0])} disabled={busy} />
      <label for={id} class="btn btn-secondary btn-sm" aria-disabled={busy ? 'true' : undefined}>
        {busy ? <Spinner /> : <Icon name="upload" size={16} />}<span>{busy ? 'Bezig met importeren…' : 'Budget-CSV kiezen'}</span>
      </label>
      {error && <Notice tone="error" title="Importeren lukte niet">{error}</Notice>}
      {result && (
        <Notice tone="success" title="Budget geïmporteerd" action={<a class="link" href={budgetHash({ month: result.startMonth > monthOf(today.value) ? result.startMonth : null })}>Naar je budget <Icon name="chevronRight" size={14} /></a>}>
          {plural(result.months, 'maand', 'maanden')}, {plural(result.allocations, 'bedrag', 'bedragen')} · {plural(result.categoriesMatched, 'categorie herkend', 'categorieën herkend')}
          {result.categoriesCreated > 0 && <>, {plural(result.categoriesCreated, 'nieuwe categorie', 'nieuwe categorieën')}</>}. Je budget begint in {fmtMonth(result.startMonth)}.
          {result.warnings.length > 0 && (
            <ul class="warn-list">{result.warnings.slice(0, 6).map((w, i) => <li key={i}>{w}</li>)}{result.warnings.length > 6 && <li>En nog {result.warnings.length - 6}…</li>}</ul>
          )}
        </Notice>
      )}
    </div>
  );
}
