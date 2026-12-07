// Categorieën (DESIGN.md §6 grouped list): groups in stored order, each a grouped card of categories with their
// emoji on a calm tint (CategoryTile). Edit sheets confirm with "Gereed" in the header; the colour picker shows
// every stored colour as its calm fill. Names render exactly as stored (the leading emoji moves into the tile).
import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import type { CategoriesResponse, Category, CategoryGroup, CategoryKind } from '../../../shared/types.ts';
import { errorMessage, mutate, useQuery } from '../api.ts';
import { CategoryTile, categoryLabel } from '../components/CategoryTile.tsx';
import { Icon } from '../components/icons.tsx';
import { Button, cx, EmptyState, ErrorState, Field, Sheet, SkeletonRows, Toggle } from '../components/ui.tsx';
import { calmCategoryColor } from '../lib/colors.ts';
import { plural } from '../lib/format.ts';
import { CATEGORY_KIND_LABELS, PALETTE } from '../lib/labels.ts';
import { buildHash } from '../lib/route.ts';
import { hueName, swatchOptions } from '../lib/swatches.ts';
import { Page, ToolbarMenu, usePageHeader } from '../page.tsx';
import { confirmDialog, toast } from '../state.ts';

type Editing =
  | { kind: 'category'; category: Category | null; groupId: number }
  | { kind: 'group'; group: CategoryGroup | null; groupKind: CategoryKind };

const FORM_ID = 'category-sheet-form';
const KIND_WORD: Record<CategoryKind, string> = { expense: 'uitgaven', income: 'inkomen', transfer: 'overboekingen' };
const KIND_STEM: Record<CategoryKind, string> = { expense: 'uitgave', income: 'inkom', transfer: 'overboek' };
/** True when the stored group name already says its kind ("Inkomsten"), so the header does not repeat it. */
const namesKind = (name: string, kind: CategoryKind) => name.toLowerCase().includes(KIND_STEM[kind]);

const byOrder = <T extends { sortOrder: number; name: string }>(a: T, b: T) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'nl');

export function Categories(): JSX.Element {
  const q = useQuery<CategoriesResponse>('/api/categories');
  const [editing, setEditing] = useState<Editing | null>(null);
  const d = q.data;
  const groups = d ? [...d.groups].sort(byOrder) : [];
  const hidden = d ? d.categories.filter((c) => c.isHidden).length : 0;

  usePageHeader({
    title: 'Categorieën',
    subtitle: d && d.categories.length > 0
      ? `${plural(d.categories.length, 'categorie', 'categorieën')} in ${plural(groups.length, 'groep', 'groepen')}${hidden > 0 ? ` · ${hidden} verborgen` : ''}`
      : undefined,
    actions: (
      <ToolbarMenu
        label="Menu: groep toevoegen"
        items={[{ label: 'Groep toevoegen', icon: 'plus', onSelect: () => setEditing({ kind: 'group', group: null, groupKind: 'expense' }) }]}
      />
    ),
  });

  const isNew = editing?.kind === 'group' ? !editing.group : !editing?.category;
  const sheetTitle = editing?.kind === 'group' ? (editing.group ? 'Groep' : 'Nieuwe groep') : editing?.category ? 'Categorie' : 'Nieuwe categorie';

  return (
    <Page>
      {!d ? (
        q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : <section class="card"><SkeletonRows rows={8} /></section>
      ) : groups.length === 0 ? (
        <section class="card">
          <EmptyState icon="tag" title="Nog geen categorieën" actions={<Button variant="primary" icon="plus" onClick={() => setEditing({ kind: 'group', group: null, groupKind: 'expense' })}>Groep toevoegen</Button>}>
            Begin met een groep, bijvoorbeeld “Wonen” of “Boodschappen”.
          </EmptyState>
        </section>
      ) : (
        <div class={cx('cat-page', q.loading && 'is-refreshing')}>
          {groups.map((g) => {
            const cats = d.categories.filter((c) => c.groupId === g.id).sort(byOrder);
            return (
              <div class="cat-group" key={g.id}>
                <div class="list-head-row">
                  <h2 class="list-head">
                    {g.name}
                    {g.kind !== 'expense' && !namesKind(g.name, g.kind) && <span class="list-head-meta"> · {KIND_WORD[g.kind]}</span>}
                  </h2>
                  <button type="button" class="list-link hit" aria-label={`Groep ${g.name} wijzigen`} onClick={() => setEditing({ kind: 'group', group: g, groupKind: g.kind })}>Wijzigen</button>
                </div>
                <section class="card list">
                  {cats.map((c) => (
                    <button type="button" key={c.id} class={cx('lrow cat-row', c.isHidden && 'is-hidden')} onClick={() => setEditing({ kind: 'category', category: c, groupId: g.id })}>
                      <CategoryTile name={c.name} color={c.color} size={28} class="lrow-tile" />
                      <span class="lrow-title">{categoryLabel(c.name)}</span>
                      {c.isHidden && <span class="lrow-value"><Icon name="eyeOff" size={15} /> Verborgen</span>}
                      <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" size={18} /></span>
                    </button>
                  ))}
                  <button type="button" class="lrow lrow-add" onClick={() => setEditing({ kind: 'category', category: null, groupId: g.id })}>
                    <span class="tile lrow-tile tile-add" aria-hidden="true"><Icon name="plus" size={18} /></span>
                    <span class="lrow-title">Categorie toevoegen</span>
                  </button>
                </section>
              </div>
            );
          })}
          <p class="list-foot cat-foot">
            Categorieën bepalen hoe je uitgaven en inkomsten in je budget en rapporten verschijnen. Verborgen categorieën blijven bestaan, maar staan niet meer in de keuzelijst.
          </p>
        </div>
      )}

      <Sheet
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={sheetTitle}
        detent="large"
        action={<Button type="submit" variant="ink" size="sm" form={FORM_ID}>{isNew ? 'Voeg toe' : 'Gereed'}</Button>}
      >
        {editing?.kind === 'category' && d && (
          <CategoryForm key={editing.category?.id ?? `new-${editing.groupId}`} category={editing.category} groupId={editing.groupId} groups={d.groups} categories={d.categories} onDone={() => setEditing(null)} />
        )}
        {editing?.kind === 'group' && d && (
          <GroupForm key={editing.group?.id ?? `new-${editing.groupKind}`} group={editing.group} kind={editing.groupKind} isEmpty={!editing.group || !d.categories.some((c) => c.groupId === editing.group?.id)} onDone={() => setEditing(null)} />
        )}
      </Sheet>
    </Page>
  );
}

// ---------- colour picker (calm) ----------

/**
 * Colour choice shown calmly: every swatch is the stored colour's calm chart fill (light/dark), never the raw hex.
 * The current colour comes first when it is not in the palette.
 */
export function CalmColorPicker(props: { value: string | null; onChange: (c: string) => void; labelledBy?: string; label?: string }): JSX.Element {
  const options = swatchOptions(props.value, PALETTE);
  const cur = props.value?.toLowerCase() ?? null;
  return (
    <div class="calm-swatches" role="radiogroup" aria-labelledby={props.labelledBy} aria-label={props.labelledBy ? undefined : props.label ?? 'Kleur'}>
      {options.map((c) => {
        const calm = calmCategoryColor(c);
        const on = cur === c;
        const style: Record<string, string> = calm ? { '--sw-l': calm.light.fill, '--sw-d': calm.dark.fill } : { background: c };
        return (
          <button
            type="button"
            key={c}
            role="radio"
            aria-checked={on ? 'true' : 'false'}
            aria-label={hueName(c)}
            title={hueName(c)}
            class={cx('calm-swatch', on && 'is-on')}
            style={style}
            onClick={() => props.onChange(c)}
          >
            {on && <Icon name="check" size={16} strokeWidth={2.6} />}
          </button>
        );
      })}
    </div>
  );
}

// ---------- forms ----------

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
  const group = props.groups.find((g) => g.id === groupId);

  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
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
  const label = categoryLabel(name.trim());

  return (
    <form class="form cat-form" id={FORM_ID} onSubmit={submit} aria-busy={busy ? 'true' : undefined}>
      <div class="sheet-hero cat-hero" aria-hidden="true">
        <CategoryTile name={name.trim() || '?'} color={color} size={44} />
        <h3 class="sh-name">{label || 'Nieuwe categorie'}</h3>
        {group && <p class="sh-sub">{group.name}</p>}
      </div>
      <Field label="Naam" hint="Begin met een emoji, dan komt die in het tegeltje">
        <input class="input" value={name} maxLength={60} required autoFocus={!c} onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)} placeholder="🛒 Boodschappen" />
      </Field>
      <Field label="Groep">
        <select class="select" value={String(groupId)} onChange={(e) => setGroupId(Number((e.currentTarget as HTMLSelectElement).value))}>
          {[...props.groups].sort(byOrder).map((g) => <option key={g.id} value={String(g.id)}>{g.name} ({CATEGORY_KIND_LABELS[g.kind].toLowerCase()})</option>)}
        </select>
      </Field>
      <div class="field">
        <span class="field-label" id={`${FORM_ID}-color`}>Kleur</span>
        <CalmColorPicker value={color} onChange={setColor} labelledBy={`${FORM_ID}-color`} />
        <small class="hint">Rustig getint achter de emoji en in grafieken.</small>
      </div>
      <section class="card form-list">
        <Toggle checked={hidden} onChange={setHidden} label="Verbergen" hint="Niet meer tonen in de keuzelijst" />
      </section>
      <Field label="Notitie" hint="Zichtbaar bij de categorie in je budget">
        <textarea class="input" rows={2} maxLength={2000} value={note} placeholder="Bijvoorbeeld: inclusief cadeaus" onInput={(e) => setNote((e.currentTarget as HTMLTextAreaElement).value)} />
      </Field>
      {c && (
        <section class="card list">
          <a class="lrow" href={buildHash('/transactions', { categoryId: c.id })}>
            <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="list" size={18} /></span>
            <span class="lrow-title">Transacties bekijken</span>
            <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" size={18} /></span>
          </a>
          {!deleting && (
            <button type="button" class="lrow lrow-danger" onClick={() => setDeleting(true)}>
              <span class="tile lrow-tile tile-neg" aria-hidden="true"><Icon name="trash" size={18} /></span>
              <span class="lrow-title">Categorie verwijderen</span>
            </button>
          )}
        </section>
      )}
      {c && deleting && (
        <section class="card delete-card">
          <Field label="Verplaats naar" hint="Transacties, toegewezen bedragen (per maand opgeteld), regels en het doel gaan naar deze categorie">
            <select class="select" value={reassignTo} onChange={(e) => setReassignTo((e.currentTarget as HTMLSelectElement).value)}>
              <option value="">Niet verplaatsen</option>
              {others.map((x) => <option key={x.id} value={String(x.id)}>{x.groupName} › {x.name}</option>)}
            </select>
          </Field>
          <div class="btn-row">
            <Button small onClick={() => setDeleting(false)}>Annuleren</Button>
            <Button small variant="danger" icon="trash" busy={busy} onClick={() => void remove()}>Verwijderen</Button>
          </div>
        </section>
      )}
      {error && <p class="field-error" role="alert"><Icon name="alert" size={14} /> {error}</p>}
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
    if (busy) return;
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
    <form class="form" id={FORM_ID} onSubmit={submit} aria-busy={busy ? 'true' : undefined}>
      <Field label="Naam"><input class="input" value={name} maxLength={60} required autoFocus={!g} onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)} /></Field>
      <Field label="Soort" hint="Bepaalt of de categorieën als uitgave, inkomen of overboeking tellen">
        <select class="select" value={kind} onChange={(e) => setKind((e.currentTarget as HTMLSelectElement).value as CategoryKind)}>
          {(['expense', 'income', 'transfer'] as const).map((k) => <option key={k} value={k}>{CATEGORY_KIND_LABELS[k]}</option>)}
        </select>
      </Field>
      {g && (
        props.isEmpty ? (
          <section class="card list">
            <button type="button" class="lrow lrow-danger" onClick={() => void remove()}>
              <span class="tile lrow-tile tile-neg" aria-hidden="true"><Icon name="trash" size={18} /></span>
              <span class="lrow-title">Groep verwijderen</span>
            </button>
          </section>
        ) : (
          <p class="list-foot">Een groep met categorieën kan niet worden verwijderd. Verplaats of verwijder eerst de categorieën.</p>
        )
      )}
      {error && <p class="field-error" role="alert"><Icon name="alert" size={14} /> {error}</p>}
    </form>
  );
}
