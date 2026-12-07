// Pace chart (Overzicht "deze maand" card, DESIGN.md §6): cumulative spending this month (solid accent line over
// a soft wash, ending in a "today" dot) against the previous month to the same day and beyond (dotted --ink-3).
// The x axis is the days of the current month: a longer previous month reaches its whole total on the last day, a
// shorter one stays at its total after its last day, so the comparison dot is the same figure the card's text quotes.
// Scrubbing (pointer, touch, arrow keys) moves the guide over the days so far; the card shows that day's figures.
import type { JSX } from 'preact';
import { useId } from 'preact/hooks';
import { formatCents } from '../../../../shared/money.ts';
import { useSize } from '../../hooks.ts';
import { MONTHS_SHORT } from '../../lib/format.ts';
import { paceDomain, paceReference } from '../../lib/overview.ts';
import { areaPath, linePath, linear, type Pt } from '../../lib/scale.ts';
import { useScrub } from './common.tsx';

export interface PaceChartProps {
  current: number[];              // cumulative cents at the end of day 1 … today
  previous: number[] | null;      // cumulative cents for every day of the previous month
  daysInMonth: number;
  month: string;                  // 'YYYY-MM' of `current`
  previousMonth: string;
  height: number;
  label: string;                  // accessible name
  maxYTicks?: number;
  /** Day (1-based) under the pointer or keyboard focus, null when released. */
  onScrub?: (day: number | null) => void;
}

const labelWidth = (s: string) => Math.ceil(s.length * 6.9) + 2;

export function PaceChart(props: PaceChartProps): JSX.Element {
  const [ref, size] = useSize<HTMLDivElement>();
  const W = size.width;
  const H = props.height;
  const N = Math.max(2, props.daysInMonth);
  const cur = props.current.slice(0, N);
  const prev = paceReference(props.previous, N);
  const today = cur.length;
  const gid = `pc${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const domain = paceDomain([...cur, ...prev], props.maxYTicks ?? 2);
  const yLabels = domain.ticks.map((t) => formatCents(t, { compact: true }));
  const lw = Math.max(0, ...yLabels.map(labelWidth));
  const plotW = Math.max(10, W - (lw > 0 ? lw + 12 : 6));
  const top = 10;
  const bottom = H - 20;
  const y = linear(domain.min, domain.max, bottom, top);
  const x = (day: number) => ((day - 1) / (N - 1)) * plotW;
  const curPts: Pt[] = cur.map((v, i) => [x(i + 1), y(v)]);
  const prevPts: Pt[] = prev.map((v, i) => [x(i + 1), y(v)]);
  const xs = curPts.map((p) => p[0]);
  const [idx, handlers] = useScrub(xs, (i) => props.onScrub?.(i === null ? null : i + 1));
  const day = idx !== null && idx < today ? idx + 1 : today;
  const scrubbing = idx !== null && idx < today;

  const mon = MONTHS_SHORT[Number(props.month.slice(5, 7)) - 1];
  const startLabel = `1 ${mon}`;
  const endLabel = `${N} ${mon}`;
  const midLabel = scrubbing ? `${day} ${mon}` : 'vandaag';
  const midX = today > 0 ? x(day) : 0;
  const half = labelWidth(midLabel) / 2;
  const midAnchor = midX - half < 0 ? 'start' : midX + half > plotW + lw ? 'end' : 'middle';
  const showStart = midAnchor === 'middle' && midX - half > labelWidth(startLabel) + 8;
  const showEnd = midX + half < plotW - labelWidth(endLabel) - 8;
  const prevAt = day > 0 ? prev[day - 1] ?? null : null;

  return (
    <div class="chart lc-box" ref={ref} style={{ height: `${H}px` }}>
      {today === 0 ? (
        <div class="chart-empty lc-empty" style={{ height: `${H}px` }}>Nog geen dagen in deze maand</div>
      ) : (
        <svg
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          class="lc pace-svg"
          role="img"
          aria-label={`${props.label}. Gebruik de pijltjestoetsen om door de dagen te lopen.`}
          tabIndex={0}
          {...handlers}
        >
          <defs>
            <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" style="stop-opacity:0.14" />
              <stop offset="1" style="stop-opacity:0" />
            </linearGradient>
          </defs>
          {domain.ticks.map((t, i) => (
            <g key={t}>
              <line class="grid" x1={0} x2={plotW} y1={y(t)} y2={y(t)} />
              <text class="amt y-tick" x={W} y={y(t)} dy="0.34em" text-anchor="end">{yLabels[i]}</text>
            </g>
          ))}
          {curPts.length > 1 && <path d={areaPath(curPts, bottom + 4)} fill={`url(#${gid})`} />}
          {prevPts.length > 1 && <path class="line-cmp" d={linePath(prevPts)} />}
          <line class="now" x1={midX} x2={midX} y1={Math.min(bottom, y(cur[day - 1]) + 6)} y2={bottom + 4} />
          {curPts.length > 1 && <path class="line line-pace" d={linePath(curPts)} />}
          {prevAt !== null && <circle class="dot-cmp" cx={midX} cy={y(prevAt)} r="3" />}
          <circle class="dot" cx={midX} cy={y(cur[day - 1])} r="4.5" />
          {showStart && <text class="x-tick" x={0} y={H - 3}>{startLabel}</text>}
          <text class="x-tick strong" x={midX} y={H - 3} text-anchor={midAnchor}>{midLabel}</text>
          {showEnd && <text class="x-tick" x={plotW} y={H - 3} text-anchor="end">{endLabel}</text>}
          <rect class="hit" x={0} y={0} width={plotW} height={H} fill="transparent" />
        </svg>
      )}
      <PaceTable {...props} />
    </div>
  );
}

/** Screen-reader table: the cumulative totals per day so far, with the previous month alongside. */
function PaceTable(props: PaceChartProps): JSX.Element | null {
  const n = props.current.length;
  if (n === 0) return null;
  const step = Math.max(1, Math.ceil(n / 10));
  const days: number[] = [];
  for (let d = 1; d <= n; d += step) days.push(d);
  if (days[days.length - 1] !== n) days.push(n);
  const ref = paceReference(props.previous, Math.max(2, props.daysInMonth));
  const prev = ref.length > 0 ? ref : null;
  return (
    <table class="sr-only">
      <caption>{props.label}</caption>
      <thead><tr><th scope="col">Dag</th><th scope="col">Deze maand</th>{prev && <th scope="col">Vorige maand</th>}</tr></thead>
      <tbody>
        {days.map((d) => (
          <tr key={d}>
            <td>{d}</td>
            <td>{formatCents(props.current[d - 1])}</td>
            {prev && <td>{formatCents(prev[d - 1])}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
