// Single-series time chart (net worth on the Overzicht slab, account balance): Grafiet & Papier line chart
// (DESIGN.md §6 "Charts", kit.css §19). 1.75px round line over a 14%→0 wash, at most 3 dashed gridlines with
// labels on the trailing edge (class "amt y-tick"), no axis lines, a "now" dot at the end. Scrubbing by pointer,
// touch or arrow keys shows a vertical guide; the parent can show the value (onScrub) or the built-in tooltip.
// Colours come from the --chart-* custom properties, so the same chart works on paper and on the graphite slab.
import type { JSX } from 'preact';
import { useId } from 'preact/hooks';
import { formatCents } from '../../../../shared/money.ts';
import { daysBetween } from '../../../../shared/dates.ts';
import { useSize } from '../../hooks.ts';
import { fmtDay } from '../../lib/format.ts';
import { chartDomain, xTicks, type Step, type XTick } from '../../lib/overview.ts';
import { areaPath, linePath, linear, type Pt } from '../../lib/scale.ts';
import { Tooltip, TipRow, useScrub } from './common.tsx';

export interface AreaChartProps {
  dates: string[];
  values: number[];               // cents
  label: string;                  // accessible name
  /** Pixel height ('fill' is accepted for older callers and means 220). */
  height?: number | 'fill';
  /** Line colour; default the chart's --chart-line (accent on paper, cream on the slab). */
  color?: string;
  zero?: boolean;                 // force 0 into the domain
  onScrub?: (i: number | null) => void;
  showChange?: boolean;           // tooltip: change since the first point
  tooltip?: boolean;              // default true; the slab shows the scrubbed value in its header instead
  ticks?: XTick[];                // x labels (default: month names and 'nu')
  maxYTicks?: number;             // default 3
  class?: string;
}

/** Point spacing of a date series, for the default x labels. */
export function inferStep(dates: string[]): Step {
  if (dates.length < 2) return 'day';
  const gap = daysBetween(dates[0], dates[1]);
  return gap >= 25 ? 'month' : gap >= 6 ? 'week' : 'day';
}

/** Rough width of a 12px tabular label. */
const labelWidth = (s: string) => Math.ceil(s.length * 6.9) + 2;

export function AreaChart(props: AreaChartProps): JSX.Element {
  const { dates, values } = props;
  const [ref, size] = useSize<HTMLDivElement>();
  const W = size.width;
  const H = typeof props.height === 'number' ? props.height : 220;
  const gid = `ac${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const n = Math.min(dates.length, values.length);
  const vals = values.slice(0, n);

  const domain = chartDomain(props.zero ? [...vals, 0] : vals, props.maxYTicks ?? 3);
  const yLabels = domain.ticks.map((t) => formatCents(t, { compact: true }));
  const lw = Math.max(0, ...yLabels.map(labelWidth));
  const plotW = Math.max(10, W - (lw > 0 ? lw + 12 : 6));
  const top = 8;
  const bottom = H - 20;
  const y = linear(domain.min, domain.max, bottom, top);
  const x = (i: number) => (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const pts: Pt[] = vals.map((v, i) => [x(i), y(v)]);
  const xs = pts.map((p) => p[0]);
  const [idx, handlers] = useScrub(xs, props.onScrub);
  const active = idx !== null && idx < n ? idx : null;
  const ticks = props.ticks ?? xTicks(dates.slice(0, n), inferStep(dates), plotW);
  const lineStyle = props.color ? { stroke: props.color } : undefined;
  const stopStyle = (o: number) => (props.color ? `stop-color:${props.color};stop-opacity:${o}` : `stop-opacity:${o}`);

  return (
    <div class={`chart lc-box${props.class ? ` ${props.class}` : ''}`} ref={ref} style={{ height: `${H}px` }}>
      {n < 2 ? (
        <div class="chart-empty lc-empty" style={{ height: `${H}px` }}>Nog te weinig gegevens voor een grafiek</div>
      ) : (
        <svg
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          class="lc"
          role="img"
          aria-label={`${props.label}. Gebruik de pijltjestoetsen om door de punten te lopen.`}
          tabIndex={0}
          {...handlers}
        >
          <defs>
            <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" style={stopStyle(0.14)} />
              <stop offset="1" style={stopStyle(0)} />
            </linearGradient>
          </defs>
          {domain.ticks.map((t, i) => (
            <g key={t}>
              <line class="grid" x1={0} x2={plotW} y1={y(t)} y2={y(t)} />
              <text class="amt y-tick" x={W} y={y(t)} dy="0.34em" text-anchor="end">{yLabels[i]}</text>
            </g>
          ))}
          <path d={areaPath(pts, bottom + 4)} fill={`url(#${gid})`} />
          <path class="line" d={linePath(pts)} style={lineStyle} />
          {active !== null && <line class="now" x1={xs[active]} x2={xs[active]} y1={top} y2={bottom + 4} />}
          <circle
            class="dot"
            cx={pts[active ?? n - 1][0]}
            cy={pts[active ?? n - 1][1]}
            r={active === null ? 4 : 4.5}
            style={props.color ? { fill: props.color } : undefined}
          />
          {ticks.map((t) => {
            const tx = x(t.i);
            const anchor = tx < 14 ? 'start' : 'middle';
            return <text key={t.i} class={t.strong ? 'x-tick strong' : 'x-tick'} x={tx} y={H - 3} text-anchor={anchor}>{t.label}</text>;
          })}
          <rect class="hit" x={0} y={0} width={plotW} height={H} fill="transparent" />
        </svg>
      )}
      {props.tooltip !== false && active !== null && (
        <Tooltip x={xs[active]} width={W}>
          <div class="tip-title">{fmtDay(dates[active], dates[n - 1])}</div>
          <TipRow color={props.color ?? 'var(--accent)'} line label="" value={formatCents(vals[active])} strong />
          {props.showChange && active > 0 && (
            <div class="tip-sub">
              <span class="amt">{formatCents(vals[active] - vals[0], { sign: true })}</span> sinds {fmtDay(dates[0], dates[n - 1])}
            </div>
          )}
        </Tooltip>
      )}
      <SeriesTable label={props.label} dates={dates.slice(0, n)} values={vals} />
    </div>
  );
}

/** Screen-reader table with at most ~13 sampled points (the chart's text equivalent). */
export function SeriesTable(props: { label: string; dates: string[]; values: number[]; valueHead?: string }): JSX.Element | null {
  const n = props.dates.length;
  if (n === 0) return null;
  const step = Math.max(1, Math.ceil(n / 12));
  const rows: number[] = [];
  for (let i = 0; i < n; i += step) rows.push(i);
  if (rows[rows.length - 1] !== n - 1) rows.push(n - 1);
  return (
    <table class="sr-only">
      <caption>{props.label}</caption>
      <thead><tr><th scope="col">Datum</th><th scope="col">{props.valueHead ?? 'Bedrag'}</th></tr></thead>
      <tbody>
        {rows.map((i) => (
          <tr key={i}><td>{props.dates[i]}</td><td>{formatCents(props.values[i])}</td></tr>
        ))}
      </tbody>
    </table>
  );
}
