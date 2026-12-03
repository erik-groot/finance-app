// Small split building blocks for lists and the transaction sheet (docs/SPLITS.md).
import type { JSX } from 'preact';
import type { Transaction } from '../../../../shared/types.ts';
import { splitDots } from '../../lib/tx.ts';
import { Amount, Dot } from '../ui.tsx';

/** Up to 4 overlapping category dots for a split row. */
export function SplitDots(props: { tx: Pick<Transaction, 'isSplit' | 'splits'>; max?: number }): JSX.Element {
  const dots = splitDots(props.tx, props.max ?? 4);
  return (
    <span class="split-dots" aria-hidden="true">
      {dots.map((c, i) => <span class="split-dot" key={i} style={{ background: c ?? 'var(--track-strong)' }} />)}
    </span>
  );
}

/** The lines of a split transaction (category, memo, amount) for the detail sheet. */
export function SplitLinesView(props: { tx: Transaction }): JSX.Element {
  const { tx } = props;
  const fromRule = tx.splits.some((l) => l.source === 'rule');
  return (
    <div class="split-view">
      <ul class="split-view-list">
        {tx.splits.map((l) => (
          <li class="split-view-line" key={l.id}>
            <Dot color={l.categoryColor ?? 'var(--track-strong)'} />
            <span class="split-view-text">
              <span class={l.categoryId === null ? 'tx-uncat' : undefined}>{l.categoryName ?? 'Niet gecategoriseerd'}</span>
              {l.memo && <small class="muted block truncate">{l.memo}</small>}
            </span>
            <Amount cents={l.amountCents} variant="flow" class="split-view-amt" />
          </li>
        ))}
      </ul>
      {fromRule && <p class="muted small split-view-note">Verdeeld door een regel. Pas je de verdeling aan, dan blijft jouw keuze staan.</p>}
    </div>
  );
}
