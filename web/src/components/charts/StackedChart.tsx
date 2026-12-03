// Stacked area over time (net worth by account type or by account). Assets stack upward from 0,
// liabilities (negative balances) stack downward; a 2px ink line traces the net total.
import type { JSX } from 'preact';
import { formatCents, formatCentsShort } from '../../../../shared/money.ts';
import { useWidth } from '../../hooks.ts';
import { fmtDay, fmtMonthShort } from '../../lib/format.ts';
import { areaPath, linePath, linear, monthTickIndices, niceTicks, tightenLow, stackDiverging, type Pt } from '../../lib/scale.ts';
import { labelWidth, Legend, Tooltip, TipRow, useScrub } from './common.tsx';

export interface StackSeries { key: string; label: string; color: string; values: number[] }

export function StackedChart(props: { dates: string[]; series: StackSeries[]; label: string; height?: number }): JSX.Element {
  const { dates, series } = props;
  const [ref, width] = useWidth<HTMLDivElement>();
  const h = props.height ?? 260;
  const n = dates.length;
  const stacks = stackDiverging(series.map((s) => s.values));
  const totals = dates.map((_, i) => series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0));

  let lo = 0;
  let hi = 0;
  for (const st of stacks) for (const [a, b] of st) { lo = Math.min(lo, a, b); hi = Math.max(hi, a, b); }
  const { ticks, min, max } = tightenLow(niceTicks(lo, hi, 4), lo);
  const tickLabels = ticks.map((t) => formatCentsShort(t));
  const ml = Math.max(28, ...tickLabels.map(labelWidth)) + 8;
  const mr = 10;
  const mt = 10;
  const mb = 24;
  const pw = Math.max(10, width - ml - mr);
  const ph = Math.max(10, h - mt - mb);
  const x = linear(0, Math.max(1, n - 1), ml, ml + pw);
  const y = linear(min, max, mt + ph, mt);
  const xs = dates.map((_, i) => (n === 1 ? ml + pw / 2 : x(i)));
  const [idx, handlers] = useScrub(xs);
  const monthTicks = monthTickIndices(dates, Math.max(2, Math.floor(pw / 62)));
  const spansYears = n > 0 && dates[0].slice(0, 4) !== dates[n - 1].slice(0, 4);
  const active = idx !== null && idx < n ? idx : null;

  if (n < 2 || series.length === 0) {
    return <div class="chart-empty" style={{ height: `${h}px` }}>Nog te weinig gegevens voor een grafiek</div>;
  }

  return (
    <div class="chart" ref={ref}>
      <svg width={width} height={h} class="chart-svg" role="img" tabIndex={0}
        aria-label={`${props.label}. Gebruik de pijltjestoetsen om door de punten te lopen.`} {...handlers}>
        {ticks.map((t, i) => (
          <g key={t}>
            <line class={t === 0 ? 'axis-base' : 'grid'} x1={ml} x2={ml + pw} y1={y(t)} y2={y(t)} />
            <text class="axis-label y-tick" x={ml - 8} y={y(t)} dy="0.32em" text-anchor="end">{tickLabels[i]}</text>
          </g>
        ))}
        {monthTicks.map((i) => {
          const tx = xs[i];
          const anchor = tx < ml + 16 ? 'start' : tx > ml + pw - 16 ? 'end' : 'middle';
          return <text key={i} class="axis-label" x={tx} y={h - 6} text-anchor={anchor}>{fmtMonthShort(dates[i], spansYears && dates[i].slice(5, 7) === '01')}</text>;
        })}
        {series.map((s, si) => {
          const top: Pt[] = stacks[si].map(([, b], i) => [xs[i], y(b)]);
          const bottom: Pt[] = stacks[si].map(([a], i) => [xs[i], y(a)]);
          if (s.values.every((v) => v === 0)) return null;
          return <path key={s.key} d={areaPath(top, bottom)} fill={s.color} fill-opacity="0.78" stroke="var(--surface)" stroke-width="1" />;
        })}
        <path d={linePath(totals.map((t, i) => [xs[i], y(t)] as Pt))} fill="none" stroke="var(--ink)" stroke-width="2" stroke-linejoin="round" />
        {active !== null && (
          <g class="crosshair">
            <line x1={xs[active]} x2={xs[active]} y1={mt} y2={mt + ph} />
            <circle cx={xs[active]} cy={y(totals[active])} r="4.5" fill="var(--ink)" stroke="var(--surface)" stroke-width="2" />
          </g>
        )}
        <rect class="hit" x={ml} y={0} width={pw} height={h} fill="transparent" />
      </svg>
      {active !== null && (
        <Tooltip x={xs[active]} width={width} estWidth={200}>
          <div class="tip-title">{fmtDay(dates[active], dates[n - 1])}</div>
          <TipRow color="var(--ink)" line label="Totaal" value={formatCents(totals[active])} strong />
          {series
            .map((s) => ({ s, v: s.values[active] ?? 0 }))
            .filter((r) => r.v !== 0)
            .sort((a, b) => b.v - a.v)
            .slice(0, 8)
            .map(({ s, v }) => <TipRow key={s.key} color={s.color} label={s.label} value={formatCents(v)} />)}
        </Tooltip>
      )}
      <Legend items={[{ key: '_total', label: 'Totaal', color: 'var(--ink)', line: true }, ...series.filter((s) => s.values.some((v) => v !== 0)).map((s) => ({ key: s.key, label: s.label, color: s.color }))]} />
    </div>
  );
}
