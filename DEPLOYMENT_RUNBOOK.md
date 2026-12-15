# AarogyaDamu Deployment Runbook

## Current release gate — 2026-12-15

### Blocker-resolution update

The recurring `_security_vault` error is understood: the live API's readiness path performs an intentional forbidden SELECT as `aarogyadamu_app`, which PostgreSQL correctly rejects with `42501`. The local source now removes that SELECT from recurring readiness and retains the privilege-isolation check; the one-shot hosted preflight remains responsible for the negative probe. The repair has not been pushed or deployed.

The six authorized migrations and three later migration directories were reviewed without execution. Neon backup/restore and disposable-branch evidence remain prerequisites. The current pass did not stage, commit, push, deploy, or write to a hosted database.

Local continuation evidence: the real Doctor Web page rendered in Chrome at `http://127.0.0.1:5173/` with the synthetic-only banner, then showed an API session verification failure because no local API/database was available. Web tests passed 69/69, mobile tests 86/86, mocked registration tests 4/4, and the vault readiness regression 1/1. Local PostgreSQL startup was blocked by Windows Docker port-binding restrictions and WSL `E_ACCESSDENIED`; do not treat this as DB integration evidence.

The existing Render services were inspected through the authenticated CLI. API auto-deploy is `no`; Doctor Web and Patient Web auto-deploy are `yes`. The live API is still on deployment `dep-dc62asmi0phs73fj05jg` / commit `9e515da`, while both static portals are live on deployment `dep-dcddcvjm8hqs73a3k7v0` and `dep-dcddcvi9lscs73e79ri0` / commit `12f101b`.

Do not push the local registration implementation until the API has passed the Neon backup/restore and migration gates. A push with the current static-site settings would otherwise publish a Doctor Web client that expects `POST /api/practice/patients/provision` while the API remains on the older deployment.

Render logs currently show `/health/ready` returning HTTP 200, but also repeated restricted-role `42501 permission denied for schema _security_vault` errors. Treat the API as not release-ready until the database-owner preflight and restricted-role checks are resolved and evidenced.

## Services

| Service | Type | Build | Publish/start | Health |
|---|---|---|---|---|
| `aarogyadamu-api` | Render Node web | `npm ci --include=dev && npm run build:contracts && npm run build:api` | `npm --workspace=services/api run db:deploy:hosted && npm --workspace=services/api start` | `/health/ready` |
| `aarogyadamu-doctor-web` | Render static | `npm ci --include=dev && npm run build:contracts && npm run build:web` | `apps/web/dist` | Hosted route |
| `aarogyadamu-patient-web` | Render static | `npm ci --include=dev && npm run build:contracts && npm run build:mobile:web` | `apps/mobile/dist` | Hosted route |

Configured frontend API URL: `https://aarogyadamu-api.onrender.com/api`.

## Required deployment sequence

1. Confirm the intended branch and reviewed commit.
2. Confirm a verified backup and restore drill for the target Neon database.
3. Confirm migration status and compatibility, including `20261210120000_remove_unverified_diagnosis_year_default`.
4. Confirm private production report storage and authorized-download behavior.
5. Deploy API and wait for `/health/ready`.
6. Verify database connectivity, production mode, CORS, and synthetic login.
7. Deploy Doctor Web, then Patient Web.
8. Verify hosted routes and API connectivity from both frontends.
9. Run synthetic role-isolation and core workflow acceptance checks.

## Rollback

- Roll back application services to the last known-good Render deployment if a health or frontend check fails.
- Do not roll back the database destructively.
- If a migration has been applied, use the reviewed forward-fix/recovery plan; never reset production schema from this runbook.
- Preserve the hosted working version when a frontend-only deployment fails.

## Current gate

Deployment is **STOPPED** for this run because backup/restore, database compatibility, private storage, hosted access, and Render control-plane connectivity were not verified.
