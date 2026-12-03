// Service worker registration + update flow. A new worker waits until the user taps
// "Vernieuwen" (SKIP_WAITING), then the page reloads once on controllerchange.
import { updateReady } from './state.ts';

let reloading = false;

export function registerServiceWorker(): void {
  if (!('serviceWorker' in navigator)) return;
  // Only in production builds served by the app (not file:// or other origins)
  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;

  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      const hadController = !!navigator.serviceWorker.controller;

      const track = (worker: ServiceWorker | null) => {
        if (!worker) return;
        const check = () => {
          // Only offer an update when an older version controls the page (not on first install)
          if (worker.state === 'installed' && navigator.serviceWorker.controller) updateReady.value = worker;
        };
        check();
        worker.addEventListener('statechange', check);
      };

      if (reg.waiting && hadController) updateReady.value = reg.waiting;
      track(reg.installing);
      reg.addEventListener('updatefound', () => track(reg.installing));

      // Check for updates when the app comes back to the foreground (installed PWAs stay alive for days)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => { /* offline */ });
      });
    } catch (err) {
      console.warn('[sw] registration failed', err);
    }
  });

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading || !updateReady.value) return;
    reloading = true;
    location.reload();
  });
}

export function applyUpdate(): void {
  const worker = updateReady.value;
  if (!worker) return;
  worker.postMessage({ type: 'SKIP_WAITING' });
  // Fallback: if controllerchange does not fire (worker already active elsewhere), reload anyway.
  setTimeout(() => { if (!reloading) { reloading = true; location.reload(); } }, 3000);
}
