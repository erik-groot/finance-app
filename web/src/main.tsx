// Entry point: render the shell, start the router, sync settings, register the service worker.
import { render } from 'preact';
import { App } from './app.tsx';
import { loadSettings } from './api.ts';
import { hideAmounts, startRouter } from './state.ts';
import { registerServiceWorker } from './sw-register.ts';

document.documentElement.classList.toggle('privacy', hideAmounts.value);
startRouter();
const root = document.getElementById('app');
if (root) {
  root.textContent = '';
  render(<App />, root);
}
void loadSettings();
registerServiceWorker();
