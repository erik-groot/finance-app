// Importeren: drop zone + file picker (multiple CSV/XML files, uploaded one by one as raw bodies),
// per-file results, the Rabobank export guide and the import history.
import type { JSX } from 'preact';
import { useRef, useState } from 'preact/hooks';
import type { ImportRecord, ImportResponse } from '../../../shared/types.ts';
import { errorMessage, invalidate, request, useQuery } from '../api.ts';
import { BudgetImport } from '../components/budget/BudgetImport.tsx';
import { Icon } from '../components/icons.tsx';
import { Badge, Card, cx, Disclosure, EmptyState, ErrorState, Notice, SkeletonRows, Spinner } from '../components/ui.tsx';
import { fmtBytes, fmtRelativeTime, plural } from '../lib/format.ts';
import { IMPORT_FORMAT_LABELS } from '../lib/labels.ts';
import { Page } from '../page.tsx';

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
      <div class="stack">
        <div
          class={cx('dropzone', dragging && 'is-dragging', busy && 'is-busy')}
          onDragOver={(e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; setDragging(true); }}
          onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
          onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer?.files) void handleFiles(e.dataTransfer.files); }}
        >
          <div class="dropzone-icon"><Icon name="upload" size={28} /></div>
          <h2 class="dropzone-title">Sleep je exportbestanden hierheen</h2>
          <p class="muted">CSV van de Rabobank (betaal-, spaar-, creditcard- en beleggingsrekening) of CAMT.053 (XML). Meerdere bestanden tegelijk kan. Dubbele transacties worden herkend en overgeslagen.</p>
          <input
            ref={inputRef}
            id="import-files"
            type="file"
            multiple
            accept=".csv,.xml,.txt,text/csv,application/xml,text/xml"
            class="sr-only"
            onChange={(e) => { const fl = (e.currentTarget as HTMLInputElement).files; if (fl) void handleFiles(fl); }}
          />
          <label for="import-files" class="btn btn-primary">
            <Icon name="file" size={18} /><span>Bestanden kiezen</span>
          </label>
        </div>

        {results.length > 0 && (
          <Card title="Resultaat" action={!busy ? <button type="button" class="link" onClick={() => setResults([])}>Wissen</button> : undefined} pad={false}>
            <ul class="import-results">
              {results.map((r) => <ResultRow key={r.id} r={r} />)}
            </ul>
          </Card>
        )}

        <Card title="Eerder budget importeren" id="budget-import">
          <p class="muted small card-sub">Had je al een budget in een spreadsheet of in YNAB? Importeer de toegewezen bedragen per maand, dan loopt je budget door.</p>
          <BudgetImport />
        </Card>

        <Guide />
        <History />
      </div>
    </Page>
  );
}

function ResultRow(props: { r: FileResult }): JSX.Element {
  const { r } = props;
  const res = r.result;
  return (
    <li class="import-row">
      <div class="import-row-head">
        <span class={cx('import-status', `is-${r.status}`)} aria-hidden="true">
          {r.status === 'uploading' || r.status === 'waiting' ? <Spinner size={16} /> : <Icon name={r.status === 'done' ? 'check' : 'alert'} size={16} strokeWidth={2.2} />}
        </span>
        <span class="grow">
          <span class="block truncate import-name">{r.name}</span>
          <small class="muted">
            {fmtBytes(r.size)}
            {r.status === 'waiting' && ' · wacht…'}
            {r.status === 'uploading' && ' · bezig met importeren…'}
            {res && <> · {IMPORT_FORMAT_LABELS[res.format]}</>}
          </small>
        </span>
      </div>
      {r.status === 'error' && <p class="field-error import-error">{r.error}</p>}
      {res && (
        <div class="import-detail">
          <div class="import-stats">
            <span><strong>{res.rowsNew.toLocaleString('nl-NL')}</strong> nieuw</span>
            <span><strong>{res.rowsDuplicate.toLocaleString('nl-NL')}</strong> al bekend</span>
            <span class="muted">{plural(res.rowsTotal, 'regel', 'regels')} in bestand</span>
          </div>
          {res.accounts.length > 0 && (
            <ul class="import-accounts">
              {res.accounts.map((a) => (
                <li key={a.accountId}>
                  <a href={`#/accounts/${a.accountId}`} class="link">{a.name}</a>
                  {a.created && <Badge tone="accent">nieuwe rekening</Badge>}
                  <span class="muted small">{plural(a.rowsNew, 'nieuwe transactie', 'nieuwe transacties')}</span>
                </li>
              ))}
            </ul>
          )}
          {res.warnings.length > 0 && (
            <Notice tone="warning" title={plural(res.warnings.length, 'waarschuwing', 'waarschuwingen')}>
              <ul class="warn-list">{res.warnings.slice(0, 8).map((w, i) => <li key={i}>{w}</li>)}</ul>
              {res.warnings.length > 8 && <p class="small muted">En nog {res.warnings.length - 8}…</p>}
            </Notice>
          )}
        </div>
      )}
    </li>
  );
}

function Guide(): JSX.Element {
  return (
    <Card title="Zo exporteer je bij de Rabobank">
      <p class="muted small card-sub">De menunamen in Rabo Internetbankieren veranderen af en toe. Kun je iets niet vinden, zoek dan op “downloaden” of “exporteren”.</p>
      <div class="guide">
        <Disclosure summary="Betaal- en spaarrekening" icon="wallet" open>
          <ol class="steps">
            <li>Log in op <strong>Rabo Internetbankieren</strong> (de website, niet de app).</li>
            <li>Ga naar <strong>Betaalrekeningen</strong> en kies <strong>Transacties downloaden</strong> (of <strong>Transactieoverzicht op maat</strong>).</li>
            <li>Kies de rekening(en) en het formaat <strong>CSV</strong>.</li>
            <li>Kies de periode. Je kunt tot <strong>8 jaar</strong> terug; de eerste keer is “zo ver mogelijk terug” handig.</li>
            <li>Download het bestand (<code>CSV_A_…csv</code>) en sleep het hierboven in.</li>
          </ol>
          <p class="muted small">Spaarrekeningen exporteer je op dezelfde manier. Hun saldo staat in de export, zodat het niet meer geschat hoeft te worden.</p>
        </Disclosure>
        <Disclosure summary="Creditcard" icon="card">
          <ol class="steps">
            <li>Dit kan <strong>alleen op de computer</strong> in Rabo Internetbankieren.</li>
            <li>Ga naar <strong>Instellingen</strong> › <strong>Betaalrekeningen</strong> › <strong>Transactieoverzicht</strong> › <strong>Creditcard(s)</strong>.</li>
            <li>Kies de kaart en het formaat <strong>CSV</strong>.</li>
            <li>Kies de periode (maximaal <strong>15 maanden</strong>) en klik op <strong>Bestand downloaden</strong>.</li>
            <li>Sleep het bestand (<code>RA_CC_…csv</code>) hierboven in.</li>
          </ol>
          <Notice tone="info" title="Tip">Creditcardtransacties zitten niet in de bankkoppeling. Exporteer ze elke maand, bijvoorbeeld na de afschrijving, dan blijft je overzicht compleet.</Notice>
        </Disclosure>
        <Disclosure summary="Beleggen" icon="trend">
          <ol class="steps">
            <li>Open je <strong>Effectenrekening</strong> in Rabo Internetbankieren.</li>
            <li>Ga naar <strong>Rapporten</strong> › <strong>Mutaties en Nota's</strong> › <strong>Mutaties</strong>.</li>
            <li>Kies als periode <strong>Max</strong>.</li>
            <li>Klik op <strong>Exporteren als .csv</strong> en sleep het bestand hierboven in.</li>
          </ol>
          <p class="muted small">De mutaties vullen je posities. De actuele waarde komt uit dagkoersen van Euronext of uit een waarde die je zelf vastlegt bij de rekening.</p>
        </Disclosure>
        <Disclosure summary="CAMT.053 (XML)" icon="file">
          <p>Heb je een CAMT.053-afschrift (XML), bijvoorbeeld uit boekhoudsoftware of van een andere bank? Dat werkt ook: sleep het bestand hierboven in.</p>
        </Disclosure>
      </div>
    </Card>
  );
}

function History(): JSX.Element {
  const q = useQuery<ImportRecord[]>('/api/imports');
  const items = q.data ?? [];
  return (
    <Card title="Eerdere imports" pad={false} id="history">
      {!q.data ? (
        q.error ? <ErrorState compact message={q.error} onRetry={q.reload} /> : <SkeletonRows rows={3} />
      ) : items.length === 0 ? (
        <EmptyState compact icon="folder" title="Nog niets geïmporteerd">Je eerste import verschijnt hier.</EmptyState>
      ) : (
        <ul class="history-list">
          {items.slice(0, 50).map((r) => (
            <li key={r.id} class="history-row">
              <span class="grow">
                <span class="block truncate">{r.filename}</span>
                <small class="muted">{IMPORT_FORMAT_LABELS[r.format] ?? r.format} · {fmtRelativeTime(r.createdAt)}</small>
              </span>
              <span class="history-stats">
                <span><strong>{r.rowsNew.toLocaleString('nl-NL')}</strong> nieuw</span>
                <small class="muted block">{r.rowsDuplicate.toLocaleString('nl-NL')} dubbel</small>
              </span>
              {r.warnings.length > 0 && <Badge tone="warning" title={r.warnings.slice(0, 5).join('\n')}>{plural(r.warnings.length, 'waarschuwing', 'waarschuwingen')}</Badge>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

