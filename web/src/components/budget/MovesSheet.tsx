// "Recente verplaatsingen": the budget_moves log of the last 34 days, with undo/redo.
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { BudgetMove } from '../../../../shared/types.ts';
import { useQuery } from '../../api.ts';
import { fmtMonth, fmtRelativeTime } from '../../lib/format.ts';
import { Icon } from '../icons.tsx';
import { Amount, Badge, Button, cx, EmptyState, ErrorState, Segmented, Sheet, SkeletonRows } from '../ui.tsx';
import { redo, undo, undoState } from './actions.ts';
import { moveIsAssign, moveKindLabel } from './logic.ts';
import { useExternalRefresh } from './useBudget.ts';

type Filter = 'all' | 'move' | 'assign';

export function MovesSheet(props: { open: boolean; onClose: () => void }): JSX.Element {
  return (
    <Sheet open={props.open} onClose={props.onClose} title="Recente verplaatsingen" subtitle="Laatste 34 dagen" wide>
      {props.open && <MovesBody />}
    </Sheet>
  );
}

function MovesBody(): JSX.Element {
  const q = useQuery<BudgetMove[]>('/api/budget/moves?days=34', { live: false, keepPrevious: false });
  useExternalRefresh(q.reload);
  const [filter, setFilter] = useState<Filter>('all');
  // Undo/redo bump dataVersion, which reloads the log (useExternalRefresh).
  const run = (fn: () => Promise<void>) => fn();
  const items = (q.data ?? []).filter((mv) => filter === 'all' || (filter === 'move' ? !moveIsAssign(mv.kind) : moveIsAssign(mv.kind)));
  return (
    <div class="stack-sm">
      <div class="toolbar">
        <Segmented<Filter> small label="Filter" value={filter} onChange={setFilter} options={[{ value: 'all', label: 'Alles' }, { value: 'move', label: 'Verplaatst' }, { value: 'assign', label: 'Toegewezen' }]} />
        <span class="grow" />
        <Button small icon="undo" onClick={() => void run(undo)}>Ongedaan maken</Button>
        <Button small icon="redo" onClick={() => void run(redo)} disabled={!undoState.value.canRedo}>Opnieuw</Button>
      </div>
      {!q.data ? (
        q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <SkeletonRows rows={4} />
      ) : items.length === 0 ? (
        <EmptyState compact icon="swap" title="Nog niets verplaatst">Toewijzingen en verplaatsingen verschijnen hier, zodat je ze kunt terugdraaien.</EmptyState>
      ) : (
        <ul class="moves-list">
          {items.map((mv) => (
            <li key={mv.groupId} class={cx('move-item', mv.undone && 'is-undone')}>
              <div class="move-head">
                <strong>{moveKindLabel(mv.kind)}</strong>
                <span class="muted small">{fmtMonth(mv.month)} · {fmtRelativeTime(mv.createdAt)}</span>
                {mv.undone && <Badge>ongedaan</Badge>}
                <span class="grow" />
                <Amount cents={mv.totalCents} />
              </div>
              <ul class="move-lines">
                {mv.lines.slice(0, 6).map((l, i) => (
                  <li key={i}>
                    <span class="truncate">{l.fromName}</span> <Icon name="chevronRight" size={12} /> <span class="truncate">{l.toName}</span>
                    <span class="grow" />
                    <Amount cents={l.amountCents} class="muted" />
                  </li>
                ))}
                {mv.lines.length > 6 && <li class="muted small">En nog {mv.lines.length - 6}…</li>}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
