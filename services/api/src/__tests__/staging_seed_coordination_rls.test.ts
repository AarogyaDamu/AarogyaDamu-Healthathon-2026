import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { app } from '../server';
import { withTenantTransaction } from '../db/tenantContext';
import {
  ensureStagingDemoDoctor,
  DEMO_DOCTOR_EMAIL,
  DEMO_PATIENT_EMAIL,
  DEMO_PATIENT2_EMAIL,
  DEMO_PATIENT3_EMAIL,
  DEMO_CAREGIVER_EMAIL,
  DEFAULT_DEMO_PASSWORD,
  SYNTHETIC_DEMO_BANNER,
} from '../services/stagingDemoSeed';
import { env } from '../config/env';
import { setFeatureFlag } from '../features/featureFlags';

describe('Staging Synthetic Pilot Dataset, RLS Isolation & Cross-App Coordination (PostgreSQL 18)', () => {
  let appPrisma: PrismaClient;
  let adminPrisma: PrismaClient;

  const existingDoctorPassword = 'ExistingDoctorProvisioned2026!';
  const patientCompanionPassword = 'PatientCompanionStrong2026!';
  const patient2Password = 'PatientTwoStrongSecret2026!';
  const patient3Password = 'PatientThreeStrongSecret2026!';
  const caregiverPassword = 'CaregiverStrongSecret2026!';
  const unassignedDoctorPassword = 'UnassignedDocStrong2026!';
  const realUserEmail = `pranav.real.${Date.now()}@example.com`;
  const unassignedDocEmail = `dr.unassigned.${Date.now()}@aarogyadamu.local`;

  let realUser: any;
  let unassignedDoctor: any;
  let seededResult: any;

  let doctorToken: string;
  let patient1Token: string;
  let patient2Token: string;
  let patient3Token: string;
  let unassignedDocToken: string;
  let realUserToken: string;

  let patient1Id: string;
  let patient2Id: string;
  let patient3Id: string;

  function buildRoleDbUrl(rawUrl: string, targetDb: string, username?: string, password?: string) {
    const u = new URL(rawUrl);
    u.pathname = `/${targetDb}`;
    if (username !== undefined) u.username = username;
    if (password !== undefined) u.password = password;
    return u.toString();
  }

  async function loginAs(email: string, password: string) {
    const res = await request(app).post('/api/auth/login').send({ email, password });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    return res.body;
  }

  beforeAll(async () => {
    const rawUrl =
      process.env.DATABASE_URL ||
      'postgresql://aarogyadamu:local-audit-password@127.0.0.1:55432/aarogyadamu_test?schema=public';
    const parsedRaw = new URL(rawUrl);
    const targetDb = parsedRaw.pathname.replace(/^\//, '').split('?')[0] || 'aarogyadamu_test';
    expect(targetDb).toBe('aarogyadamu_test');

    const appUrl = buildRoleDbUrl(
      rawUrl,
      targetDb,
      'aarogyadamu_app',
      process.env.APP_RUNTIME_DB_PASSWORD || 'AarogyaAppRuntime2026!',
    );
    const adminUrl = buildRoleDbUrl(
      process.env.ADMIN_DATABASE_URL?.trim() || rawUrl,
      targetDb,
    );

    appPrisma = new PrismaClient({ datasources: { db: { url: appUrl } } });
    adminPrisma = new PrismaClient({ datasources: { db: { url: adminUrl } } });

    // Pre-provision:
    // 1. Existing doctor account (simulating pre-provisioned dr.rc@aarogyadamu.local in Neon)
    const docHash = await bcrypt.hash(existingDoctorPassword, 10);
    await adminPrisma.user.upsert({
      where: { email: DEMO_DOCTOR_EMAIL },
      create: {
        email: DEMO_DOCTOR_EMAIL,
        passwordHash: docHash,
        isClinician: true,
        isActive: true,
        isSyntheticDemo: true,
      },
      update: {
        passwordHash: docHash,
        isClinician: true,
        isActive: true,
        isSyntheticDemo: true,
      },
    });

    // The seed preserves existing credentials. Earlier suites may have already
    // created these synthetic accounts with different test passwords.
    for (const [email, password] of [
      [DEMO_PATIENT_EMAIL, patientCompanionPassword],
      [DEMO_PATIENT2_EMAIL, patient2Password],
      [DEMO_PATIENT3_EMAIL, patient3Password],
      [DEMO_CAREGIVER_EMAIL, caregiverPassword],
    ]) {
      await adminPrisma.user.updateMany({
        where: { email, isSyntheticDemo: true },
        data: { passwordHash: await bcrypt.hash(password, 10) },
      });
    }

    // 2. Real non-synthetic patient account (simulating real registered user that must NEVER be touched)
    const realHash = await bcrypt.hash('PranavRealAccount2026!', 10);
    realUser = await adminPrisma.user.create({
      data: {
        email: realUserEmail,
        passwordHash: realHash,
        isClinician: false,
        isActive: true,
        isSyntheticDemo: false,
        profile: {
          create: {
            fullName: 'Pranav Real User',
            diabetesType: 'TYPE_2_DIABETES',
          },
        },
      },
    });

    // 3. Unassigned second clinician
    const unDocHash = await bcrypt.hash(unassignedDoctorPassword, 10);
    unassignedDoctor = await adminPrisma.user.create({
      data: {
        email: unassignedDocEmail,
        passwordHash: unDocHash,
        isClinician: true,
        isActive: true,
        isSyntheticDemo: true,
        profile: {
          create: {
            fullName: 'Dr. Unassigned Clinician',
            diabetesType: 'UNKNOWN',
          },
        },
      },
    });
  });

  afterAll(async () => {
    await appPrisma?.$disconnect();
    await adminPrisma?.$disconnect();
  });

  test('01. Target database is isolated test DB and aarogyadamu_app is least-privilege (NOSUPERUSER, NOBYPASSRLS)', async () => {
    const rows = await appPrisma.$queryRawUnsafe<
      Array<{ db: string; role: string; rolsuper: boolean; rolbypassrls: boolean }>
    >(
      'SELECT current_database() AS db, current_user AS role, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    );
    expect(rows[0].db).toBe('aarogyadamu_test');
    expect(rows[0].role).toBe('aarogyadamu_app');
    expect(rows[0].rolsuper).toBe(false);
    expect(rows[0].rolbypassrls).toBe(false);

    // FeatureFlag must remain read-only to aarogyadamu_app
    await expect(
      appPrisma.featureFlag.upsert({
        where: { id: 'P0_7_AGENTIC_EXECUTION' },
        create: { id: 'P0_7_AGENTIC_EXECUTION', name: 'Blocked', isEnabled: true, rolloutTier: 'staging' },
        update: { isEnabled: true },
      }),
    ).rejects.toThrow(/42501|row-level security/i);
  });

  test('02. Environment and credential safety guards fail closed against production and shared/default secrets', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevProcessAppEnv = process.env.APP_ENV;
    const prevAppEnv = env.APP_ENV;
    const prevEndpoint = env.EXPECTED_NEON_ENDPOINT;

    // 2a. Strict refusal when APP_ENV === production
    process.env.APP_ENV = 'production';
    env.APP_ENV = 'production';
    try {
      const skipped = await ensureStagingDemoDoctor(appPrisma);
      expect(skipped.success).toBe(false);
      expect(skipped.actionTaken).toBe('SKIPPED_PRODUCTION');
    } finally {
      if (prevProcessAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = prevProcessAppEnv;
      env.APP_ENV = prevAppEnv;
    }

    // 2b. Strict refusal in production runtime without APP_ENV=staging
    process.env.NODE_ENV = 'production';
    process.env.APP_ENV = 'development';
    env.APP_ENV = 'development';
    try {
      await expect(
        ensureStagingDemoDoctor(appPrisma, { patientPassword: patientCompanionPassword }),
      ).rejects.toThrow(/requires APP_ENV=staging/i);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevProcessAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = prevProcessAppEnv;
      env.APP_ENV = prevAppEnv;
    }

    // 2c. Strict refusal of shared default password or missing companion password in deployed staging mode
    process.env.NODE_ENV = 'production';
    process.env.APP_ENV = 'staging';
    env.APP_ENV = 'staging';
    env.EXPECTED_NEON_ENDPOINT = 'ep-demo-pooler.ap-southeast-1.aws.neon.tech';
    try {
      await expect(
        ensureStagingDemoDoctor(appPrisma, {
          patientPassword: DEFAULT_DEMO_PASSWORD,
        }),
      ).rejects.toThrow(/non-default password/i);

      await expect(
        ensureStagingDemoDoctor(appPrisma, {
          doctorPassword: existingDoctorPassword,
          patientPassword: existingDoctorPassword,
        }),
      ).rejects.toThrow(/must not be shared/i);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevProcessAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = prevProcessAppEnv;
      env.APP_ENV = prevAppEnv;
      env.EXPECTED_NEON_ENDPOINT = prevEndpoint;
    }
  });

  test('03. Seeds complete coordinated 3-patient synthetic dataset strictly under aarogyadamu_app RLS and preserves existing doctor login', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevProcessAppEnv = process.env.APP_ENV;
    const prevAppEnv = env.APP_ENV;
    const prevEndpoint = env.EXPECTED_NEON_ENDPOINT;
    process.env.NODE_ENV = 'production';
    process.env.APP_ENV = 'staging';
    env.APP_ENV = 'staging';
    env.EXPECTED_NEON_ENDPOINT = 'ep-demo-pooler.ap-southeast-1.aws.neon.tech';

    try {
      seededResult = await ensureStagingDemoDoctor(appPrisma, {
        patientPassword: patientCompanionPassword,
        patient2Password,
        patient3Password,
        caregiverPassword,
      });

      expect(seededResult.success).toBe(true);
      expect(seededResult.doctorEmail).toBe(DEMO_DOCTOR_EMAIL);
      expect(seededResult.isClinician).toBe(true);
      expect(seededResult.isActive).toBe(true);
      expect(seededResult.hasPatientLink).toBe(true);
      expect(seededResult.syntheticPatients).toHaveLength(3);
      expect(seededResult.stats?.assignments).toBe(3);
      expect(seededResult.stats?.carePlans).toBe(3);
      expect(seededResult.stats?.medicationSchedules).toBeGreaterThanOrEqual(6);
      expect(seededResult.stats?.adherenceEvents).toBeGreaterThanOrEqual(24);
      expect(seededResult.stats?.careTasks).toBeGreaterThanOrEqual(10);
      expect(seededResult.stats?.journeyMilestones).toBeGreaterThanOrEqual(12);
      expect(seededResult.stats?.healthDocuments).toBeGreaterThanOrEqual(4);
      expect(seededResult.stats?.appointments).toBeGreaterThanOrEqual(6);
      expect(seededResult.stats?.consultationNotes).toBeGreaterThanOrEqual(3);
      expect(seededResult.stats?.agentProposals).toBeGreaterThanOrEqual(1);
      expect(seededResult.stats?.auditEvents).toBe(3);
      expect(seededResult.featureFlagsSummary?.agenticFlagsDisabled).toBe(true);

      // Idempotent second run under restricted aarogyadamu_app role (must not fail on immutable ConsultationNote/Adherence/Document)
      const secondRun = await ensureStagingDemoDoctor(appPrisma, {
        patientPassword: patientCompanionPassword,
        patient2Password,
        patient3Password,
        caregiverPassword,
      });
      expect(secondRun.success).toBe(true);
      expect(secondRun.actionTaken).toBe('ALREADY_VALID');
      expect(secondRun.stats?.assignments).toBe(3);

      // Ensure zero secrets, JWTs, refresh tokens, or DB URLs leaked in seed result
      const serialized = JSON.stringify(seededResult);
      expect(serialized).not.toContain(patientCompanionPassword);
      expect(serialized).not.toContain(existingDoctorPassword);
      expect(serialized).not.toContain('passwordHash');
      expect(serialized).not.toContain('postgres://');

      // Existing doctor's original provisioned password was preserved!
      const docRecord = await adminPrisma.user.findUnique({ where: { email: DEMO_DOCTOR_EMAIL } });
      expect(docRecord).not.toBeNull();
      expect(await bcrypt.compare(existingDoctorPassword, docRecord!.passwordHash)).toBe(true);

      patient1Id = seededResult.syntheticPatients[0].id;
      patient2Id = seededResult.syntheticPatients[1].id;
      patient3Id = seededResult.syntheticPatients[2].id;
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevProcessAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = prevProcessAppEnv;
      env.APP_ENV = prevAppEnv;
      env.EXPECTED_NEON_ENDPOINT = prevEndpoint;
    }
  });

  test('04. Real user account (Pranav) remains completely untouched and STAGING_BOOTSTRAP_WORKER cannot mark real accounts synthetic', async () => {
    const refreshedReal = await adminPrisma.user.findUnique({ where: { id: realUser.id } });
    expect(refreshedReal?.isSyntheticDemo).toBe(false);

    const realAssignments = await adminPrisma.doctorPatientAssignment.count({
      where: { patientId: realUser.id },
    });
    expect(realAssignments).toBe(0);

    // Column guard trigger enforces domain allowlist even for STAGING_BOOTSTRAP_WORKER
    await expect(
      withTenantTransaction(
        appPrisma,
        { isSystemWorker: true, workerScope: 'STAGING_BOOTSTRAP_WORKER' },
        async (tx) =>
          tx.user.update({
            where: { id: realUser.id },
            data: { isSyntheticDemo: true },
          }),
      ),
    ).rejects.toThrow(/cannot mark non-approved account as synthetic|42501/i);
  });

  test('05. Cross-App Step 1-5: Synthetic patient & Doctor authenticate and view matching backend-persisted data & filters', async () => {
    const p1Login = await loginAs(DEMO_PATIENT_EMAIL, patientCompanionPassword);
    patient1Token = p1Login.token;
    expect(p1Login.user.isSyntheticDemo).toBe(true);
    expect(p1Login.user.isClinician).toBe(false);

    const p2Login = await loginAs(DEMO_PATIENT2_EMAIL, patient2Password);
    patient2Token = p2Login.token;
    const p3Login = await loginAs(DEMO_PATIENT3_EMAIL, patient3Password);
    patient3Token = p3Login.token;

    const docLogin = await loginAs(DEMO_DOCTOR_EMAIL, existingDoctorPassword);
    doctorToken = docLogin.token;
    expect(docLogin.user.isClinician).toBe(true);

    const unDocLogin = await loginAs(unassignedDocEmail, unassignedDoctorPassword);
    unassignedDocToken = unDocLogin.token;
    const realLogin = await loginAs(realUserEmail, 'PranavRealAccount2026!');
    realUserToken = realLogin.token;

    // Patient 1 reads own records from hosted PostgreSQL API
    const [p1Obs, p1Meds, p1Plan, p1Tasks, p1Milestones, p1Twin, p1Docs, p1Appts, p1Notifs, p1Emerg] =
      await Promise.all([
        request(app).get('/api/observations').set('Authorization', `Bearer ${patient1Token}`),
        request(app).get('/api/medications').set('Authorization', `Bearer ${patient1Token}`),
        request(app).get(`/api/care-plans/patient/${patient1Id}/active`).set('Authorization', `Bearer ${patient1Token}`),
        request(app).get('/api/tasks').set('Authorization', `Bearer ${patient1Token}`),
        request(app).get('/api/journey/milestones').set('Authorization', `Bearer ${patient1Token}`),
        request(app).get('/api/health-twin').set('Authorization', `Bearer ${patient1Token}`),
        request(app).get('/api/documents').set('Authorization', `Bearer ${patient1Token}`),
        request(app).get('/api/coordination/appointments').set('Authorization', `Bearer ${patient1Token}`),
        request(app).get('/api/coordination/notifications').set('Authorization', `Bearer ${patient1Token}`),
        request(app).get('/api/emergency/contacts').set('Authorization', `Bearer ${patient1Token}`),
      ]);

    expect(p1Obs.status).toBe(200);
    expect(p1Obs.body.observations.length).toBeGreaterThanOrEqual(15);
    expect(JSON.stringify(p1Obs.body.observations)).toContain(SYNTHETIC_DEMO_BANNER);

    expect(p1Meds.status).toBe(200);
    expect(p1Meds.body.medications.length).toBeGreaterThanOrEqual(2);

    expect(p1Plan.status).toBe(200);
    expect(p1Plan.body.carePlan.status).toBe('ACTIVE');

    expect(p1Tasks.status).toBe(200);
    expect(p1Tasks.body.tasks.length).toBeGreaterThanOrEqual(4);

    expect(p1Milestones.status).toBe(200);
    expect(p1Milestones.body.milestones.length).toBeGreaterThanOrEqual(4);

    expect(p1Twin.status).toBe(200);
    expect(p1Twin.body.governance.isReadOnly).toBe(true);
    expect(p1Twin.body.metrics.vitals.hasData).toBe(true);

    expect(p1Docs.status).toBe(200);
    expect(p1Docs.body.documents.length).toBeGreaterThanOrEqual(2);

    expect(p1Appts.status).toBe(200);
    expect(p1Appts.body.appointments.length).toBeGreaterThanOrEqual(2);

    expect(p1Notifs.status).toBe(200);
    expect(p1Emerg.status).toBe(200);
    expect(p1Emerg.body.contacts.length).toBeGreaterThanOrEqual(1);

    // Doctor dashboard shows all 3 assigned synthetic patients & working search / risk filters
    const dashAll = await request(app)
      .get('/api/coordination/doctor/dashboard')
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(dashAll.status).toBe(200);
    expect(dashAll.body.summary.totalAssignedPatients).toBe(3);
    expect(dashAll.body.summary.highRiskCount).toBe(2);
    expect(dashAll.body.summary.upcomingAppointmentsCount).toBeGreaterThanOrEqual(3);
    expect(dashAll.body.patients.map((p: any) => p.email).sort()).toEqual(
      [DEMO_PATIENT_EMAIL, DEMO_PATIENT2_EMAIL, DEMO_PATIENT3_EMAIL].sort(),
    );

    const dashSearchB = await request(app)
      .get('/api/coordination/doctor/dashboard?search=Suresh')
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(dashSearchB.status).toBe(200);
    expect(dashSearchB.body.patients).toHaveLength(1);
    expect(dashSearchB.body.patients[0].email).toBe(DEMO_PATIENT2_EMAIL);

    const dashHighRisk = await request(app)
      .get('/api/coordination/doctor/dashboard?risk=HIGH')
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(dashHighRisk.status).toBe(200);
    expect(dashHighRisk.body.patients.length).toBe(2);

    const dashInTarget = await request(app)
      .get('/api/coordination/doctor/dashboard?risk=IN_TARGET')
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(dashInTarget.status).toBe(200);
    expect(dashInTarget.body.patients).toHaveLength(1);
    expect(dashInTarget.body.patients[0].email).toBe(DEMO_PATIENT_EMAIL);

    // Doctor and Patient observe exact matching glucose observations from PostgreSQL
    const docP1Obs = await request(app)
      .get('/api/observations')
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('X-Target-Patient-Id', patient1Id);
    expect(docP1Obs.status).toBe(200);
    expect(docP1Obs.body.observations.map((o: any) => o.id)).toEqual(
      p1Obs.body.observations.map((o: any) => o.id),
    );
  });

  test('06. Cross-App Step 6-8: Doctor reviews clinical records & Patient sees updates; Patient updates persist & appear for Doctor', async () => {
    // Doctor reviews Patient B's self-reported UNREVIEWED medication
    const docP2Meds = await request(app)
      .get('/api/medications?status=ALL')
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('X-Target-Patient-Id', patient2Id);
    expect(docP2Meds.status).toBe(200);
    const unreviewedMed = docP2Meds.body.medications.find((m: any) => m.reviewStatus === 'UNREVIEWED');
    expect(unreviewedMed).toBeDefined();

    const medReviewRes = await request(app)
      .post(`/api/medications/${unreviewedMed.id}/review`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({
        clinicalReviewNotes: `Verified in synthetic demo reconciliation (${SYNTHETIC_DEMO_BANNER}).`,
        dosage: '10mg',
        status: 'ACTIVE',
      });
    expect(medReviewRes.status).toBe(200);
    expect(medReviewRes.body.medication.reviewStatus).toBe('CLINICIAN_REVIEWED');

    // Patient 2 sees clinician-reviewed status from PostgreSQL
    const p2MedsAfter = await request(app)
      .get('/api/medications?status=ALL')
      .set('Authorization', `Bearer ${patient2Token}`);
    const reconciled = p2MedsAfter.body.medications.find((m: any) => m.id === unreviewedMed.id);
    expect(reconciled.reviewStatus).toBe('CLINICIAN_REVIEWED');

    // Doctor reviews Patient A's pending synthetic medical report metadata
    const docP1Docs = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('X-Target-Patient-Id', patient1Id);
    const pendingDoc = docP1Docs.body.documents.find((d: any) =>
      d.title.includes('Pre-Visit Metabolic Summary Sheet'),
    );
    expect(pendingDoc).toBeDefined();

    const docReviewRes = await request(app)
      .post(`/api/documents/${pendingDoc.id}/review`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({
        reviewStatus: 'REVIEWED',
        clinicalNotes: `Metadata reviewed cleanly without file blob (${SYNTHETIC_DEMO_BANNER}).`,
        commitToTimeline: false,
      });
    expect(docReviewRes.status).toBe(200);

    // Patient 1 sees updated doctorReviewStatus on GET /api/documents
    const p1DocsAfter = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${patient1Token}`);
    const p1ReviewedDoc = p1DocsAfter.body.documents.find((d: any) => d.id === pendingDoc.id);
    const extractedObj =
      typeof p1ReviewedDoc.extractedData === 'string'
        ? JSON.parse(p1ReviewedDoc.extractedData)
        : p1ReviewedDoc.extractedData;
    expect(extractedObj.doctorReviewStatus).toBe('REVIEWED');

    // Exercise actual patient initiation; operator-seeded doctor visits are
    // deliberately not represented as original patient authorization.
    const patientRequest = await request(app)
      .post('/api/coordination/appointments')
      .set('Authorization', `Bearer ${patient3Token}`)
      .send({ doctorId: seededResult.doctorId, scheduledAt: new Date(Date.now() + 40 * 86400000).toISOString(), reason: 'Synthetic patient-authorized follow-up' });
    expect(patientRequest.status).toBe(201);
    const requestedP3Appt = patientRequest.body.appointment;

    const confirmRes = await request(app)
      .patch(`/api/coordination/appointments/${requestedP3Appt.id}/status`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({ status: 'CONFIRMED' });
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.appointment.status).toBe('CONFIRMED');

    const p3ApptsAfter = await request(app)
      .get('/api/coordination/appointments')
      .set('Authorization', `Bearer ${patient3Token}`);
    expect(
      p3ApptsAfter.body.appointments.some(
        (a: any) => a.id === requestedP3Appt.id && a.status === 'CONFIRMED',
      ),
    ).toBe(true);

    // Patient 1 logs a permitted glucose observation -> Doctor immediately observes it in PostgreSQL
    const createObsRes = await request(app)
      .post('/api/observations')
      .set('Authorization', `Bearer ${patient1Token}`)
      .send({
        type: 'BLOOD_GLUCOSE',
        numericValue: 115,
        unit: 'mg/dL',
        context: 'FASTING',
        notes: `Patient self-logged coordinated check (${SYNTHETIC_DEMO_BANNER})`,
      });
    expect(createObsRes.status).toBe(201);

    // Patient 1 logs a permitted medication adherence event -> Doctor sees it on adherence stats/events
    const p1MedsForEvent = await request(app)
      .get('/api/medications')
      .set('Authorization', `Bearer ${patient1Token}`);
    expect(p1MedsForEvent.status).toBe(200);
    const p1MedId = p1MedsForEvent.body.medications[0].id;
    const logAdhRes = await request(app)
      .post(`/api/medications/${p1MedId}/events`)
      .set('Authorization', `Bearer ${patient1Token}`)
      .send({
        action: 'TAKEN',
        scheduledTime: new Date().toISOString(),
        notes: `Coordinated patient dose log (${SYNTHETIC_DEMO_BANNER})`,
      });
    expect(logAdhRes.status).toBe(201);

    const [docSeesNewObs, docSeesNewAdh] = await Promise.all([
      request(app)
        .get('/api/observations')
        .set('Authorization', `Bearer ${doctorToken}`)
        .set('X-Target-Patient-Id', patient1Id),
      request(app)
        .get(`/api/medications/${p1MedId}/events`)
        .set('Authorization', `Bearer ${doctorToken}`)
        .set('X-Target-Patient-Id', patient1Id),
    ]);
    expect(
      docSeesNewObs.body.observations.some((o: any) => o.id === createObsRes.body.observation.id && o.numericValue === 115),
    ).toBe(true);
    expect(
      docSeesNewAdh.body.events.some((e: any) => e.id === logAdhRes.body.event.id && e.action === 'TAKEN'),
    ).toBe(true);
  });

  test('07. Cross-App Step 9-11: Unassigned doctor, cross-patient access denied (403) and AuditLog recorded', async () => {
    // Unassigned doctor sees 0 patients on dashboard
    const unDocDash = await request(app)
      .get('/api/coordination/doctor/dashboard')
      .set('Authorization', `Bearer ${unassignedDocToken}`);
    expect(unDocDash.status).toBe(200);
    expect(unDocDash.body.patients).toHaveLength(0);

    // Unassigned doctor denied (403) on patient records
    const [unDocObs, unDocMeds, unDocDocs, unDocTwin] = await Promise.all([
      request(app)
        .get('/api/observations')
        .set('Authorization', `Bearer ${unassignedDocToken}`)
        .set('X-Target-Patient-Id', patient1Id),
      request(app)
        .get('/api/medications')
        .set('Authorization', `Bearer ${unassignedDocToken}`)
        .set('X-Target-Patient-Id', patient1Id),
      request(app)
        .get('/api/documents')
        .set('Authorization', `Bearer ${unassignedDocToken}`)
        .set('X-Target-Patient-Id', patient1Id),
      request(app)
        .get('/api/health-twin')
        .set('Authorization', `Bearer ${unassignedDocToken}`)
        .set('X-Target-Patient-Id', patient1Id),
    ]);
    expect(unDocObs.status).toBe(403);
    expect(unDocMeds.status).toBe(403);
    expect(unDocDocs.status).toBe(403);
    expect(unDocTwin.status).toBe(403);

    // Assigned doctor denied (403) trying to read real unassigned user (Pranav)
    const docRealUserRes = await request(app)
      .get('/api/observations')
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('X-Target-Patient-Id', realUser.id);
    expect(docRealUserRes.status).toBe(403);

    // Cross-patient access denied (Patient 2 or Real user trying to access Patient 1)
    const [p2ReadsP1Obs, p2ReadsP1Plan, realReadsP1Docs] = await Promise.all([
      request(app)
        .get('/api/observations')
        .set('Authorization', `Bearer ${patient2Token}`)
        .set('X-Target-Patient-Id', patient1Id),
      request(app)
        .get(`/api/care-plans/patient/${patient1Id}/active`)
        .set('Authorization', `Bearer ${patient2Token}`),
      request(app)
        .get('/api/documents')
        .set('Authorization', `Bearer ${realUserToken}`)
        .set('X-Target-Patient-Id', patient1Id),
    ]);
    expect(p2ReadsP1Obs.status).toBe(403);
    expect(p2ReadsP1Plan.status).toBe(403);
    expect(realReadsP1Docs.status).toBe(403);

    // Verify AuditLog events persisted in PostgreSQL
    const auditActions = await adminPrisma.auditLog.findMany({
      where: {
        action: {
          in: ['STAGING_SYNTHETIC_PILOT_SEEDED', 'MEDICATION_REVIEWED', 'DOCUMENT_REVIEWED'],
        },
      },
      select: { action: true, userId: true },
    });
    expect(auditActions.some((a) => a.action === 'STAGING_SYNTHETIC_PILOT_SEEDED' && a.userId === patient1Id)).toBe(true);
    expect(auditActions.some((a) => a.action === 'MEDICATION_REVIEWED' && a.userId === patient2Id)).toBe(true);

    // Verify /health/staging-seed POST works cleanly in staging mode with valid key and never leaks secrets
    const prevProcessAppEnv = process.env.APP_ENV;
    const prevAppEnv = env.APP_ENV;
    const prevEndpoint = env.EXPECTED_NEON_ENDPOINT;
    process.env.APP_ENV = 'staging';
    env.APP_ENV = 'staging';
    env.EXPECTED_NEON_ENDPOINT = 'ep-demo-pooler.ap-southeast-1.aws.neon.tech';
    try {
      const seedEndpointRes = await request(app)
        .post('/health/staging-seed')
        .set('x-doctor-invitation-admin-key', process.env.DOCTOR_INVITATION_ADMIN_KEY || '')
        .send({ patientPassword: patientCompanionPassword });
      expect(seedEndpointRes.status).toBe(200);
      expect(seedEndpointRes.body.success).toBe(true);
      expect(JSON.stringify(seedEndpointRes.body)).not.toContain(patientCompanionPassword);
    } finally {
      if (prevProcessAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = prevProcessAppEnv;
      env.APP_ENV = prevAppEnv;
      env.EXPECTED_NEON_ENDPOINT = prevEndpoint;
    }
  });

  test('08. CGM telemetry (14b) enforces Patient 1 ownership, 169-reading idempotency, and cross-tenant isolation', async () => {
    // 1. Verify DB ownership, exact 169 readings, and device relation under restricted aarogyadamu_app RLS
    const p1Device = await withTenantTransaction(
      appPrisma,
      { userId: patient1Id, patientId: patient1Id, role: 'PATIENT' },
      async (tx) => {
        const devices = await tx.cgmDeviceConnection.findMany({ where: { patientId: patient1Id } });
        expect(devices).toHaveLength(1);
        expect(devices[0].provider).toBe('ABBOTT_LIBRE');
        expect(devices[0].serialNumber).toBe('SYN-L3-984210-2026');
        expect(devices[0].patientId).toBe(patient1Id);

        const readings = await tx.cgmGlucoseReading.findMany({ where: { patientId: patient1Id } });
        expect(readings).toHaveLength(169);
        for (const reading of readings) {
          expect(reading.patientId).toBe(patient1Id);
          expect(reading.deviceConnectionId).toBe(devices[0].id);
          expect(reading.idempotencyKey).toMatch(new RegExp(`^staging_cgm_${patient1Id}_\\d+$`));
        }
        return devices[0];
      },
    );

    // 2. Verify Patient 2, Patient 3, and non-synthetic real user have zero seeded CGM devices/readings
    const [p2Devices, p2Readings, p3Devices, p3Readings, realDevices, realReadings] = await Promise.all([
      adminPrisma.cgmDeviceConnection.count({ where: { patientId: patient2Id } }),
      adminPrisma.cgmGlucoseReading.count({ where: { patientId: patient2Id } }),
      adminPrisma.cgmDeviceConnection.count({ where: { patientId: patient3Id } }),
      adminPrisma.cgmGlucoseReading.count({ where: { patientId: patient3Id } }),
      adminPrisma.cgmDeviceConnection.count({ where: { patientId: realUser.id } }),
      adminPrisma.cgmGlucoseReading.count({ where: { patientId: realUser.id } }),
    ]);
    expect(p2Devices).toBe(0);
    expect(p2Readings).toBe(0);
    expect(p3Devices).toBe(0);
    expect(p3Readings).toBe(0);
    expect(realDevices).toBe(0);
    expect(realReadings).toBe(0);

    // 3. PostgreSQL RLS blocks Patient 2, Patient 3, Real user, and Unassigned doctor from reading Patient 1 CGM rows
    for (const ctx of [
      { userId: patient2Id, patientId: patient2Id, role: 'PATIENT' },
      { userId: patient3Id, patientId: patient3Id, role: 'PATIENT' },
      { userId: realUser.id, patientId: realUser.id, role: 'PATIENT' },
      { userId: unassignedDoctor.id, role: 'DOCTOR' },
    ]) {
      await withTenantTransaction(appPrisma, ctx, async (tx) => {
        const leakedDevices = await tx.cgmDeviceConnection.findMany({ where: { patientId: patient1Id } });
        const leakedReadings = await tx.cgmGlucoseReading.findMany({ where: { patientId: patient1Id } });
        expect(leakedDevices).toHaveLength(0);
        expect(leakedReadings).toHaveLength(0);
      });
    }

    // 4. Exercise HTTP /api/cgm/* routes for Patient 1 & Assigned Doctor, plus deny unauthorized callers
    const [p1ApiDevices, p1ApiReadings, docApiDevices, docApiReadings, docApiMetrics] = await Promise.all([
      request(app).get('/api/cgm/devices').set('Authorization', `Bearer ${patient1Token}`),
      request(app).get('/api/cgm/readings?timeframe=30d').set('Authorization', `Bearer ${patient1Token}`),
      request(app)
        .get(`/api/cgm/devices?patientId=${patient1Id}`)
        .set('Authorization', `Bearer ${doctorToken}`),
      request(app)
        .get(`/api/cgm/readings?patientId=${patient1Id}&timeframe=30d`)
        .set('Authorization', `Bearer ${doctorToken}`),
      request(app)
        .get(`/api/cgm/metrics?patientId=${patient1Id}&timeframe=30d`)
        .set('Authorization', `Bearer ${doctorToken}`),
    ]);
    expect(p1ApiDevices.status).toBe(200);
    expect(p1ApiDevices.body.devices.some((d: any) => d.id === p1Device.id)).toBe(true);
    expect(p1ApiReadings.status).toBe(200);
    expect(p1ApiReadings.body.patientId).toBe(patient1Id);
    expect(p1ApiReadings.body.readings).toHaveLength(169);

    expect(docApiDevices.status).toBe(200);
    expect(docApiDevices.body.devices.some((d: any) => d.id === p1Device.id)).toBe(true);
    expect(docApiReadings.status).toBe(200);
    expect(docApiReadings.body.readings).toHaveLength(169);
    expect(docApiMetrics.status).toBe(200);

    // Unassigned clinician cannot access Patient 1 CGM devices or readings
    const [unDocCgmDevices, unDocCgmReadings, unDocCgmMetrics] = await Promise.all([
      request(app)
        .get(`/api/cgm/devices?patientId=${patient1Id}`)
        .set('Authorization', `Bearer ${unassignedDocToken}`),
      request(app)
        .get(`/api/cgm/readings?patientId=${patient1Id}&timeframe=30d`)
        .set('Authorization', `Bearer ${unassignedDocToken}`),
      request(app)
        .get(`/api/cgm/metrics?patientId=${patient1Id}&timeframe=30d`)
        .set('Authorization', `Bearer ${unassignedDocToken}`),
    ]);
    expect(unDocCgmDevices.status).toBe(403);
    expect(unDocCgmReadings.status).toBe(403);
    expect(unDocCgmMetrics.status).toBe(403);
    expect(String(unDocCgmReadings.body.error || '')).toMatch(/forbidden|assigned/i);

    // Patient 2 and Patient 3 cannot read or disconnect Patient 1's CGM records/device
    const [p2FhirCgm, p3FhirCgm, p2DisconnectP1, p3DisconnectP1] = await Promise.all([
      request(app)
        .get(`/api/cgm/fhir/observations?patientId=${patient1Id}`)
        .set('Authorization', `Bearer ${patient2Token}`),
      request(app)
        .get(`/api/cgm/fhir/observations?patientId=${patient1Id}`)
        .set('Authorization', `Bearer ${patient3Token}`),
      request(app)
        .post(`/api/cgm/devices/${p1Device.id}/disconnect`)
        .set('Authorization', `Bearer ${patient2Token}`),
      request(app)
        .post(`/api/cgm/devices/${p1Device.id}/disconnect`)
        .set('Authorization', `Bearer ${patient3Token}`),
    ]);
    expect(p2FhirCgm.status).toBe(403);
    expect(p3FhirCgm.status).toBe(403);
    expect(p2DisconnectP1.status).toBe(403);
    expect(p3DisconnectP1.status).toBe(403);

    // 5. Idempotent reseed does not create extra CGM devices or increase the 169-reading count
    const prevNodeEnv = process.env.NODE_ENV;
    const prevProcessAppEnv = process.env.APP_ENV;
    const prevAppEnv = env.APP_ENV;
    const prevEndpoint = env.EXPECTED_NEON_ENDPOINT;
    process.env.NODE_ENV = 'production';
    process.env.APP_ENV = 'staging';
    env.APP_ENV = 'staging';
    env.EXPECTED_NEON_ENDPOINT = 'ep-demo-pooler.ap-southeast-1.aws.neon.tech';
    try {
      const reseed = await ensureStagingDemoDoctor(appPrisma, {
        patientPassword: patientCompanionPassword,
        patient2Password,
        patient3Password,
        caregiverPassword,
      });
      expect(reseed.success).toBe(true);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevProcessAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = prevProcessAppEnv;
      env.APP_ENV = prevAppEnv;
      env.EXPECTED_NEON_ENDPOINT = prevEndpoint;
    }

    expect(await adminPrisma.cgmDeviceConnection.count({ where: { patientId: patient1Id } })).toBe(1);
    expect(await adminPrisma.cgmGlucoseReading.count({ where: { patientId: patient1Id } })).toBe(169);
    expect(await adminPrisma.cgmDeviceConnection.count({ where: { patientId: realUser.id } })).toBe(0);
    expect(await adminPrisma.cgmGlucoseReading.count({ where: { patientId: realUser.id } })).toBe(0);
  });

  test('09. Agent care proposal (14c) enforces Patient 3 ownership, pending approval invariants, idempotency, and cross-tenant isolation', async () => {
    // 1. Verify DB ownership, action status, and linked AgentAuditRecord under restricted aarogyadamu_app RLS
    const seededProposal = await withTenantTransaction(
      appPrisma,
      { userId: patient3Id, patientId: patient3Id, role: 'PATIENT' },
      async (tx) => {
        const plans = await tx.agentPlan.findMany({
          where: { targetPatientId: patient3Id },
          include: { actions: true },
        });
        expect(plans).toHaveLength(1);
        const plan = plans[0];
        expect(plan.userId).toBe(patient3Id);
        expect(plan.targetPatientId).toBe(patient3Id);
        expect(plan.userIntent).toBe('REVISE_CARE_PLAN');
        expect(plan.status).toBe('PENDING_CLINICIAN_APPROVAL');

        expect(plan.actions).toHaveLength(1);
        const action = plan.actions[0];
        expect(action.toolName).toBe('tool_draft_care_proposal');
        expect(action.status).toBe('PENDING_CLINICIAN_APPROVAL');
        expect(action.riskTier).toBe('HIGH_RISK');
        expect(action.reviewedByUserId).toBeNull();
        expect(action.executedAt).toBeNull();

        const audits = await tx.agentAuditRecord.findMany({
          where: { userId: patient3Id, actionType: 'CLINICAL_CARE_PROPOSAL' },
        });
        expect(audits).toHaveLength(1);
        expect(audits[0].approvalStatus).toBe('PENDING');
        expect(audits[0].requiresClinicianApproval).toBe(true);
        const auditPayload = JSON.parse(audits[0].payload || '{}');
        expect(auditPayload.planId).toBe(plan.id);
        expect(auditPayload.actionId).toBe(action.id);

        return { plan, action, audit: audits[0] };
      },
    );

    // 2. PostgreSQL RLS blocks Patient 1, Patient 2, Real user, and Unassigned doctor from reading Patient 3 proposal/audit rows
    for (const ctx of [
      { userId: patient1Id, patientId: patient1Id, role: 'PATIENT' },
      { userId: patient2Id, patientId: patient2Id, role: 'PATIENT' },
      { userId: realUser.id, patientId: realUser.id, role: 'PATIENT' },
      { userId: unassignedDoctor.id, role: 'DOCTOR' },
    ]) {
      await withTenantTransaction(appPrisma, ctx, async (tx) => {
        expect(await tx.agentPlan.findMany({ where: { id: seededProposal.plan.id } })).toHaveLength(0);
        expect(await tx.agentAction.findMany({ where: { id: seededProposal.action.id } })).toHaveLength(0);
        expect(await tx.agentAuditRecord.findMany({ where: { id: seededProposal.audit.id } })).toHaveLength(0);
      });
    }

    // 3. Default staging feature flag (P0_7_AGENTIC_EXECUTION=false) blocks /api/agent/proposals
    const flagBlockedRes = await request(app)
      .get(`/api/agent/proposals?patientId=${patient3Id}`)
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(flagBlockedRes.status).toBe(403);

    // 4. Exercise /api/agent/* endpoints with P0_7_AGENTIC_EXECUTION temporarily enabled in test DB only
    await setFeatureFlag('P0_7_AGENTIC_EXECUTION', true, 'development');

    try {
      const [docListRes, docPlanRes, docActionRes] = await Promise.all([
        request(app)
          .get(`/api/agent/proposals?patientId=${patient3Id}`)
          .set('Authorization', `Bearer ${doctorToken}`),
        request(app)
          .get(`/api/agent/plans/${seededProposal.plan.id}`)
          .set('Authorization', `Bearer ${doctorToken}`)
          .set('X-Target-Patient-Id', patient3Id),
        request(app)
          .get(`/api/agent/actions/${seededProposal.action.id}`)
          .set('Authorization', `Bearer ${doctorToken}`)
          .set('X-Target-Patient-Id', patient3Id),
      ]);
      expect(docListRes.status).toBe(200);
      expect(docListRes.body.proposals).toHaveLength(1);
      expect(docListRes.body.proposals[0].actionId).toBe(seededProposal.action.id);
      expect(docListRes.body.proposals[0].originalStatus).toBe('PENDING_CLINICIAN_APPROVAL');
      expect(docPlanRes.status).toBe(200);
      expect(docPlanRes.body.plan.id).toBe(seededProposal.plan.id);
      expect(docActionRes.status).toBe(200);
      expect(docActionRes.body.action.status).toBe('PENDING_CLINICIAN_APPROVAL');

      // Patient 1, Patient 2, and Real user cannot access Patient 3's proposal/plan/action
      for (const otherToken of [patient1Token, patient2Token, realUserToken]) {
        const [otherList, otherPlan, otherAction] = await Promise.all([
          request(app)
            .get(`/api/agent/proposals?patientId=${patient3Id}`)
            .set('Authorization', `Bearer ${otherToken}`),
          request(app)
            .get(`/api/agent/plans/${seededProposal.plan.id}`)
            .set('Authorization', `Bearer ${otherToken}`)
            .set('X-Target-Patient-Id', patient3Id),
          request(app)
            .get(`/api/agent/actions/${seededProposal.action.id}`)
            .set('Authorization', `Bearer ${otherToken}`)
            .set('X-Target-Patient-Id', patient3Id),
        ]);
        expect(otherList.status).toBe(403);
        expect(otherPlan.status).toBe(403);
        expect(otherAction.status).toBe(403);
      }

      // Unassigned clinician cannot access or approve Patient 3's proposal
      const [unDocProposals, unDocPlan, unDocAction, unDocApprove] = await Promise.all([
        request(app)
          .get(`/api/agent/proposals?patientId=${patient3Id}`)
          .set('Authorization', `Bearer ${unassignedDocToken}`),
        request(app)
          .get(`/api/agent/plans/${seededProposal.plan.id}`)
          .set('Authorization', `Bearer ${unassignedDocToken}`)
          .set('X-Target-Patient-Id', patient3Id),
        request(app)
          .get(`/api/agent/actions/${seededProposal.action.id}`)
          .set('Authorization', `Bearer ${unassignedDocToken}`)
          .set('X-Target-Patient-Id', patient3Id),
        request(app)
          .post(`/api/agent/proposals/${seededProposal.action.id}/clinician-review`)
          .set('Authorization', `Bearer ${unassignedDocToken}`)
          .set('X-Target-Patient-Id', patient3Id)
          .send({
            planId: seededProposal.plan.id,
            planVersion: 1,
            decision: 'APPROVE',
            clinicalReviewNotes: 'Unauthorized approval attempt',
          }),
      ]);
      expect(unDocProposals.status).toBe(403);
      expect(unDocPlan.status).toBe(403);
      expect(unDocAction.status).toBe(403);
      expect(unDocApprove.status).toBe(403);
    } finally {
      await setFeatureFlag('P0_7_AGENTIC_EXECUTION', false, 'development');
    }

    // 5. Idempotent reseed does not duplicate plan/action/audit, and proposal remains strictly unapproved/unexecuted
    const prevNodeEnv = process.env.NODE_ENV;
    const prevProcessAppEnv = process.env.APP_ENV;
    const prevAppEnv = env.APP_ENV;
    const prevEndpoint = env.EXPECTED_NEON_ENDPOINT;
    process.env.NODE_ENV = 'production';
    process.env.APP_ENV = 'staging';
    env.APP_ENV = 'staging';
    env.EXPECTED_NEON_ENDPOINT = 'ep-demo-pooler.ap-southeast-1.aws.neon.tech';
    try {
      const reseed = await ensureStagingDemoDoctor(appPrisma, {
        patientPassword: patientCompanionPassword,
        patient2Password,
        patient3Password,
        caregiverPassword,
      });
      expect(reseed.success).toBe(true);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevProcessAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = prevProcessAppEnv;
      env.APP_ENV = prevAppEnv;
      env.EXPECTED_NEON_ENDPOINT = prevEndpoint;
    }

    const p3PlansAfter = await adminPrisma.agentPlan.findMany({
      where: { targetPatientId: patient3Id },
      include: { actions: true },
    });
    expect(p3PlansAfter).toHaveLength(1);
    expect(p3PlansAfter[0].status).toBe('PENDING_CLINICIAN_APPROVAL');
    expect(p3PlansAfter[0].actions).toHaveLength(1);
    expect(p3PlansAfter[0].actions[0].status).toBe('PENDING_CLINICIAN_APPROVAL');
    expect(p3PlansAfter[0].actions[0].reviewedByUserId).toBeNull();
    expect(p3PlansAfter[0].actions[0].executedAt).toBeNull();
    expect(
      await adminPrisma.agentAuditRecord.count({
        where: { userId: patient3Id, actionType: 'CLINICAL_CARE_PROPOSAL' },
      }),
    ).toBe(1);
  });

  test('10. CGM read endpoints enforce assignment, caregiver consent, cross-patient isolation, RLS policies, and zero GET side effects', async () => {
    // 1. Verify active PostgreSQL RLS enforcement and expected CGM policies
    const rlsTables = await adminPrisma.$queryRawUnsafe<
      Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relname IN ('CgmDeviceConnection', 'CgmGlucoseReading')
       ORDER BY relname ASC`,
    );
    expect(rlsTables).toHaveLength(2);
    for (const table of rlsTables) {
      expect(table.relrowsecurity).toBe(true);
      expect(table.relforcerowsecurity).toBe(true);
    }

    const rlsPolicies = await adminPrisma.$queryRawUnsafe<
      Array<{ tablename: string; policyname: string; cmd: string }>
    >(
      `SELECT tablename, policyname, cmd
       FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename IN ('CgmDeviceConnection', 'CgmGlucoseReading')
       ORDER BY tablename ASC, policyname ASC`,
    );
    expect(rlsPolicies.some((p) => p.tablename === 'CgmDeviceConnection' && p.policyname === 'cgm_device_select_policy')).toBe(true);
    expect(rlsPolicies.some((p) => p.tablename === 'CgmGlucoseReading' && p.policyname === 'cgm_reading_select_policy')).toBe(true);

    // 2. Authenticate seeded Caregiver and create a Practice-Member clinician WITHOUT DoctorPatientAssignment
    const caregiverUser = await adminPrisma.user.findUnique({ where: { email: DEMO_CAREGIVER_EMAIL } });
    expect(caregiverUser).not.toBeNull();
    const caregiverLogin = await loginAs(DEMO_CAREGIVER_EMAIL, caregiverPassword);
    const caregiverToken = caregiverLogin.token as string;

    const existingMembership = await adminPrisma.practiceMembership.findFirst({
      where: { userId: seededResult.doctorId, isActive: true },
    });
    expect(existingMembership).not.toBeNull();

    const practicePeerEmail = `dr.practicepeer.${Date.now()}@aarogyadamu.local`;
    const practicePeerPassword = 'PracticePeerStrong2026!';
    const practicePeerHash = await bcrypt.hash(practicePeerPassword, 10);
    const practicePeerDoctor = await adminPrisma.user.create({
      data: {
        email: practicePeerEmail,
        passwordHash: practicePeerHash,
        isClinician: true,
        isActive: true,
        isSyntheticDemo: true,
        profile: {
          create: {
            fullName: 'Dr. Practice Peer Unassigned',
            diabetesType: 'UNKNOWN',
          },
        },
        practiceMemberships: {
          create: {
            practiceId: existingMembership!.practiceId,
            role: 'DOCTOR',
            isActive: true,
          },
        },
      },
    });
    const practicePeerLogin = await loginAs(practicePeerEmail, practicePeerPassword);
    const practicePeerToken = practicePeerLogin.token as string;

    // 3. Direct aarogyadamu_app PostgreSQL RLS checks for caregiver & unassigned practice-peer doctor
    await withTenantTransaction(
      appPrisma,
      { userId: caregiverUser!.id, patientId: patient1Id, role: 'CAREGIVER' },
      async (tx) => {
        expect(await tx.cgmDeviceConnection.count({ where: { patientId: patient1Id } })).toBe(1);
        expect(await tx.cgmGlucoseReading.count({ where: { patientId: patient1Id } })).toBe(169);
      },
    );
    await withTenantTransaction(
      appPrisma,
      { userId: caregiverUser!.id, role: 'CAREGIVER' },
      async (tx) => {
        expect(await tx.cgmDeviceConnection.count({ where: { patientId: patient1Id } })).toBe(0);
        expect(await tx.cgmGlucoseReading.count({ where: { patientId: patient1Id } })).toBe(0);
      },
    );
    await withTenantTransaction(
      appPrisma,
      { userId: practicePeerDoctor.id, practiceId: existingMembership!.practiceId, role: 'DOCTOR' },
      async (tx) => {
        expect(await tx.cgmDeviceConnection.count({ where: { patientId: patient1Id } })).toBe(0);
        expect(await tx.cgmGlucoseReading.count({ where: { patientId: patient1Id } })).toBe(0);
      },
    );

    const p1Device = await adminPrisma.cgmDeviceConnection.findFirstOrThrow({
      where: { patientId: patient1Id },
    });

    const totalDevicesBefore = await adminPrisma.cgmDeviceConnection.count();
    const totalReadingsBefore = await adminPrisma.cgmGlucoseReading.count();
    // Other serial suites may leave unrelated synthetic fixtures. Assert this
    // patient's dataset precisely, while retaining global before/after counts
    // below to detect any GET side effects across the entire database.
    expect(await adminPrisma.cgmDeviceConnection.count({ where: { patientId: patient1Id } })).toBe(1);
    expect(await adminPrisma.cgmGlucoseReading.count({ where: { patientId: patient1Id } })).toBe(169);

    // 4. Assigned doctor reads Patient 1 across all three GET endpoints (query + header)
    const [docDevices, docReadings, docMetrics, docDevicesHeader, docReadingsHeader, docMetricsHeader] = await Promise.all([
      request(app).get(`/api/cgm/devices?patientId=${patient1Id}`).set('Authorization', `Bearer ${doctorToken}`),
      request(app).get(`/api/cgm/readings?patientId=${patient1Id}&timeframe=30d`).set('Authorization', `Bearer ${doctorToken}`),
      request(app).get(`/api/cgm/metrics?patientId=${patient1Id}&timeframe=30d`).set('Authorization', `Bearer ${doctorToken}`),
      request(app).get('/api/cgm/devices').set('Authorization', `Bearer ${doctorToken}`).set('X-Target-Patient-Id', patient1Id),
      request(app).get('/api/cgm/readings?timeframe=30d').set('Authorization', `Bearer ${doctorToken}`).set('X-Target-Patient-Id', patient1Id),
      request(app).get('/api/cgm/metrics?timeframe=30d').set('Authorization', `Bearer ${doctorToken}`).set('X-Target-Patient-Id', patient1Id),
    ]);
    for (const res of [docDevices, docDevicesHeader]) {
      expect(res.status).toBe(200);
      expect(res.body.devices).toHaveLength(1);
      expect(res.body.devices[0].id).toBe(p1Device.id);
    }
    for (const res of [docReadings, docReadingsHeader]) {
      expect(res.status).toBe(200);
      expect(res.body.patientId).toBe(patient1Id);
      expect(res.body.readings).toHaveLength(169);
    }
    for (const res of [docMetrics, docMetricsHeader]) {
      expect(res.status).toBe(200);
      expect(res.body.metrics.patientId).toBe(patient1Id);
      expect(res.body.metrics.totalReadingsCount).toBe(169);
    }

    // 5. Unassigned doctor (no practice) AND unassigned doctor WITH active PracticeMembership must BOTH receive 403
    for (const deniedDocToken of [unassignedDocToken, practicePeerToken]) {
      const [devRes, readRes, metRes, devHdr, readHdr, metHdr, disconnRes] = await Promise.all([
        request(app).get(`/api/cgm/devices?patientId=${patient1Id}`).set('Authorization', `Bearer ${deniedDocToken}`),
        request(app).get(`/api/cgm/readings?patientId=${patient1Id}&timeframe=30d`).set('Authorization', `Bearer ${deniedDocToken}`),
        request(app).get(`/api/cgm/metrics?patientId=${patient1Id}&timeframe=30d`).set('Authorization', `Bearer ${deniedDocToken}`),
        request(app).get('/api/cgm/devices').set('Authorization', `Bearer ${deniedDocToken}`).set('X-Target-Patient-Id', patient1Id),
        request(app).get('/api/cgm/readings?timeframe=30d').set('Authorization', `Bearer ${deniedDocToken}`).set('X-Target-Patient-Id', patient1Id),
        request(app).get('/api/cgm/metrics?timeframe=30d').set('Authorization', `Bearer ${deniedDocToken}`).set('X-Target-Patient-Id', patient1Id),
        request(app).post(`/api/cgm/devices/${p1Device.id}/disconnect`).set('Authorization', `Bearer ${deniedDocToken}`),
      ]);
      expect(devRes.status).toBe(403);
      expect(readRes.status).toBe(403);
      expect(metRes.status).toBe(403);
      expect(devHdr.status).toBe(403);
      expect(readHdr.status).toBe(403);
      expect(metHdr.status).toBe(403);
      expect(disconnRes.status).toBe(403);
    }

    // 6. Patient 2 and Patient 3 attempting to read Patient 1 via query or header must receive 403
    for (const otherPatientToken of [patient2Token, patient3Token, realUserToken]) {
      const [devQ, readQ, metQ, devH, readH, metH] = await Promise.all([
        request(app).get(`/api/cgm/devices?patientId=${patient1Id}`).set('Authorization', `Bearer ${otherPatientToken}`),
        request(app).get(`/api/cgm/readings?patientId=${patient1Id}&timeframe=30d`).set('Authorization', `Bearer ${otherPatientToken}`),
        request(app).get(`/api/cgm/metrics?patientId=${patient1Id}&timeframe=30d`).set('Authorization', `Bearer ${otherPatientToken}`),
        request(app).get('/api/cgm/devices').set('Authorization', `Bearer ${otherPatientToken}`).set('X-Target-Patient-Id', patient1Id),
        request(app).get('/api/cgm/readings?timeframe=30d').set('Authorization', `Bearer ${otherPatientToken}`).set('X-Target-Patient-Id', patient1Id),
        request(app).get('/api/cgm/metrics?timeframe=30d').set('Authorization', `Bearer ${otherPatientToken}`).set('X-Target-Patient-Id', patient1Id),
      ]);
      expect(devQ.status).toBe(403);
      expect(readQ.status).toBe(403);
      expect(metQ.status).toBe(403);
      expect(devH.status).toBe(403);
      expect(readH.status).toBe(403);
      expect(metH.status).toBe(403);
    }

    // Conflicting target identifiers are rejected with 400
    const conflictingRes = await request(app)
      .get(`/api/cgm/devices?patientId=${patient1Id}`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('X-Target-Patient-Id', patient2Id);
    expect(conflictingRes.status).toBe(400);

    // Exact aligned web client request shape (?patientId + matching X-Target-Patient-Id header)
    const [webDocDev, webDocMet, webDocRead, webCgMet, webP2Deny] = await Promise.all([
      request(app)
        .get(`/api/cgm/devices?patientId=${patient1Id}`)
        .set('Authorization', `Bearer ${doctorToken}`)
        .set('X-Target-Patient-Id', patient1Id),
      request(app)
        .get(`/api/cgm/metrics?patientId=${patient1Id}&timeframe=30d`)
        .set('Authorization', `Bearer ${doctorToken}`)
        .set('X-Target-Patient-Id', patient1Id),
      request(app)
        .get(`/api/cgm/readings?patientId=${patient1Id}&timeframe=30d`)
        .set('Authorization', `Bearer ${doctorToken}`)
        .set('X-Target-Patient-Id', patient1Id),
      request(app)
        .get(`/api/cgm/metrics?patientId=${patient1Id}&timeframe=30d`)
        .set('Authorization', `Bearer ${caregiverToken}`)
        .set('X-Target-Patient-Id', patient1Id),
      request(app)
        .get(`/api/cgm/metrics?patientId=${patient1Id}&timeframe=30d`)
        .set('Authorization', `Bearer ${patient2Token}`)
        .set('X-Target-Patient-Id', patient1Id),
    ]);
    expect(webDocDev.status).toBe(200);
    expect(webDocDev.body.devices[0].connectionStatus).toBe('CONNECTED');
    expect(webDocMet.status).toBe(200);
    expect(webDocMet.body.metrics.totalReadingsCount).toBe(169);
    expect(webDocRead.status).toBe(200);
    expect(webDocRead.body.readings).toHaveLength(169);
    expect(webCgMet.status).toBe(200);
    expect(webCgMet.body.metrics.totalReadingsCount).toBe(169);
    expect(webP2Deny.status).toBe(403);

    // 7. Patient self-access: Patient 1 sees seeded data; Patient 2 sees empty data without implicit seeding (repeated twice)
    for (let attempt = 0; attempt < 2; attempt++) {
      const [p1Dev, p1Read, p1Met, p2Dev, p2Read, p2Met] = await Promise.all([
        request(app).get('/api/cgm/devices').set('Authorization', `Bearer ${patient1Token}`),
        request(app).get('/api/cgm/readings?timeframe=30d').set('Authorization', `Bearer ${patient1Token}`),
        request(app).get('/api/cgm/metrics?timeframe=30d').set('Authorization', `Bearer ${patient1Token}`),
        request(app).get('/api/cgm/devices').set('Authorization', `Bearer ${patient2Token}`),
        request(app).get('/api/cgm/readings?timeframe=30d').set('Authorization', `Bearer ${patient2Token}`),
        request(app).get('/api/cgm/metrics?timeframe=30d').set('Authorization', `Bearer ${patient2Token}`),
      ]);
      expect(p1Dev.status).toBe(200);
      expect(p1Dev.body.devices).toHaveLength(1);
      expect(p1Read.status).toBe(200);
      expect(p1Read.body.readings).toHaveLength(169);
      expect(p1Met.status).toBe(200);
      expect(p1Met.body.metrics.totalReadingsCount).toBe(169);

      expect(p2Dev.status).toBe(200);
      expect(p2Dev.body.devices).toHaveLength(0);
      expect(p2Read.status).toBe(200);
      expect(p2Read.body.readings).toHaveLength(0);
      expect(p2Met.status).toBe(200);
      expect(p2Met.body.metrics.totalReadingsCount).toBe(0);
    }

    // 8. Authorized caregiver reads Patient 1 CGM via query and header, cannot access Patient 2/3, cannot mutate Patient 1 CGM
    for (let attempt = 0; attempt < 2; attempt++) {
      const [cgDevQ, cgReadQ, cgMetQ, cgDevH, cgReadH, cgMetH] = await Promise.all([
        request(app).get(`/api/cgm/devices?patientId=${patient1Id}`).set('Authorization', `Bearer ${caregiverToken}`),
        request(app).get(`/api/cgm/readings?patientId=${patient1Id}&timeframe=30d`).set('Authorization', `Bearer ${caregiverToken}`),
        request(app).get(`/api/cgm/metrics?patientId=${patient1Id}&timeframe=30d`).set('Authorization', `Bearer ${caregiverToken}`),
        request(app).get('/api/cgm/devices').set('Authorization', `Bearer ${caregiverToken}`).set('X-Target-Patient-Id', patient1Id),
        request(app).get('/api/cgm/readings?timeframe=30d').set('Authorization', `Bearer ${caregiverToken}`).set('X-Target-Patient-Id', patient1Id),
        request(app).get('/api/cgm/metrics?timeframe=30d').set('Authorization', `Bearer ${caregiverToken}`).set('X-Target-Patient-Id', patient1Id),
      ]);
      expect(cgDevQ.status).toBe(200);
      expect(cgDevQ.body.devices).toHaveLength(1);
      expect(cgDevH.status).toBe(200);
      expect(cgDevH.body.devices).toHaveLength(1);
      expect(cgReadQ.status).toBe(200);
      expect(cgReadQ.body.readings).toHaveLength(169);
      expect(cgReadH.status).toBe(200);
      expect(cgReadH.body.readings).toHaveLength(169);
      expect(cgMetQ.status).toBe(200);
      expect(cgMetQ.body.metrics.totalReadingsCount).toBe(169);
      expect(cgMetH.status).toBe(200);
      expect(cgMetH.body.metrics.totalReadingsCount).toBe(169);
    }

    const [cgP2Dev, cgP3Read, cgMutateP1] = await Promise.all([
      request(app).get(`/api/cgm/devices?patientId=${patient2Id}`).set('Authorization', `Bearer ${caregiverToken}`),
      request(app).get(`/api/cgm/readings?patientId=${patient3Id}&timeframe=30d`).set('Authorization', `Bearer ${caregiverToken}`),
      request(app).post(`/api/cgm/devices/${p1Device.id}/disconnect`).set('Authorization', `Bearer ${caregiverToken}`),
    ]);
    expect(cgP2Dev.status).toBe(403);
    expect(cgP3Read.status).toBe(403);
    expect(cgMutateP1.status).toBe(403);

    // 9. Database side-effect invariant: zero rows created by any GET request (authorized, repeated, or unauthorized)
    expect(await adminPrisma.cgmDeviceConnection.count()).toBe(1);
    expect(await adminPrisma.cgmGlucoseReading.count()).toBe(169);
    expect(await adminPrisma.cgmDeviceConnection.count({ where: { patientId: patient1Id } })).toBe(1);
    expect(await adminPrisma.cgmGlucoseReading.count({ where: { patientId: patient1Id } })).toBe(169);
    for (const emptyUserId of [
      patient2Id,
      patient3Id,
      caregiverUser!.id,
      unassignedDoctor.id,
      practicePeerDoctor.id,
      realUser.id,
    ]) {
      expect(await adminPrisma.cgmDeviceConnection.count({ where: { patientId: emptyUserId } })).toBe(0);
      expect(await adminPrisma.cgmGlucoseReading.count({ where: { patientId: emptyUserId } })).toBe(0);
    }

    // 10. Reseed idempotency remains intact after CGM read suite
    const prevNodeEnv = process.env.NODE_ENV;
    const prevProcessAppEnv = process.env.APP_ENV;
    const prevAppEnv = env.APP_ENV;
    const prevEndpoint = env.EXPECTED_NEON_ENDPOINT;
    process.env.NODE_ENV = 'production';
    process.env.APP_ENV = 'staging';
    env.APP_ENV = 'staging';
    env.EXPECTED_NEON_ENDPOINT = 'ep-demo-pooler.ap-southeast-1.aws.neon.tech';
    try {
      const reseed = await ensureStagingDemoDoctor(appPrisma, {
        patientPassword: patientCompanionPassword,
        patient2Password,
        patient3Password,
        caregiverPassword,
      });
      expect(reseed.success).toBe(true);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevProcessAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = prevProcessAppEnv;
      env.APP_ENV = prevAppEnv;
      env.EXPECTED_NEON_ENDPOINT = prevEndpoint;
    }

    expect(await adminPrisma.cgmDeviceConnection.count()).toBe(1);
    expect(await adminPrisma.cgmGlucoseReading.count()).toBe(169);
  });
});
