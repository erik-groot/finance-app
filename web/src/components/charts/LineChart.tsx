// Quiet line chart on paper (kit.css "Chart"): accent line 1.75px with round caps, area gradient 14% → 0,
// ≤ 3 dashed gridlines, money labels on the trailing edge ("amt y-tick"), a dot on the last point. Scrubbing
// (pointer + keyboard) either reports the index (the page updates its header figure) or shows a tooltip.
// Plus a tiny Sparkline for report cards.
import type { JSX } from 'preact';
import { useId } from 'preact/hooks';
import { formatCents } from '../../../../shared/money.ts';
import { useWidth } from '../../hooks.ts';
import { fmtDateMedium, fmtDay, fmtMonthShort } from '../../lib/format.ts';
import { areaPath, linePath, linear, monthTickIndices, niceTicks, valueDomain, type Pt } from '../../lib/scale.ts';
import { labelWidth, Tooltip, TipRow, useScrub } from './common.tsx';

export function LineChart(props: {
  dates: string[];
  values: number[];
  label: string;
  height?: number;
  /** Scrub callback (index or null). When given, no tooltip is shown: the page shows the value. */
  onScrub?: (i: number | null) => void;
}): JSX.Element {
  const { dates, values } = props;
  const [ref, width] = useWidth<HTMLDivElement>();
  const gid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const h = props.height ?? 200;
  const n = Math.min(dates.length, values.length);
  const [d0, d1] = valueDomain(values.slice(0, n));
  const { ticks, min, max } = niceTicks(d0, d1, h < 180 ? 2 : 3);
  const tickLabels = ticks.map((t) => formatCents(t, { compact: true }));
  const mr = Math.max(...tickLabels.map(labelWidth)) + 12;
  const mt = 10;
  const mb = 26;
  const pw = Math.max(10, width - mr);
  const ph = Math.max(10, h - mt - mb);
  const x = linear(0, Math.max(1, n - 1), 4, pw - 6);
  const y = linear(min, max, mt + ph, mt);
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) pts.push([n === 1 ? pw / 2 : x(i), y(values[i])]);
  const xs = pts.map((p) => p[0]);
  const [idx, handlers] = useScrub(xs, props.onScrub);
  const active = idx !== null && idx < n ? idx : null;
  const monthTicks = monthTickIndices(dates.slice(0, n), Math.max(2, Math.floor(pw / 64)));
  const spansYears = n > 0 && dates[0].slice(0, 4) !== dates[n - 1].slice(0, 4);

  return (
    <div class="chart" ref={ref}>
      {n < 2 ? (
        <div class="chart-empty" style={{ height: `${h}px` }}>Nog te weinig gegevens voor een grafiek</div>
      ) : (
        <svg width={width} height={h} class="chart-svg" role="img" tabIndex={0}
          aria-label={`${props.label}. Gebruik de pijltjestoetsen om door de punten te lopen.`} {...handlers}>
          <defs>
            <linearGradient id={`la${gid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" style={{ stopOpacity: 'var(--chart-area-o, .14)' }} />
              <stop offset="1" style={{ stopOpacity: 0 }} />
            </linearGradient>
          </defs>
          {ticks.map((t, i) => (
            <g key={t}>
              <line class="grid" x1={0} x2={pw} y1={y(t)} y2={y(t)} />
              <text class="amt y-tick" x={width} y={y(t)} dy="0.34em" text-anchor="end">{tickLabels[i]}</text>
            </g>
          ))}
          {monthTicks.map((i) => {
            const tx = xs[i];
            const anchor = tx < 16 ? 'start' : tx > pw - 16 ? 'end' : 'middle';
            return <text key={i} class="x-tick" x={tx} y={h - 7} text-anchor={anchor}>{fmtMonthShort(dates[i], spansYears && dates[i].slice(5, 7) === '01')}</text>;
          })}
          <path d={areaPath(pts, mt + ph)} fill={`url(#la${gid})`} />
          <path class="line" d={linePath(pts)} />
          {active === null && <circle class="dot" cx={pts[n - 1][0]} cy={pts[n - 1][1]} r="3.5" />}
          {active !== null && (
            <g>
              <line class="now" x1={xs[active]} x2={xs[active]} y1={mt} y2={mt + ph} />
              <circle class="dot" cx={pts[active][0]} cy={pts[active][1]} r="4" />
            </g>
          )}
          <rect class="hit" x={0} y={0} width={pw} height={h} fill="transparent" />
        </svg>
      )}
      {active !== null && !props.onScrub && (
        <Tooltip x={xs[active]} width={width}>
          <div class="tip-title">{fmtDay(dates[active], dates[n - 1])}</div>
          <TipRow kind="net" label="" value={formatCents(values[active])} strong />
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
        {rows.map((i) => <tr key={i}><td>{fmtDateMedium(props.dates[i])}</td><td>{formatCents(props.values[i])}</td></tr>)}
      </tbody>
    </table>
  );
}

/** Small trend line for a report card (no axes, no interaction): area, line and a dot on the last point. */
export function Sparkline(props: { values: number[]; label: string; width?: number; height?: number }): JSX.Element | null {
  const w = props.width ?? 112;
  const h = props.height ?? 52;
  const gid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const n = props.values.length;
  if (n < 2) return null;
  const [d0, d1] = valueDomain(props.values);
  const x = linear(0, n - 1, 3, w - 5);
  const y = linear(d0, d1, h - 4, 6);
  const pts: Pt[] = props.values.map((v, i) => [x(i), y(v)]);
  return (
    <span class="chart spark">
      <svg class="chart-svg" width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={props.label}>
        <defs>
          <linearGradient id={`sp${gid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" style={{ stopOpacity: 'var(--chart-area-o, .14)' }} />
            <stop offset="1" style={{ stopOpacity: 0 }} />
          </linearGradient>
        </defs>
        <path d={areaPath(pts, h)} fill={`url(#sp${gid})`} />
        <path class="line" d={linePath(pts)} />
        <circle class="dot" cx={pts[n - 1][0]} cy={pts[n - 1][1]} r="3.5" />
      </svg>
    </span>
  );
}
