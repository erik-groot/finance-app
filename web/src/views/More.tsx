// Meer (DESIGN.md §8, design/mockups/final/meer.html): calm grouped lists like iOS Settings with neutral glyph tiles,
// the sync status right under "Gegevens binnenhalen", "Bedragen verbergen" as a switch and the version at the end.
// No amounts and no menu here, so no toolbar capsule.
import type { JSX } from 'preact';
import type { AccountSummary, BankStatus, CategoriesResponse, ImportRecord, MeResponse } from '../../../shared/types.ts';
import { errorMessage, setIncludeHousing, settings, toggleHideAmounts, useQuery } from '../api.ts';
import { Icon, type IconName } from '../components/icons.tsx';
import { cx } from '../components/ui.tsx';
import { bankValue, statusLine } from '../lib/accounts.ts';
import { Page, usePageHeader } from '../page.tsx';
import { glassMode, hideAmounts, toast, today, type GlassMode } from '../state.ts';

const GLASS_LABEL: Record<GlassMode, string> = { helder: 'Helder', getint: 'Getint', uit: 'Uit' };

function NavRow(props: { href: string; icon: IconName; title: string; value?: string | number | null }): JSX.Element {
  return (
    <a class="lrow" href={props.href}>
      <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name={props.icon} size={18} /></span>
      <span class="lrow-title">{props.title}</span>
      {props.value !== undefined && props.value !== null && <span class="lrow-value">{props.value}</span>}
      <span class="row-chev" aria-hidden="true"><Icon name="chevronRight" size={18} /></span>
    </a>
  );
}

export function More(): JSX.Element {
  usePageHeader({ title: 'Meer', toolbar: false });
  const accounts = useQuery<AccountSummary[]>('/api/accounts');
  const cats = useQuery<CategoriesResponse>('/api/categories');
  const bank = useQuery<BankStatus>('/api/bank/status');
  const imports = useQuery<ImportRecord[]>('/api/imports');
  const me = useQuery<MeResponse>('/api/me');
  const health = useQuery<{ ok: boolean; version: string }>('/api/health', { live: false });
  const line = statusLine(bank.data, imports.data, today.value);
  const accountCount = accounts.data?.filter((a) => !a.isArchived).length;
  const catCount = cats.data?.categories.filter((c) => !c.isHidden).length;
  const housingCount = accounts.data?.filter((a) => a.isHousing && a.includeInNetWorth).length ?? 0;
  const includeHousing = settings.value?.includeHousing ?? true;
  const toggleHousing = () => {
    setIncludeHousing(!includeHousing).catch((err) => toast(errorMessage(err), 'error'));
  };

  return (
    <Page>
      <div class="more">
        <section class="card list">
          <NavRow href="#/accounts" icon="landmark" title="Rekeningen" value={accountCount} />
        </section>

        <h2 class="list-head">Gegevens binnenhalen</h2>
        <section class="card list">
          <NavRow href="#/import" icon="trayIn" title="Importeren" />
          <NavRow href="#/settings/bank" icon="link" title="Bankkoppeling" value={bankValue(bank.data)} />
        </section>
        {line && (
          <p class={cx('status-foot', line.tone === 'warn' && 'is-warn')} role="status">
            <Icon name={line.tone === 'warn' ? 'alert' : 'checkCircle'} size={15} />
            <span>{line.text}</span>
          </p>
        )}

        <h2 class="list-head">Indelen</h2>
        <section class="card list">
          <NavRow href="#/settings/categories" icon="tag" title="Categorieën" value={catCount} />
          <NavRow href="#/settings/rules" icon="rules" title="Regels" />
        </section>

        <h2 class="list-head">Vermogen</h2>
        <section class="card list">
          <label class="lrow">
            <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="home" size={18} /></span>
            <span class="lrow-title">Huis en hypotheek meetellen</span>
            <input type="checkbox" role="switch" class="switch" checked={includeHousing} disabled={settings.value === null} onChange={toggleHousing} />
          </label>
        </section>
        <p class="list-foot">
          {housingCount === 0
            ? 'Markeer je huis en hypotheekdelen als "Woning of hypotheek" bij de rekening om ze hier samen aan of uit te zetten.'
            : `Geldt voor ${housingCount} ${housingCount === 1 ? 'rekening' : 'rekeningen'} gemarkeerd als woning of hypotheek, in je vermogen en de rapporten.`}
        </p>

        <h2 class="list-head">App</h2>
        <section class="card list">
          <NavRow href="#/settings/weergave" icon="contrast" title="Weergave" value={`Glas: ${GLASS_LABEL[glassMode.value]}`} />
          <label class="lrow">
            <span class="tile tile-neutral lrow-tile" aria-hidden="true"><Icon name="eyeOff" size={18} /></span>
            <span class="lrow-title">Bedragen verbergen</span>
            <input type="checkbox" role="switch" class="switch" checked={hideAmounts.value} onChange={() => void toggleHideAmounts()} />
          </label>
          <NavRow href="#/settings/data" icon="database" title="Gegevens" />
        </section>
        <p class="list-foot">Back-up en export staan onder Gegevens.</p>

        <footer class="version">
          <b>Financiën {health.data?.version ?? __APP_VERSION__}</b>
          {me.data?.login && <span>Ingelogd via Tailscale als {me.data.name ?? me.data.login}</span>}
        </footer>
      </div>
    </Page>
  );
}
