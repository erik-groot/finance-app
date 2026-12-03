// Rekeningen: accounts grouped by type with balances and the net worth total; add-account form.
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { Account, AccountInput, AccountSummary, AccountType } from '../../../shared/types.ts';
import { errorMessage, mutate, useQuery } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { Amount, Button, Card, ColorPicker, cx, Disclosure, EmptyState, ErrorState, Field, LinkButton, Sheet, SkeletonRows, Toggle } from '../components/ui.tsx';
import { ACCOUNT_GROUPS, ACCOUNT_TYPE_LABELS } from '../lib/labels.ts';
import { Page } from '../page.tsx';
import { navigate, toast } from '../state.ts';
import { AccountLine } from './Dashboard.tsx';

export function Accounts(): JSX.Element {
  const q = useQuery<AccountSummary[]>('/api/accounts');
  const [adding, setAdding] = useState(false);
  const accounts = q.data;

  const addButton = <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>Rekening toevoegen</Button>;

  let body: JSX.Element;
  if (!accounts) {
    body = q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <div class="card card-flush"><SkeletonRows rows={5} /></div>;
  } else if (accounts.length === 0) {
    body = (
      <EmptyState
        icon="wallet"
        title="Nog geen rekeningen"
        actions={<><LinkButton href="#/import" variant="primary" icon="upload">CSV importeren</LinkButton><LinkButton href="#/settings/bank" icon="bank">Bank koppelen</LinkButton><Button icon="plus" onClick={() => setAdding(true)}>Handmatig toevoegen</Button></>}
      >
        Rekeningen worden automatisch aangemaakt bij een import of bankkoppeling. Voor bijvoorbeeld contant geld of een lening kun je er ook zelf een toevoegen.
      </EmptyState>
    );
  } else {
    const active = accounts.filter((a) => !a.isArchived);
    const archived = accounts.filter((a) => a.isArchived);
    const total = accounts.filter((a) => a.includeInNetWorth).reduce((s, a) => s + a.balanceCents, 0);
    body = (
      <div class={cx('stack', q.loading && 'is-refreshing')}>
        <Card class="total-card">
          <div class="total-line">
            <div>
              <div class="hero-label">Vermogen</div>
              <div class="hero-value hero-value-sm"><Amount cents={total} variant="balance" proportional /></div>
            </div>
            {addButton}
          </div>
        </Card>
        {ACCOUNT_GROUPS.map((g) => {
          const items = active.filter((a) => g.types.includes(a.type));
          if (items.length === 0) return null;
          const subtotal = items.filter((a) => a.includeInNetWorth).reduce((s, a) => s + a.balanceCents, 0);
          return (
            <Card key={g.title} title={g.title} action={<Amount cents={subtotal} variant="balance" class="card-total" />} pad={false}>
              <div class="acct-list">{items.map((a) => <AccountLine key={a.id} a={a} />)}</div>
            </Card>
          );
        })}
        {archived.length > 0 && (
          <Disclosure summary={`Gearchiveerd (${archived.length})`} icon="folder">
            <div class="acct-list">{archived.map((a) => <AccountLine key={a.id} a={a} />)}</div>
          </Disclosure>
        )}
      </div>
    );
  }

  return (
    <Page>
      {body}
      <Sheet open={adding} onClose={() => setAdding(false)} title="Rekening toevoegen">
        <AccountForm
          submitLabel="Toevoegen"
          onSubmit={async (input) => {
            const acc = await mutate<Account>('POST', '/api/accounts', input);
            setAdding(false);
            toast(`${acc.name} toegevoegd`, 'success');
            navigate(`#/accounts/${acc.id}`);
          }}
        />
      </Sheet>
    </Page>
  );
}

const TYPE_OPTIONS: AccountType[] = ['checking', 'savings', 'credit_card', 'investment', 'cash', 'loan', 'other'];

/** Create/edit form for an account. Throws from onSubmit are shown inline. */
export function AccountForm(props: { initial?: Account; submitLabel: string; onSubmit: (input: AccountInput) => Promise<void> }): JSX.Element {
  const a = props.initial;
  const [name, setName] = useState(a?.name ?? '');
  const [type, setType] = useState<AccountType>(a?.type ?? 'cash');
  const [iban, setIban] = useState(a?.iban ?? '');
  const [last4, setLast4] = useState(a?.cardLast4 ?? '');
  const [portfolio, setPortfolio] = useState(a?.portfolioNumber ?? '');
  const [color, setColor] = useState<string | null>(a?.color ?? null);
  const [inNetWorth, setInNetWorth] = useState(a?.includeInNetWorth ?? true);
  const [archived, setArchived] = useState(a?.isArchived ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!name.trim()) { setError('Geef de rekening een naam'); return; }
    setBusy(true);
    setError(null);
    const input: AccountInput = {
      name: name.trim(),
      type,
      iban: type === 'checking' || type === 'savings' ? iban.replace(/\s+/g, '').toUpperCase() || null : a?.iban ?? null,
      cardLast4: type === 'credit_card' ? last4.trim() || null : a?.cardLast4 ?? null,
      portfolioNumber: type === 'investment' ? portfolio.trim() || null : a?.portfolioNumber ?? null,
      color,
      includeInNetWorth: inNetWorth,
      isArchived: archived,
    };
    try {
      await props.onSubmit(input);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="form" onSubmit={submit}>
      <Field label="Naam"><input class="input" value={name} maxLength={80} required onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)} placeholder="Bijvoorbeeld: Spaarrekening" /></Field>
      <Field label="Soort">
        <select class="select" value={type} onChange={(e) => setType((e.currentTarget as HTMLSelectElement).value as AccountType)}>
          {TYPE_OPTIONS.map((t) => <option key={t} value={t}>{ACCOUNT_TYPE_LABELS[t]}</option>)}
        </select>
      </Field>
      {(type === 'checking' || type === 'savings') && (
        <Field label="IBAN" hint="Wordt gebruikt om imports en overboekingen aan deze rekening te koppelen">
          <input class="input mono" value={iban} maxLength={42} autoCapitalize="characters" autoComplete="off" spellcheck={false} onInput={(e) => setIban((e.currentTarget as HTMLInputElement).value)} placeholder="NL00 RABO 0123 4567 89" />
        </Field>
      )}
      {type === 'credit_card' && (
        <Field label="Laatste 4 cijfers van de kaart">
          <input class="input mono" value={last4} inputMode="numeric" maxLength={4} pattern="\d{4}" onInput={(e) => setLast4((e.currentTarget as HTMLInputElement).value)} placeholder="1234" />
        </Field>
      )}
      {type === 'investment' && (
        <Field label="Portefeuillenummer">
          <input class="input mono" value={portfolio} maxLength={40} onInput={(e) => setPortfolio((e.currentTarget as HTMLInputElement).value)} />
        </Field>
      )}
      <Field label="Kleur"><ColorPicker value={color} onChange={setColor} /></Field>
      <Toggle checked={inNetWorth} onChange={setInNetWorth} label="Meetellen in vermogen" />
      {a && <Toggle checked={archived} onChange={setArchived} label="Archiveren" hint="Verbergt de rekening uit lijsten; de historie blijft bewaard" />}
      {error && <p class="field-error" role="alert"><Icon name="alert" size={14} /> {error}</p>}
      <div class="form-actions">
        <Button type="submit" variant="primary" busy={busy}>{props.submitLabel}</Button>
      </div>
    </form>
  );
}
