// Monthly in/uit columns with an optional net line, all on one euro axis (kit.css "Bar chart (in/uit)").
// Quiet by design: income bars --pos at 70%, expense bars neutral (--bar-avail at 55%), the net line in the
// accent with a paper halo. The running (partial) month is drawn dashed and stays out of the net line and its
// scale: early in a month the salary is usually not in yet, so its "net so far" would dip misleadingly.
// Its figures are still in the tooltip and the data table. Each month is one hover/tap band.
// One or two exceptional months (a house sale next to ordinary months) do not set the scale: the axis ends just
// above the largest ordinary month and the exceptional bars run to the top of the plot with a break mark and, in
// the full chart, their value (charts/logic.ts outlierCap). Exact figures stay in the tooltip and the table.
import type { JSX } from 'preact';
import { formatCents } from '../../../../shared/money.ts';
import { useSize } from '../../hooks.ts';
import { fmtMonth, fmtMonthShort } from '../../lib/format.ts';
import { barPath, clamp, linePath, linear, nearestIndex, niceTicks, tightenLow, type Pt } from '../../lib/scale.ts';
import { labelWidth, Legend, Tooltip, TipRow, useScrub, type LegendItem, type SwatchKind } from './common.tsx';
import { outlierCap, trimTicks } from './logic.ts';

/** Space reserved below the plot for the one-line legend in fill mode. */
const LEGEND_H = 34;

export interface BarSeries {
  key: string;
  label: string;
  values: number[];
  /** 'in' (income) or 'out' (expenses): kit classes. Default from the key ('income' / 'expense'). */
  tone?: 'in' | 'out';
  /** Explicit fill for other series (no tone). */
  color?: string;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

function toneOf(s: BarSeries): 'in' | 'out' | null {
  return s.tone ?? (s.key === 'income' ? 'in' : s.key === 'expense' ? 'out' : null);
}

export function BarChart(props: {
  months: string[];                 // 'YYYY-MM'
  series: BarSeries[];              // positive magnitudes
  line?: { label: string; values: number[]; color?: string };
  label: string;
  /** Pixel height of the plot, or 'fill' to fit the (positioned) parent box minus the legend. */
  height?: number | 'fill';
  onSelect?: (month: string) => void;
  /** The last month is still running: dashed bars, kept out of the solid net line. */
  highlightLast?: boolean;
  /** Preview inside a report card: no scrubbing, tooltip or data table (the card is the link). */
  mini?: boolean;
  /** Show the legend (default true). */
  legend?: boolean;
}): JSX.Element {
  const { months, series, line } = props;
  const mini = !!props.mini;
  const [ref, size] = useSize<HTMLDivElement>();
  const width = size.width;
  const fill = props.height === 'fill';
  const showLegend = props.legend !== false;
  const h = props.height === 'fill' ? Math.max(160, size.height - (showLegend ? LEGEND_H : 0)) : props.height ?? 220;
  const n = months.length;
  const partial = !!props.highlightLast && n > 0;

  // Value axis: capped above the largest ordinary month when one or two months are far beyond the others.
  const monthMax = months.map((_, i) => Math.max(0, ...series.map((s) => s.values[i] ?? 0)));
  const cap = outlierCap(monthMax);
  let lo = 0;
  let hi = 0;
  for (const s of series) for (const v of s.values) { if (cap === null || v <= cap) hi = Math.max(hi, v); lo = Math.min(lo, v); }
  if (line) {
    line.values.forEach((v, i) => {
      // The running month stays out of the net line; an exceptional month's net is drawn within the capped axis.
      if ((partial && i === n - 1) || (cap !== null && monthMax[i] > cap)) return;
      hi = Math.max(hi, v);
      lo = Math.min(lo, v);
    });
  }
  if (cap !== null) hi = Math.max(hi, cap);
  let axis = tightenLow(niceTicks(lo, hi, h < 200 ? 2 : 3), lo);
  // The preview and a capped axis end just past the data instead of on a round tick far beyond it.
  if (h < 200 || cap !== null) axis = trimTicks(axis, lo, hi);
  const { ticks, min, max } = axis;
  /** Months with a bar that runs off the capped axis (drawn to the top with a break mark). */
  const cutMonths = months.map((_, i) => i).filter((i) => monthMax[i] > max);
  const tickLabels = ticks.map((t) => formatCents(t, { compact: true }));
  const mr = Math.max(...tickLabels.map(labelWidth)) + 12;
  // Room above the plot for the value of a cut bar (full chart only; the preview shows the mark alone).
  const mt = !mini && cutMonths.length > 0 ? 24 : 8;
  const mb = 26;
  const pw = Math.max(10, width - mr);
  const ph = Math.max(10, h - mt - mb);
  const band = n > 0 ? pw / n : pw;
  const gap = band >= 14 ? 2 : 1;
  const k = Math.max(1, series.length);
  const barW = Math.max(2, Math.min(16, (band * 0.68 - gap * (k - 1)) / k));
  const groupW = barW * k + gap * (k - 1);
  const y = linear(min, max, mt + ph, mt);
  const base = y(0);
  const xs = months.map((_, i) => band * i + band / 2);
  const [idx, handlers] = useScrub(mini ? [] : xs);
  const active = !mini && idx !== null && idx < n ? idx : null;
  const spansYears = n > 0 && months[0].slice(0, 4) !== months[n - 1].slice(0, 4);

  // x labels: every k-th month that fits (mini: quarters), always the last one, never two that collide.
  const every = mini ? Math.max(3, Math.ceil((n * 34) / pw)) : Math.max(1, Math.ceil((n * 38) / pw));
  const xLabel = (i: number) => (i % every === 0 && (n - 1 - i) * band >= 34) || i === n - 1;

  // Net line: from the first month with data through the last complete month (the open month is left out).
  let firstData = 0;
  while (firstData < n && series.every((s) => !s.values[firstData]) && !(line?.values[firstData])) firstData++;
  const linePts: Pt[] = line ? line.values.map((v, i) => [xs[i], y(clamp(v, min, max))]) : [];
  const lastSolid = partial ? n - 2 : n - 1;
  const solid = line ? linePts.slice(firstData, lastSolid + 1) : [];
  const endPt = solid.length > 0 ? solid[solid.length - 1] : null;
  const netLabel = line?.label ?? 'Netto';

  const legendItems: LegendItem[] = [
    ...series.map((s) => {
      const tone = toneOf(s);
      return { key: s.key, label: s.label, kind: (tone ?? undefined) as SwatchKind | undefined, color: tone ? undefined : s.color };
    }),
    ...(line ? [{ key: '_line', label: netLabel, kind: 'net' as const }] : []),
    ...(partial ? [{ key: '_part', label: `${fmtMonth(months[n - 1]).split(' ')[0]} loopt nog`, kind: 'part' as const }] : []),
    ...(!mini && cutMonths.length > 0 ? [{ key: '_cut', label: 'afgekapt', kind: 'cut' as const }] : []),
  ];

  // Values printed above cut bars: the month's largest bar, skipped when it would run into the previous label.
  const cutLabels: Array<{ i: number; x: number; text: string }> = [];
  if (!mini) {
    let edge = -Infinity;
    for (const i of cutMonths) {
      const text = formatCents(monthMax[i], { compact: true });
      const w = labelWidth(text);
      const x = clamp(xs[i], w / 2, Math.max(w / 2, pw - w / 2));
      if (x - w / 2 < edge + 6) continue;
      cutLabels.push({ i, x, text });
      edge = x + w / 2;
    }
  }
  const cutNote = cutMonths.length > 0
    ? ` Afgekapt op de as: ${cutMonths.map((i) => `${fmtMonth(months[i])} (tot ${formatCents(monthMax[i])})`).join(', ')}.`
    : '';

  const ariaLabel = mini
    ? `${props.label}${cutNote}`
    : `${props.label}.${cutNote} Gebruik de pijltjestoetsen om per maand te bekijken${props.onSelect ? ', Enter opent de maand' : ''}.`;
  const interactive = mini ? {} : {
    tabIndex: 0,
    ...handlers,
    onClick: (e: MouseEvent) => {
      // Use the click position: on touch the scrub state is already cleared by pointerup.
      if (!props.onSelect) return;
      const r = (e.currentTarget as Element).getBoundingClientRect();
      const i = nearestIndex(xs, e.clientX - r.left);
      if (i >= 0 && i < n) props.onSelect(months[i]);
    },
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' && active !== null && props.onSelect) props.onSelect(months[active]);
      else handlers.onKeyDown(e);
    },
    style: props.onSelect ? { cursor: 'pointer' } : undefined,
  };

  return (
    <div class={fill ? 'chart chart-fill' : 'chart'} ref={ref}>
      <svg width={width} height={h} class="chart-svg" role="img" aria-label={ariaLabel} {...interactive}>
        {ticks.map((t, i) => (
          <g key={t}>
            <line class="grid" x1={0} x2={pw} y1={y(t)} y2={y(t)} />
            <text class="amt y-tick" x={width} y={y(t)} dy="0.34em" text-anchor="end">{tickLabels[i]}</text>
          </g>
        ))}
        {active !== null && <rect class="band-hover" x={band * active} y={mt - 4} width={band} height={ph + 8} rx="6" />}
        {months.map((m, i) => {
          const gx = xs[i] - groupW / 2;
          const isPart = partial && i === n - 1;
          return (
            <g key={m}>
              {series.map((s, si) => {
                const v = s.values[i] ?? 0;
                if (!v) return null;
                const tone = toneOf(s);
                const cls = tone ? `bar-${tone}${isPart ? ' bar-part' : ''}` : isPart ? 'bar-part' : undefined;
                const bx = gx + si * (barW + gap);
                const isCut = v > max;
                return (
                  <g key={s.key}>
                    <path class={cls} d={barPath(bx, barW, isCut ? mt : y(v), base, Math.min(2, barW / 2))} fill={tone ? undefined : s.color} />
                    {/* break mark: a slanted paper gap near the top of a bar that runs off the axis */}
                    {isCut && <path class="bar-break" d={`M${r1(bx - 2)},${mt + 12}L${r1(bx + barW + 2)},${mt + 6}`} />}
                  </g>
                );
              })}
              {xLabel(i) && (
                <text class={`x-tick${active === i ? ' strong' : ''}`} x={Math.min(Math.max(xs[i], 12), pw - 12)} y={h - 7} text-anchor="middle">
                  {fmtMonthShort(m, !mini && spansYears && (m.slice(5, 7) === '01' || i === 0))}
                </text>
              )}
            </g>
          );
        })}
        {cutLabels.map((l) => (
          <text key={months[l.i]} class="amt cut-label" x={l.x} y={mt - 8} text-anchor="middle" aria-hidden="true">{l.text}</text>
        ))}
        {line && solid.length > 0 && (
          <g>
            <path class="net-halo" d={linePath(solid)} />
            {solid.length > 1 && <path class="net" d={linePath(solid)} />}
            {endPt && active === null && <circle class="net-dot is-solid" cx={endPt[0]} cy={endPt[1]} r="3" />}
            {active !== null && active >= firstData && active <= lastSolid && <circle class="net-dot is-solid" cx={linePts[active][0]} cy={linePts[active][1]} r="3.5" />}
          </g>
        )}
        {!mini && <rect class="hit" x={0} y={0} width={pw} height={h} fill="transparent" />}
      </svg>
      {active !== null && (
        <Tooltip x={xs[active]} width={width} estWidth={190}>
          <div class="tip-title">{fmtMonth(months[active])}{partial && active === n - 1 ? ' (loopt nog)' : ''}</div>
          {series.map((s) => {
            const tone = toneOf(s);
            return <TipRow key={s.key} kind={tone ?? undefined} color={tone ? undefined : s.color} label={s.label} value={formatCents(s.values[active] ?? 0)} />;
          })}
          {line && <TipRow kind="net" label={netLabel} value={formatCents(line.values[active] ?? 0, { sign: true })} strong />}
        </Tooltip>
      )}
      {showLegend && <Legend items={legendItems} />}
      {!mini && (
        <table class="sr-only">
          <caption>{props.label}</caption>
          <thead><tr><th scope="col">Maand</th>{series.map((s) => <th key={s.key} scope="col">{s.label}</th>)}{line && <th scope="col">{netLabel}</th>}</tr></thead>
          <tbody>
            {months.map((m, i) => (
              <tr key={m}><td>{fmtMonth(m)}</td>{series.map((s) => <td key={s.key}>{formatCents(s.values[i] ?? 0)}</td>)}{line && <td>{formatCents(line.values[i] ?? 0, { sign: true })}</td>}</tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
