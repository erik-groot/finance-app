// Category identity: a squircle with the name's leading emoji (or its initial) on a calm tint derived
// from the stored colour (DESIGN.md §2, §6). Uncategorised = dashed neutral tile with "?".
import type { JSX } from 'preact';
import { categoryVars, splitEmoji, tileInitial } from '../lib/colors.ts';
import { Icon, type IconName } from './icons.tsx';

export type TileSize = 28 | 36 | 44;

const SIZE_CLASS: Record<TileSize, string> = { 28: 'tile-sm', 36: '', 44: 'tile-lg' };

/**
 * <CategoryTile name="🛒 Boodschappen" color="#22c55e" /> → tile with 🛒 on a soft green.
 * - name: the stored category name (only its leading emoji or first letter is shown; pair the tile with
 *   splitEmoji(name).label as the visible name).
 * - color: the stored hex (may be bright); null/undefined → neutral --sunken tile.
 * - uncategorised: dashed "?" tile (ignores name/color).
 * - icon: a line glyph instead of emoji/initial (split transactions, accounts) on a neutral tile.
 * Decorative (aria-hidden): the adjacent name carries the meaning.
 */
export function CategoryTile(props: {
  name?: string | null;
  color?: string | null;
  size?: TileSize;
  uncategorised?: boolean;
  icon?: IconName;
  class?: string;
}): JSX.Element {
  const size = props.size ?? 36;
  const sizeClass = SIZE_CLASS[size];
  if (props.uncategorised) {
    return <span class={cls('tile tile-uncat', sizeClass, props.class)} aria-hidden="true">?</span>;
  }
  if (props.icon) {
    return <span class={cls('tile tile-neutral', sizeClass, props.class)} aria-hidden="true"><Icon name={props.icon} size={size === 44 ? 24 : size === 28 ? 17 : 20} /></span>;
  }
  const { emoji, label } = splitEmoji(props.name ?? '');
  const style = categoryVars(props.color);
  return (
    <span class={cls('tile', emoji ? 'tile-emoji' : 'tile-initial', sizeClass, props.class)} style={style} aria-hidden="true">
      {emoji ?? tileInitial(label)}
    </span>
  );
}

/** The visible name next to a tile: the stored name without its leading emoji (otherwise unchanged). */
export function categoryLabel(name: string | null | undefined): string {
  return splitEmoji(name ?? '').label;
}

function cls(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}
