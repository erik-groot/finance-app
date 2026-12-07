// "Verdeling" on an investment account: how the funds are spread over the world equity market next to a target
// (the market weights from marketcaps.site, or own percentages), and a calculator that splits a purchase so the
// account moves back to that target by buying only. The math lives in shared/allocation.ts.
import type { JSX } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import {
  buildAllocation, buyPlan, deviationPoints, fullRebalanceCents, MARKET_SEGMENTS, targetWeights, type Allocation, type AllocationSlice,
} from '../../../shared/allocation.ts';
import { parseEuroInput } from '../../../shared/money.ts';
import type { AllocationConfig, AllocationResponse, MarketBasis, MarketSegment, Position } from '../../../shared/types.ts';
import { errorMessage, mutate, useQuery } from '../api.ts';
import { centsToInput, fmtDateMedium, fmtPct, fmtRelativeTime, parseDecimalInput } from '../lib/format.ts';
import { toast } from '../state.ts';
import { Icon } from './icons.tsx';
import { Amount, Button, cx, EmptyState, ErrorState, Field, MoneyInput, Notice, Segmented, Sheet, SkeletonRows } from './ui.tsx';

const SEGMENT_LABELS: Record<MarketSegment, string> = {
  world: 'Wereld',
  emerging_markets: 'Opkomende markten',
  world_small_cap: 'Small caps',
};
const BASIS_LABELS: Record<MarketBasis, string> = {
  nt: 'Northern Trust-fondsen',
  msci: 'MSCI-indices',
};
const SOURCE_NAME = 'marketcaps.site';
const SOURCE_URL = 'https://www.marketcaps.site/';

const pct1 = (ratio: number): string => (ratio * 100).toLocaleString('nl-NL', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + '%';
const posName = (p: Position): string => p.name ?? p.isin;
const sliceName = (s: AllocationSlice): string => (s.positions.length === 1 ? posName(s.positions[0]) : SEGMENT_LABELS[s.segment]);

/** "0,7 procentpunt te laag" / "te hoog" / "op doel". */
function deviationText(weight: number, target: number): string {
  const points = deviationPoints(weight, target);
  if (points === 0) return 'op doel';
  return `${Math.abs(points).toLocaleString('nl-NL', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} procentpunt ${points < 0 ? 'te laag' : 'te hoog'}`;
}

function SourceLink(): JSX.Element {
  return <a class="link" href={SOURCE_URL} target="_blank" rel="noopener noreferrer">{SOURCE_NAME} <Icon name="external" size={12} /></a>;
}

export function AllocationSection(props: { positions: Position[] }): JSX.Element | null {
  const { positions } = props;
  const q = useQuery<AllocationResponse>('/api/investments/allocation');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const data = q.data;
  const allocation = useMemo(() => (data ? buildAllocation(positions, data.segments, data.config, data.market) : null), [positions, data]);

  // One fund has nothing to be weighed against.
  if (positions.length < 2) return null;

  const retry = async () => {
    setRetrying(true);
    try {
      const res = await mutate<AllocationResponse>('POST', '/api/investments/allocation/refresh');
      if (res.marketError) toast(res.marketError, 'error', { ms: 8000 });
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setRetrying(false);
    }
  };

  const market = data?.config.mode === 'market';
  const hasTargets = !!allocation && allocation.slices.length > 0 && allocation.slices.every((s) => s.target !== null);

  return (
    <div class="acct-section">
      <div class="section-head">
        <h2 class="section-title">Verdeling</h2>
        {data && <button type="button" class="section-link" onClick={() => setSettingsOpen(true)}>Instellen<Icon name="chevronRight" size={16} /></button>}
      </div>
      {!data || !allocation ? (
        q.error ? <ErrorState compact message={q.error} onRetry={q.reload} /> : <section class="card"><SkeletonRows rows={3} /></section>
      ) : allocation.slices.length === 0 ? (
        <section class="card">
          <EmptyState compact icon="pie" title="Nog geen verdeling" actions={<Button small onClick={() => setSettingsOpen(true)}>Fondsen indelen</Button>}>
            Geef per fonds aan welk deel van de aandelenmarkt het volgt. Dan zie je hier je verdeling naast de marktgewichten, en hoeveel je van elk fonds bijkoopt.
          </EmptyState>
        </section>
      ) : (
        <>
          {market && !data.market && (
            <Notice tone="warning" title="Marktgewichten ontbreken" action={<Button small icon="refresh" busy={retrying} onClick={retry}>Opnieuw proberen</Button>}>
              {data.marketError ?? 'De marktgewichten zijn nog niet opgehaald.'} Je kunt onder Instellen ook je eigen percentages invullen.
            </Notice>
          )}
          <section class="card alloc-card" aria-label="Verdeling over de fondsen">
            {allocation.slices.map((s) => <SliceRow key={s.segment} slice={s} market={market} scale={barScale(allocation)} />)}
          </section>
          <p class="list-foot">
            {market ? (
              data.market ? (
                <>
                  Marktgewichten van <SourceLink />, {data.config.basis === 'nt' ? 'Northern Trust-fondsen na ESG-uitsluitingen' : 'MSCI-indices zonder uitsluitingen'}
                  {data.market.dataDate ? `, cijfers van ${fmtDateMedium(data.market.dataDate)}` : ''}. Het streepje op de balk is het marktgewicht.
                  {data.marketError && ' Verversen lukte de laatste keer niet; dit zijn de laatst bekende gewichten.'}
                </>
              ) : <>De actuele verdeling staat op <SourceLink />.</>
            ) : 'Je eigen doelverdeling. Het streepje op de balk is het doel.'}
          </p>
          {allocation.missingPrice && <p class="list-foot">Een fonds heeft nog geen koers. De verdeling klopt pas als alle koersen er zijn.</p>}
          {hasTargets && allocation.totalCents > 0 && <BuyCalculator allocation={allocation} market={market} />}
        </>
      )}
      {data && <AllocationSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} data={data} positions={positions} />}
    </div>
  );
}

/** A bar is as long as the fund's share of its own target; the scale leaves room for the most overweight fund. */
function barScale(a: Allocation): number {
  let max = 1.25;
  for (const s of a.slices) if (s.target && s.target > 0) max = Math.max(max, Math.min(2, (s.weight / s.target) * 1.05));
  return max;
}

function SliceRow(props: { slice: AllocationSlice; market: boolean; scale: number }): JSX.Element {
  const { slice: s, scale } = props;
  const ratio = s.target && s.target > 0 ? s.weight / s.target : null;
  const several = s.positions.length > 1;
  return (
    <div class="alloc-row">
      <div class="alloc-line">
        <span class="row-title">{sliceName(s)}</span>
        <span class="row-trail alloc-nums">
          <span class="row-amt">{pct1(s.weight)}</span>
          {s.target !== null && <span class="row-note">{props.market ? 'markt' : 'doel'} {pct1(s.target)}</span>}
        </span>
      </div>
      {ratio !== null && (
        <div class="alloc-bar" aria-hidden="true" style={{ '--w': `${Math.min(100, (ratio / scale) * 100)}%`, '--t': `${(1 / scale) * 100}%` } as Record<string, string>}>
          <i />
          <b />
        </div>
      )}
      <p class="alloc-meta">
        {several ? s.positions.map(posName).join(' + ') : SEGMENT_LABELS[s.segment]}
        {s.target !== null && ` · ${deviationText(s.weight, s.target)}`}
      </p>
    </div>
  );
}

function BuyCalculator(props: { allocation: Allocation; market: boolean }): JSX.Element {
  const { allocation } = props;
  const [raw, setRaw] = useState('');
  const amount = parseEuroInput(raw);
  const valid = amount !== null && amount > 0;
  const plan = useMemo(() => (valid ? buyPlan(allocation, amount) : null), [allocation, amount, valid]);
  const full = useMemo(
    () => fullRebalanceCents(allocation.slices.map((s) => s.valueCents), allocation.slices.map((s) => s.target ?? 0)),
    [allocation],
  );
  const goal = props.market ? 'de marktverdeling' : 'je doelverdeling';

  return (
    <>
      <section class="card alloc-buy" aria-label="Bijkopen">
        <Field label="Bedrag om bij te kopen" error={raw.trim() !== '' && amount === null ? 'Vul een bedrag in, bijvoorbeeld 500 of 1.250,00' : null}>
          <MoneyInput value={raw} onInput={setRaw} />
        </Field>
        {full !== null && full > 0 && (
          <div class="quick-amts quick-amts-1" role="group" aria-label="Snel invullen">
            <button type="button" disabled={amount === full} onClick={() => setRaw(centsToInput(full))} aria-label={`Vul het bedrag in waarmee je precies op ${goal} uitkomt`}>
              <small>Precies op doel zonder te verkopen</small>
              <Amount cents={full} />
            </button>
          </div>
        )}
        {full === 0 && <p class="alloc-ok"><Icon name="check" size={15} strokeWidth={2.2} />Je zit precies op {goal}. Een nieuwe inleg wordt naar die verdeling gesplitst.</p>}
        {plan && (
          <div class="alloc-plan" role="list" aria-label="Zoveel koop je per fonds">
            {plan.map((r) => (
              <div class="alloc-plan-row" role="listitem" key={r.slice.segment}>
                <span class="row-main">
                  <span class="row-title">{sliceName(r.slice)}</span>
                  <span class="row-meta">
                    {r.buyCents === 0 ? 'Niet bijkopen · ' : ''}daarna {pct1(r.weightAfter)}
                    {r.slice.positions.length > 1 && r.buyCents > 0 ? ` · zelf verdelen over ${r.slice.positions.map(posName).join(' en ')}` : ''}
                  </span>
                </span>
                <Amount cents={r.buyCents} class={cx('row-amt', r.buyCents === 0 && 'alloc-zero')} />
              </div>
            ))}
          </div>
        )}
      </section>
      <p class="list-foot">
        Alleen kopen, niets verkopen: je inleg gaat eerst naar het fonds dat het verst onder zijn doel zit.
        {full !== null && valid && amount < full && ` Met dit bedrag kom je dichter bij ${goal}, maar nog niet precies erop.`}
        {full === null && ' Een fonds met doel 0% kan alleen door verkopen op doel komen.'}
      </p>
    </>
  );
}

// ---------- settings ----------

type SegmentChoice = MarketSegment | '';

function AllocationSheet(props: { open: boolean; onClose: () => void; data: AllocationResponse; positions: Position[] }): JSX.Element {
  return (
    <Sheet
      open={props.open}
      onClose={props.onClose}
      title="Verdeling"
      detent="large"
      action={<Button type="submit" form="alloc-form" variant="ink" size="sm">Gereed</Button>}
    >
      {props.open && <AllocationForm data={props.data} positions={props.positions} onClose={props.onClose} />}
    </Sheet>
  );
}

/** Own percentages as editable strings: the stored ones, else today's market weights, else empty. */
function initialManual(data: AllocationResponse): Record<MarketSegment, string> {
  const fmt = (n: number) => (Math.round(n * 10) / 10).toLocaleString('nl-NL', { maximumFractionDigits: 1, useGrouping: false });
  const fromMarket = targetWeights({ mode: 'market', basis: data.config.basis, manual: null }, data.market, MARKET_SEGMENTS);
  const out = {} as Record<MarketSegment, string>;
  for (const s of MARKET_SEGMENTS) {
    const v = data.config.manual ? data.config.manual[s] : fromMarket ? (fromMarket[s] ?? 0) * 100 : null;
    out[s] = v === null ? '' : fmt(v);
  }
  return out;
}

function AllocationForm(props: { data: AllocationResponse; positions: Position[]; onClose: () => void }): JSX.Element {
  const { data, positions } = props;
  const [mode, setMode] = useState<AllocationConfig['mode']>(data.config.mode);
  const [basis, setBasis] = useState<MarketBasis>(data.config.basis);
  const [manual, setManual] = useState(() => initialManual(data));
  const [choices, setChoices] = useState<Record<string, SegmentChoice>>(() => Object.fromEntries(positions.map((p) => [p.isin, data.segments[p.isin] ?? ''])));
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const held = MARKET_SEGMENTS.filter((s) => positions.some((p) => choices[p.isin] === s));
  // Listed like the section: by market part as saved (not as being edited, so rows stay put), then by name.
  const rank = (p: Position) => { const i = MARKET_SEGMENTS.indexOf(data.segments[p.isin]); return i < 0 ? MARKET_SEGMENTS.length : i; };
  const listed = [...positions].sort((a, b) => rank(a) - rank(b) || posName(a).localeCompare(posName(b), 'nl'));
  const preview = targetWeights({ mode: 'market', basis, manual: null }, data.market, held);
  const manualSum = held.reduce((sum, s) => sum + (parseDecimalInput(manual[s]) ?? 0), 0);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const res = await mutate<AllocationResponse>('POST', '/api/investments/allocation/refresh');
      toast(res.marketError ?? 'Marktgewichten zijn actueel', res.marketError ? 'error' : 'success', { ms: res.marketError ? 8000 : undefined });
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setRefreshing(false);
    }
  };

  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    const body: Record<string, unknown> = { mode, basis };
    if (mode === 'manual') {
      if (held.length === 0) { setError('Deel eerst je fondsen in'); return; }
      const values = {} as Record<MarketSegment, number>;
      for (const s of MARKET_SEGMENTS) {
        const v = held.includes(s) ? parseDecimalInput(manual[s]) : 0;
        if (v === null || v < 0 || v > 100) { setError(`Vul bij ${SEGMENT_LABELS[s]} een percentage van 0 tot 100 in`); return; }
        values[s] = v;
      }
      if (Math.abs(manualSum - 100) > 0.05) { setError(`De percentages zijn samen ${fmtPct(manualSum / 100, 1)}. Maak er 100% van.`); return; }
      body.manual = values;
    }
    const changed = positions.filter((p) => (data.segments[p.isin] ?? '') !== choices[p.isin]);
    if (changed.length > 0) body.segments = Object.fromEntries(changed.map((p) => [p.isin, choices[p.isin] || null]));
    setBusy(true);
    setError(null);
    try {
      await mutate('PATCH', '/api/investments/allocation', body);
      toast('Verdeling opgeslagen', 'success');
      props.onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="form" id="alloc-form" onSubmit={submit}>
      <div class="field">
        <span class="field-label">Doel</span>
        <Segmented<AllocationConfig['mode']>
          block
          label="Doel"
          value={mode}
          onChange={(v) => { setMode(v); setError(null); }}
          options={[{ value: 'market', label: 'Marktgewicht' }, { value: 'manual', label: 'Eigen verdeling' }]}
        />
      </div>

      {mode === 'market' ? (
        <>
          <Field label="Marktgewichten van" hint="Northern Trust-fondsen laten bedrijven weg om ESG-redenen, vooral bij small caps. Daardoor wegen ze anders dan de MSCI-indices zelf.">
            <select class="select" value={basis} onChange={(e) => setBasis((e.currentTarget as HTMLSelectElement).value as MarketBasis)}>
              <option value="nt">{BASIS_LABELS.nt}</option>
              <option value="msci">{BASIS_LABELS.msci}</option>
            </select>
          </Field>
          {preview && (
            <dl class="alloc-preview">
              {held.map((s) => <div key={s}><dt>{SEGMENT_LABELS[s]}</dt><dd>{pct1(preview[s] ?? 0)}</dd></div>)}
            </dl>
          )}
          <p class="hint alloc-source">
            {data.market ? (
              <>
                Bron: <SourceLink />
                {data.market.dataDate ? `, cijfers van ${fmtDateMedium(data.market.dataDate)}` : ''}, opgehaald {fmtRelativeTime(data.market.fetchedAt)}.
                De app kijkt elke werkdag of er nieuwe cijfers zijn.
              </>
            ) : <>Nog geen marktgewichten. {data.marketError}</>}
            {' '}
            <button type="button" class="link" disabled={refreshing} onClick={refresh}>{refreshing ? 'Bezig…' : 'Nu verversen'}</button>
          </p>
        </>
      ) : (
        <>
          {held.length === 0 ? <p class="hint">Deel hieronder eerst je fondsen in.</p> : (
            <div class="alloc-manual">
              {held.map((s) => (
                <Field key={s} label={SEGMENT_LABELS[s]}>
                  <span class="alloc-pct">
                    <input
                      class="input"
                      inputMode="decimal"
                      value={manual[s]}
                      onInput={(e) => { const v = (e.currentTarget as HTMLInputElement).value; setManual((m) => ({ ...m, [s]: v })); setError(null); }}
                    />
                    <span aria-hidden="true">%</span>
                  </span>
                </Field>
              ))}
            </div>
          )}
          {held.length > 0 && <p class="hint">Samen {fmtPct(manualSum / 100, 1)}. Ter vergelijking: de actuele marktgewichten staan op <SourceLink />.</p>}
        </>
      )}

      <h3 class="list-head alloc-funds">Fondsen</h3>
      {listed.map((p) => (
        <Field key={p.id} label={posName(p)} hint={<span class="mono">{p.isin}</span>}>
          <select class="select" value={choices[p.isin] ?? ''} onChange={(e) => { const v = (e.currentTarget as HTMLSelectElement).value as SegmentChoice; setChoices((c) => ({ ...c, [p.isin]: v })); setError(null); }}>
            {MARKET_SEGMENTS.map((s) => <option key={s} value={s}>{SEGMENT_LABELS[s]}</option>)}
            <option value="">Niet meenemen</option>
          </select>
        </Field>
      ))}
      <p class="hint">
        Wereld is ontwikkelde landen, grote en middelgrote bedrijven. Small caps zijn de kleine bedrijven in die landen. Fondsen in hetzelfde deel tellen
        samen; een fonds dat je niet meeneemt (obligaties bijvoorbeeld) blijft buiten de verdeling.
      </p>
      {error && <p class="field-error" role="alert">{error}</p>}
    </form>
  );
}
