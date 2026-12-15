# AarogyaDamu Release Readiness Report

## 2026-12-15 execution update

This release pass preserved the existing broad user-owned worktree and did not stage, discard, or overwrite it. Current Git state is `main` at `530ecc467e9eae7da3b4dbd7ad64fbebc968a4b9`, with `origin/main` at the same commit; the worktree contains 147 staged paths, 371 changed paths, and 147 untracked paths owned by the existing workspace state.

Local verification completed in this pass:

- `npm run build:contracts`: PASS.
- `npm run db:validate`: PASS.
- `npm run build:api`: PASS after Prisma client generation and TypeScript compilation.
- `npm run build:web`: PASS.
- `npm run build:mobile:web`: PASS; staging export emitted `apps/mobile/dist`.
- `npm run test:web`: PASS, 69/69.
- `npm run test:mobile`: PASS, 86/86.
- Mobile TypeScript typecheck: PASS.
- Guarded registration Jest suite: PASS, 1 suite / 4 tests.
- Protected access-guide PDF SHA-256: PASS, `577391E9FCE5C37C6AC134D508A68DCEF975E53F4CF7184F61446D01E19D28AE`.
- Training video metadata was read from the unchanged local asset; 11 chapters were present and the duration was 525.365 seconds.
- The existing EAS artifact URL returned HTTP 200 with `content-length: 64097596` and `application/octet-stream`: `https://expo.dev/artifacts/eas/jTqucg1rHyytTxkP5bJSbmCmCrHyPOkiMwXUyNGqNZI.apk`. Repository configuration matches package `in.panumirge.aarogyadamu`, version `1.0.6`, version code `7`, and the `preview` internal-APK profile. No physical-device install/runtime test was possible because `adb` is not installed and the local release APK metadata is an older `1.0.1` build.

Hosted control-plane evidence obtained through the authenticated Render CLI:

- API service `srv-dbnfofu7bikc73cef74g`: auto-deploy `no`; current live deployment `dep-dc62asmi0phs73fj05jg`, commit `9e515da0a9f5a6a1490f003bd3d33e79baba6b1e`.
- Doctor Web service `srv-dbnhpf3m8hqs73c8l2eg`: auto-deploy `yes`; current live deployment `dep-dcddcvjm8hqs73a3k7v0`, commit `12f101bc8848863fe1cb2588a2b5faf717abc640`.
- Patient Web service `srv-dbnkpl15efls73bkdoog`: auto-deploy `yes`; current live deployment `dep-dcddcvi9lscs73e79ri0`, commit `12f101bc8848863fe1cb2588a2b5faf717abc640`.
- The two static portal URLs returned HTTP 200 through the escalated network path. The API health endpoint timed out from that path, although Render service logs record repeated `/health/ready` HTTP 200 responses.
- API logs also record repeated `42501 permission denied for schema _security_vault` errors from the restricted runtime. This is a hosted security/readiness issue requiring database-owner investigation; it was not suppressed or bypassed.

Release boundary: no hosted Neon backup/restore evidence, disposable-branch migration run, Appointment lock assessment, or verified restricted-role RLS integration run is available in this environment. The repository contains three later migration directories outside the six explicitly authorized directories (`20261210100000_appointment_notification_and_clinic_assignment_rls`, `20261210110000_clinic_assignment_actor_scope`, and `20261210120000_remove_unverified_diagnosis_year_default`), so the primary migration boundary remains closed. No Render deployment or Git push was triggered by this pass because pushing the local Doctor Web registration changes while the API remains on the older deployment would violate the coordinated-deployment dependency.

**Assessment date:** 2026-12-10
**Branch:** `main`
**HEAD:** `12f101bc8848863fe1cb2588a2b5faf717abc640`
**Remote:** `origin` → `https://github.com/AarogyaDamu/AarogyaDamu-Healthathon-2026.git`

## Outcome

The Doctor Web and Patient Web services were deployed successfully to their existing Render URLs from commit `12f101bc8848863fe1cb2588a2b5faf717abc640`. API TypeScript compilation passed independently, but the full API build is currently blocked by a Windows Prisma engine rename error; the API was not deployed because its startup performs hosted migrations and database safety gates remain unverified. API/RLS integration tests, backup/restore, hosted authentication, hosted identity update, and clinical workflows remain unverified. The pending migration was applied only while resetting the disposable test database; it was not applied to the development or hosted database.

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
| Git commit | PASS | Scoped commits `628b6ef` and `12f101b` contain only reviewed release identity/report files. |
| Git push | PASS | `origin/main` verified at `12f101bc8848863fe1cb2588a2b5faf717abc640`. |
| Render API | NOT VERIFIED | Historical URL checks failed at network connection; no deployment ID available. |
| Doctor Web | DEPLOYED | Render deployment `dep-dcddcvjm8hqs73a3k7v0`, commit `12f101b`; existing URL returned HTTP 200 and application shell. |
| Patient Web | DEPLOYED | Render deployment `dep-dcddcvi9lscs73e79ri0`, commit `12f101b`; existing URL returned HTTP 200 and application shell. |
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
- Local `render.yaml` declares `autoDeploy: false`, but live Render configuration is API `autoDeploy=no`; Doctor Web and Patient Web are `autoDeploy=yes`.
- Render API start command runs `db:deploy:hosted` before starting the API; this is incompatible with the unverified backup/restore and pending-migration gate, so deployment was not triggered.
- Expo project ID is present in `apps/mobile/app.json`; package is `in.panumirge.aarogyadamu`, version `1.0.6`, Android `versionCode` `7`.
- A pre-existing local release APK exists at `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`; this is not evidence of an EAS cloud build or physical-device QA.

## Follow-up deployment audit

- Scoped release commit created: `628b6ef` (`chore(release): update synthetic pilot identities`); deployment audit commit: `12f101b` (`docs(release): record deployment audit`).
- Push confirmed: `origin/main` = `12f101bc8848863fe1cb2588a2b5faf717abc640`.
- Render CLI authentication succeeded for the configured account. Existing service IDs are API `srv-dbnfofu7bikc73cef74g`, Doctor Web `srv-dbnhpf3m8hqs73c8l2eg`, and Patient Web `srv-dbnkpl15efls73bkdoog`.
- Doctor Web deployment `dep-dcddcvjm8hqs73a3k7v0` and Patient Web deployment `dep-dcddcvi9lscs73e79ri0` are `live` on commit `12f101b`; both existing URLs returned HTTP 200 with application shells.
- API health check at `/health/ready` timed out; no API deployment was triggered, and no hosted login or workflow result can be claimed.
- EAS authentication and project linkage were verified (`@panumirge9/aarogyadamu`, project `1d1256b8-eb40-475e-9937-3c2357755396`). Internal Android build `10f664f7-cd7c-4f92-a3b0-90510236f4c3` is `IN_QUEUE`; no artifact URL exists yet.
- The unchanged PDF's expected Doctor and Patient QR destinations remain the existing Render URLs. A compatible decoder was unavailable in the active Python runtimes, so a direct QR payload decode is not claimed; the PDF was not edited.
- Manual Render deployment was intentionally not triggered: the local API production build still fails at Prisma engine rename `EPERM`, the hosted startup command runs migrations, hosted database backup/schema compatibility were not verified, and production private storage remains unverified.

## Android EAS queue audit

- EAS account/project verification passed for `panumirge9` / `@panumirge9/aarogyadamu`.
- Existing build `10f664f7-cd7c-4f92-a3b0-90510236f4c3` remains `IN_QUEUE`, with no worker assignment, logs, or artifact URL. It targets commit `12f101bc8848863fe1cb2588a2b5faf717abc640`.
- The current `origin/main` mobile tree is unchanged relative to that build commit; newer commits are documentation-only. The queued build is therefore valid and was not cancelled or duplicated.
- Expo’s official EAS status page reported all systems operational; no service incident was identified. The evidence supports ordinary free-tier queue capacity waiting, not a source-code build failure.
- Android configuration is correct for an internal APK: package `in.panumirge.aarogyadamu`, version `1.0.6`, versionCode `7`, profile `preview`, `buildType=apk`, and staging HTTPS API URL.
- Windows has Java 21 and Android SDK files, but no verified release/upload keystore is present; only `debug.keystore` was found. `adb`, `sdkmanager`, and `avdmanager` are not on PATH. A local debug-signed APK would not be distributed or represented as a valid release fallback.
- Current Android verdict: **QUEUED — WAITING FOR EAS CAPACITY**. No APK artifact URL exists yet, and no installation or physical-device QA is claimed.

## Final status

**Doctor Web and Patient Web deployed; API and hosted identity verification remain blocked.** Code is pushed and both existing portal URLs serve the deployed commit, but the exact hosted accounts were not updated or re-verified because hosted database backup/access safeguards are unavailable. API deployment, hosted login, clinical workflows, private production storage, and controlled clinical pilot readiness are not established.
