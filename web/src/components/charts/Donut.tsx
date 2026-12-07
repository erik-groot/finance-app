// Donuts (part-to-whole at a glance). The ranked list with exact values lives in the views (.rank-row).
// Calm category fills only (DESIGN.md §2): a slice gets the stored colour's calm fill through --cat-fill-l/-d,
// the rest slice ("Overige categorieën") is neutral (--bar-spent) and the money without a category is its own
// hatched neutral slice ("Zonder categorie"), so it is never mistaken for a category or hidden in the rest.
// 2px paper gaps between slices. No raw hex, no dots.
// - DonutChart: the report donut with direct labels (name + share, leader lines) and a centre figure.
// - Donut: compact donut with a centre readout (hover/focus a slice), for small cards.
import type { JSX } from 'preact';
import { useId, useState } from 'preact/hooks';
import { formatCents } from '../../../../shared/money.ts';
import { useWidth } from '../../hooks.ts';
import { categoryVars, OTHER_COLOR, parseHex, splitEmoji } from '../../lib/colors.ts';
import { fmtPct } from '../../lib/format.ts';
import { donutArcs, donutItems, fitCenter, layoutDonut, OTHER_KEY, ringPath, type DonutItem } from './logic.ts';

export type { DonutItem } from './logic.ts';

/** Fill for a slice/bar: calm category vars for a stored hex; neutral for the rest slice; other CSS colours as given. */
function fillStyle(color: string | null | undefined): { cls: string; style?: Record<string, string> } {
  if (!color || color === OTHER_COLOR) return { cls: 'sl sl-rest' };
  if (parseHex(color)) return { cls: 'sl', style: categoryVars(color) };
  return { cls: 'sl sl-css', style: { fill: color } };
}

/** Share label: whole percent, '<1%' for tiny non-zero shares. */
function share(v: number, total: number): string {
  if (total <= 0) return '–';
  const r = v / total;
  return r > 0 && r < 0.005 ? '<1%' : fmtPct(r);
}

// ---------- report donut with direct labels ----------

/**
 * Donut with direct labels: at most `maxNamed` named slices (largest first from 12 o'clock, similar hues never
 * side by side), the money without a category as its own hatched slice ("Zonder categorie") and the smaller
 * categories together as "Overige categorieën". role="img" with a summary label, plus a screen-reader table of
 * every slice.
 */
export function DonutChart(props: {
  items: DonutItem[];
  label: string;
  /**
   * Centre figure (money) and the line under it, e.g. '€ 3.086,54' / 'per maand'. `short` is the same figure
   * without cents ('€ 3.087'), used when the full one does not fit inside the ring.
   */
  center?: { value: string; short?: string; sub: string };
  maxNamed?: number;
  maxR?: number;
}): JSX.Element {
  const [ref, width] = useWidth<HTMLDivElement>(326);
  const hatchId = `dn-hatch-${useId().replace(/[^\w-]/g, '')}`;
  const slices = donutItems(props.items, props.maxNamed ?? 6);
  const total = slices.reduce((s, x) => s + x.value, 0);
  const arcs = donutArcs(slices.map((s) => s.value));
  const L = layoutDonut(slices.map((s, i) => ({ name: s.label, pct: share(s.value, total), mid: arcs[i].mid })), width, { maxR: props.maxR });
  const summary = slices.map((s) => `${s.label} ${share(s.value, total)}`).join(', ');
  const c = props.center;
  const centre = c ? fitCenter(c.short && c.short !== c.value ? [c.value, c.short] : [c.value], L.r0) : null;
  return (
    <div class="chart donut-chart" ref={ref}>
      {total <= 0 ? (
        <div class="chart-empty" style={{ height: '160px' }}>Geen bedragen in deze periode</div>
      ) : (
        <svg class="chart-svg donut" width={width} height={L.height} role="img" aria-label={`${props.label}: ${summary}.`}>
          {slices.some((s) => s.uncategorised) && (
            <defs>
              {/* hatch for "Zonder categorie": neutral stripes on the paper, like the dashed "?" tile */}
              <pattern id={hatchId} class="dn-hatch" patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(45)">
                <rect class="dn-hatch-bg" width="6" height="6" />
                <rect class="dn-hatch-line" width="3" height="6" />
              </pattern>
            </defs>
          )}
          {slices.map((s, i) => {
            const { cls, style } = s.uncategorised
              ? { cls: 'sl sl-none', style: { fill: `url(#${hatchId})` } }
              : fillStyle(s.key === OTHER_KEY ? null : s.color);
            const a = arcs[i];
            if (a.a1 - a.a0 <= 0) return null;
            return <path key={s.key} class={cls} style={style} d={ringPath(L.cx, L.cy, L.r0, L.r1, a.a0, a.a1)}><title>{`${s.label}: ${share(s.value, total)}`}</title></path>;
          })}
          {L.labels.map((l, i) => (
            <g key={slices[i].key} aria-hidden="true">
              <polyline class="lead" points={l.lead.map((p) => `${Math.round(p[0] * 10) / 10},${Math.round(p[1] * 10) / 10}`).join(' ')} />
              {l.lines.map((ln, k) => <text key={k} class="dl-name" x={l.x} y={ln.y} text-anchor={l.side === 'r' ? 'start' : 'end'}>{ln.text}</text>)}
              <text class="dl-pct" x={l.x} y={l.pctY} text-anchor={l.side === 'r' ? 'start' : 'end'}>{share(slices[i].value, total)}</text>
            </g>
          ))}
          {c && centre && (
            <g aria-hidden="true">
              <text class="dn-num amt" x={L.cx} y={L.cy + 1} text-anchor="middle" style={centre.px === 15 ? undefined : { fontSize: `${centre.px}px` }}>{centre.text}</text>
              <text class="dn-sub" x={L.cx} y={L.cy + 17} text-anchor="middle">{c.sub}</text>
            </g>
          )}
        </svg>
      )}
      <table class="sr-only">
        <caption>{props.label}</caption>
        <thead><tr><th scope="col">Naam</th><th scope="col">Bedrag</th><th scope="col">Aandeel</th></tr></thead>
        <tbody>
          {slices.map((s) => <tr key={s.key}><td>{s.label}</td><td>{formatCents(s.value)}</td><td>{share(s.value, total)}</td></tr>)}
        </tbody>
      </table>
    </div>
  );
}

// ---------- compact donut ----------

export interface Slice { key: string; label: string; color: string; value: number }

export function Donut(props: { slices: Slice[]; size?: number; totalLabel?: string; label: string }): JSX.Element {
  const size = props.size ?? 168;
  const [active, setActive] = useState<number | null>(null);
  const total = props.slices.reduce((s, x) => s + Math.max(0, x.value), 0);
  const cx = size / 2;
  const cy = size / 2;
  const r1 = size / 2 - 2;
  const r0 = r1 - Math.max(14, size * 0.13);
  const arcs = donutArcs(props.slices.map((s) => s.value));
  const cur = active !== null ? props.slices[active] : null;

  return (
    <div class="donut-compact" style={{ width: `${size}px`, height: `${size}px` }}>
      <svg class="donut" width={size} height={size} role="img" aria-label={props.label}>
        {total <= 0 ? (
          <circle cx={cx} cy={cy} r={(r0 + r1) / 2} fill="none" stroke="var(--sunken)" stroke-width={r1 - r0} />
        ) : (
          props.slices.map((s, i) => {
            const { a0, a1 } = arcs[i];
            if (a1 - a0 <= 0) return null;
            const { cls, style } = fillStyle(s.color);
            return (
              <path
                key={s.key}
                d={ringPath(cx, cy, r0, r1, a0, a1)}
                class={`${cls} slice${active !== null && active !== i ? ' is-dim' : ''}`}
                style={style}
                tabIndex={0}
                aria-label={`${s.label}: ${formatCents(s.value)}, ${share(s.value, total)}`}
                onPointerEnter={(e) => { if (e.pointerType === 'mouse') setActive(i); }}
                onPointerLeave={(e) => { if (e.pointerType === 'mouse') setActive(null); }}
                onClick={() => setActive(active === i ? null : i)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
              />
            );
          })
        )}
      </svg>
      <div class="donut-center" aria-hidden="true">
        {cur ? (
          <>
            <span class="donut-label">{splitEmoji(cur.label).label}</span>
            <span class="donut-value amt">{formatCents(cur.value, { compact: true })}</span>
            <span class="donut-label">{share(cur.value, total)}</span>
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

