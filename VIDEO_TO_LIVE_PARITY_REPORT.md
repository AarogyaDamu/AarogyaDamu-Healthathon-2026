# AarogyaDamu Video-to-Live Parity Report

Assessment date: 2026-12-15
Reference asset: `release-artifacts/demo/AarogyaDamu_Doctor_Training_Sarvam_Final.mp4`
Reference duration: 525.365 seconds
Reference chapters: 11
Asset handling: metadata was inspected only; the video was not edited, transcoded, replaced, or deleted.

## Evidence boundary

The local source and automated tests were inspected and run. The hosted API and database were not used for a clinical workflow because Neon backup/restore and the authorized six-migration disposable-branch gates were unavailable. Therefore, “local verified” below means source plus automated evidence, not hosted end-to-end verification.

The live API also remains on the older readiness implementation that probes `_security_vault` on every health request and logs the expected `42501` denial. A local source repair removes that recurring unauthorized query; it has not been deployed, so hosted parity and hosted smoke remain unverified.

Local browser smoke: Chrome loaded the Doctor Web login at `http://127.0.0.1:5173/` and showed the synthetic-only environment banner. The API refresh/session check failed because the API could not connect to a local database. Responsive registration, login, and downstream workflows were not browser-accepted. Re-run in a local pilot environment with working PostgreSQL before marking these verified.

| Video chapter | Current implementation and access path | Classification in this pass | Evidence / limitation |
|---|---|---|---|
| 01 Introduction | Doctor Web shell, authentication provider, and workstation composition | Implemented locally; hosted login unverified | Doctor Web build passed; hosted static shell returned HTTP 200 |
| 02 Clinic Setup and Staff | `PracticeSettingsModal` is mounted from `DoctorWorkstation`; practice role and settings routes exist | Implemented locally; owner controls role-restricted | Source wiring inspected; no hosted staff mutation performed |
| 03 Add a New Patient | Three-step `Register New Patient` modal in `DoctorDashboard`; `provisionClinicPatient` calls `/practice/patients/provision` | Implemented locally; hosted registration unverified | Web suite 69/69; registration suite 4/4 |
| 04 Assign Patient to a Doctor | Provisioning service creates/updates `DoctorPatientAssignment` under tenant context | Backend and local contract verified; hosted persistence unverified | Registration test asserts assignment upsert; no live patient was created |
| 05 Record Patient Medical History | Registration accepts conditions, allergies, medications, and medical history; supplied sections persist to `HealthDocument` | Implemented locally; hosted persistence unverified | Registration suite covers supplied-history persistence; missing diagnosis remains `UNKNOWN` / `NULL` |
| 06 Doctor Reviews Patient Information | Patient drawer exposes Summary/Vitals, Health Record, Journal, Medications, Clinical Review, and timeline-related views | Implemented locally; hosted data unverified | Web source and tests verified; no synthetic hosted record was read |
| 07 Appointment Confirmation and Decline | `DoctorAppointments` supports appointment list, intake review, confirmation, cancellation, and status transitions | Implemented locally; external delivery unverified | Appointment web tests passed; in-app behavior is distinct from disabled/unverified email |
| 08 Consultation and Digital Prescription | Consultation workspace is mounted from the patient drawer; prescription creation and clinician authorization routes exist | Implemented locally; database workflow unverified | Source wiring and local tests available; no clinical note or prescription was created |
| 09 Patient Receives Prescription | Patient/mobile clients expose medication and prescription views with authorization-state handling | Implemented locally; cross-portal visibility unverified | Mobile tests passed; no hosted patient login was performed |
| 10 Patient Application and Follow-Up | Patient PWA export, health timeline, appointments, care-plan tasks, and notification clients are present | Implemented locally; hosted synchronization unverified | Patient PWA export and mobile tests passed |
| 11 Caregiver Coordination and Closing | Caregiver consent, permission-scoped dependents/tasks/medications, and revocation handling exist | Implemented locally; hosted consent lifecycle unverified | Mobile tests passed; no hosted caregiver consent was changed |

## Additional modules inspected

- Practice settings: mounted and accessible through the workstation account menu; owner/staff behavior remains API-role controlled.
- Consultation workspace: imported and mounted from the selected-patient drawer.
- Clinical Review workspace: imported and mounted as a Health Record sub-tab.
- Doctor Glucose Monitoring: imported and mounted as a Health Tracking sub-tab. The UI distinguishes imported/connected telemetry from absent data; no live CGM device integration is claimed.
- Practice Billing: `PracticeBillingModal.tsx` exists but is not imported by the active workstation. Current Doctor UI tests explicitly exclude Billing & Collections from the Doctor surface; it remains intentionally unavailable from the current Doctor workflow pending an owner-authorized entry point.
- Agent Activity Feed: the current clinical workspace intentionally exposes the governed clinical views and excludes the old agent-feed surface; no live agent-feed capability is claimed.
- Binary reports: private persistent storage was not verified; no upload/download persistence is claimed.

## Release conclusion

The approved training flow is represented in the local Doctor Workstation and its registration path is covered by local tests. The parity matrix is not a hosted acceptance record: the live Doctor Web and Patient Web deployments remain on `12f101b`, the live API remains on `9e515da`, and the API/database release boundary is blocked by missing Neon backup/restore evidence, unexpected later migration directories, and repeated `_security_vault` restricted-role errors in Render logs.
