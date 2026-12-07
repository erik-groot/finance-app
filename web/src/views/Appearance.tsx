// Weergave (Meer › Weergave; DESIGN.md §5, design/mockups/final/weergave.html): Glas Helder / Getint / Uit as a
// checkmark list with a live thumbnail of the tab bar over real content, and the privacy switch. No amounts and no
// menu here, so no toolbar capsule. The thumbnails blur an SVG copy of the scene (no backdrop-filter), so the
// glass budget stays 2 + 1.
import type { JSX } from 'preact';
import { toggleHideAmounts } from '../api.ts';
import { Icon } from '../components/icons.tsx';
import { Page, usePageHeader } from '../page.tsx';
import { glassMode, hideAmounts, setGlassMode, type GlassMode } from '../state.ts';

const MODES: Array<{ mode: GlassMode; title: string; sub: string }> = [
  { mode: 'helder', title: 'Helder', sub: 'Standaard. De inhoud schemert door.' },
  { mode: 'getint', title: 'Getint', sub: 'Minder doorzichtig, rustiger achter tekst.' },
  { mode: 'uit', title: 'Uit', sub: 'Effen vlak, zonder vervaging.' },
];

export function Appearance(): JSX.Element {
  usePageHeader({ title: 'Weergave', toolbar: false });
  const current = glassMode.value;
  return (
    <Page>
      <div class="appearance">
        <PreviewDefs />
        <h2 class="list-head" id="glas-head">Glas</h2>
        <section class="card list glass-modes" role="radiogroup" aria-labelledby="glas-head">
          {MODES.map((m) => (
            <label key={m.mode} class="lrow sel">
              <input type="radio" name="glass" value={m.mode} checked={current === m.mode} onChange={() => setGlassMode(m.mode)} />
              <span class="pv-frame"><Preview mode={m.mode} /></span>
              <span class="sel-text">
                <span class="sel-title">{m.title}</span>
                <span class="sel-sub">{m.sub}</span>
              </span>
              <Icon name="check" size={22} strokeWidth={2.4} class="sel-check" />
            </label>
          ))}
        </section>
        <p class="list-foot">Glas zit alleen op de tabbalk, de knoppen bovenin en tijdelijke menu's. Inhoud staat altijd op papier.</p>
        <p class="list-foot foot-note">
          <Icon name="info" size={15} strokeWidth={2} />
          <span>Staat ‘Verminder transparantie’ aan in iOS (Toegankelijkheid › Weergave en tekstgrootte)? Dan is het glas altijd effen, wat je hier ook kiest.</span>
        </p>

        <h2 class="list-head">Privacy</h2>
        <section class="card list">
          <label class="lrow">
            <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="eyeOff" size={18} /></span>
            <span class="lrow-title">Bedragen verbergen</span>
            <input type="checkbox" role="switch" class="switch" checked={hideAmounts.value} onChange={() => void toggleHideAmounts()} />
          </label>
        </section>
        <p class="list-foot">Bedragen worden vervaagd. Je kunt dit ook met het oog bovenin aan- en uitzetten.</p>
      </div>
    </Page>
  );
}

// ---------- thumbnails ----------

const TAB_ICONS = [
  '<path d="M3.5 10.2 12 3.5l8.5 6.7"/><path d="M5.5 8.8V19a1.5 1.5 0 0 0 1.5 1.5h3v-5.5h4v5.5h3a1.5 1.5 0 0 0 1.5-1.5V8.8"/>',
  '<path d="M18.5 7.5V5.8a1.8 1.8 0 0 0-2.2-1.7L5 6.6A2 2 0 0 0 3.5 8.5"/><rect x="3.5" y="7.5" width="17" height="12.5" rx="2.5"/><path d="M20.5 11.5h-3.2a2 2 0 0 0 0 4h3.2"/>',
  '<path d="M7.5 3.5 4 7l3.5 3.5"/><path d="M4 7h15"/><path d="m16.5 13.5 3.5 3.5-3.5 3.5"/><path d="M20 17H5"/>',
  '<path d="M4 4v14.5A1.5 1.5 0 0 0 5.5 20H20"/><path d="M8.5 16v-4"/><path d="M12.5 16V8"/><path d="M16.5 16v-6"/>',
  '<circle cx="12" cy="12" r="8.5"/><circle cx="8.2" cy="12" r=".4"/><circle cx="12" cy="12" r=".4"/><circle cx="15.8" cy="12" r=".4"/>',
];
const TAB_X = [15, 33.5, 51, 68.5, 87];

/** Shared scene + filters for the three thumbnails (one hidden SVG; ids are unique on this page). */
function PreviewDefs(): JSX.Element {
  return (
    <svg class="pv-defs" width="0" height="0" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="pv-slab" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="pv-gr-top" /><stop offset="1" class="pv-gr" /></linearGradient>
        <filter id="pv-blur" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
          <feGaussianBlur stdDeviation="1.7" edgeMode="duplicate" />
          <feColorMatrix type="saturate" values="1.8" />
        </filter>
        <filter id="pv-shadow" x="-30%" y="-80%" width="160%" height="300%" color-interpolation-filters="sRGB">
          <feGaussianBlur in="SourceAlpha" stdDeviation="2.6" />
          <feOffset dy="2.6" result="b" />
          <feFlood class="pv-shadow-c" flood-color="#281E0F" flood-opacity="0.26" />
          <feComposite in2="b" operator="in" result="s" />
          <feComposite in="s" in2="SourceAlpha" operator="out" />
        </filter>
        <clipPath id="pv-cap"><rect x="8" y="38" width="96" height="25" rx="12.5" /></clipPath>
        <g id="pv-scene">
          <rect width="112" height="72" class="pv-bg" />
          <rect x="7" y="4" width="98" height="53" rx="9" fill="url(#pv-slab)" />
          <rect x="14" y="11" width="21" height="3" rx="1.5" class="pv-on-gr2" />
          <rect x="14" y="17.5" width="42" height="7.5" rx="2.2" class="pv-on-gr" />
          <path d="M14 50 L26 48 L38 47 L50 44.5 L60 45.6 L72 41.8 L84 39 L98 32 L98 57 L14 57 Z" class="pv-area" />
          <path d="M14 50 L26 48 L38 47 L50 44.5 L60 45.6 L72 41.8 L84 39 L98 32" class="pv-line" />
          <rect x="7" y="61" width="98" height="30" rx="9" class="pv-surface" />
          <rect x="13" y="65" width="11" height="11" rx="3" class="pv-tile" />
          <rect x="29" y="67" width="30" height="3.5" rx="1.75" class="pv-ink2" />
          <rect x="83" y="67" width="16" height="3.5" rx="1.75" class="pv-ink" />
        </g>
        <g id="pv-tabs" class="pv-icons">
          {TAB_ICONS.map((d, i) => (
            <svg key={i} x={TAB_X[i]} y="45.5" width="10" height="10" viewBox="0 0 24 24">
              <g class={i === 0 ? 'on' : undefined} dangerouslySetInnerHTML={{ __html: d }} />
            </svg>
          ))}
        </g>
      </defs>
    </svg>
  );
}

/** The tab bar recipe at thumbnail scale over a slice of real content (see the mockup). */
function Preview(props: { mode: GlassMode }): JSX.Element {
  const solid = props.mode === 'uit';
  return (
    <svg class="pv" viewBox="0 0 112 72" aria-hidden="true" focusable="false">
      <use href="#pv-scene" />
      <rect x="8" y="38" width="96" height="25" rx="12.5" filter="url(#pv-shadow)" />
      {solid ? (
        <>
          <rect x="8" y="38" width="96" height="25" rx="12.5" class="pv-solid" />
          <rect x="8.25" y="38.25" width="95.5" height="24.5" rx="12.25" class="pv-edge" />
        </>
      ) : (
        <>
          <g clip-path="url(#pv-cap)"><use href="#pv-scene" filter="url(#pv-blur)" /></g>
          <rect x="8" y="38" width="96" height="25" rx="12.5" class="pv-tint" fill-opacity={props.mode === 'getint' ? '0.88' : '0.70'} />
          <rect x="8.4" y="38.4" width="95.2" height="24.2" rx="12.1" class="pv-rim" />
        </>
      )}
      <rect x="10.5" y="40.5" width="19" height="20" rx="10" class="pv-lens" />
      <use href="#pv-tabs" />
    </svg>
  );
}
