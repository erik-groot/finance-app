// Shared chart pieces: scrubbing (pointer + keyboard), tooltip, legend, axis label helpers.
// Look: design/mockups/final/kit.css "Chart" (quiet paper charts: ≤ 3 dashed gridlines, 12px --ink-3 labels on the
// trailing edge with class "amt y-tick", no axis lines, accent for the highlighted series).
import type { ComponentChildren, JSX } from 'preact';
import { useState } from 'preact/hooks';
import { clamp, nearestIndex } from '../../lib/scale.ts';
import { textWidth } from './logic.ts';

export interface ScrubHandlers {
  onPointerDown: (e: PointerEvent) => void;
  onPointerMove: (e: PointerEvent) => void;
  onPointerLeave: (e: PointerEvent) => void;
  onPointerUp: (e: PointerEvent) => void;
  onPointerCancel: () => void;
  onKeyDown: (e: KeyboardEvent) => void;
  onBlur: () => void;
}

/**
 * Crosshair scrubbing over x positions `xs` (in SVG pixels, ascending).
 * Mouse: follows hover. Touch/pen: follows the finger while pressed (vertical page scroll still
 * works thanks to `touch-action: pan-y` on the chart). Keyboard: arrows, Home/End, Escape.
 */
export function useScrub(xs: number[], onChange?: (i: number | null) => void): [number | null, ScrubHandlers] {
  const [idx, setIdxState] = useState<number | null>(null);
  const setIdx = (i: number | null) => {
    setIdxState(i);
    onChange?.(i);
  };
  const pick = (e: PointerEvent) => {
    const el = e.currentTarget as Element;
    const rect = el.getBoundingClientRect();
    const i = nearestIndex(xs, e.clientX - rect.left);
    if (i >= 0 && i !== idx) setIdx(i);
  };
  return [idx, {
    onPointerDown: (e) => {
      if (e.pointerType !== 'mouse') {
        try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* ignore */ }
      }
      pick(e);
    },
    onPointerMove: (e) => {
      if (e.pointerType === 'mouse' || e.buttons > 0 || e.pressure > 0) pick(e);
    },
    onPointerLeave: (e) => { if (e.pointerType === 'mouse') setIdx(null); },
    onPointerUp: (e) => { if (e.pointerType !== 'mouse') setIdx(null); },
    onPointerCancel: () => setIdx(null),
    onKeyDown: (e) => {
      const n = xs.length;
      if (n === 0) return;
      let next: number | null = idx;
      if (e.key === 'ArrowRight') next = idx === null ? n - 1 : Math.min(n - 1, idx + 1);
      else if (e.key === 'ArrowLeft') next = idx === null ? n - 1 : Math.max(0, idx - 1);
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = n - 1;
      else if (e.key === 'Escape') next = null;
      else return;
      e.preventDefault();
      setIdx(next);
    },
    onBlur: () => setIdx(null),
  }];
}

/** Tooltip anchored at x (container pixels), clamped to stay inside the chart. Paper popover, never glass. */
export function Tooltip(props: { x: number; width: number; children: ComponentChildren; top?: number; estWidth?: number }): JSX.Element {
  const est = props.estWidth ?? 176;
  const left = clamp(props.x, est / 2 + 2, Math.max(est / 2 + 2, props.width - est / 2 - 2));
  return (
    <div class="chart-tip" style={{ left: `${left}px`, top: `${props.top ?? 0}px` }} role="status" aria-live="polite">
      {props.children}
    </div>
  );
}

/**
 * One tooltip line: swatch, value (money: class "amt"), label. `kind` picks a kit swatch (in/uit bars, the net
 * line); otherwise `color` fills a small square (or a short line with `line`).
 */
export function TipRow(props: {
  color?: string;
  kind?: SwatchKind;
  label: ComponentChildren;
  value: ComponentChildren;
  strong?: boolean;
  line?: boolean;
}): JSX.Element {
  return (
    <div class={`tip-row${props.strong ? ' tip-strong' : ''}`}>
      <Swatch kind={props.kind} color={props.color} line={props.line} />
      <span class="tip-value amt">{props.value}</span>
      <span class="tip-label">{props.label}</span>
    </div>
  );
}

/** Kit legend swatches: bar blocks (in, uit, open month, cut = a bar that runs off the axis) and lines (net = accent, cmp = dotted comparison). */
export type SwatchKind = 'in' | 'out' | 'part' | 'cut' | 'net' | 'cmp' | 'line' | 'none';

function Swatch(props: { kind?: SwatchKind; color?: string; line?: boolean }): JSX.Element {
  const kind: SwatchKind | 'blk' = props.kind ?? (props.color ? (props.line ? 'line' : 'blk') : 'none');
  if (kind === 'none') return <i class="sw-none" aria-hidden="true" />;
  if (kind === 'net' || kind === 'cmp' || kind === 'line') {
    return <i class={kind === 'cmp' ? 'sw sw-cmp' : kind === 'net' ? 'sw sw-net' : 'sw'} style={kind === 'line' && props.color ? { borderTopColor: props.color } : undefined} aria-hidden="true" />;
  }
  if (kind === 'in' || kind === 'out' || kind === 'part' || kind === 'cut') return <i class={`blk blk-${kind}`} aria-hidden="true" />;
  return <i class="blk" style={props.color ? { background: props.color } : undefined} aria-hidden="true" />;
}

export interface LegendItem { key: string; label: ComponentChildren; color?: string; line?: boolean; kind?: SwatchKind }

/** Chart legend (13px --ink-2, small swatches). */
export function Legend(props: { items: LegendItem[]; class?: string }): JSX.Element {
  return (
    <ul class={`chart-legend legend${props.class ? ` ${props.class}` : ''}`} aria-label="Legenda">
      {props.items.map((i) => (
        <li key={i.key}>
          <Swatch kind={i.kind} color={i.color} line={i.line} />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

/** Approximate rendered width of an axis label (12px system font, tabular figures). */
export function labelWidth(s: string): number {
  return textWidth(s, 12) + 2;
}
