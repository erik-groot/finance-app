// HTTP API entry point: registers every route module on the router.
// Each handler is wrapped so that (1) state-changing requests from another origin are refused (CSRF:
// `tailscale serve` adds the identity headers to *any* request from the user's device, including requests
// a malicious web page makes in the background), and (2) errors from the domain modules become proper
// HTTP errors with a Dutch message instead of a generic 500.
import type { AppContext } from '../app.ts';
import type { Config } from '../config.ts';
import type { Handler, Method, Router } from '../http/router.ts';
import { registerAccountRoutes } from './accounts.ts';
import { registerBankRoutes } from './bank.ts';
import { registerBudgetRoutes } from './budget.ts';
import { registerCategoryRoutes } from './categories.ts';
import { assertSameOrigin } from './csrf.ts';
import { toHttpError } from './errors.ts';
import { registerImportRoutes } from './imports.ts';
import { registerInvestmentRoutes } from './investments.ts';
import { registerMaintenanceRoutes } from './maintenance.ts';
import { registerMeRoutes } from './me.ts';
import { registerReportRoutes } from './reports.ts';
import { registerRuleRoutes } from './rules.ts';
import { registerSettingsRoutes } from './settings.ts';
import { registerTransactionRoutes } from './transactions.ts';
import type { Routes } from './util.ts';

export function registerRoutes(router: Router, ctx: AppContext): void {
  const routes: Routes = {
    get: (p, h) => router.get(p, wrap('GET', h, ctx.config)),
    post: (p, h) => router.post(p, wrap('POST', h, ctx.config)),
    patch: (p, h) => router.patch(p, wrap('PATCH', h, ctx.config)),
    put: (p, h) => router.put(p, wrap('PUT', h, ctx.config)),
    delete: (p, h) => router.delete(p, wrap('DELETE', h, ctx.config)),
  };
  registerMeRoutes(routes, ctx);
  registerSettingsRoutes(routes, ctx);
  registerAccountRoutes(routes, ctx);
  registerTransactionRoutes(routes, ctx);
  registerCategoryRoutes(routes, ctx);
  registerRuleRoutes(routes, ctx);
  registerImportRoutes(routes, ctx);
  registerReportRoutes(routes, ctx);
  registerBankRoutes(routes, ctx);
  registerInvestmentRoutes(routes, ctx);
  registerMaintenanceRoutes(routes, ctx);
  registerBudgetRoutes(routes, ctx);
}

function wrap(method: Method, handler: Handler, config: Config): Handler {
  const unsafe = method !== 'GET';
  return async (rc) => {
    if (unsafe) assertSameOrigin(rc.req, config);
    try {
      return await handler(rc);
    } catch (err) {
      throw toHttpError(err);
    }
  };
}
