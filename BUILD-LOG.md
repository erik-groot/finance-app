# Build log (overnight build, 2026-12-01 → 02)

Working notes so an interrupted session can pick up where it left off. Removed or condensed once V1 is done.

## Decisions (made autonomously, user asleep)

- Custom build (not Actual/Firefly): dashboards, reports and net worth first; envelope budgeting later on the same categories.
- Bank sync: **Enable Banking free restricted mode** (GoCardless is closed to new signups since July 2025). Only the Rabobank **betaalrekening** is available through PSD2. Savings, credit card and investments come from CSV/manual input.
- Stack: Node 26 (type stripping, node:sqlite, zero server deps), Preact + signals + esbuild, hand-written SVG charts and service worker.
- Hosting: `tailscale serve --bg --https=8445 http://127.0.0.1:4500` (port 443 is already used by another app with Funnel, so 8443/8444 are taken too). LaunchAgent for the Node process.
- Auth: Tailscale identity headers + loopback check. Allowlist via `.env` (`ALLOWED_LOGINS`).
- Public repo: no personal data in git. Tailnet name, login, keys and the DB live only in `.env` / `data/`.

## Status

- [x] Research (sync options, export formats, stack)
- [x] Foundation: schema, shared types, contracts, db/http core, docs/ARCHITECTURE.md
- [x] Build workflow (6 parallel agents): importers, categorize+ingest, ledger reports, bank+investments, api+ops, frontend (finished 05:25, 446 tests green)
  - Running as workflow run `wf_36e6252e-f8b` (task wqe6ds0io), started 2026-12-01 ~23:55. Script under ~/.claude/projects/.../workflows/scripts/finance-pwa-build-wf_36e6252e-f8b.js. If interrupted, resume with Workflow({scriptPath, resumeFromRunId}).
- [x] Integration: typecheck clean, 446 tests, build OK, end-to-end check with synthetic exports on a scratch instance (port 4599)
- [x] Review workflow + fixes: 23 confirmed findings fixed (bank sync, ledger, importers, frontend, security, ops/docs), 456 tests green, redeployed
- [x] Deploy: run dir ~/Services/finance-app (outside Desktop because of TCC), LaunchAgent nl.finance-app, tailscale serve :8445. Redeploy: scripts/deploy.sh
- [ ] Morning summary for the user
