// Categorieën: groups and categories (create, rename, colour, hide, delete).
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { CategoriesResponse, Category, CategoryGroup, CategoryKind } from '../../../shared/types.ts';
import { errorMessage, mutate, useQuery } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { Badge, Button, Card, ColorPicker, cx, Dot, EmptyState, ErrorState, Field, PageIntro, Sheet, SkeletonRows, Toggle } from '../components/ui.tsx';
import { CATEGORY_KIND_LABELS, PALETTE } from '../lib/labels.ts';
import { buildHash } from '../lib/route.ts';
import { Page } from '../page.tsx';
import { confirmDialog, toast } from '../state.ts';

type Editing =
  | { kind: 'category'; category: Category | null; groupId: number }
  | { kind: 'group'; group: CategoryGroup | null; groupKind: CategoryKind };

export function Categories(): JSX.Element {
  const q = useQuery<CategoriesResponse>('/api/categories');
  const [editing, setEditing] = useState<Editing | null>(null);
  const d = q.data;

  if (!d) return <Page>{q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <div class="card card-flush"><SkeletonRows rows={8} /></div>}</Page>;

  const kinds: CategoryKind[] = ['expense', 'income', 'transfer'];
  return (
    <Page>
      <div class={cx('stack', q.loading && 'is-refreshing')}>
        <PageIntro>Categorieën bepalen hoe je uitgaven en inkomsten in rapporten verschijnen. Verborgen categorieën blijven bestaan, maar staan niet meer in de keuzelijst.</PageIntro>
        {d.groups.length === 0 && (
          <EmptyState icon="tag" title="Nog geen categorieën" actions={<Button variant="primary" icon="plus" onClick={() => setEditing({ kind: 'group', group: null, groupKind: 'expense' })}>Groep toevoegen</Button>}>
            Begin met een groep, bijvoorbeeld “Wonen” of “Boodschappen”.
          </EmptyState>
        )}
        {kinds.map((k) => {
          const groups = d.groups.filter((g) => g.kind === k).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'nl'));
          if (groups.length === 0 && k === 'transfer') return null;
          return (
            <section key={k} class="stack-sm">
              <div class="section-head">
                <h2 class="section-title">{CATEGORY_KIND_LABELS[k]}</h2>
                <Button small icon="plus" onClick={() => setEditing({ kind: 'group', group: null, groupKind: k })}>Groep</Button>
              </div>
              {groups.map((g) => {
                const cats = d.categories.filter((c) => c.groupId === g.id).sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'nl'));
                return (
                  <Card
                    key={g.id}
                    title={g.name}
                    action={<button type="button" class="icon-btn" aria-label={`Groep ${g.name} bewerken`} onClick={() => setEditing({ kind: 'group', group: g, groupKind: g.kind })}><Icon name="edit" size={18} /></button>}
                    pad={false}
                  >
                    <ul class="cat-list">
                      {cats.map((c) => (
                        <li key={c.id}>
                          <button type="button" class={cx('cat-item', c.isHidden && 'is-hidden')} onClick={() => setEditing({ kind: 'category', category: c, groupId: g.id })}>
                            <Dot color={c.color} size={12} />
                            <span class="grow">{c.name}</span>
                            {c.isHidden && <Badge>verborgen</Badge>}
                            <Icon name="chevronRight" size={16} class="muted" />
                          </button>
                        </li>
                      ))}
                      <li>
                        <button type="button" class="cat-item cat-add" onClick={() => setEditing({ kind: 'category', category: null, groupId: g.id })}>
                          <Icon name="plus" size={16} /> <span class="grow">Categorie toevoegen</span>
                        </button>
                      </li>
                    </ul>
                  </Card>
                );
              })}
            </section>
          );
        })}
      </div>

      <Sheet
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing?.kind === 'group' ? (editing.group ? 'Groep bewerken' : 'Groep toevoegen') : editing?.category ? 'Categorie bewerken' : 'Categorie toevoegen'}
      >
        {editing?.kind === 'category' && (
          <CategoryForm key={editing.category?.id ?? `new-${editing.groupId}`} category={editing.category} groupId={editing.groupId} groups={d.groups} categories={d.categories} onDone={() => setEditing(null)} />
        )}
        {editing?.kind === 'group' && (
          <GroupForm key={editing.group?.id ?? `new-${editing.groupKind}`} group={editing.group} kind={editing.groupKind} isEmpty={!editing.group || !d.categories.some((c) => c.groupId === editing.group?.id)} onDone={() => setEditing(null)} />
        )}
      </Sheet>
    </Page>
  );
}

function CategoryForm(props: { category: Category | null; groupId: number; groups: CategoryGroup[]; categories: Category[]; onDone: () => void }): JSX.Element {
  const c = props.category;
  const [name, setName] = useState(c?.name ?? '');
  const [note, setNote] = useState(c?.note ?? '');
  const [deleting, setDeleting] = useState(false);
  const [reassignTo, setReassignTo] = useState('');
  const [groupId, setGroupId] = useState(c?.groupId ?? props.groupId);
  const [color, setColor] = useState<string | null>(c?.color ?? PALETTE[Math.floor(Math.random() * PALETTE.length)]);
  const [hidden, setHidden] = useState(c?.isHidden ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!name.trim()) { setError('Geef de categorie een naam'); return; }
    setBusy(true);
    setError(null);
    try {
      const body = { groupId, name: name.trim(), color: color ?? undefined, isHidden: hidden, note: note.trim() || null };
      if (c) await mutate('PATCH', `/api/categories/${c.id}`, body);
      else await mutate('POST', '/api/categories', body);
      toast(c ? 'Categorie opgeslagen' : 'Categorie toegevoegd', 'success');
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!c) return;
    const target = props.categories.find((x) => String(x.id) === reassignTo) ?? null;
    const ok = await confirmDialog({
      title: `${c.name} verwijderen?`,
      message: target
        ? `Transacties, toegewezen bedragen, regels (ook verdelingen) en het doel van ${c.name} gaan naar ${target.name}. Dit kun je niet ongedaan maken.`
        : 'Zonder verplaatsing gaat het beschikbare geld terug naar Klaar om toe te wijzen. Heeft de categorie transacties of toewijzingen, of zit hij in de verdeling van een regel, kies dan eerst waar ze heen moeten. Liever bewaren? Verberg de categorie dan.',
      confirmLabel: 'Verwijderen',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await mutate('DELETE', target ? `/api/categories/${c.id}?reassignTo=${target.id}` : `/api/categories/${c.id}`);
      toast(target ? `Categorie verwijderd; alles staat nu bij ${target.name}` : 'Categorie verwijderd', 'success');
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const kind = props.groups.find((g) => g.id === (c?.groupId ?? groupId))?.kind;
  const others = props.categories
    .filter((x) => x.id !== c?.id && (kind === undefined || x.kind === kind))
    .sort((a, b) => a.groupName.localeCompare(b.groupName, 'nl') || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'nl'));

  return (
    <form class="form" onSubmit={submit}>
      <Field label="Naam"><input class="input" value={name} maxLength={60} required autoFocus={!c} onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)} /></Field>
      <Field label="Groep">
        <select class="select" value={String(groupId)} onChange={(e) => setGroupId(Number((e.currentTarget as HTMLSelectElement).value))}>
          {props.groups.map((g) => <option key={g.id} value={String(g.id)}>{g.name} ({CATEGORY_KIND_LABELS[g.kind].toLowerCase()})</option>)}
        </select>
      </Field>
      <Field label="Kleur"><ColorPicker value={color} onChange={setColor} /></Field>
      <Toggle checked={hidden} onChange={setHidden} label="Verbergen" hint="Niet meer tonen in de keuzelijst" />
      <Field label="Notitie" hint="Zichtbaar bij de categorie in je budget">
        <textarea class="input" rows={2} maxLength={2000} value={note} placeholder="Bijvoorbeeld: inclusief cadeaus" onInput={(e) => setNote((e.currentTarget as HTMLTextAreaElement).value)} />
      </Field>
      {c && <a class="link small" href={buildHash('/transactions', { categoryId: c.id })}>Transacties in deze categorie bekijken <Icon name="chevronRight" size={14} /></a>}
      {c && deleting && (
        <div class="delete-panel">
          <Field label="Verplaats naar" hint="Transacties, toegewezen bedragen (per maand opgeteld), regels en het doel gaan naar deze categorie">
            <select class="select" value={reassignTo} onChange={(e) => setReassignTo((e.currentTarget as HTMLSelectElement).value)}>
              <option value="">Niet verplaatsen</option>
              {others.map((x) => <option key={x.id} value={String(x.id)}>{x.groupName} › {x.name}</option>)}
            </select>
          </Field>
          <div class="form-actions">
            <Button small onClick={() => setDeleting(false)}>Annuleren</Button>
            <Button small variant="danger" icon="trash" busy={busy} onClick={() => void remove()}>{c.name} verwijderen</Button>
          </div>
        </div>
      )}
      {error && <p class="field-error" role="alert">{error}</p>}
      <div class="form-actions form-actions-split">
        {c && !deleting && <Button variant="danger" icon="trash" onClick={() => setDeleting(true)}>Verwijderen</Button>}
        <span class="grow" />
        <Button type="submit" variant="primary" busy={busy}>{c ? 'Opslaan' : 'Toevoegen'}</Button>
      </div>
    </form>
  );
}

function GroupForm(props: { group: CategoryGroup | null; kind: CategoryKind; isEmpty: boolean; onDone: () => void }): JSX.Element {
  const g = props.group;
  const [name, setName] = useState(g?.name ?? '');
  const [kind, setKind] = useState<CategoryKind>(g?.kind ?? props.kind);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!name.trim()) { setError('Geef de groep een naam'); return; }
    setBusy(true);
    setError(null);
    try {
      if (g) await mutate('PATCH', `/api/category-groups/${g.id}`, { name: name.trim(), kind });
      else await mutate('POST', '/api/category-groups', { name: name.trim(), kind });
      toast(g ? 'Groep opgeslagen' : 'Groep toegevoegd', 'success');
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!g) return;
    const ok = await confirmDialog({ title: `Groep ${g.name} verwijderen?`, confirmLabel: 'Verwijderen', danger: true });
    if (!ok) return;
    try {
      await mutate('DELETE', `/api/category-groups/${g.id}`);
      toast('Groep verwijderd', 'success');
      props.onDone();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <form class="form" onSubmit={submit}>
      <Field label="Naam"><input class="input" value={name} maxLength={60} required autoFocus={!g} onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)} /></Field>
      <Field label="Soort" hint="Bepaalt of de categorieën als uitgave, inkomen of overboeking tellen">
        <select class="select" value={kind} onChange={(e) => setKind((e.currentTarget as HTMLSelectElement).value as CategoryKind)}>
          {(['expense', 'income', 'transfer'] as const).map((k) => <option key={k} value={k}>{CATEGORY_KIND_LABELS[k]}</option>)}
        </select>
      </Field>
      {error && <p class="field-error" role="alert">{error}</p>}
      <div class="form-actions form-actions-split">
        {g && (props.isEmpty
          ? <Button variant="danger" icon="trash" onClick={remove}>Verwijderen</Button>
          : <small class="muted">Een groep met categorieën kan niet worden verwijderd.</small>)}
        <span class="grow" />
        <Button type="submit" variant="primary" busy={busy}>{g ? 'Opslaan' : 'Toevoegen'}</Button>
      </div>
    </form>
  );
}
