// Target editor: "Nodig voor uitgaven" (weekly / monthly / yearly / custom, set aside or refill) or
// "Saldo bereiken van" (optional date). Shows the resulting label live and offers the server's suggestion.
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { Target, TargetBehavior, TargetCadence, TargetInput, TargetSuggestion, TargetType } from '../../../../shared/types.ts';
import { addMonths, lastDayOfMonth, monthOf } from '../../../../shared/dates.ts';
import { errorMessage } from '../../api.ts';
import { confirmDialog, today, toast } from '../../state.ts';
import { Icon } from '../icons.tsx';
import { Button, cx, Field, Segmented, Toggle } from '../ui.tsx';
import { deleteTarget, saveTarget } from './actions.ts';
import { centsToEdit, describeTarget, evalAmountExpression, targetError } from './logic.ts';
import { AmountInput, AmtText } from './parts.tsx';

const WEEKDAY_CHIPS: Array<{ day: number; label: string }> = [
  { day: 1, label: 'ma' }, { day: 2, label: 'di' }, { day: 3, label: 'wo' }, { day: 4, label: 'do' },
  { day: 5, label: 'vr' }, { day: 6, label: 'za' }, { day: 0, label: 'zo' },
];

interface FormState {
  type: TargetType;
  cadence: TargetCadence;
  behavior: TargetBehavior;
  amount: string;
  day: number | null;
  dueDate: string;
  repeat: boolean;
  everyN: string;
  balanceDated: boolean;
}

function defaultDue(monthsAhead: number): string {
  return lastDayOfMonth(addMonths(monthOf(today.value), monthsAhead));
}

function fromInput(t: TargetInput | null): FormState {
  return {
    type: t?.type ?? 'need',
    cadence: t?.cadence ?? 'monthly',
    behavior: t?.behavior ?? 'set_aside',
    amount: t && t.amountCents > 0 ? centsToEdit(t.amountCents) : '',
    day: t?.day ?? (t?.cadence === 'weekly' ? 1 : null),
    dueDate: t?.dueDate ?? defaultDue(t?.type === 'balance' ? 6 : 11),
    repeat: t?.repeat ?? true,
    everyN: String(t?.everyN && t.everyN > 0 ? t.everyN : 6),
    balanceDated: t?.type === 'balance' && !!t.dueDate,
  };
}

function toInput(f: FormState): TargetInput {
  const amountCents = evalAmountExpression(f.amount) ?? 0;
  if (f.type === 'balance') return { type: 'balance', amountCents, dueDate: f.balanceDated ? f.dueDate || null : null };
  const dated = f.cadence === 'yearly' || f.cadence === 'custom';
  return {
    type: 'need',
    cadence: f.cadence,
    behavior: f.behavior,
    amountCents,
    day: f.cadence === 'weekly' ? (f.day ?? 1) : f.cadence === 'monthly' ? f.day : null,
    dueDate: dated ? f.dueDate || null : null,
    repeat: dated ? f.repeat : true,
    everyN: f.cadence === 'custom' ? Math.round(Number(f.everyN)) : f.cadence === 'yearly' ? 12 : 1,
  };
}

export function TargetEditor(props: {
  categoryId: number;
  categoryName: string;
  target: Target | null;
  /** Prefill for a new target (e.g. an accepted suggestion). */
  initial?: TargetInput | null;
  suggestion?: TargetSuggestion | null;
  onDone: () => void;
  onCancel: () => void;
}): JSX.Element {
  const [f, setF] = useState<FormState>(() => fromInput(props.initial ?? props.target));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<FormState>) => setF((s) => ({ ...s, ...patch }));
  const input = toInput(f);
  const problem = targetError(input);
  const s = props.suggestion;

  const submit = async (e?: Event) => {
    e?.preventDefault();
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError(null);
    try {
      await saveTarget(props.categoryId, input);
      toast(`Doel voor ${props.categoryName} opgeslagen`, 'success');
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const ok = await confirmDialog({ title: 'Doel verwijderen?', message: `${props.categoryName} krijgt geen doel meer. Het toegewezen geld blijft staan.`, confirmLabel: 'Verwijderen', danger: true });
    if (!ok) return;
    setBusy(true);
    try {
      await deleteTarget(props.categoryId);
      toast('Doel verwijderd', 'success');
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="form target-editor" onSubmit={submit}>
      {s && (
        <div class="suggestion">
          <Icon name="sparkle" size={18} />
          <div class="grow">
            <div><strong>Voorstel:</strong> <AmtText text={describeTarget(s.suggested)} /></div>
            <small class="hint"><AmtText text={s.reason} /></small>
          </div>
          <Button small onClick={() => { setF(fromInput(s.suggested)); setError(null); }}>Gebruiken</Button>
        </div>
      )}
      <Segmented<TargetType>
        label="Soort doel"
        value={f.type}
        onChange={(type) => set({ type })}
        options={[{ value: 'need', label: 'Nodig voor uitgaven' }, { value: 'balance', label: 'Saldo bereiken van' }]}
      />
      {f.type === 'need' && (
        <Segmented<TargetCadence>
          small
          label="Hoe vaak"
          value={f.cadence}
          onChange={(cadence) => set({ cadence, day: cadence === 'weekly' ? (f.day != null && f.day <= 6 ? f.day : 1) : cadence === 'monthly' ? null : f.day })}
          options={[{ value: 'weekly', label: 'Wekelijks' }, { value: 'monthly', label: 'Maandelijks' }, { value: 'yearly', label: 'Jaarlijks' }, { value: 'custom', label: 'Aangepast' }]}
        />
      )}
      <Field label={f.type === 'balance' ? 'Saldo van' : f.cadence === 'weekly' ? 'Bedrag per week' : f.cadence === 'monthly' ? 'Bedrag per maand' : f.cadence === 'yearly' ? 'Bedrag per jaar' : 'Bedrag per periode'}>
        <AmountInput value={f.amount} onInput={(amount) => set({ amount })} label="Bedrag" />
      </Field>

      {f.type === 'need' && f.cadence === 'weekly' && (
        <div class="field">
          <span class="field-label">Elke week op</span>
          <div class="weekday-picker" role="radiogroup" aria-label="Dag van de week">
            {WEEKDAY_CHIPS.map((w) => (
              <button type="button" key={w.day} role="radio" aria-checked={f.day === w.day ? 'true' : 'false'} class={cx('weekday', f.day === w.day && 'is-active')} onClick={() => set({ day: w.day })}>{w.label}</button>
            ))}
          </div>
        </div>
      )}
      {f.type === 'need' && f.cadence === 'monthly' && (
        <Field label="Nodig op">
          <select class="select" value={f.day === null ? '' : String(f.day)} onChange={(e) => { const v = (e.currentTarget as HTMLSelectElement).value; set({ day: v === '' ? null : Number(v) }); }}>
            <option value="">Laatste dag van de maand</option>
            {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => <option key={d} value={String(d)}>de {d}e</option>)}
          </select>
        </Field>
      )}
      {f.type === 'need' && (f.cadence === 'yearly' || f.cadence === 'custom') && (
        <>
          {f.cadence === 'custom' && (
            <Field label="Elke … maanden">
              <input class="input" type="number" inputMode="numeric" min={1} max={120} value={f.everyN} onInput={(e) => set({ everyN: (e.currentTarget as HTMLInputElement).value })} />
            </Field>
          )}
          <Field label="Vervaldatum" hint="De datum waarop het hele bedrag klaar moet staan">
            <input class="input" type="date" value={f.dueDate} onInput={(e) => set({ dueDate: (e.currentTarget as HTMLInputElement).value })} />
          </Field>
          <Toggle checked={f.repeat} onChange={(repeat) => set({ repeat })} label="Herhalen" hint={f.cadence === 'yearly' ? 'Na de vervaldatum begint een nieuw jaar' : 'Na de vervaldatum begint een nieuwe periode'} />
        </>
      )}
      {f.type === 'need' && (
        <div class="field">
          <span class="field-label">Volgende periode</span>
          <div class="option-cards" role="radiogroup" aria-label="Volgende periode">
            {([
              ['set_aside', 'Elke keer opnieuw opzij zetten', 'Het volle bedrag komt er elke periode bij, ook als er nog geld over is'],
              ['refill', 'Aanvullen tot', 'Wat er nog staat telt mee: je vult aan tot het bedrag'],
            ] as Array<[TargetBehavior, string, string]>).map(([v, label, hint]) => (
              <button type="button" key={v} role="radio" aria-checked={f.behavior === v ? 'true' : 'false'} class={cx('option-card', f.behavior === v && 'is-active')} onClick={() => set({ behavior: v })}>
                <span class="option-card-radio" aria-hidden="true" />
                <span><span class="block">{label}</span><small class="hint">{hint}</small></span>
              </button>
            ))}
          </div>
        </div>
      )}
      {f.type === 'balance' && (
        <>
          <Toggle checked={f.balanceDated} onChange={(balanceDated) => set({ balanceDated })} label="Vóór een datum" hint="Zonder datum vraagt dit doel niets per maand; het kleurt groen zodra er geld in staat" />
          {f.balanceDated && (
            <Field label="Bereiken vóór"><input class="input" type="date" value={f.dueDate} onInput={(e) => set({ dueDate: (e.currentTarget as HTMLInputElement).value })} /></Field>
          )}
        </>
      )}

      <p class="target-preview" aria-live="polite"><Icon name="target" size={18} /> <span><AmtText text={describeTarget(input)} /></span></p>
      {error && <p class="field-error" role="alert"><Icon name="alert" size={14} /> {error}</p>}
      <div class="form-actions form-actions-split">
        {props.target && <Button variant="danger" small icon="trash" onClick={remove} disabled={busy}>Doel verwijderen</Button>}
        <span class="grow" />
        <Button small onClick={props.onCancel}>Annuleren</Button>
        <Button small type="submit" variant="primary" busy={busy}>Opslaan</Button>
      </div>
    </form>
  );
}
