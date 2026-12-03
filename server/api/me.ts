// Who is using the app (from the Tailscale identity headers set by `tailscale serve`).
import type { AppContext } from '../app.ts';
import type { MeResponse } from '../../shared/types.ts';
import type { Routes } from './util.ts';

export function registerMeRoutes(r: Routes, ctx: AppContext): void {
  r.get('/api/me', ({ user }): MeResponse => ({ login: user.login, name: user.name, devMode: ctx.config.devNoAuth }));
}
