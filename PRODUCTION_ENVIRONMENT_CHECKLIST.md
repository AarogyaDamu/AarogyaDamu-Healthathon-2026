# Production Environment Checklist

## Verification update — 2026-12-15

### Security-vault blocker update

The repeated Render `42501 permission denied for schema _security_vault` event is an expected denial caused by the old live readiness implementation querying the isolated vault on every health probe. The local repair stops the application from issuing that unauthorized query and keeps the runtime role unprivileged; it is not live until the database and coordinated deployment gates pass.

The six authorized migrations and three later migration files were reviewed only. No primary or disposable Neon migration was run. Backup/restore, row-count and Appointment-lock evidence, restricted-role RLS integration, hosted identity, and post-deploy smoke remain **unverified**.

Local verification continuation: Chrome rendered the Doctor Web login and synthetic-only banner at `http://127.0.0.1:5173/`; the page could not verify its API session. Web 69/69, mobile 86/86, registration mocks 4/4, and vault regression 1/1 passed. Disposable PostgreSQL remained unavailable (Docker host ports 55432/55433 refused by Windows; WSL access denied). No browser login or database-backed workflow passed.

The existing Render service configuration was read through the authenticated Render CLI. API auto-deploy is `no`; Doctor Web and Patient Web auto-deploy are `yes`. The two static portal URLs returned HTTP 200. The API endpoint timed out from the external request path, while Render logs showed HTTP 200 health probes plus repeated restricted-role `_security_vault` permission errors. No secret values were read or recorded.

Neon backup/restore, database-version verification, restricted-role RLS integration, private storage, hosted email, and hosted identity checks remain unverified. The hosted migration gate is closed because three migration directories later than the six authorized directories are present in the repository and no disposable-branch evidence is available.

Secret values are intentionally omitted. Verify each value in the Render secret/configuration store before deployment.

| Variable | Purpose | Status |
|---|---|---|
| `NODE_ENV`, `APP_ENV` | Runtime mode; staging/production safety gates | Names/configured in `render.yaml`; values not externally verified |
| `DATABASE_URL` | Restricted runtime PostgreSQL connection | Required; not verified |
| `MIGRATION_DATABASE_URL` | Owner migration connection | Required; not verified |
| `APP_RUNTIME_DB_PASSWORD` | Restricted role provisioning/checks | Required; not verified |
| `EXPECTED_NEON_ENDPOINT`, `EXPECTED_NEON_OWNER_ROLE` | Neon identity preflight | Names/configured; values not verified |
| `JWT_SECRET`, `RLS_CONTEXT_SECRET` | Session and tenant-context signing | Render generates values; not externally verified |
| `DOCTOR_INVITATION_SECRET`, `DOCTOR_INVITATION_ADMIN_KEY` | Invitation security | Render generates values; not externally verified |
| `WEB_APP_URL`, `API_PUBLIC_URL`, `FHIR_SERVER_URL` | Public URL and FHIR routing | Static values present in `render.yaml`; hosted reachability not verified |
| `ALLOWED_ORIGINS` | Exact CORS allowlist | Static values present; hosted CORS not verified |
| `EMAIL_PROVIDER`, `RESEND_API_KEY`, `EMAIL_FROM` | Account email delivery | Email disabled in manifest; behavior not hosted-verified |
| `SARVAM_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY` | Optional provider integrations | Secret names present; values not verified |
| `STORAGE_DIR`, `UPLOAD_DIR` | Local storage paths | Not suitable as verified production private storage |
| `GOOGLE_CLOUD_STORAGE_BUCKET` | Candidate private object storage | Not present in Render manifest; production report storage BLOCKED |
| `TRUST_PROXY`, `RATE_LIMIT_STORE` | Proxy/rate-limit behavior | Static values present; hosted behavior not verified |
| `ALLOW_DEMO_AUTH`, `ENABLE_DEV_DEMO_MODE` | Demo-mode controls | Explicitly false in Render manifest |

## Required sign-off evidence

- Backup artifact restored into a separate disposable database.
- Migration status and schema compatibility recorded.
- Private report upload/download authorization tested with synthetic data.
- API readiness and database connectivity confirmed after deployment.
- Doctor and Patient hosted login and core workflows confirmed.
- No secrets or patient data in build artifacts/logs.
