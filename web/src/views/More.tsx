// Meer: entry points to import and settings pages (the phone equivalent of the sidebar's "Beheer").
import type { JSX } from 'preact';
import type { BankStatus, MeResponse } from '../../../shared/types.ts';
import { useQuery } from '../api.ts';
import { Icon, type IconName } from '../components/icons.tsx';
import { Card } from '../components/ui.tsx';
import { Page } from '../page.tsx';

interface Item { href: string; icon: IconName; title: string; sub: string }

export function More(): JSX.Element {
  const bank = useQuery<BankStatus>('/api/bank/status');
  const me = useQuery<MeResponse>('/api/me');
  const active = bank.data?.connections.filter((c) => c.status === 'active') ?? [];
  const bankSub = !bank.data
    ? 'Rabobank automatisch bijwerken'
    : !bank.data.configured
      ? 'Nog niet ingesteld'
      : active.length > 0
        ? `Gekoppeld${active[0].daysLeft !== null ? ` · nog ${active[0].daysLeft} dagen` : ''}`
        : 'Niet gekoppeld';

  const groups: Array<{ title: string; items: Item[] }> = [
    {
      title: 'Gegevens binnenhalen',
      items: [
        { href: '#/accounts', icon: 'wallet', title: 'Rekeningen', sub: 'Saldi, budget- en volgrekeningen' },
        { href: '#/import', icon: 'upload', title: 'Importeren', sub: 'CSV van de Rabobank of CAMT.053' },
        { href: '#/settings/bank', icon: 'bank', title: 'Bankkoppeling', sub: bankSub },
      ],
    },
    {
      title: 'Indelen',
      items: [
        { href: '#/settings/categories', icon: 'tag', title: 'Categorieën', sub: 'Groepen, kleuren en verbergen' },
        { href: '#/settings/rules', icon: 'sparkle', title: 'Regels', sub: 'Automatisch categoriseren' },
      ],
    },
    {
      title: 'App',
      items: [
        { href: '#/settings/data', icon: 'database', title: 'Gegevens', sub: 'Back-up, export en versie' },
      ],
    },
  ];

  return (
    <Page>
      <div class="stack">
        {groups.map((g) => (
          <Card key={g.title} title={g.title} pad={false}>
            <ul class="menu-list">
              {g.items.map((i) => (
                <li key={i.href}>
                  <a class="menu-item" href={i.href}>
                    <span class="menu-icon"><Icon name={i.icon} size={20} /></span>
                    <span class="grow">
                      <span class="block menu-title">{i.title}</span>
                      <small class="muted">{i.sub}</small>
                    </span>
                    <Icon name="chevronRight" size={18} class="muted" />
                  </a>
                </li>
              ))}
            </ul>
          </Card>
        ))}
        {me.data?.login && <p class="muted small center">Ingelogd via Tailscale als {me.data.name ?? me.data.login}</p>}
      </div>
    </Page>
  );
}
