// Donut (part-to-whole at a glance, ≤ 6 slices incl. "Overig") and a ranked bar list that carries
// the exact values, so the donut never has to be read precisely.
import type { ComponentChildren, JSX } from 'preact';
import { useState } from 'preact/hooks';
import { formatCents } from '../../../../shared/money.ts';
import { fmtPct } from '../../lib/format.ts';

export interface Slice { key: string; label: string; color: string; value: number }

function polar(cx: number, cy: number, r: number, a: number): [number, number] {
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}

function arcPath(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  const sweep = Math.min(a1 - a0, Math.PI * 2 - 1e-4);
  const end = a0 + sweep;
  const large = sweep > Math.PI ? 1 : 0;
  const [x0, y0] = polar(cx, cy, r1, a0);
  const [x1, y1] = polar(cx, cy, r1, end);
  const [x2, y2] = polar(cx, cy, r0, end);
  const [x3, y3] = polar(cx, cy, r0, a0);
  const f = (n: number) => n.toFixed(2);
  return `M${f(x0)},${f(y0)}A${r1},${r1} 0 ${large} 1 ${f(x1)},${f(y1)}L${f(x2)},${f(y2)}A${r0},${r0} 0 ${large} 0 ${f(x3)},${f(y3)}Z`;
}

export function Donut(props: { slices: Slice[]; size?: number; totalLabel?: string; label: string }): JSX.Element {
  const size = props.size ?? 168;
  const [active, setActive] = useState<number | null>(null);
  const total = props.slices.reduce((s, x) => s + Math.max(0, x.value), 0);
  const cx = size / 2;
  const cy = size / 2;
  const r1 = size / 2 - 2;
  const r0 = r1 - Math.max(14, size * 0.13);
  let a = -Math.PI / 2;
  const arcs = props.slices.map((s) => {
    const sweep = total > 0 ? (Math.max(0, s.value) / total) * Math.PI * 2 : 0;
    const out = { s, a0: a, a1: a + sweep };
    a += sweep;
    return out;
  });
  const cur = active !== null ? props.slices[active] : null;

  return (
    <div class="donut" style={{ width: `${size}px`, height: `${size}px` }}>
      <svg width={size} height={size} role="img" aria-label={props.label}>
        {total <= 0 ? (
          <circle cx={cx} cy={cy} r={(r0 + r1) / 2} fill="none" stroke="var(--track)" stroke-width={r1 - r0} />
        ) : (
          arcs.map(({ s, a0, a1 }, i) =>
            a1 - a0 <= 0 ? null : (
              <path
                key={s.key}
                d={arcPath(cx, cy, r0, r1, a0, a1)}
                fill={s.color}
                stroke="var(--surface)"
                stroke-width="2"
                stroke-linejoin="round"
                class={active !== null && active !== i ? 'slice is-dim' : 'slice'}
                tabIndex={0}
                aria-label={`${s.label}: ${formatCents(s.value)}, ${fmtPct(s.value / total)}`}
                onPointerEnter={(e) => { if (e.pointerType === 'mouse') setActive(i); }}
                onPointerLeave={(e) => { if (e.pointerType === 'mouse') setActive(null); }}
                onClick={() => setActive(active === i ? null : i)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
              />
            ),
          )
        )}
      </svg>
      <div class="donut-center" aria-hidden="true">
        {cur ? (
          <>
            <span class="donut-label">{cur.label}</span>
            <span class="donut-value amt">{formatCents(cur.value, { compact: true })}</span>
            <span class="donut-label">{total > 0 ? fmtPct(cur.value / total) : ''}</span>
          </>
        ) : (
          <>
            <span class="donut-label">{props.totalLabel ?? 'Totaal'}</span>
            <span class="donut-value amt">{formatCents(total, { compact: true })}</span>
          </>
        )}
      </div>
    </div>
  );
}

export interface BarListRow {
  key: string;
  label: string;
  sublabel?: ComponentChildren;    // may contain <Amount> (blurred in privacy mode)
  color?: string | null;
  cents: number;                  // positive magnitude
  href?: string;
}

/** Ranked horizontal bars with the value and share at the end of each row. */
export function BarList(props: { rows: BarListRow[]; total?: number; showShare?: boolean; max?: number }): JSX.Element {
  const rows = props.max ? props.rows.slice(0, props.max) : props.rows;
  const top = Math.max(1, ...props.rows.map((r) => r.cents));
  const total = props.total ?? props.rows.reduce((s, r) => s + r.cents, 0);
  return (
    <ul class="barlist">
      {rows.map((r) => {
        const inner = (
          <>
            <div class="barlist-top">
              <span class="barlist-name">
                {r.color !== undefined && <span class="dot" style={{ background: r.color || 'var(--series-other)' }} aria-hidden="true" />}
                <span class="truncate">{r.label}</span>
                {r.sublabel && <small class="muted">{r.sublabel}</small>}
              </span>
              <span class="barlist-value">
                <span class="amt">{formatCents(r.cents)}</span>
                {props.showShare !== false && total > 0 && <small class="muted share">{fmtPct(r.cents / total)}</small>}
              </span>
            </div>
            <div class="barlist-track" aria-hidden="true">
              <div class="barlist-fill" style={{ width: `${Math.max(1, (r.cents / top) * 100)}%`, background: r.color || 'var(--series-other)' }} />
            </div>
          </>
        );
        return <li key={r.key}>{r.href ? <a class="barlist-row" href={r.href}>{inner}</a> : <div class="barlist-row">{inner}</div>}</li>;
      })}
    </ul>
  );
}
