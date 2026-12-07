// "Doelen voorstellen": accept several target suggestions at once.
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { TargetSuggestion } from '../../../../shared/types.ts';
import { errorMessage, request } from '../../api.ts';
import { plural } from '../../lib/format.ts';
import { toast } from '../../state.ts';
import { Button, EmptyState, ErrorState, Sheet, SkeletonRows } from '../ui.tsx';
import { budgetChanged } from './actions.ts';
import { describeTarget } from './logic.ts';
import { useSuggestions } from './useBudget.ts';
import { AmtText } from './parts.tsx';

export function SuggestionsSheet(props: { open: boolean; onClose: () => void }): JSX.Element {
  return (
    <Sheet open={props.open} onClose={props.onClose} title="Doelen voorstellen" subtitle="Op basis van je uitgaven en toewijzingen" wide>
      {props.open && <SuggestionsBody onClose={props.onClose} />}
    </Sheet>
  );
}

function SuggestionsBody(props: { onClose: () => void }): JSX.Element {
  const q = useSuggestions(true);
  const [off, setOff] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const list: TargetSuggestion[] = q.data ?? [];
  const chosen = list.filter((s) => !off.has(s.categoryId));

  const toggle = (id: number) => setOff((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  const apply = async () => {
    setBusy(true);
    setProgress(0);
    let ok = 0;
    let firstError: string | null = null;
    for (const s of chosen) {
      try {
        await request(`/api/categories/${s.categoryId}/target`, { method: 'PUT', body: s.suggested });
        ok++;
      } catch (err) {
        firstError ??= `${s.categoryName}: ${errorMessage(err)}`;
      }
      setProgress((p) => p + 1);
    }
    setBusy(false);
    budgetChanged();
    if (ok > 0) toast(`${plural(ok, 'doel', 'doelen')} ingesteld`, 'success');
    if (firstError) toast(firstError, 'error');
    else props.onClose();
  };

  if (!q.data) return q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <SkeletonRows rows={5} />;
  if (list.length === 0) {
    return <EmptyState compact icon="target" title="Geen voorstellen">Alle categorieën hebben al een doel, of er is nog te weinig geschiedenis om iets voor te stellen.</EmptyState>;
  }
  return (
    <div class="stack-sm">
      <p class="muted small">Vink uit wat je niet wilt. Je kunt elk doel later nog aanpassen.</p>
      <ul class="sugg-list">
        {list.map((s) => (
          <li key={s.categoryId}>
            <label class="sugg-row">
              <input type="checkbox" class="sugg-check" checked={!off.has(s.categoryId)} onChange={() => toggle(s.categoryId)} />
              <span class="grow">
                <span class="block sugg-name">{s.categoryName}</span>
                <span class="block small"><AmtText text={describeTarget(s.suggested)} /></span>
                <small class="hint"><AmtText text={s.reason} /></small>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div class="form-actions">
        <Button onClick={props.onClose}>Annuleren</Button>
        <Button variant="primary" icon="check" busy={busy} disabled={chosen.length === 0} onClick={() => void apply()}>
          {busy ? `${progress} van ${chosen.length}…` : `${plural(chosen.length, 'doel', 'doelen')} instellen`}
        </Button>
      </div>
    </div>
  );
}
