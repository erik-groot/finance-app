// Regels: categorisation rules (own, learned, built-in) with hit counts, a create/edit form with a
// live "Test regel" preview, and "Regels opnieuw toepassen" over history. A rule either sets one category or
// splits matching transactions over several categories in % (docs/SPLITS.md).
import type { JSX } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import type { AccountSummary, CategoriesResponse, Category, Rule, RuleField, RuleInput, RuleOperator, RuleOrigin, RuleSplitLine, Transaction } from '../../../shared/types.ts';
import { errorMessage, mutate, request, useQuery } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import {
  emptyShares, fillShareRemainder, fmtPctEdit, fmtShare, nextKey, shareTotal, sharesFromRule, sharesToRuleSplit, type ShareDraft,
} from '../components/split/logic.ts';
import { TxRow } from '../components/tx.tsx';
import { Badge, Button, Card, cx, Dot, EmptyState, ErrorState, Field, IconButton, PageIntro, Segmented, Sheet, SkeletonRows, Spinner, Toggle } from '../components/ui.tsx';
import { useDebounced } from '../hooks.ts';
import { plural } from '../lib/format.ts';
import { RULE_FIELD_LABELS, RULE_OPERATOR_LABELS, RULE_ORIGIN_LABELS } from '../lib/labels.ts';
import { buildHash } from '../lib/route.ts';
import { fold, groupCategories } from '../lib/tx.ts';
import { Page } from '../page.tsx';
import { confirmDialog, navigate, toast } from '../state.ts';

type OriginFilter = 'all' | RuleOrigin;
const FIELDS: RuleField[] = ['merchant_key', 'counterparty_name', 'counterparty_iban', 'creditor_id', 'description', 'any_text'];
const OPERATORS: RuleOperator[] = ['contains', 'equals', 'starts_with', 'regex'];

export function Rules(props: { query: Record<string, string> }): JSX.Element {
  const origin: OriginFilter = props.query.origin === 'user' || props.query.origin === 'learned' || props.query.origin === 'seed' ? props.query.origin : 'all';
  const rules = useQuery<Rule[]>('/api/rules');
  const cats = useQuery<CategoriesResponse>('/api/categories');
  const accounts = useQuery<AccountSummary[]>('/api/accounts');
  const [search, setSearch] = useState('');
  const q = useDebounced(search, 150);
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  const [reapplying, setReapplying] = useState(false);

  const catById = useMemo(() => new Map((cats.data?.categories ?? []).map((c) => [c.id, c])), [cats.data]);
  const accById = useMemo(() => new Map((accounts.data ?? []).map((a) => [a.id, a])), [accounts.data]);

  const list = useMemo(() => {
    const all = rules.data ?? [];
    const needle = fold(q);
    return all
      .filter((r) => origin === 'all' || r.origin === origin)
      .filter((r) => !needle || fold(r.value).includes(needle) || fold(catById.get(r.categoryId ?? -1)?.name ?? '').includes(needle) || fold(r.setPayee ?? '').includes(needle)
        || (r.split ?? []).some((l) => fold(catById.get(l.categoryId)?.name ?? '').includes(needle)))
      .sort((a, b) => originRank(a.origin) - originRank(b.origin) || b.hitCount - a.hitCount || a.value.localeCompare(b.value, 'nl'));
  }, [rules.data, origin, q, catById]);

  const counts = useMemo(() => {
    const c = { all: 0, user: 0, learned: 0, seed: 0 };
    for (const r of rules.data ?? []) { c.all++; c[r.origin]++; }
    return c;
  }, [rules.data]);

  const reapply = async () => {
    const ok = await confirmDialog({
      title: 'Regels opnieuw toepassen?',
      message: 'Alle transacties die je niet zelf hebt gecategoriseerd worden opnieuw langs de regels gehaald. Handmatige keuzes blijven staan.',
      confirmLabel: 'Toepassen',
    });
    if (!ok) return;
    setReapplying(true);
    try {
      const res = await mutate<{ updated: number }>('POST', '/api/rules/reapply');
      toast(res.updated > 0 ? `${plural(res.updated, 'transactie', 'transacties')} bijgewerkt` : 'Alles was al up-to-date', 'success');
    } catch (err) {
      toast(errorMessage(err), 'error');
    } finally {
      setReapplying(false);
    }
  };

  return (
    <Page>
      <div class="stack">
        <PageIntro>
          Regels geven nieuwe transacties automatisch een categorie. Eigen regels gaan voor geleerde regels, en die gaan voor de standaardregels.
          Als je een transactie zelf een categorie geeft, leert de app daar een regel van.
        </PageIntro>
        <div class="toolbar">
          <Button variant="primary" icon="plus" onClick={() => setEditing('new')}>Nieuwe regel</Button>
          <Button icon="refresh" busy={reapplying} onClick={reapply}>Regels opnieuw toepassen</Button>
        </div>
        <div class="filters">
          <div class="search-field">
            <Icon name="search" size={18} />
            <input type="search" class="input" placeholder="Zoek op waarde of categorie" value={search} onInput={(e) => setSearch((e.currentTarget as HTMLInputElement).value)} aria-label="Regels zoeken" />
          </div>
          <Segmented<OriginFilter>
            small
            label="Herkomst"
            value={origin}
            onChange={(v) => navigate(buildHash('/settings/rules', { origin: v === 'all' ? undefined : v }), { replace: true })}
            options={[
              { value: 'all', label: `Alle (${counts.all})` },
              { value: 'user', label: `Eigen (${counts.user})` },
              { value: 'learned', label: `Geleerd (${counts.learned})` },
              { value: 'seed', label: `Standaard (${counts.seed})` },
            ]}
          />
        </div>
        {!rules.data ? (
          rules.error ? <ErrorState message={rules.error} onRetry={rules.reload} /> : <div class="card card-flush"><SkeletonRows rows={6} /></div>
        ) : list.length === 0 ? (
          <EmptyState icon="sparkle" title={rules.data.length === 0 ? 'Nog geen regels' : 'Geen regels gevonden'}>
            {rules.data.length === 0 ? 'Maak een regel aan, of geef transacties een categorie: de app leert dan vanzelf.' : 'Probeer een andere zoekterm of filter.'}
          </EmptyState>
        ) : (
          <Card pad={false}>
            <ul class="rule-list">
              {list.slice(0, 300).map((r) => {
                const cat = r.categoryId !== null ? catById.get(r.categoryId) : undefined;
                const acc = r.accountId !== null ? accById.get(r.accountId) : undefined;
                return (
                  <li key={r.id}>
                    <button type="button" class={cx('rule-row', !r.enabled && 'is-disabled')} onClick={() => setEditing(r)}>
                      <span class="grow rule-main">
                        <span class="rule-cond">
                          <span class="muted">{RULE_FIELD_LABELS[r.field]} {RULE_OPERATOR_LABELS[r.operator]}</span>{' '}
                          <strong class="rule-value">“{r.value}”</strong>
                        </span>
                        <span class="rule-result">
                          <Icon name="chevronRight" size={14} class="muted" />
                          {r.split && r.split.length > 0 ? <RuleSplitSummary split={r.split} catById={catById} /> : cat ? <><Dot color={cat.color} size={8} /> {cat.name}</> : r.markTransfer ? 'Overboeking' : r.setPayee ? 'Alleen naam' : <span class="muted">Geen categorie</span>}
                          {r.markTransfer && cat && <Badge tone="info">overboeking</Badge>}
                          {r.setPayee && <span class="muted"> · naam “{r.setPayee}”</span>}
                        </span>
                        <span class="rule-badges">
                          <Badge tone={r.origin === 'user' ? 'accent' : r.origin === 'learned' ? 'info' : 'neutral'}>{RULE_ORIGIN_LABELS[r.origin]}</Badge>
                          {r.direction && <Badge>{r.direction === 'in' ? 'alleen bij' : 'alleen af'}</Badge>}
                          {acc && <Badge>{acc.name}</Badge>}
                          {!r.enabled && <Badge tone="warning">uit</Badge>}
                        </span>
                      </span>
                      <span class="rule-hits" title="Aantal keer toegepast"><strong>{r.hitCount.toLocaleString('nl-NL')}</strong><small class="muted block">{r.hitCount === 1 ? 'keer' : 'keer'}</small></span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {list.length > 300 && <div class="card-foot muted small">De eerste 300 van {list.length} regels. Zoek om de lijst te verkleinen.</div>}
          </Card>
        )}
      </div>

      <Sheet open={editing !== null} onClose={() => setEditing(null)} title={editing === 'new' ? 'Nieuwe regel' : 'Regel bewerken'} wide>
        {editing !== null && (
          <RuleForm
            key={editing === 'new' ? 'new' : editing.id}
            rule={editing === 'new' ? null : editing}
            cats={cats.data}
            accounts={accounts.data ?? []}
            onDone={() => setEditing(null)}
          />
        )}
      </Sheet>
    </Page>
  );
}

function originRank(o: RuleOrigin): number {
  return o === 'user' ? 0 : o === 'learned' ? 1 : 2;
}

/** 'Gesplitst' plus every category with its share, for the rule list. */
function RuleSplitSummary(props: { split: RuleSplitLine[]; catById: Map<number, Category> }): JSX.Element {
  return (
    <>
      <span class="rule-split-label"><Icon name="layers" size={14} /> Gesplitst</span>
      {props.split.map((l, i) => {
        const c = props.catById.get(l.categoryId);
        return (
          <span class="rule-split-part" key={i}>
            <Dot color={c?.color} size={8} /> {c?.name ?? 'Onbekende categorie'} <span class="muted">{fmtShare(l.share)}</span>
          </span>
        );
      })}
    </>
  );
}

type RuleMode = 'category' | 'split';

function RuleForm(props: { rule: Rule | null; cats: CategoriesResponse | undefined; accounts: AccountSummary[]; onDone: () => void }): JSX.Element {
  const r = props.rule;
  const [field, setField] = useState<RuleField>(r?.field ?? 'merchant_key');
  const [operator, setOperator] = useState<RuleOperator>(r?.operator ?? 'contains');
  const [value, setValue] = useState(r?.value ?? '');
  const [direction, setDirection] = useState<'in' | 'out' | ''>(r?.direction ?? '');
  const [accountId, setAccountId] = useState<string>(r?.accountId ? String(r.accountId) : '');
  const [categoryId, setCategoryId] = useState<string>(r?.categoryId ? String(r.categoryId) : '');
  const [markTransfer, setMarkTransfer] = useState(r?.markTransfer ?? false);
  const [setPayee, setSetPayee] = useState(r?.setPayee ?? '');
  const [priority, setPriority] = useState(String(r?.priority ?? 0));
  const [enabled, setEnabled] = useState(r?.enabled ?? true);
  const [mode, setMode] = useState<RuleMode>(r?.split && r.split.length > 0 ? 'split' : 'category');
  const [shares, setShares] = useState<ShareDraft[]>(() => (r?.split && r.split.length > 0 ? sharesFromRule(r.split) : emptyShares()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<{ count: number; sample: Transaction[] } | null>(null);
  const [testing, setTesting] = useState(false);

  const groups = props.cats ? groupCategories(props.cats.groups, props.cats.categories, { includeId: categoryId ? Number(categoryId) : null }) : [];

  const input = (): RuleInput | null => {
    if (!value.trim()) { setError('Vul een waarde in'); return null; }
    if (operator === 'regex') {
      try { new RegExp(value); } catch { setError('Deze reguliere expressie is ongeldig'); return null; }
    }
    let split: RuleSplitLine[] | null = null;
    if (mode === 'split') {
      const res = sharesToRuleSplit(shares);
      if ('error' in res) { setError(res.error); return null; }
      split = res.split;
    } else if (!categoryId && !markTransfer && !setPayee.trim()) {
      setError('Kies een categorie, markeer als overboeking of geef een naam op');
      return null;
    }
    const prio = Number.parseInt(priority, 10);
    return {
      field,
      operator,
      value: value.trim(),
      direction: direction || null,
      accountId: accountId ? Number(accountId) : null,
      categoryId: mode === 'category' && categoryId ? Number(categoryId) : null,
      markTransfer: mode === 'category' ? markTransfer : false,
      setPayee: setPayee.trim() || null,
      priority: Number.isFinite(prio) ? prio : 0,
      enabled,
      split,
    };
  };

  const runTest = async () => {
    setError(null);
    const body = input();
    if (!body) return;
    setTesting(true);
    try {
      setTest(await request<{ count: number; sample: Transaction[] }>('/api/rules/test', { method: 'POST', body }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setTesting(false);
    }
  };

  const submit = async (e: Event) => {
    e.preventDefault();
    setError(null);
    const body = input();
    if (!body) return;
    setBusy(true);
    try {
      if (r) await mutate('PATCH', `/api/rules/${r.id}`, body);
      else await mutate('POST', '/api/rules', body);
      toast(r ? 'Regel opgeslagen' : 'Regel toegevoegd. Gebruik “Regels opnieuw toepassen” om hem ook op oudere transacties los te laten.', 'success', { ms: 5000 });
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!r) return;
    const ok = await confirmDialog({
      title: 'Regel verwijderen?',
      message: 'Transacties die door deze regel zijn ingedeeld gaan opnieuw langs de overige regels en kunnen hun categorie verliezen. Transacties die je zelf hebt ingedeeld blijven ongewijzigd.',
      confirmLabel: 'Verwijderen',
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await mutate<{ ok: true; updated?: number }>('DELETE', `/api/rules/${r.id}`);
      const n = res?.updated ?? 0;
      toast(n > 0 ? `Regel verwijderd, ${n} transactie(s) opnieuw ingedeeld` : 'Regel verwijderd', 'success');
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <form class="form" onSubmit={submit}>
      {r && r.origin !== 'user' && (
        <p class="muted small">{r.origin === 'learned' ? 'Deze regel is geleerd van een categorie die je zelf koos.' : 'Dit is een standaardregel.'} Na opslaan blijft de herkomst behouden.</p>
      )}
      <div class="form-row">
        <Field label="Als">
          <select class="select" value={field} onChange={(e) => setField((e.currentTarget as HTMLSelectElement).value as RuleField)}>
            {FIELDS.map((f) => <option key={f} value={f}>{RULE_FIELD_LABELS[f]}</option>)}
          </select>
        </Field>
        <Field label="Voorwaarde">
          <select class="select" value={operator} onChange={(e) => setOperator((e.currentTarget as HTMLSelectElement).value as RuleOperator)}>
            {OPERATORS.map((o) => <option key={o} value={o}>{RULE_OPERATOR_LABELS[o]}</option>)}
          </select>
        </Field>
      </div>
      <Field label="Waarde" hint={field === 'merchant_key' ? 'De herkende winkelnaam in kleine letters, bijvoorbeeld “albert heijn”' : field === 'counterparty_iban' ? 'IBAN zonder spaties' : undefined}>
        <input class={cx('input', (operator === 'regex' || field === 'counterparty_iban' || field === 'creditor_id') && 'mono')} value={value} maxLength={200} required onInput={(e) => setValue((e.currentTarget as HTMLInputElement).value)} />
      </Field>
      <div class="form-row">
        <Field label="Richting">
          <select class="select" value={direction} onChange={(e) => setDirection((e.currentTarget as HTMLSelectElement).value as 'in' | 'out' | '')}>
            <option value="">Bij en af</option>
            <option value="out">Alleen af (uitgaven)</option>
            <option value="in">Alleen bij (inkomsten)</option>
          </select>
        </Field>
        <Field label="Rekening">
          <select class="select" value={accountId} onChange={(e) => setAccountId((e.currentTarget as HTMLSelectElement).value)}>
            <option value="">Alle rekeningen</option>
            {props.accounts.map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
          </select>
        </Field>
      </div>
      <div class="field rule-mode">
        <span class="field-label">Dan</span>
        <Segmented<RuleMode>
          small
          label="Wat de regel doet"
          value={mode}
          onChange={(v) => { setMode(v); setError(null); setTest(null); }}
          options={[{ value: 'category', label: 'Categorie' }, { value: 'split', label: 'Splitsen' }]}
        />
      </div>
      {mode === 'category' ? (
        <>
          <Field label="Categorie">
            <select class="select" value={categoryId} onChange={(e) => setCategoryId((e.currentTarget as HTMLSelectElement).value)}>
              <option value="">Geen categorie instellen</option>
              {groups.map(({ group, categories }) => (
                <optgroup key={group.id} label={group.name}>
                  {categories.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
                </optgroup>
              ))}
            </select>
          </Field>
          <Toggle checked={markTransfer} onChange={setMarkTransfer} label="Markeren als overboeking" hint="Telt dan niet mee als inkomsten of uitgaven" />
        </>
      ) : (
        <ShareEditor cats={props.cats} shares={shares} onChange={(fn) => { setShares(fn); setError(null); }} />
      )}
      <Field label="Weergavenaam (optioneel)" hint="Vervangt de naam in lijsten, bijvoorbeeld “Huur”">
        <input class="input" value={setPayee} maxLength={200} onInput={(e) => setSetPayee((e.currentTarget as HTMLInputElement).value)} />
      </Field>
      <div class="form-row">
        <Field label="Prioriteit" hint="Hoger gaat voor bij gelijke regels">
          <input class="input" type="number" inputMode="numeric" value={priority} min={-100} max={100} onInput={(e) => setPriority((e.currentTarget as HTMLInputElement).value)} />
        </Field>
        <div class="field field-toggle"><Toggle checked={enabled} onChange={setEnabled} label="Actief" /></div>
      </div>

      <div class="rule-test">
        <Button icon="search" busy={testing} onClick={runTest}>Test regel</Button>
        {test && (
          <div class="rule-test-result">
            <p><strong>{plural(test.count, 'transactie', 'transacties')}</strong> {test.count === 1 ? 'voldoet' : 'voldoen'} aan deze regel.</p>
            {test.sample.length > 0 && <div class="tx-list tx-list-static">{test.sample.slice(0, 6).map((tx) => <TxRow key={tx.id} tx={tx} showDate />)}</div>}
          </div>
        )}
        {testing && !test && <Spinner />}
      </div>

      {error && <p class="field-error" role="alert">{error}</p>}
      <div class="form-actions form-actions-split">
        {r && <Button variant="danger" icon="trash" onClick={remove}>Verwijderen</Button>}
        <span class="grow" />
        <Button type="submit" variant="primary" busy={busy}>{r ? 'Opslaan' : 'Toevoegen'}</Button>
      </div>
    </form>
  );
}

/** Split template lines: a category plus a share in % (2 decimals). The total must be exactly 100,00%. */
function ShareEditor(props: {
  cats: CategoriesResponse | undefined;
  shares: ShareDraft[];
  onChange: (update: (prev: ShareDraft[]) => ShareDraft[]) => void;
}): JSX.Element {
  const { shares } = props;
  const total = shareTotal(shares);
  const ok = total === 10_000;
  const set = (key: number, patch: Partial<ShareDraft>) => props.onChange((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  // Splits only use expense and income categories (transfer categories are refused by the server).
  const groupsFor = (includeId: number | null) => (props.cats
    ? groupCategories(props.cats.groups, props.cats.categories, { includeId }).filter((g) => g.group.kind !== 'transfer')
    : []);
  return (
    <div class="share-editor">
      <span class="field-label">Verdeling in %</span>
      <ol class="share-lines">
        {shares.map((l, i) => (
          <li class="share-line" key={l.key}>
            <select
              class="select"
              value={l.categoryId !== null ? String(l.categoryId) : ''}
              aria-label={`Categorie regel ${i + 1}`}
              onChange={(e) => { const v = (e.currentTarget as HTMLSelectElement).value; set(l.key, { categoryId: v ? Number(v) : null }); }}
            >
              <option value="">Kies categorie</option>
              {groupsFor(l.categoryId).map(({ group, categories }) => (
                <optgroup key={group.id} label={group.name}>
                  {categories.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
                </optgroup>
              ))}
            </select>
            <span class="share-pct">
              <input
                class="input"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0,00"
                value={l.raw}
                aria-label={`Aandeel regel ${i + 1} in procent`}
                onInput={(e) => set(l.key, { raw: (e.currentTarget as HTMLInputElement).value })}
              />
              <span class="share-suffix" aria-hidden="true">%</span>
            </span>
            <IconButton icon="x" label={`Regel ${i + 1} verwijderen`} class="split-remove" disabled={shares.length <= 1} onClick={() => props.onChange((ls) => ls.filter((x) => x.key !== l.key))} />
          </li>
        ))}
      </ol>
      <div class="share-foot">
        <Button small icon="plus" onClick={() => props.onChange((ls) => [...ls, { key: nextKey(ls), categoryId: null, raw: '' }])}>Regel</Button>
        <span class="grow" />
        {!ok && shares.length > 0 && <button type="button" class="link small" onClick={() => props.onChange(fillShareRemainder)}>Verdeel rest</button>}
        <span class={cx('share-total', ok ? 'is-ok' : 'is-off')} role="status" aria-live="polite">
          <Icon name={ok ? 'checkCircle' : 'alert'} size={15} /> Totaal {fmtPctEdit(total)}%
        </span>
      </div>
      <small class="hint">Elke transactie die aan de regel voldoet wordt in deze verhouding verdeeld; een overgebleven cent gaat naar de laatste regel. Handmatige splitsingen blijven staan.</small>
    </div>
  );
}
