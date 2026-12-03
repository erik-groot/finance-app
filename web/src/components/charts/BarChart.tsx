// Grouped monthly columns (income vs expense) with an optional net line, all on one euro axis.
// Each month is one hover/tap band; the tooltip lists every series for that month.
import type { JSX } from 'preact';
import { formatCents, formatCentsShort } from '../../../../shared/money.ts';
import { useSize } from '../../hooks.ts';
import { fmtMonth, fmtMonthShort } from '../../lib/format.ts';
import { barPath, linePath, linear, nearestIndex, niceTicks, tightenLow, type Pt } from '../../lib/scale.ts';
import { labelWidth, Legend, Tooltip, TipRow, useScrub } from './common.tsx';

/** Space reserved below the plot for the one-line legend in fill mode. */
const LEGEND_H = 34;

export interface BarSeries { key: string; label: string; color: string; values: number[] }

export function BarChart(props: {
  months: string[];                 // 'YYYY-MM'
  series: BarSeries[];              // positive magnitudes
  line?: { label: string; values: number[]; color?: string };
  label: string;
  /** Pixel height of the plot, or 'fill' to fit the (positioned) parent box minus the legend. */
  height?: number | 'fill';
  onSelect?: (month: string) => void;
  highlightLast?: boolean;          // current (partial) month drawn lighter
}): JSX.Element {
  const { months, series, line } = props;
  const [ref, size] = useSize<HTMLDivElement>();
  const width = size.width;
  const fill = props.height === 'fill';
  const h = props.height === 'fill' ? Math.max(160, size.height - LEGEND_H) : props.height ?? 220;
  const n = months.length;

  let lo = 0;
  let hi = 0;
  for (const s of series) for (const v of s.values) { hi = Math.max(hi, v); lo = Math.min(lo, v); }
  if (line) for (const v of line.values) { hi = Math.max(hi, v); lo = Math.min(lo, v); }
  const { ticks, min, max } = tightenLow(niceTicks(lo, hi, h < 180 ? 3 : 4), lo);
  const tickLabels = ticks.map((t) => formatCentsShort(t));
  const ml = Math.max(28, ...tickLabels.map(labelWidth)) + 8;
  const mr = 6;
  const mt = 10;
  const mb = 24;
  const pw = Math.max(10, width - ml - mr);
  const ph = Math.max(10, h - mt - mb);
  const band = n > 0 ? pw / n : pw;
  const gap = 2;
  const barW = Math.max(3, Math.min(24, (band * 0.7 - gap * (series.length - 1)) / Math.max(1, series.length)));
  const groupW = barW * series.length + gap * (series.length - 1);
  const y = linear(min, max, mt + ph, mt);
  const base = y(0);
  const xs = months.map((_, i) => ml + band * i + band / 2);
  const [idx, handlers] = useScrub(xs);
  const active = idx !== null && idx < n ? idx : null;
  const labelEvery = Math.max(1, Math.ceil((n * 34) / pw));
  const spansYears = n > 0 && months[0].slice(0, 4) !== months[n - 1].slice(0, 4);
  const linePts: Pt[] = line ? line.values.map((v, i) => [xs[i], y(v)]) : [];

  return (
    <div class={fill ? 'chart chart-fill' : 'chart'} ref={ref}>
      <svg width={width} height={h} class="chart-svg" role="img" tabIndex={0}
        aria-label={`${props.label}. Gebruik de pijltjestoetsen om per maand te bekijken.`}
        {...handlers}
        onClick={(e) => {
          // Use the click position: on touch the scrub state is already cleared by pointerup.
          if (!props.onSelect) return;
          const r = (e.currentTarget as Element).getBoundingClientRect();
          const i = nearestIndex(xs, e.clientX - r.left);
          if (i >= 0 && i < n) props.onSelect(months[i]);
        }}
        onKeyDown={(e) => { if (e.key === 'Enter' && active !== null && props.onSelect) props.onSelect(months[active]); }}
        style={props.onSelect ? { cursor: 'pointer' } : undefined}>
        {ticks.map((t, i) => (
          <g key={t}>
            <line class={t === 0 ? 'axis-base' : 'grid'} x1={ml} x2={ml + pw} y1={y(t)} y2={y(t)} />
            <text class="axis-label y-tick" x={ml - 8} y={y(t)} dy="0.32em" text-anchor="end">{tickLabels[i]}</text>
          </g>
        ))}
        {active !== null && <rect class="band-hover" x={ml + band * active} y={mt} width={band} height={ph} rx="6" />}
        {months.map((m, i) => {
          const gx = xs[i] - groupW / 2;
          const partial = props.highlightLast && i === n - 1;
          return (
            <g key={m} opacity={partial ? 0.55 : 1}>
              {series.map((s, si) => (
                <path key={s.key} d={barPath(gx + si * (barW + gap), barW, y(s.values[i] ?? 0), base, 4)} fill={s.color} />
              ))}
              {(i % labelEvery === 0 || i === n - 1) && (n - 1 - i >= labelEvery || i === n - 1) && (
                <text class="axis-label" x={xs[i]} y={h - 6} text-anchor="middle">
                  {fmtMonthShort(m, spansYears && (m.slice(5, 7) === '01' || i === 0))}
                </text>
              )}
            </g>
          );
        })}
        {line && (
          <g>
            <path d={linePath(linePts)} fill="none" stroke={line.color ?? 'var(--ink)'} stroke-width="2" stroke-linejoin="round" />
            {linePts.map((p, i) => (
              <circle key={i} cx={p[0]} cy={p[1]} r={active === i ? 5 : 4} fill={line.color ?? 'var(--ink)'} stroke="var(--surface)" stroke-width="2" />
            ))}
          </g>
        )}
        <rect class="hit" x={ml} y={0} width={pw} height={h} fill="transparent" />
      </svg>
      {active !== null && (
        <Tooltip x={xs[active]} width={width} estWidth={190}>
          <div class="tip-title">{fmtMonth(months[active])}</div>
          {series.map((s) => <TipRow key={s.key} color={s.color} label={s.label} value={formatCents(s.values[active] ?? 0)} />)}
          {line && <TipRow color={line.color ?? 'var(--ink)'} line label={line.label} value={formatCents(line.values[active] ?? 0, { sign: true })} strong />}
        </Tooltip>
      )}
      <Legend items={[
        ...series.map((s) => ({ key: s.key, label: s.label, color: s.color })),
        ...(line ? [{ key: '_line', label: line.label, color: line.color ?? 'var(--ink)', line: true }] : []),
      ]} />
      <table class="sr-only">
        <caption>{props.label}</caption>
        <thead><tr><th scope="col">Maand</th>{series.map((s) => <th key={s.key} scope="col">{s.label}</th>)}{line && <th scope="col">{line.label}</th>}</tr></thead>
        <tbody>
          {months.map((m, i) => (
            <tr key={m}><td>{fmtMonth(m)}</td>{series.map((s) => <td key={s.key}>{formatCents(s.values[i] ?? 0)}</td>)}{line && <td>{formatCents(line.values[i] ?? 0)}</td>}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
