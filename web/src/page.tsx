// Page wrapper and the header-title override used by views.
import type { ComponentChildren, JSX } from 'preact';
import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { cx } from './components/ui.tsx';

/** Views may override the header title (e.g. the account name on the detail page). */
export const titleOverride = signal<string | null>(null);

export function useTitle(title: string | null | undefined): void {
  useEffect(() => {
    titleOverride.value = title ?? null;
    return () => { titleOverride.value = null; };
  }, [title]);
}

export function Page(props: { children: ComponentChildren; wide?: boolean; class?: string }): JSX.Element {
  return <div class={cx('page', props.wide && 'page-wide', props.class)}>{props.children}</div>;
}
