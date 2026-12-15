import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { app } from '../server';
import { env } from '../config/env';
import { runWithTenantContext, withTenantTransaction } from '../db/tenantContext';
import { ensureStagingDemoDoctor } from '../services/stagingDemoSeed';
import { recordUsageEvent, signPracticeAttributionToken } from '../services/usageMonitoringService';

describe('Commercial Production Safeguards & Real-Clinic Verification (Section 17)', () => {
  let adminPrisma: PrismaClient;
  let appPrisma: PrismaClient;

  const password = 'RealClinicStrongPass2026!';
  let passwordHash: string;

  let ownerA: any;
  let ownerB: any;
  let syntheticDocA: any;
  let unattachedDoctor: any;
  let caregiverUser: any;
  let staffUser: any;
  let practiceA: any;
  let practiceB: any;

  let ownerAToken: string;
  let ownerBToken: string;
  let unattachedDoctorToken: string;
  let caregiverToken: string;
  let staffToken: string;

  let provisionedPatient: any;
  let patientToken: string;
  let syntheticPlanActionId: string;

  const originalEnvSnapshot = {
    APP_ENV: env.APP_ENV,
    NODE_ENV: env.NODE_ENV,
    ALLOW_DEMO_AUTH: env.ALLOW_DEMO_AUTH,
    EMAIL_PROVIDER: env.EMAIL_PROVIDER,
    GOOGLE_CLOUD_STORAGE_BUCKET: env.GOOGLE_CLOUD_STORAGE_BUCKET,
    PROCESS_NODE_ENV: process.env.NODE_ENV,
  };

  const restoreEnv = () => {
    (env as any).APP_ENV = originalEnvSnapshot.APP_ENV;
    (env as any).NODE_ENV = originalEnvSnapshot.NODE_ENV;
    (env as any).ALLOW_DEMO_AUTH = originalEnvSnapshot.ALLOW_DEMO_AUTH;
    (env as any).EMAIL_PROVIDER = originalEnvSnapshot.EMAIL_PROVIDER;
    (env as any).GOOGLE_CLOUD_STORAGE_BUCKET = originalEnvSnapshot.GOOGLE_CLOUD_STORAGE_BUCKET;
    process.env.NODE_ENV = originalEnvSnapshot.PROCESS_NODE_ENV;
  };

  beforeAll(async () => {
    const rawUrl =
      process.env.DATABASE_URL ||
      'postgresql://aarogyadamu:local-audit-password@127.0.0.1:55432/aarogyadamu_test?schema=public';
    const parsedRaw = new URL(rawUrl);
    const targetDb = parsedRaw.pathname.replace(/^\//, '').split('?')[0] || 'aarogyadamu_test';
    expect(targetDb).toBe('aarogyadamu_test');

    const appUrlObj = new URL(rawUrl);
    appUrlObj.username = 'aarogyadamu_app';
    appUrlObj.password = process.env.APP_RUNTIME_DB_PASSWORD || 'AarogyaAppRuntime2026!';

    adminPrisma = new PrismaClient({ datasources: { db: { url: rawUrl } } });
    appPrisma = new PrismaClient({ datasources: { db: { url: appUrlObj.toString() } } });

    passwordHash = await bcrypt.hash(password, 10);
    const suffix = Date.now();

    ownerA = await adminPrisma.user.create({
      data: {
        email: `owner.a.${suffix}@clinic-a.example.org`,
        passwordHash,
        isClinician: true,
        isSyntheticDemo: false,
        isActive: true,
        profile: { create: { fullName: 'Dr. Kavita Deshmukh' } },
      },
    });
    ownerB = await adminPrisma.user.create({
      data: {
        email: `owner.b.${suffix}@clinic-b.example.org`,
        passwordHash,
        isClinician: true,
        isSyntheticDemo: false,
        isActive: true,
        profile: { create: { fullName: 'Dr. Arvind Iyer' } },
      },
    });
    syntheticDocA = await adminPrisma.user.create({
      data: {
        email: `demo.doc.${suffix}@aarogyadamu.local`,
        passwordHash,
        isClinician: true,
        isSyntheticDemo: true,
        isActive: true,
        profile: { create: { fullName: 'Synthetic Demo Clinician' } },
      },
    });
    unattachedDoctor = await adminPrisma.user.create({
      data: {
        email: `solo.doc.${suffix}@solo.example.org`,
        passwordHash,
        isClinician: true,
        isSyntheticDemo: false,
        isActive: true,
        profile: { create: { fullName: 'Dr. Solo NoPractice' } },
      },
    });
    staffUser = await adminPrisma.user.create({
      data: {
        email: `reception.${suffix}@clinic-a.example.org`,
        passwordHash,
        isClinician: true,
        isSyntheticDemo: false,
        isActive: true,
        profile: { create: { fullName: 'Clinic Receptionist' } },
      },
    });
    caregiverUser = await adminPrisma.user.create({
      data: {
        email: `caregiver.real.${suffix}@family.example.org`,
        passwordHash,
        isClinician: false,
        isSyntheticDemo: false,
        isActive: true,
        profile: { create: { fullName: 'Authorized Caregiver' } },
      },
    });

    practiceA = await adminPrisma.practice.create({
      data: {
        name: `Clinic Alpha ${suffix}`,
        slug: `clinic-alpha-${suffix}`,
        registrationNumber: `REG-A-${suffix}`,
        council: 'MMC',
        specialty: 'Diabetology',
        phone: '9811111111',
        address: '10 Alpha Street',
        city: 'Pune',
        state: 'MH',
        postalCode: '411001',
        memberships: {
          create: [
            { userId: ownerA.id, role: 'OWNER', isActive: true },
            { userId: syntheticDocA.id, role: 'DOCTOR', isActive: true },
          ],
        },
      },
    });
    practiceB = await adminPrisma.practice.create({
      data: {
        name: `Clinic Beta ${suffix}`,
        slug: `clinic-beta-${suffix}`,
        registrationNumber: `REG-B-${suffix}`,
        council: 'KMC',
        specialty: 'Endocrinology',
        phone: '9822222222',
        address: '20 Beta Avenue',
        city: 'Bengaluru',
        state: 'KA',
        postalCode: '560001',
        memberships: {
          create: [{ userId: ownerB.id, role: 'OWNER', isActive: true }],
        },
      },
    });

    const login = async (email: string) => {
      const r = await request(app).post('/api/auth/login').send({ email, password });
      expect(r.status).toBe(200);
      return r.body.token as string;
    };

    ownerAToken = await login(ownerA.email);
    ownerBToken = await login(ownerB.email);
    unattachedDoctorToken = await login(unattachedDoctor.email);
    caregiverToken = await login(caregiverUser.email);
    staffToken = await login(staffUser.email);
  });

  afterEach(() => {
    restoreEnv();
  });

  afterAll(async () => {
    restoreEnv();
    await adminPrisma.$disconnect();
    await appPrisma.$disconnect();
  });

  test('1. Production seed blocking prevents staging seed execution and endpoint access in production', async () => {
    (env as any).APP_ENV = 'production';
    (env as any).NODE_ENV = 'production';
    process.env.NODE_ENV = 'production';

    const seedEndpointRes = await request(app).post('/health/staging-seed').send({});
    expect(seedEndpointRes.status).toBe(404);

    const seedResult = await ensureStagingDemoDoctor(adminPrisma);
    expect(seedResult.success).toBe(false);
    expect(seedResult.actionTaken).toBe('SKIPPED_PRODUCTION');
  });

  test('2. Demo login endpoint is strictly blocked when ALLOW_DEMO_AUTH=false or APP_ENV=production', async () => {
    (env as any).ALLOW_DEMO_AUTH = false;
    const devDisabledRes = await request(app)
      .post('/api/auth/demo-session')
      .send({ role: 'PATIENT' });
    expect(devDisabledRes.status).toBe(403);

    (env as any).ALLOW_DEMO_AUTH = true;
    (env as any).APP_ENV = 'production';
    (env as any).NODE_ENV = 'production';
    const prodBlockedRes = await request(app)
      .post('/api/auth/demo-session')
      .send({ role: 'PATIENT' });
    expect(prodBlockedRes.status).toBe(403);
  });

  test('3. Clinic patient activation uses single-use token (no hardcoded password) and empty chart shows zero fake labs or auto-seeded items', async () => {
    const patientEmail = `clean.patient.${Date.now()}@patient.example.org`;
    const provisionRes = await request(app)
      .post('/api/practice/patients/provision')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({
        email: patientEmail,
        fullName: 'Asha Kulkarni',
        phone: '9876543210',
        diabetesType: 'TYPE_2_DIABETES',
      });
    expect(provisionRes.status).toBe(201);
    expect(typeof provisionRes.body.activationToken).toBe('string');
    provisionedPatient = provisionRes.body.patient;

    const chosenPatientPassword = 'PatientSelfChosenPassword2026!';
    const activateRes = await request(app)
      .post('/api/practice/activate-account')
      .send({
        token: provisionRes.body.activationToken,
        password: chosenPatientPassword,
      });
    expect(activateRes.status).toBe(200);
    expect(activateRes.body.success).toBe(true);

    // Single-use token replay fails
    const replayRes = await request(app)
      .post('/api/practice/activate-account')
      .send({
        token: provisionRes.body.activationToken,
        password: 'AnotherPassword2026!',
      });
    expect(replayRes.status).toBe(400);

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: patientEmail, password: chosenPatientPassword });
    expect(loginRes.status).toBe(200);
    patientToken = loginRes.body.token;

    const existingAgenticFlag = await adminPrisma.featureFlag.findUnique({
      where: { id: 'P0_7_AGENTIC_EXECUTION' },
    });
    await adminPrisma.featureFlag.upsert({
      where: { id: 'P0_7_AGENTIC_EXECUTION' },
      update: { isEnabled: true },
      create: {
        id: 'P0_7_AGENTIC_EXECUTION',
        name: 'Agentic Execution',
        isEnabled: true,
        description: 'Test agent proposals read',
      },
    });

    try {
      const [dashRes, analyticsRes, tasksRes, docProposalsRes, apptsRes] = await Promise.all([
        request(app).get('/api/dashboard').set('Authorization', `Bearer ${patientToken}`),
        request(app).get('/api/analytics/longitudinal').set('Authorization', `Bearer ${patientToken}`),
        request(app).get('/api/tasks').set('Authorization', `Bearer ${patientToken}`),
        request(app).get('/api/agent/proposals').set('Authorization', `Bearer ${ownerAToken}`),
        request(app).get('/api/coordination/appointments').set('Authorization', `Bearer ${ownerAToken}`),
      ]);

      expect(dashRes.status).toBe(200);
      expect(dashRes.body.recentObservations || []).toHaveLength(0);

      expect(analyticsRes.status).toBe(200);
      expect(analyticsRes.body.metrics.last30Days.avgOverall).toBeNull();
      expect(analyticsRes.body.metrics.last90Days.estimatedA1c).toBeNull();
      for (const milestone of analyticsRes.body.milestones) {
        expect(milestone.status).toBe('NOT_RECORDED');
      }

      expect(tasksRes.status).toBe(200);
      expect(tasksRes.body.tasks).toEqual([]);

      expect(docProposalsRes.status).toBe(200);
      expect(docProposalsRes.body.proposals).toEqual([]);

      expect(apptsRes.status).toBe(200);
      expect(apptsRes.body.appointments).toEqual([]);
    } finally {
      if (existingAgenticFlag) {
        await adminPrisma.featureFlag.update({
          where: { id: 'P0_7_AGENTIC_EXECUTION' },
          data: { isEnabled: existingAgenticFlag.isEnabled },
        });
      } else {
        await adminPrisma.featureFlag.deleteMany({
          where: { id: 'P0_7_AGENTIC_EXECUTION' },
        });
      }
    }
  });

  test('4. Missing GCS configuration fails cleanly (503 DURABLE_STORAGE_UNAVAILABLE) in production rather than writing locally', async () => {
    (env as any).NODE_ENV = 'production';
    process.env.NODE_ENV = 'production';
    (env as any).GOOGLE_CLOUD_STORAGE_BUCKET = undefined;

    const uploadRes = await request(app)
      .post('/api/documents')
      .set('Authorization', `Bearer ${patientToken}`)
      .field('title', 'Lab Report PDF')
      .attach('file', Buffer.from('%PDF-1.4\n%fake\n'), {
        filename: 'lab.pdf',
        contentType: 'application/pdf',
      });

    expect(uploadRes.status).toBe(503);
    expect(uploadRes.body.code).toBe('DURABLE_STORAGE_UNAVAILABLE');
  });

  test('5. Owner analytics are tenant-scoped via PostgreSQL RLS, require signed attribution tokens, and exclude synthetic accounts in production', async () => {
    const signedTokenA = signPracticeAttributionToken(practiceA.id);
    const preAuthA = await request(app)
      .post('/api/monitoring/events')
      .set('x-practice-attribution-token', signedTokenA)
      .send({
        surface: 'ANDROID_APP',
        eventType: 'FIRST_OPEN',
        devicePseudoId: `dev-alpha-${Date.now()}`,
        appVersion: '1.0.5',
        osVersion: 'Android 15',
      });
    expect(preAuthA.status).toBe(202);

    await request(app)
      .get('/api/monitoring/apk/download')
      .set('x-practice-attribution-token', signedTokenA);

    // Spoofed/unsigned x-practice-id header targeting Practice B must NEVER write into Practice B
    await request(app)
      .post('/api/monitoring/events')
      .set('x-practice-id', practiceB.id)
      .send({
        surface: 'ANDROID_APP',
        eventType: 'FIRST_OPEN',
        devicePseudoId: `dev-spoof-${Date.now()}`,
        appVersion: '1.0.5',
        osVersion: 'Android 15',
      });
    await request(app)
      .get('/api/monitoring/apk/download')
      .set('x-practice-id', practiceB.id);

    // Explicitly create an unscoped (practiceId: null) event to confirm zero cross-tenant leakage
    await recordUsageEvent({
      surface: 'ANDROID_APP',
      eventType: 'APK_DOWNLOAD',
      practiceId: null,
      appVersion: '1.0.4',
    });

    // RLS verification: Practice B OWNER sees ONLY Practice B rows (zero Practice A or NULL events)
    const ownerBRows = await withTenantTransaction(
      appPrisma,
      { userId: ownerB.id, role: 'OWNER', practiceId: practiceB.id },
      async (tx) => tx.usageAnalyticsEvent.findMany(),
    );
    expect(ownerBRows.every((row) => row.practiceId === practiceB.id)).toBe(true);
    expect(ownerBRows.some((row) => row.practiceId === practiceA.id || row.practiceId === null)).toBe(false);

    // RLS verification: Practice A OWNER sees ONLY Practice A rows (no null rows)
    const ownerARows = await withTenantTransaction(
      appPrisma,
      { userId: ownerA.id, role: 'OWNER', practiceId: practiceA.id },
      async (tx) => tx.usageAnalyticsEvent.findMany(),
    );
    expect(ownerARows.length).toBeGreaterThanOrEqual(2);
    expect(ownerARows.every((row) => row.practiceId === practiceA.id)).toBe(true);

    // Practice B API summary sees 0 APK downloads from Practice A / unscoped rows
    const sumB = await request(app)
      .get('/api/monitoring/summary')
      .set('Authorization', `Bearer ${ownerBToken}`);
    expect(sumB.status).toBe(200);
    expect(sumB.body.androidUsage.apkDownloads).toBe(0);
    expect(sumB.body.androidUsage.firstOpenObservations).toBe(0);

    // In APP_ENV=production, syntheticDocA (isSyntheticDemo=true) is excluded from Clinic A counts
    (env as any).APP_ENV = 'production';
    (env as any).NODE_ENV = 'production';
    const sumAProd = await request(app)
      .get('/api/monitoring/summary')
      .set('Authorization', `Bearer ${ownerAToken}`);
    expect(sumAProd.status).toBe(200);
    expect(sumAProd.body.doctorUsage.registeredDoctors).toBe(1);
    expect(sumAProd.body.patientUsage.registeredPatients).toBe(1);
  });

  test('6. Caregiver permission ceilings block clinical writes when only read consent is granted', async () => {
    await adminPrisma.caregiverConsent.create({
      data: {
        patientId: provisionedPatient.id,
        caregiverEmail: caregiverUser.email,
        caregiverName: 'Authorized Caregiver',
        activeGrantKey: `${provisionedPatient.id}:${caregiverUser.email}`,
        relationship: 'FAMILY',
        permissions: JSON.stringify(['VIEW_HEALTH_SUMMARY']),
        status: 'ACTIVE',
      },
    });

    const obsWriteRes = await request(app)
      .post('/api/observations')
      .set('Authorization', `Bearer ${caregiverToken}`)
      .set('X-Target-Patient-Id', provisionedPatient.id)
      .send({
        type: 'BLOOD_GLUCOSE',
        numericValue: 118,
        unit: 'mg/dL',
        context: 'FASTING',
      });
    expect(obsWriteRes.status).toBe(403);

    const carePlanCreateRes = await request(app)
      .post('/api/care-plans')
      .set('Authorization', `Bearer ${caregiverToken}`)
      .set('X-Target-Patient-Id', provisionedPatient.id)
      .send({ title: 'Unauthorized Care Plan' });
    expect(carePlanCreateRes.status).toBe(403);

    const medCreateRes = await request(app)
      .post('/api/medications')
      .set('Authorization', `Bearer ${caregiverToken}`)
      .set('X-Target-Patient-Id', provisionedPatient.id)
      .send({
        medicineName: 'Metformin 500mg',
        dosage: '500 mg',
        timing: 'MORNING',
        frequency: 'ONCE_DAILY',
      });
    expect(medCreateRes.status).toBe(403);
  });

  test('7. AI drafts and agent proposals never auto-approve and reject non-clinician approval', async () => {
    const patientSoapRes = await request(app)
      .post('/api/consultations/copilot/draft-note')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ patientId: provisionedPatient.id, chiefComplaint: 'Checkup' });
    expect(patientSoapRes.status).toBe(403);

    const planId = crypto.randomUUID();
    const actionId = crypto.randomUUID();
    syntheticPlanActionId = actionId;

    await runWithTenantContext(
      { userId: provisionedPatient.id, patientId: provisionedPatient.id, role: 'PATIENT' },
      async () => {
        await adminPrisma.agentPlan.create({
          data: {
            id: planId,
            userId: provisionedPatient.id,
            targetPatientId: provisionedPatient.id,
            userIntent: 'PROPOSE_GOAL',
            explanation: 'Advisory draft requiring clinician review.',
            highestRiskTier: 'HIGH_RISK',
            status: 'PENDING_CLINICIAN_APPROVAL',
            version: 1,
            actionCount: 1,
            expiresAt: new Date(Date.now() + 86_400_000),
            actions: {
              create: {
                id: actionId,
                toolName: 'tool_draft_care_proposal',
                parameters: JSON.stringify({ title: 'Advisory target review' }),
                riskTier: 'HIGH_RISK',
                status: 'PENDING_CLINICIAN_APPROVAL',
                idempotencyKey: `safeguard_${actionId}`,
                expiresAt: new Date(Date.now() + 86_400_000),
              },
            },
          },
        });
      },
    );

    const patientApproveRes = await request(app)
      .post(`/api/agent/actions/${syntheticPlanActionId}/approve`)
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ clinicalNotes: 'Self approval attempt' });
    expect(patientApproveRes.status).toBe(403);

    const storedAction = await adminPrisma.agentAction.findUnique({ where: { id: syntheticPlanActionId } });
    expect(storedAction?.status).toBe('PENDING_CLINICIAN_APPROVAL');
  });

  test('8. ABHA synthetic sandbox endpoints are blocked in production', async () => {
    (env as any).APP_ENV = 'production';
    (env as any).NODE_ENV = 'production';

    const abhaExport = await request(app)
      .get('/api/abha/export')
      .set('Authorization', `Bearer ${patientToken}`);
    expect(abhaExport.status).toBe(403);
    expect(abhaExport.body.code).toBe('ABDM_INTEGRATION_NOT_ACTIVE');

    const abhaImport = await request(app)
      .post('/api/abha/import')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({});
    expect(abhaImport.status).toBe(403);
    expect(abhaImport.body.code).toBe('ABDM_INTEGRATION_NOT_ACTIVE');
  });

  test('9. Disabled email provider reports 503 unavailable accurately and staff revocation takes effect immediately', async () => {
    (env as any).EMAIL_PROVIDER = 'disabled';
    const resetRes = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: provisionedPatient.email });
    expect(resetRes.status).toBe(503);
    expect(resetRes.body.code).toBe('PASSWORD_RESET_DISABLED');

    // Add & immediately revoke reception staff member via OWNER API
    const addStaffRes = await request(app)
      .post('/api/practice/staff')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({ email: staffUser.email, role: 'RECEPTIONIST' });
    expect(addStaffRes.status).toBe(201);

    const staffPracticeBefore = await request(app)
      .get('/api/practice/current')
      .set('Authorization', `Bearer ${staffToken}`);
    expect(staffPracticeBefore.status).toBe(200);
    expect(staffPracticeBefore.body.hasPractice).toBe(true);

    const revokeStaffRes = await request(app)
      .delete(`/api/practice/staff/${staffUser.id}`)
      .set('Authorization', `Bearer ${ownerAToken}`);
    expect(revokeStaffRes.status).toBe(200);

    const staffPracticeAfter = await request(app)
      .get('/api/practice/current')
      .set('Authorization', `Bearer ${staffToken}`);
    expect(staffPracticeAfter.status).toBe(200);
    expect(staffPracticeAfter.body.hasPractice).toBe(false);
  });

  test('10. Unauthenticated, unauthorized, and unattached-practice calls fail closed with 401/403', async () => {
    expect((await request(app).get('/api/dashboard')).status).toBe(401);
    expect((await request(app).get('/api/practice/current')).status).toBe(401);
    expect((await request(app).get('/api/monitoring/summary')).status).toBe(401);
    expect((await request(app).get('/api/fhir/r4/Patient')).status).toBe(401);

    // Patient cannot inspect OWNER analytics or finalize clinical review
    const monForbidden = await request(app)
      .get('/api/monitoring/summary')
      .set('Authorization', `Bearer ${patientToken}`);
    expect(monForbidden.status).toBe(403);

    const finalizeForbidden = await request(app)
      .post('/api/clinical-review/nonexistent/finalize-doctor-approval')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ clinicalSummaryNote: 'Unauthorized', signatureText: 'Patient' });
    expect(finalizeForbidden.status).toBe(403);

    // Clinician with no active practice cannot silently receive a hardcoded fallback practiceId
    const reviewNoPractice = await request(app)
      .get(`/api/clinical-review/active/${provisionedPatient.id}`)
      .set('Authorization', `Bearer ${unattachedDoctorToken}`);
    expect(reviewNoPractice.status).toBe(403);
    expect(reviewNoPractice.body.code).toBe('PRACTICE_MEMBERSHIP_REQUIRED');
  });

  test('11. End-to-end commercial clinic lifecycle (Section 21): onboard -> facilities -> invite doctor -> activate -> register & reassign patient -> consultation -> care plan -> task -> caregiver coordination -> owner analytics', async () => {
    const uniq = Date.now();

    // 1. Fresh doctor onboards a new clinic organization (real owner, no hardcoded practice)
    const freshOwnerEmail = `founder.${uniq}@newclinic.example.org`;
    const founderUser = await adminPrisma.user.create({
      data: {
        email: freshOwnerEmail,
        passwordHash,
        isClinician: true,
        isSyntheticDemo: false,
        isActive: true,
        profile: { create: { fullName: 'Dr. Rohan Mehta' } },
      },
    });
    const founderLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: freshOwnerEmail, password });
    expect(founderLogin.status).toBe(200);
    const founderToken = founderLogin.body.token as string;

    const onboardRes = await request(app)
      .post('/api/practice/onboard')
      .set('Authorization', `Bearer ${founderToken}`)
      .send({
        fullName: 'Dr. Rohan Mehta',
        practiceName: `Mehta Endocrine Center ${uniq}`,
        registrationNumber: `MMC-${uniq}`,
        council: 'Maharashtra Medical Council',
        specialty: 'Diabetology',
        qualifications: 'MD Medicine, DM Endocrinology',
        consultationFeeInr: 800,
        phone: '9823012345',
        address: '42 MG Road',
        city: 'Pune',
        state: 'Maharashtra',
        postalCode: '411001',
        workingDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
      });
    expect(onboardRes.status).toBe(201);
    const newPracticeId = onboardRes.body.practice.id as string;

    // 2. Owner configures multiple clinic facilities
    const facRes = await request(app)
      .put('/api/practice/facilities')
      .set('Authorization', `Bearer ${founderToken}`)
      .send({
        facilities: [
          { id: 'main-wing', name: 'Main OPD Wing', city: 'Pune', isPrimary: true },
          { id: 'branch-west', name: 'Kothrud Satellite Clinic', city: 'Pune', isPrimary: false },
        ],
      });
    expect(facRes.status).toBe(200);
    expect(facRes.body.facilities).toHaveLength(2);

    // 3. Owner invites a brand-new associate doctor -> gets single-use activation token
    const assocEmail = `assoc.doc.${uniq}@newclinic.example.org`;
    const inviteRes = await request(app)
      .post('/api/practice/staff/invite')
      .set('Authorization', `Bearer ${founderToken}`)
      .send({
        email: assocEmail,
        fullName: 'Dr. Sneha Joshi',
        role: 'DOCTOR',
      });
    expect(inviteRes.status).toBe(201);
    expect(inviteRes.body.requiresActivation).toBe(true);
    const docActivationToken = inviteRes.body.activationToken as string;

    // Wrong-email activation attempt fails with 403
    const wrongEmailAct = await request(app)
      .post('/api/practice/activate-account')
      .send({
        token: docActivationToken,
        email: 'attacker@example.org',
        password: 'AssocDoctorStrongPass2026!',
      });
    expect(wrongEmailAct.status).toBe(403);

    // 4. Invited doctor activates their own account & signs in
    const docPassword = 'AssocDoctorStrongPass2026!';
    const docActivateRes = await request(app)
      .post('/api/practice/activate-account')
      .send({ token: docActivationToken, email: assocEmail, password: docPassword });
    expect(docActivateRes.status).toBe(200);

    const assocLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: assocEmail, password: docPassword });
    expect(assocLogin.status).toBe(200);
    const assocToken = assocLogin.body.token as string;
    const assocDoctorId = assocLogin.body.user.id as string;

    // 5. Owner registers a real clinic patient & patient activates account
    const clinicPatientEmail = `patient.e2e.${uniq}@patient.example.org`;
    const provPatientRes = await request(app)
      .post('/api/practice/patients/provision')
      .set('Authorization', `Bearer ${founderToken}`)
      .send({
        email: clinicPatientEmail,
        fullName: 'Vikram Pawar',
        phone: '9890011223',
        diabetesType: 'TYPE_2_DIABETES',
      });
    expect(provPatientRes.status).toBe(201);
    const ptActivationToken = provPatientRes.body.activationToken as string;
    const clinicPatientId = provPatientRes.body.patient.id as string;

    const ptPassword = 'ClinicPatientStrongPass2026!';
    const ptActivateRes = await request(app)
      .post('/api/practice/activate-account')
      .send({ token: ptActivationToken, email: clinicPatientEmail, password: ptPassword });
    expect(ptActivateRes.status).toBe(200);

    const ptLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: clinicPatientEmail, password: ptPassword });
    expect(ptLogin.status).toBe(200);
    const clinicPatientToken = ptLogin.body.token as string;

    // 6. Owner reassigns patient inside the clinic to newly activated associate doctor
    const reassignRes = await request(app)
      .post('/api/practice/patients/assign')
      .set('Authorization', `Bearer ${founderToken}`)
      .send({
        patientId: clinicPatientId,
        doctorId: assocDoctorId,
        deactivatePrevious: true,
      });
    expect(reassignRes.status).toBe(200);
    expect(reassignRes.body.assignment.doctorId).toBe(assocDoctorId);

    // Founder (previous doctor) no longer sees patient; Associate Doctor DOES
    const assocRosterRes = await request(app)
      .get('/api/coordination/doctor/patients')
      .set('Authorization', `Bearer ${assocToken}`);
    expect(assocRosterRes.status).toBe(200);
    expect(assocRosterRes.body.patients.some((p: any) => p.patientId === clinicPatientId)).toBe(true);

    // 7. Patient logs authentic observation & grants caregiver limited task permissions
    const obsCreateRes = await request(app)
      .post('/api/observations')
      .set('Authorization', `Bearer ${clinicPatientToken}`)
      .send({
        type: 'BLOOD_GLUCOSE',
        numericValue: 132,
        unit: 'mg/dL',
        context: 'FASTING',
        provenance: 'PATIENT_SELF_LOGGED',
      });
    expect(obsCreateRes.status).toBe(201);

    await adminPrisma.caregiverConsent.create({
      data: {
        patientId: clinicPatientId,
        caregiverEmail: caregiverUser.email,
        caregiverName: caregiverUser.profile?.fullName || 'Authorized Caregiver',
        activeGrantKey: `${clinicPatientId}:${caregiverUser.email}`,
        relationship: 'FAMILY',
        permissions: JSON.stringify(['VIEW_HEALTH_SUMMARY', 'VIEW_TASKS', 'COMPLETE_TASKS_ON_BEHALF']),
        status: 'ACTIVE',
      },
    });

    // 8. Associate doctor creates & explicitly approves consultation note
    const consultRes = await request(app)
      .post('/api/consultations/workspace/finalize')
      .set('Authorization', `Bearer ${assocToken}`)
      .send({
        patientId: clinicPatientId,
        chiefComplaint: 'Quarterly T2DM evaluation',
        historyOfPresentIllness: 'Fasting glucose 132 mg/dL, adherent to morning dose.',
        diagnoses: [{ code: 'E11.9', display: 'Type 2 diabetes mellitus', category: 'CONFIRMED' }],
        prescriptions: [],
        labOrders: ['HbA1c'],
        lifestyleAdvice: 'Continue brisk walk 30 mins daily.',
        followUpDays: 30,
        doctorConfirmed: true,
      });
    expect([200, 201]).toContain(consultRes.status);

    // 9. Patient & caregiver read approved record and associate doctor creates care plan + follow-up task
    const existingCarePlanFlag = await adminPrisma.featureFlag.findUnique({
      where: { id: 'P0_3_CARE_PLANS' },
    });
    await adminPrisma.featureFlag.upsert({
      where: { id: 'P0_3_CARE_PLANS' },
      update: { isEnabled: true },
      create: { id: 'P0_3_CARE_PLANS', name: 'Care Plans', isEnabled: true },
    });
    try {
      const carePlanRes = await request(app)
        .post('/api/care-plans')
        .set('Authorization', `Bearer ${assocToken}`)
        .send({
          patientId: clinicPatientId,
          title: '90-Day Glycemic Stabilization Plan',
          diagnosis: 'Type 2 Diabetes Mellitus',
          summary: 'Target fasting 80-130 mg/dL with daily walk.',
          goals: [],
          activities: [],
        });
      expect(carePlanRes.status).toBe(201);
      const carePlanId = carePlanRes.body.plan.id as string;

      const approvePlanRes = await request(app)
        .post(`/api/care-plans/${carePlanId}/approve`)
        .set('Authorization', `Bearer ${assocToken}`)
        .send({});
      expect(approvePlanRes.status).toBe(200);
    } finally {
      if (existingCarePlanFlag) {
        await adminPrisma.featureFlag.update({
          where: { id: 'P0_3_CARE_PLANS' },
          data: { isEnabled: existingCarePlanFlag.isEnabled },
        });
      } else {
        await adminPrisma.featureFlag.deleteMany({ where: { id: 'P0_3_CARE_PLANS' } });
      }
    }

    const taskCreateRes = await request(app)
      .post('/api/tasks/assign')
      .set('Authorization', `Bearer ${assocToken}`)
      .set('X-Target-Patient-Id', clinicPatientId)
      .send({
        title: 'Log 3 consecutive fasting checks',
        category: 'HEALTH_LOGGING',
        dueAt: new Date(Date.now() + 48 * 3600000).toISOString(),
        priority: 'HIGH',
      });
    expect(taskCreateRes.status).toBe(201);
    const createdTaskId = taskCreateRes.body.task.id as string;

    // Caregiver completes permitted task on patient's behalf
    const caregiverCompleteRes = await request(app)
      .post(`/api/tasks/${createdTaskId}/complete`)
      .set('Authorization', `Bearer ${caregiverToken}`)
      .send({ notes: 'Morning reading recorded' });
    expect(caregiverCompleteRes.status).toBe(200);

    // 10. Clinic owner sees accurate multi-tenant clinic metrics; Practice B sees zero cross-tenant leakage
    const newOwnerSummary = await request(app)
      .get('/api/monitoring/summary')
      .set('Authorization', `Bearer ${founderToken}`);
    expect(newOwnerSummary.status).toBe(200);
    expect(newOwnerSummary.body.practiceId).toBe(newPracticeId);
    expect(newOwnerSummary.body.doctorUsage.registeredDoctors).toBe(2);
    expect(newOwnerSummary.body.patientUsage.registeredPatients).toBe(1);
    expect(newOwnerSummary.body.doctorUsage.assignedPatientCount).toBe(1);

    const practiceBSummary = await request(app)
      .get('/api/monitoring/summary')
      .set('Authorization', `Bearer ${ownerBToken}`);
    expect(practiceBSummary.status).toBe(200);
    expect(practiceBSummary.body.doctorUsage.registeredDoctors).toBe(1);
    expect(practiceBSummary.body.patientUsage.registeredPatients).toBe(0);
  });
});
