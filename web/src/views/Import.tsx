// Importeren: drop zone + file picker (multiple CSV/XML files, uploaded one by one as raw bodies),
// per-file results, the Rabobank export guide and the import history.
import type { JSX } from 'preact';
import { useRef, useState } from 'preact/hooks';
import type { ImportRecord, ImportResponse } from '../../../shared/types.ts';
import { errorMessage, invalidate, request, useQuery } from '../api.ts';
import { BudgetImport } from '../components/budget/BudgetImport.tsx';
import { Icon } from '../components/icons.tsx';
import { cx, Disclosure, EmptyState, ErrorState, SkeletonRows, Spinner } from '../components/ui.tsx';
import { fmtBytes, fmtRelativeTime, plural } from '../lib/format.ts';
import { IMPORT_FORMAT_LABELS } from '../lib/labels.ts';
import { Page, usePageHeader } from '../page.tsx';

const MAX_BYTES = 25 * 1024 * 1024;

interface FileResult {
  id: number;
  name: string;
  size: number;
  status: 'waiting' | 'uploading' | 'done' | 'error';
  result?: ImportResponse;
  error?: string;
}

let resultSeq = 0;

export function Import(): JSX.Element {
  usePageHeader({ title: 'Importeren', toolbar: false });
  const [results, setResults] = useState<FileResult[]>([]);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const busy = results.some((r) => r.status === 'uploading' || r.status === 'waiting');

  const update = (id: number, patch: Partial<FileResult>) => setResults((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  async function handleFiles(list: FileList | File[]) {
    const files = Array.from(list);
    if (files.length === 0) return;
    const entries: FileResult[] = files.map((f) => ({ id: ++resultSeq, name: f.name, size: f.size, status: 'waiting' }));
    setResults((rs) => [...entries, ...rs]);
    // Sequential uploads: each import runs in one DB transaction and later files may depend on
    // accounts created by earlier ones (e.g. transfers between them).
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const entry = entries[i];
      if (f.size > MAX_BYTES) { update(entry.id, { status: 'error', error: 'Bestand is groter dan 25 MB' }); continue; }
      if (!/\.(csv|xml|txt)$/i.test(f.name)) { update(entry.id, { status: 'error', error: 'Alleen .csv- en .xml-bestanden worden ondersteund' }); continue; }
      update(entry.id, { status: 'uploading' });
      try {
        const body = await f.arrayBuffer();
        const res = await request<ImportResponse>('/api/import', {
          method: 'POST',
          raw: body,
          headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(f.name) },
        });
        update(entry.id, { status: 'done', result: res });
      } catch (err) {
        update(entry.id, { status: 'error', error: errorMessage(err) });
      }
    }
    invalidate();
    if (inputRef.current) inputRef.current.value = '';
  }

  return (
    <Page>
      <div class="import-page">
        <div
          class={cx('dropzone', dragging && 'is-dragging', busy && 'is-busy')}
          onDragOver={(e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; setDragging(true); }}
          onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
          onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer?.files) void handleFiles(e.dataTransfer.files); }}
        >
          <span class="tile tile-neutral tile-lg dropzone-tile" aria-hidden="true"><Icon name="trayIn" size={24} /></span>
          <h2 class="dropzone-title">Exportbestanden toevoegen</h2>
          <p class="dropzone-text">CSV van de Rabobank (betaal-, spaar-, creditcard- en beleggingsrekening) of CAMT.053 (XML). Meerdere bestanden tegelijk kan; dubbele transacties worden overgeslagen.</p>
          <input
            ref={inputRef}
            id="import-files"
            type="file"
            multiple
            accept=".csv,.xml,.txt,text/csv,application/xml,text/xml"
            class="sr-only"
            onChange={(e) => { const fl = (e.currentTarget as HTMLInputElement).files; if (fl) void handleFiles(fl); }}
          />
          <label for="import-files" class="btn btn-ink">
            <Icon name="file" size={18} /><span>Bestanden kiezen</span>
          </label>
          <p class="dropzone-hint desk-only">Of sleep ze hierheen.</p>
        </div>

        {results.length > 0 && (
          <>
            <div class="list-head-row">
              <h2 class="list-head">Resultaat</h2>
              {!busy && <button type="button" class="list-link hit" onClick={() => setResults([])}>Wissen</button>}
            </div>
            <section class="card import-results">
              {results.map((r) => <ResultRow key={r.id} r={r} />)}
            </section>
          </>
        )}

        <h2 class="list-head" id="budget-import">Eerder budget importeren</h2>
        <section class="card import-budget">
          <p class="import-budget-text">Had je al een budget in een spreadsheet of in YNAB? Importeer de toegewezen bedragen per maand, dan loopt je budget door.</p>
          <BudgetImport />
        </section>

        <Guide />
        <History />
      </div>
    </Page>
  );
}

function ResultRow(props: { r: FileResult }): JSX.Element {
  const { r } = props;
  const res = r.result;
  const pending = r.status === 'uploading' || r.status === 'waiting';
  return (
    <div class="import-row">
      <div class="row">
        <span class={cx('tile', r.status === 'done' ? 'tile-pos' : r.status === 'error' ? 'tile-neg' : 'tile-neutral')} aria-hidden="true">
          {pending ? <Spinner size={16} /> : <Icon name={r.status === 'done' ? 'check' : 'alert'} size={18} strokeWidth={2.2} />}
        </span>
        <span class="row-main">
          <span class="row-title one-line">{r.name}</span>
          <span class="row-meta">
            {fmtBytes(r.size)}
            {r.status === 'waiting' && ' · wacht…'}
            {r.status === 'uploading' && ' · bezig met importeren…'}
            {res && <> · {IMPORT_FORMAT_LABELS[res.format]}</>}
          </span>
        </span>
        {res && (
          <span class="row-trail">
            <span class="row-amt">{res.rowsNew.toLocaleString('nl-NL')} nieuw</span>
            <span class="row-note">{res.rowsDuplicate.toLocaleString('nl-NL')} al bekend</span>
          </span>
        )}
      </div>
      {r.status === 'error' && <p class="field-error import-sub">{r.error}</p>}
      {res && (res.accounts.length > 0 || res.warnings.length > 0) && (
        <div class="import-sub">
          {res.accounts.length > 0 && (
            <ul class="import-accounts">
              {res.accounts.map((a) => (
                <li key={a.accountId}>
                  <a href={`#/accounts/${a.accountId}`} class="link">{a.name}</a>
                  <span class="ink-2"> · {plural(a.rowsNew, 'nieuwe transactie', 'nieuwe transacties')}{a.created ? ' · nieuwe rekening' : ''}</span>
                </li>
              ))}
            </ul>
          )}
          {res.warnings.length > 0 && (
            <div class="import-warnings">
              <span class="flag-warn"><Icon name="alert" size={13} />{plural(res.warnings.length, 'waarschuwing', 'waarschuwingen')}</span>
              <ul class="warn-list">{res.warnings.slice(0, 8).map((w, i) => <li key={i}>{w}</li>)}</ul>
              {res.warnings.length > 8 && <p class="ink-3">En nog {res.warnings.length - 8}…</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Guide(): JSX.Element {
  return (
    <>
      <h2 class="list-head">Zo exporteer je bij de Rabobank</h2>
      <div class="guide">
        <Disclosure summary="Betaal- en spaarrekening" icon="wallet" open>
          <ol class="steps">
            <li>Log in op <strong>Rabo Internetbankieren</strong> (de website, niet de app).</li>
            <li>Ga naar <strong>Betaalrekeningen</strong> en kies <strong>Transacties downloaden</strong> (of <strong>Transactieoverzicht op maat</strong>).</li>
            <li>Kies de rekening(en) en het formaat <strong>CSV</strong>.</li>
            <li>Kies de periode. Je kunt tot <strong>8 jaar</strong> terug; de eerste keer is “zo ver mogelijk terug” handig.</li>
            <li>Download het bestand (<code>CSV_A_…csv</code>) en kies het hierboven.</li>
          </ol>
          <p class="guide-note">Spaarrekeningen exporteer je op dezelfde manier. Hun saldo staat in de export, zodat het niet meer geschat hoeft te worden.</p>
        </Disclosure>
        <Disclosure summary="Creditcard" icon="card">
          <ol class="steps">
            <li>Dit kan <strong>alleen op de computer</strong> in Rabo Internetbankieren.</li>
            <li>Ga naar <strong>Instellingen</strong> › <strong>Betaalrekeningen</strong> › <strong>Transactieoverzicht</strong> › <strong>Creditcard(s)</strong>.</li>
            <li>Kies de kaart en het formaat <strong>CSV</strong>.</li>
            <li>Kies de periode (maximaal <strong>15 maanden</strong>) en klik op <strong>Bestand downloaden</strong>.</li>
            <li>Kies het bestand (<code>RA_CC_…csv</code>) hierboven.</li>
          </ol>
          <p class="guide-note">Creditcardtransacties zitten niet in de bankkoppeling. Exporteer ze elke maand, bijvoorbeeld na de afschrijving, dan blijft je overzicht compleet.</p>
        </Disclosure>
        <Disclosure summary="Beleggen" icon="trend">
          <ol class="steps">
            <li>Open je <strong>Effectenrekening</strong> in Rabo Internetbankieren.</li>
            <li>Ga naar <strong>Rapporten</strong> › <strong>Mutaties en Nota's</strong> › <strong>Mutaties</strong>.</li>
            <li>Kies als periode <strong>Max</strong>.</li>
            <li>Klik op <strong>Exporteren als .csv</strong> en kies het bestand hierboven.</li>
          </ol>
          <p class="guide-note">De mutaties vullen je posities. De actuele waarde komt uit dagkoersen van Euronext of uit een waarde die je zelf vastlegt bij de rekening.</p>
        </Disclosure>
        <Disclosure summary="CAMT.053 (XML)" icon="file">
          <p class="guide-note">Heb je een CAMT.053-afschrift (XML), bijvoorbeeld uit boekhoudsoftware of van een andere bank? Dat werkt ook: kies het bestand hierboven.</p>
        </Disclosure>
      </div>
      <p class="list-foot">De menunamen in Rabo Internetbankieren veranderen af en toe. Kun je iets niet vinden, zoek dan op “downloaden” of “exporteren”.</p>
    </>
  );
}

function History(): JSX.Element {
  const q = useQuery<ImportRecord[]>('/api/imports');
  const items = q.data ?? [];
  return (
    <>
      <h2 class="list-head" id="history">Eerdere imports</h2>
      {!q.data ? (
        q.error ? <ErrorState compact message={q.error} onRetry={q.reload} /> : <section class="card"><SkeletonRows rows={3} /></section>
      ) : items.length === 0 ? (
        <section class="card"><EmptyState compact icon="folder" title="Nog niets geïmporteerd">Je eerste import verschijnt hier.</EmptyState></section>
      ) : (
        <section class="card history-card">
          {items.slice(0, 50).map((r) => (
            <div key={r.id} class="row history-row">
              <span class="tile tile-neutral" aria-hidden="true"><Icon name="file" size={18} /></span>
              <span class="row-main">
                <span class="row-title one-line" title={r.filename}>{r.filename}</span>
                <span class="row-meta">
                  {IMPORT_FORMAT_LABELS[r.format] ?? r.format} · <span class="h-when">{fmtRelativeTime(r.createdAt)}</span>
                  {r.warnings.length > 0 && <span class="flag-warn" title={r.warnings.slice(0, 5).join('\n')}><Icon name="alert" size={13} />{plural(r.warnings.length, 'waarschuwing', 'waarschuwingen')}</span>}
                </span>
              </span>
              <span class="row-trail">
                <span class="row-amt">{r.rowsNew.toLocaleString('nl-NL')} nieuw</span>
                <span class="row-note">{r.rowsDuplicate.toLocaleString('nl-NL')} dubbel</span>
              </span>
            </div>
          ))}
        </section>
      )}
    </>
  );
}
