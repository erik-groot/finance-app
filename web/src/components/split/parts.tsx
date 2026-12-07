// Small split building blocks for the transaction sheet (docs/SPLITS.md, DESIGN §6: no coloured dots; parts show
// their category tile, the editor has one muted allocation bar).
import type { JSX } from 'preact';
import type { Transaction } from '../../../../shared/types.ts';
import { categoryVars } from '../../lib/colors.ts';
import { sharePct } from '../../lib/tx.ts';
import { CategoryTile, categoryLabel } from '../CategoryTile.tsx';
import { Amount } from '../ui.tsx';

/** The parts of a split transaction (tile, category, memo, amount) as one grouped card; tapping opens the editor. */
export function SplitPartsCard(props: { tx: Transaction; onOpen?: () => void }): JSX.Element {
  const { tx } = props;
  return (
    <div class="card split-parts">
      {tx.splits.map((l) => {
        const inner = (
          <>
            {l.categoryId === null ? <CategoryTile uncategorised /> : <CategoryTile name={l.categoryName} color={l.categoryColor} />}
            <span class="row-main">
              <span class="row-title">{l.categoryId === null ? 'Zonder categorie' : categoryLabel(l.categoryName)}</span>
              <span class="row-meta one-line"><span class="amt">{sharePct(l.amountCents, tx.amountCents)}%</span>{l.memo && <> · {l.memo}</>}</span>
            </span>
            <Amount cents={l.amountCents} variant="flow" class="row-amt" />
          </>
        );
        return props.onOpen
          ? <button type="button" class="row" key={l.id} onClick={props.onOpen}>{inner}</button>
          : <div class="row" key={l.id}>{inner}</div>;
      })}
    </div>
  );
}

/**
 * One muted allocation bar for a split (kit `.alloc`): a segment per part in row order, its width the part's
 * share, its colour the category's calm fill; `restCents` > 0 adds a hatched amber "still to divide" segment.
 */
export function AllocBar(props: { parts: Array<{ key: number | string; cents: number; color: string | null; label: string }>; restCents?: number; label: string }): JSX.Element {
  const rest = Math.max(0, props.restCents ?? 0);
  return (
    <div class="alloc" role="img" aria-label={props.label}>
      {props.parts.filter((p) => p.cents !== 0).map((p) => (
        <i key={p.key} style={{ flex: `${Math.abs(p.cents)} 1 0`, ...categoryVars(p.color) }} />
      ))}
      {rest > 0 && <i class="alloc-rest" style={{ flex: `${rest} 1 0` }} />}
    </div>
  );
}
