# AarogyaDamu Release Readiness Report

**Assessment date:** 2026-12-10
**Branch:** `main`
**HEAD:** `9e515da0a9f5a6a1490f003bd3d33e79baba6b1e`
**Remote:** `origin` → `https://github.com/AarogyaDamu/AarogyaDamu-Healthathon-2026.git`

## Outcome

The local web/mobile release gates that do not require PostgreSQL passed. API TypeScript compilation passed independently, but the full API build is currently blocked by a Windows Prisma engine rename error. API/RLS integration tests, backup/restore, hosted authentication, and Render deployment remain unverified because database setup and external Git/Render network access were unavailable. The pending migration was applied only while resetting the disposable test database; it was not applied to the development or hosted database.

For the identity-update pass, the local pilot seed now maps the existing synthetic accounts `doctor.pilot@aarogyadamu.test` and `patient.pilot@aarogyadamu.test` to `Dr. Rupam Choudhary` and `Panu Mirge`. The exact-email update script is idempotent and refuses to run unless exactly one synthetic doctor and one synthetic patient account are found. It was not executed because the local development database currently fails Prisma TLS setup (`P1011`); no hosted database was touched.

## Release changes made in this pass

- Removed embedded localhost API fallbacks from the Doctor Web and Patient Web clients.
- Made missing API configuration fail closed for production builds; development/test fallback is a non-routable test endpoint or relative API path.
- Removed the unused mobile environment helper’s embedded loopback URLs.
- Verified a clean staging-configured Patient PWA export has no localhost, loopback, or `EXPO_PUBLIC_LOCAL_PILOT` markers.
- Preserved the pre-existing broad worktree changes; they were not staged wholesale.

## Verification matrix

| Deliverable | Status | Evidence |
|---|---|---|
| Local API production build | BLOCKED | `npm.cmd run build:api` failed during Prisma engine rename with Windows `EPERM`; independent `npx.cmd tsc --noEmit -p services/api/tsconfig.json` passed. |
| Doctor Web build | PASS | `npm.cmd run build:web`; Vite emitted `apps/web/dist`. |
| Patient PWA export | PASS | Clean staging export completed to `apps/mobile/dist`. |
| API tests | FAIL / NOT RELEASE-GATING | Disposable test DB reset and migration application completed, then the run ended with 38 failed suites / 702 failed tests and 27 passed suites / 369 passed tests, primarily RLS setup-policy failures. |
| Doctor Web tests | PASS | 66/66 after the API fallback fix. |
| Mobile tests | PASS | 86/86. |
| RLS/security | NOT VERIFIED | Database-backed suites could not start without PostgreSQL. |
| Database backup/restore | BLOCKED | No local `pg_dump`, `pg_restore`, `createdb`, `initdb`, or PostgreSQL service was discoverable. |
| Local migration | NOT APPLIED TO DEV/HOSTED | `20261210120000_remove_unverified_diagnosis_year_default` was applied only by the disposable integration-test reset; development DB TLS setup failed and hosted access was not attempted. |
| Git commit | NOT DONE | Existing worktree contains extensive user-owned changes; only a scoped release commit is safe. |
| Git push | NOT DONE | `git ls-remote` could not connect to GitHub (port 443). |
| Render API | NOT VERIFIED | Historical URL checks failed at network connection; no deployment ID available. |
| Doctor Web | NOT VERIFIED | No hosted route verification or deployment ID available. |
| Patient Web | NOT VERIFIED | No hosted route verification or deployment ID available. |
| Hosted login | NOT VERIFIED | No hosted API or authorized synthetic hosted credentials available. |
| Hosted workflows | NOT VERIFIED | No hosted API/database access. |
| Android EAS build | NOT VERIFIED | Expo project ID is configured, but no bounded EAS build was confirmed and no artifact URL/build ID was obtained. |
| Private production storage | BLOCKED | Render manifest does not define verified object-storage configuration; local storage fallback cannot be treated as production-safe. |

## Identity and PDF evidence

- Intended Doctor Portal and Patient Portal identity: `Panu Mirge`.
- Intended clinician identity: `Dr. Rupam Choudhary`.
- Login emails, account IDs, roles, assignments, records, and passwords are preserved by the update design; runtime database verification is pending.
- Existing guide: `C:\\Users\\prana\\Desktop\\AarogyaDamu_Access_Guide_Latest.pdf`.
- SHA-256 before and after this pass: `577391E9FCE5C37C6AC134D508A68DCEF975E53F4CF7184F61446D01E19D28AE`.
- The PDF was not edited, regenerated, copied into the repository, or resent. Its QR targets were not changed.
- Patient PWA export completed again with explicit staging API variables; bundle scan remained clean.
- API test run reached the disposable test database and applied the pending migration there, but ended with 38 failed suites / 702 failed tests and 27 passed suites / 369 passed tests due RLS setup-policy failures. This does not authorize hosted migration or deployment.
- API TypeScript compilation passed independently; `prisma generate` remains blocked by a Windows Prisma engine rename `EPERM` during the full API build.

## Configuration evidence

- Render services in `render.yaml`: `aarogyadamu-api`, `aarogyadamu-doctor-web`, `aarogyadamu-patient-web`.
- All three services currently declare `autoDeploy: false`.
- Render API start command runs `db:deploy:hosted` before starting the API; this is incompatible with the unverified backup/restore and pending-migration gate, so deployment was not triggered.
- Expo project ID is present in `apps/mobile/app.json`; package is `in.panumirge.aarogyadamu`, version `1.0.6`, Android `versionCode` `7`.
- A pre-existing local release APK exists at `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`; this is not evidence of an EAS cloud build or physical-device QA.

## Follow-up deployment audit

- Scoped release commit created: `628b6ef` (`chore(release): update synthetic pilot identities`).
- Push confirmed: `origin/main` = `628b6ef8a99d7a21cf79b49af0f6368c99a9d62a`.
- Render CLI authentication succeeded for the configured account. Existing service IDs are API `srv-dbnfofu7bikc73cef74g`, Doctor Web `srv-dbnhpf3m8hqs73c8l2eg`, and Patient Web `srv-dbnkpl15efls73bkdoog`.
- No Render deployment record exists for commit `628b6ef`; the API remains `autoDeploy=no`. The static services are configured `autoDeploy=yes`, but no new deployment was observed during this bounded check.
- Render health checks for `/health/ready` and both hosted web URLs could not connect from this session. No deployment IDs, hosted login result, or hosted workflow result can therefore be claimed.
- EAS authentication and project linkage were verified (`@panumirge9/aarogyadamu`, project `1d1256b8-eb40-475e-9937-3c2357755396`), but no cloud build was started and no artifact URL/build ID exists.
- Manual Render deployment was intentionally not triggered: the local API production build still fails at Prisma engine rename `EPERM`, the hosted startup command runs migrations, hosted database backup/schema compatibility were not verified, and production private storage remains unverified.

## Final status

**Identity update prepared locally; database-backed demo verification is blocked.** Source/seed changes and non-database gates were verified, but the exact existing accounts were not updated or re-verified because the development database rejected Prisma TLS setup. Code was not pushed and hosted deployment/clinical pilot readiness is not established.
