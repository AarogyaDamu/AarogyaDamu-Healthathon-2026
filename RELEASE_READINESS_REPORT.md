# AarogyaDamu Release Readiness Report

## 2026-12-15 execution update

### Hosted blocker-resolution pass

- Root cause confirmed: the live API at commit `9e515da0a9f5a6a1490f003bd3d33e79baba6b1e` executes `SELECT secret FROM _security_vault.rls_signing_key` on every `/health/ready` request. Render logs show the expected restricted-role `42501` denial approximately every five seconds. The runtime role is intentionally denied access; this is an application readiness-probe defect, not evidence that the vault should be granted to `aarogyadamu_app`.
- Local repair is present but not yet deployed: recurring readiness now relies only on the non-invasive `has_schema_privilege(..., 'USAGE')` check and no longer attempts the forbidden vault SELECT. A focused health regression passed; API build and Prisma schema validation passed. The full health suite remains unverified because `127.0.0.1:55432` was unavailable.
- All nine newly supplied migration files were read in full. The six authorized files are `20261202100000_usage_monitoring_analytics`, `20261206100000_commercial_monitoring_tenant_isolation`, `20261207100000_clinic_assignment_rls`, `20261208100000_realtime_rx_and_notifications_outbox`, `20261208130000_intake_completion_and_clinic_timezone`, and `20261208140000_caregiver_legacy_task_completion_rls`. The three later files are `20261210100000_appointment_notification_and_clinic_assignment_rls`, `20261210110000_clinic_assignment_actor_scope`, and `20261210120000_remove_unverified_diagnosis_year_default`; none was applied.
- No Neon backup/restore branch, Appointment lock/size assessment, disposable-branch migration run, or hosted identity update was performed. The browser host is unavailable and no approved database backup tooling/connection was available, so the primary migration and deployment gates remain closed.
- No new staging, commit, push, Render deploy, or hosted database write was performed in this pass. Existing local release documentation commits remain ahead of `origin/main` by two commits, and unrelated user-owned worktree changes remain untouched.

### Local-only verification continuation

- Current local verification rerun: Doctor Web tests **69/69 passed** (`npm.cmd run test:web`); Patient/Mobile tests **86/86 passed** (`npm.cmd run test:mobile`); registration route mock tests **4/4 passed**; vault readiness regression **1/1 passed**; `npm.cmd run build:api` and `npm.cmd run db:validate` passed.
- A native Chrome session loaded `http://127.0.0.1:5173/` and rendered the local doctor login plus the explicit synthetic-only banner. The app displayed “Unable to verify your session right now”; browser console recorded failed API refresh fetches. This is a successful frontend render smoke test and a failed API connectivity check; no login, dashboard, registration, or persistence acceptance is claimed.
- Disposable PostgreSQL could not be started in this environment: Docker daemon access required escalation; after access, Windows refused local port bindings on 55432 and 55433. WSL returned `E_ACCESSDENIED` when checked and when the local PostgreSQL start path was attempted. Existing unrelated Docker containers were not modified. The database-dependent health suite consequently remains unverified.
- This local-only pass did not change application source after the readiness repair; four release reports contain this continuation evidence. No files were staged or committed.

### Local PostgreSQL recovery and Doctor Workstation acceptance (2026-12-15)

This evidence supersedes the earlier local-database-unavailable statements above. All work used synthetic accounts and records in a new localhost-only disposable PostgreSQL container; no existing container or database was modified.

- **Windows environment:** No native PostgreSQL installation directory or host `psql`, `pg_dump`, `pg_restore`, or `postgres` executable was found. The common PostgreSQL service query returned no service; the broader Windows service inventory failed with Access Denied, so that inventory is incomplete. WSL returned `E_ACCESSDENIED`. Windows excludes TCP ports 55354–55553, which explains the failures on 55432–55434. Port 5434 was unused and accepted a loopback-only binding.
- **Selected environment and tools:** PostgreSQL 16.14 runs in the new Docker container `aarogyadamu-local-acceptance-pg`, bound only to `127.0.0.1:5434`. The dedicated database is `aarogya_acceptance_test`. The container provides `psql`, `pg_dump`, `pg_restore`, and `postgres`; the existing containers were left unchanged. The disposable database remains available locally; the API and Vite processes used for verification were stopped.
- **Identity and migrations:** Prisma connected to `aarogya_acceptance_test` on PostgreSQL 16.14. Migrations ran through separate local migration and runtime roles. The runtime `aarogyadamu_app` role verified as `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, and `NOCREATEROLE`; it cannot read `_security_vault` or `_prisma_migrations`, and `TRUNCATE` is denied. The filtered local chain applied 19 migrations through `20261208140000_caregiver_legacy_task_completion_rls`. The three unauthorized December 10 migrations were excluded. No hosted database was contacted.
- **Database-backed API acceptance:** `/health/ready` returned ready. Real HTTP requests through the restricted runtime role registered a synthetic patient; PostgreSQL persisted demographics, clinical history, and an active doctor assignment. Duplicate registration returned 409. Activation token generation, activation, single-use replay rejection, patient login, and doctor roster listing passed. Patient-role provisioning returned 403. A second practice saw zero patient profile, history-document, and assignment rows. An intentional transaction exception rolled back the profile update, and the registration audit event was present. The full DB-backed API health suite passed **8/8** after making its synthetic fixture use signed patient context and a separate local cleanup connection. The registration route unit tests passed **4/4**.
- **RLS blocker:** The local migration `20261115160000_native_rls_and_role_separation` defines `user_read_policy` on `User` as `USING (true)`. A restricted runtime query without tenant context could see user rows. Patient profiles, history documents, and assignments were isolated by signed context, but the `User` table did not pass the unscoped-visibility check. This is recorded as an unresolved release security blocker; no policy was weakened or modified in this pass.
- **Registration implementation repair:** The patient provisioning service now creates the patient, assignment, intake history, and activation token in one transaction, establishing the assignment before the history insert so the existing assigned-clinician RLS policy authorizes the history write. The unit mock now supports that transaction and asserts this ordering. This repaired the observed 42501 failure without changing database policy.
- **Browser acceptance:** Not completed. The Windows computer-use helper timed out twice while capturing the Chrome window, including after one fresh-window retry. Therefore Doctor Login → Dashboard → registration → activation → roster/profile refresh was not verified in-browser, and no UI acceptance is claimed.
- **Remaining schema detail:** Because the authorized chain stops before December 10, the local database retains the prior `diagnosisYear` default. The application explicitly supplies `null` when the intake omits a diagnosis year; none of the unauthorized migrations was run to alter the default.
- **Release boundaries:** No production/Neon access, hosted migration, deployment, Git staging/commit/push, or PDF/video change occurred. The existing PDF/video hashes remain unchanged. Git changes remain unstaged.

This release pass preserved the broad user-owned worktree and did not stage, discard, or overwrite unrelated changes. At close, branch `main` is at `50f5177ac1113f833158807eecda17f6a764f78c`; Git reports zero staged paths, 229 unstaged paths, and 145 untracked paths, including the local acceptance test added in this pass. No commit or remote reference was changed.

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

## Local PostgreSQL and Doctor workflow acceptance — 2026-12-15

This entry records a later, local-only verification pass and supersedes earlier statements in this report that local PostgreSQL, database-backed acceptance, or the API build were unavailable. It does not change the hosted release boundary or authorize a deployment.

### Local database environment

- Windows-native PostgreSQL installation, Windows services, and host-native PostgreSQL executables could not be fully verified because the service inventory returned Access Denied. `psql`, `pg_dump`, `pg_restore`, and `postgres` are available inside the new disposable PostgreSQL container.
- Docker host binds on 55432–55434 were denied by the Windows excluded-port range; WSL returned `E_ACCESSDENIED`. The previously failing paths were not repeated. The disposable container `aarogyadamu-local-acceptance-pg` is reachable only on `127.0.0.1:5434`; this port was verified unused before creation. Existing containers were left untouched.
- Database identity was checked before migration and testing: `aarogya_acceptance_test`, PostgreSQL 16.14. Its current user was `local_admin` for migration/fixture-only actions. The application connected as `aarogyadamu_app`, verified `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEROLE`, and `NOCREATEDB`.
- Nineteen migrations were applied through `20261208140000_caregiver_legacy_task_completion_rls`. The Prisma migration table contains zero `20261210%` rows. The nine pending files and all three December 10 migrations were excluded. No hosted/Neon connection or migration was used.
- `PatientProfile.diagnosisYear` still has the pre-existing database default `2021`. Registration explicitly writes `NULL` when omitted; the database-backed acceptance verified the persisted value is `NULL`. `20261210120000_remove_unverified_diagnosis_year_default` was not executed.

### Local `User` RLS repair

- The former `user_read_policy USING (true)` was replaced only in the disposable database. The replacement allows the signed user, assigned doctor/patient relationships, active consent-scoped caregiver relationships, authorized active practice membership, named signed worker contexts, and a login lookup constrained to the exact signed email claim. An app-role query without context returned zero `User` rows; setting unsigned worker/email GUCs also returned zero rows.
- The `LOGIN_WORKER` email claim is signed into the transaction-bound context and is accepted only with that worker scope. The context verifier retains the existing 10-field and 11-field formats and accepts the new 12-field form. The login query remains an exact email lookup under `LOGIN_WORKER`.
- The verifier’s `SECURITY DEFINER` owner is now `aarogyadamu_context_verifier`, a `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS` role with access only to the signing-key table and HMAC routine. Relationship predicates use `aarogyadamu_relationship_checker`, also non-login/non-superuser/non-bypass, with only the specific columns they read and role-targeted RLS policies. Neither helper role is a member of `aarogyadamu_app`. Context extractors, `is_system_worker`, and `current_app_login_email` execute as invoker. The table owner remains `local_admin`; RLS is enabled, FORCE is off, and the runtime role is neither owner nor bypass role.
- The future-change artifact is [20261215_scoped_user_reads.sql](services/api/prisma/security-proposals/20261215_scoped_user_reads.sql). It is outside Prisma’s migration chain and contains a database-name guard that refuses every database except `aarogya_acceptance_test`. Historical migrations were not edited and Prisma migration history was not changed for the proposal.

### Database-backed verification

- Direct Jest execution, without the migration-reset wrapper, against the restricted application role: API health suite **8/8 passed**.
- Synthetic doctor registration acceptance: **1/1 passed**. It exercised doctor login through the signed email-scoped login path; empty unscoped `User` visibility; mismatched login-scope isolation; patient registration; duplicate rejection; activation; activation-token replay rejection; patient login; unauthorized patient provisioning rejection; doctor roster and profile reads; and a second-tenant visibility denial.
- Persisted database evidence verified patient date of birth and allergies, `diagnosisYear IS NULL`, clinical-history document contents, active doctor-patient assignment, and the `CLINIC_PATIENT_PROVISIONED` audit row. A deliberate transaction exception rolled back its synthetic clinical-history row.
- Combined final run: **2 suites / 9 tests passed**. Fixture creation and evidence reads used the local test admin connection only; all API requests and RLS operations used `aarogyadamu_app`. No mock replaced the database checks.
- `npm.cmd run build:api`: PASS. `npm.cmd run db:validate`: PASS. `npm.cmd run build:web`: PASS (Vite printed existing configuration/plugin deprecation warnings).

### Browser acceptance and remaining release gates

- Browser automation could not be used: the browser access host reported unavailable and exposed no browser tabs; both attempts to inspect the open Chrome window through the available UI bridge failed to capture its accessibility state. No Playwright/Puppeteer package is installed in the workspace. No software was installed. Therefore the requested visible-browser sequence, page refresh, and browser-rendered persistence are **NOT VERIFIED**; the passing API/database journey is not presented as browser acceptance.
- Native Windows service inspection and browser access remain environment blockers. The next local action needed is restoring the browser-control host or providing an already-installed browser automation path; no PostgreSQL installation or Docker/WSL retry is needed for API/database tests.
- No Git staging, commit, push, Render deployment, hosted database operation, PDF edit, or training-video edit was performed in this pass.
- Worktree at report time: branch `main`, HEAD `50f5177ac1113f833158807eecda17f6a764f78c`, 229 modified tracked files, 1,571 untracked entries, and zero staged files. Existing worktree content was preserved.

## Production release gate check — 2026-12-15

- Fresh Render CLI inspection (v2.39.0) confirms the existing API service `srv-dbnfofu7bikc73cef74g` has auto-deploy `no`; Doctor Web `srv-dbnhpf3m8hqs73c8l2eg` and Patient Web `srv-dbnkpl15efls73bkdoog` have auto-deploy `yes` on `main`. No service setting was changed.
- Latest Render control-plane deployments remain API `dep-dc62asmi0phs73fj05jg` at `9e515da0a9f5a6a1490f003bd3d33e79baba6b1e`, Doctor Web `dep-dcddcvjm8hqs73a3k7v0` at `12f101bc8848863fe1cb2588a2b5faf717abc640`, and Patient Web `dep-dcddcvi9lscs73e79ri0` at `12f101bc8848863fe1cb2588a2b5faf717abc640`. These are control-plane `live` statuses, not new workflow acceptance. Read-only endpoint checks could not establish HTTP readiness from this environment.
- GitHub remote HEAD could not be queried: connection to `github.com:443` failed. Local branch is `main`, HEAD `50f5177ac1113f833158807eecda17f6a764f78c`; 229 tracked files are modified, 1,572 entries are untracked after adding the migration, and zero files are staged. No push or commit was attempted.
- The release migration chain now includes [20261209100000_scoped_user_reads_and_context_verifier](services/api/prisma/migrations/20261209100000_scoped_user_reads_and_context_verifier/migration.sql), ordered after the six Dec 2–8 migrations and before the Dec 10 migrations. The SQL was applied directly to the disposable local database and completed; this was not `prisma migrate deploy`, and no migration-history row was inserted for that direct rehearsal. The test DB still records 19 Prisma migrations through Dec 8 and zero Dec 10 migrations.
- Production migration history, backup ID, Neon branch, restore verification and production Appointment size/row count remain unknown. No Neon CLI or connector is available in this environment, and no Neon-related environment variable was present. No hosted database credentials were read or used.
- Render currently uses API start command `npm --workspace=services/api run db:deploy:hosted && npm --workspace=services/api start`. The deploy script verifies the migration owner and CREATEROLE, then invokes `prisma migrate deploy` using the migration URL; it processes every pending migration in sequence. The six Dec 2–8 migrations remain conditional on backup, restore, rehearsal, integrity and lock checks. The three Dec 10 migrations are not authorized; they cannot be bypassed or marked applied.
- Review of the three unauthorized files: `20261210100000` scopes clinic assignment worker policies to signed current-practice doctors and constrains patient appointment-request notification insertion; `20261210110000` allows a signed OWNER/DOCTOR to assign an active doctor in that same practice; `20261210120000` changes the `diabetesType` default to `UNKNOWN` and drops the `diagnosisYear` default for future omitted values. None was executed. Existing rows are not rewritten by the Dec 10 default change.
- `20261208130000_intake_completion_and_clinic_timezone` converts `Appointment.scheduledAt` from timestamp-without-time-zone using UTC interpretation to `TIMESTAMPTZ(3)` and adds Kolkata timezone defaults to appointments and doctor availability. Its ACCESS EXCLUSIVE lock duration, table rewrite behavior and production impact cannot be assessed without the required Neon rehearsal and table-size evidence.
- Production migration and deployment are **BLOCKED** pending Neon owner access, verified backup and disposable-branch rehearsal, migration-history verification, Appointment lock assessment, browser acceptance, and explicit authorization for the three Dec 10 migrations. Render frontend auto-deploy remains enabled, so a push would deploy the frontends before the API; no push was made.
