// Single-series time chart (net worth, account balance): 2px line over a soft wash, recessive grid,
// month labels, and a crosshair tooltip on hover / touch scrubbing / arrow keys.
import type { JSX } from 'preact';
import { useId } from 'preact/hooks';
import { formatCents, formatCentsShort } from '../../../../shared/money.ts';
import { useSize } from '../../hooks.ts';
import { fmtDay, fmtMonthShort } from '../../lib/format.ts';
import { areaPath, linePath, linear, monthTickIndices, niceTicks, tightenLow, valueDomain, type Pt } from '../../lib/scale.ts';
import { labelWidth, Tooltip, TipRow, useScrub } from './common.tsx';

export interface AreaChartProps {
  dates: string[];
  values: number[];               // cents
  label: string;                  // accessible name
  /** Pixel height, or 'fill' to take the height of the (positioned) parent box, min 180px. */
  height?: number | 'fill';
  color?: string;                 // CSS colour, default accent
  zero?: boolean;                 // force 0 into the domain
  onScrub?: (i: number | null) => void;
  showChange?: boolean;           // tooltip: change since the first point
}

export function AreaChart(props: AreaChartProps): JSX.Element {
  const { dates, values } = props;
  const [ref, size] = useSize<HTMLDivElement>();
  const width = size.width;
  const gid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const fill = props.height === 'fill';
  const h = props.height === 'fill' ? Math.max(180, size.height) : props.height ?? 220;
  const color = props.color ?? 'var(--accent)';
  const n = Math.min(dates.length, values.length);

  const [lo, hi] = valueDomain(values.slice(0, n), { zero: props.zero });
  const { ticks, min, max } = tightenLow(niceTicks(lo, hi, h < 180 ? 3 : 4), lo);
  const tickLabels = ticks.map((t) => formatCentsShort(t));
  const ml = Math.max(28, ...tickLabels.map(labelWidth)) + 8;
  const mr = 10;
  const mt = 10;
  const mb = 24;
  const pw = Math.max(10, width - ml - mr);
  const ph = Math.max(10, h - mt - mb);
  const x = linear(0, Math.max(1, n - 1), ml, ml + pw);
  const y = linear(min, max, mt + ph, mt);
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) pts.push([n === 1 ? ml + pw / 2 : x(i), y(values[i])]);
  const xs = pts.map((p) => p[0]);
  const [idx, handlers] = useScrub(xs, props.onScrub);

  const monthTicks = monthTickIndices(dates.slice(0, n), Math.max(2, Math.floor(pw / 62)));
  const spansYears = n > 0 && dates[0].slice(0, 4) !== dates[n - 1].slice(0, 4);
  const baseY = y(Math.max(min, Math.min(max, 0)));
  const active = idx !== null && idx < n ? idx : null;

  return (
    <div class={fill ? 'chart chart-fill' : 'chart'} ref={ref}>
      {n < 2 ? (
        <div class="chart-empty" style={{ height: `${h}px` }}>Nog te weinig gegevens voor een grafiek</div>
      ) : (
        <svg
          width={width}
          height={h}
          class="chart-svg"
          role="img"
          aria-label={`${props.label}. Gebruik de pijltjestoetsen om door de punten te lopen.`}
          tabIndex={0}
          {...handlers}
        >
          <defs>
            <linearGradient id={`g${gid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color={color} stop-opacity="0.16" />
              <stop offset="100%" stop-color={color} stop-opacity="0.02" />
            </linearGradient>
          </defs>
          {ticks.map((t, i) => (
            <g key={t}>
              <line class={t === 0 ? 'axis-base' : 'grid'} x1={ml} x2={ml + pw} y1={y(t)} y2={y(t)} />
              <text class="axis-label y-tick" x={ml - 8} y={y(t)} dy="0.32em" text-anchor="end">{tickLabels[i]}</text>
            </g>
          ))}
          {monthTicks.map((i) => {
            const label = fmtMonthShort(dates[i], spansYears && dates[i].slice(5, 7) === '01');
            const tx = xs[i];
            const anchor = tx < ml + 16 ? 'start' : tx > ml + pw - 16 ? 'end' : 'middle';
            return <text key={i} class="axis-label" x={tx} y={h - 6} text-anchor={anchor}>{label}</text>;
          })}
          <path d={areaPath(pts, baseY)} fill={`url(#g${gid})`} />
          <path d={linePath(pts)} fill="none" stroke={color} stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
          {active === null && (
            <circle cx={pts[n - 1][0]} cy={pts[n - 1][1]} r="4" fill={color} stroke="var(--surface)" stroke-width="2" />
          )}
          {active !== null && (
            <g class="crosshair">
              <line x1={xs[active]} x2={xs[active]} y1={mt} y2={mt + ph} />
              <circle cx={pts[active][0]} cy={pts[active][1]} r="5" fill={color} stroke="var(--surface)" stroke-width="2" />
            </g>
          )}
          <rect class="hit" x={ml} y={0} width={pw} height={h} fill="transparent" />
        </svg>
      )}
      {active !== null && (
        <Tooltip x={xs[active]} width={width}>
          <div class="tip-title">{fmtDay(dates[active], dates[n - 1])}</div>
          <TipRow color={color} line label="" value={formatCents(values[active])} strong />
          {props.showChange && active > 0 && (
            <div class="tip-sub">
              <span class="amt">{formatCents(values[active] - values[0], { sign: true })}</span> sinds {fmtDay(dates[0], dates[n - 1])}
            </div>
          )}
        </Tooltip>
      )}
      <SeriesTable label={props.label} dates={dates.slice(0, n)} values={values.slice(0, n)} />
    </div>
  );
}

/** Screen-reader table with at most ~13 sampled points (the chart's text equivalent). */
function SeriesTable(props: { label: string; dates: string[]; values: number[] }): JSX.Element | null {
  const n = props.dates.length;
  if (n === 0) return null;
  const step = Math.max(1, Math.ceil(n / 12));
  const rows: number[] = [];
  for (let i = 0; i < n; i += step) rows.push(i);
  if (rows[rows.length - 1] !== n - 1) rows.push(n - 1);
  return (
    <table class="sr-only">
      <caption>{props.label}</caption>
      <thead><tr><th scope="col">Datum</th><th scope="col">Bedrag</th></tr></thead>
      <tbody>
        {rows.map((i) => (
          <tr key={i}><td>{props.dates[i]}</td><td>{formatCents(props.values[i])}</td></tr>
        ))}
      </tbody>
    </table>
  );
}
