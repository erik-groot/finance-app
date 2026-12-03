// Shared chart pieces: scrubbing (pointer + keyboard), tooltip, legend, axis label helpers.
import type { ComponentChildren, JSX } from 'preact';
import { useState } from 'preact/hooks';
import { clamp, nearestIndex } from '../../lib/scale.ts';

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

/** Tooltip anchored at x (container pixels), clamped to stay inside the chart. */
export function Tooltip(props: { x: number; width: number; children: ComponentChildren; top?: number; estWidth?: number }): JSX.Element {
  const est = props.estWidth ?? 176;
  const left = clamp(props.x, est / 2 + 2, Math.max(est / 2 + 2, props.width - est / 2 - 2));
  return (
    <div class="chart-tip" style={{ left: `${left}px`, top: `${props.top ?? 0}px` }} role="status" aria-live="polite">
      {props.children}
    </div>
  );
}

export function TipRow(props: { color?: string; label: ComponentChildren; value: ComponentChildren; strong?: boolean; line?: boolean }): JSX.Element {
  return (
    <div class={`tip-row${props.strong ? ' tip-strong' : ''}`}>
      {props.color ? <span class={props.line ? 'tip-key tip-key-line' : 'tip-key'} style={{ background: props.color }} /> : <span class="tip-key tip-key-none" />}
      <span class="tip-value amt">{props.value}</span>
      <span class="tip-label">{props.label}</span>
    </div>
  );
}

export function Legend(props: { items: Array<{ key: string; label: string; color: string; line?: boolean }> }): JSX.Element {
  return (
    <ul class="legend" aria-label="Legenda">
      {props.items.map((i) => (
        <li key={i.key}>
          <span class={i.line ? 'legend-line' : 'legend-swatch'} style={{ background: i.color }} aria-hidden="true" />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

/** Approximate rendered width of an axis label (11px system font, tabular figures). */
export function labelWidth(s: string): number {
  return Math.ceil(s.length * 6.4) + 2;
}
