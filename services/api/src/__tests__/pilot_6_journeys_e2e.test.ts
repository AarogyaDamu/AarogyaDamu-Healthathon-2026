import bcrypt from 'bcryptjs';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { app } from '../server';

describe('Pilot 6-Journey End-to-End Integration & Security Suite', () => {
  let adminPrisma: PrismaClient;
  const password = 'PilotJourneyStrongPass2026!';
  let passwordHash: string;

  let practiceA: any;
  let practiceB: any;
  let ownerUser: any;
  let doctorUser: any;
  let patientUser: any;
  let otherPatientUser: any;
  let caregiverUser: any;

  beforeAll(async () => {
    const rawUrl =
      process.env.DATABASE_URL ||
      'postgresql://aarogyadamu:local-audit-password@127.0.0.1:55432/aarogyadamu_test?schema=public';
    const parsedRaw = new URL(rawUrl);
    const targetDb = parsedRaw.pathname.replace(/^\//, '').split('?')[0] || 'aarogyadamu_test';
    expect(targetDb).toBe('aarogyadamu_test');

    adminPrisma = new PrismaClient({ datasources: { db: { url: rawUrl } } });
    passwordHash = await bcrypt.hash(password, 10);
    const s = Date.now();

    ownerUser = await adminPrisma.user.create({
      data: {
        email: `pilot.owner.${s}@aarogyadamu.local`,
        passwordHash,
        isClinician: true,
        isSyntheticDemo: true,
        isActive: true,
        profile: { create: { fullName: 'Dr. Pilot Owner' } },
      },
    });
    doctorUser = await adminPrisma.user.create({
      data: {
        email: `pilot.doctor.${s}@aarogyadamu.local`,
        passwordHash,
        isClinician: true,
        isSyntheticDemo: true,
        isActive: true,
        profile: { create: { fullName: 'Dr. Pilot Clinician' } },
      },
    });
    patientUser = await adminPrisma.user.create({
      data: {
        email: `pilot.patient.${s}@aarogyadamu.local`,
        passwordHash,
        isClinician: false,
        isSyntheticDemo: true,
        isActive: true,
        profile: {
          create: {
            fullName: 'Pilot Patient One',
            primaryClinician: 'Dr. Pilot Clinician',
          },
        },
      },
    });
    otherPatientUser = await adminPrisma.user.create({
      data: {
        email: `pilot.other.patient.${s}@aarogyadamu.local`,
        passwordHash,
        isClinician: false,
        isSyntheticDemo: true,
        isActive: true,
        profile: { create: { fullName: 'Other Tenant Patient' } },
      },
    });
    caregiverUser = await adminPrisma.user.create({
      data: {
        email: `pilot.caregiver.${s}@aarogyadamu.local`,
        passwordHash,
        isClinician: false,
        isSyntheticDemo: true,
        isActive: true,
        profile: { create: { fullName: 'Pilot Caregiver' } },
      },
    });

    practiceA = await adminPrisma.practice.create({
      data: {
        name: `Pilot Clinic A ${s}`,
        slug: `pilot-clinic-a-${s}`,
        registrationNumber: `KMC-PILOT-A-${s}`,
        council: 'KMC',
        specialty: 'Diabetology',
        phone: '9800000001',
        address: '101 Pilot Street',
        city: 'Pune',
        state: 'MH',
        postalCode: '411001',
        memberships: {
          create: [
            { userId: ownerUser.id, role: 'OWNER', isActive: true },
            { userId: doctorUser.id, role: 'DOCTOR', isActive: true },
          ],
        },
      },
    });

    practiceB = await adminPrisma.practice.create({
      data: {
        name: `Pilot Clinic B ${s}`,
        slug: `pilot-clinic-b-${s}`,
        registrationNumber: `KMC-PILOT-B-${s}`,
        council: 'KMC',
        specialty: 'Endocrinology',
        phone: '9800000002',
        address: '202 Pilot Street',
        city: 'Mumbai',
        state: 'MH',
        postalCode: '400001',
        memberships: {
          create: [{ userId: otherPatientUser.id, role: 'OWNER', isActive: true }],
        },
      },
    });

    await adminPrisma.doctorPatientAssignment.create({
      data: {
        doctorId: doctorUser.id,
        patientId: patientUser.id,
        status: 'ACTIVE',
      },
    });

    await adminPrisma.caregiverConsent.create({
      data: {
        patientId: patientUser.id,
        caregiverEmail: caregiverUser.email,
        caregiverName: 'Pilot Caregiver',
        activeGrantKey: `${patientUser.id}:${caregiverUser.email}`,
        relationship: 'Family',
        permissions: JSON.stringify(['VIEW_OBSERVATIONS', 'VIEW_TASKS']),
        status: 'ACTIVE',
        acceptedAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    await adminPrisma.$disconnect();
  });

  it('Journey 1 & 5: Doctor login -> assigned patient list -> clinical review & approved note -> patient timeline -> logout', async () => {
    const loginRes = await request(app)
      .post('/api/auth/login')
      .set('x-client-surface', 'DOCTOR_PORTAL')
      .send({ email: doctorUser.email, password });
    expect(loginRes.status).toBe(200);
    const { token: doctorToken, refreshToken } = loginRes.body;
    expect(doctorToken).toBeTruthy();
    expect(refreshToken).toBeTruthy();

    const dashRes = await request(app)
      .get('/api/coordination/doctor/dashboard')
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('x-client-surface', 'DOCTOR_PORTAL');
    expect(dashRes.status).toBe(200);
    const patientIds = (dashRes.body.patients || []).map((p: any) => p.patientId || p.userId || p.id);
    expect(patientIds).toContain(patientUser.id);

    const finalizeRes = await request(app)
      .post('/api/consultations/workspace/finalize')
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('x-practice-id', practiceA.id)
      .send({
        patientId: patientUser.id,
        chiefComplaint: 'Morning fasting glucose follow-up',
        historyOfPresentIllness: 'Patient reports morning fasting readings stabilizing.',
        diagnoses: [{ code: 'E11.9', display: 'Type 2 Diabetes Mellitus', category: 'CONFIRMED' }],
        prescriptions: [],
        labOrders: [],
        doctorConfirmed: true,
        doctorNotes: 'Continue daily glucose logs and 30-minute walk.',
      });
    expect(finalizeRes.status).toBe(201);
    expect(finalizeRes.body.consultationNote?.userId).toBe(patientUser.id);

    const reviewRes = await request(app)
      .post('/api/coordination/doctor/clinical-review')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({
        patientId: patientUser.id,
        reviewNotes: 'Reviewed fasting trends and updated 30-day follow-up.',
        nextReviewDate: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      });
    expect(reviewRes.status).toBe(201);

    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({ refreshToken });
    expect(logoutRes.status).toBe(200);

    const refreshAfterLogout = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken });
    expect(refreshAfterLogout.status).toBe(401);
  });

  it('Journey 2: Patient login -> single-tx dashboard -> observation -> timeline -> logout', async () => {
    const loginRes = await request(app)
      .post('/api/auth/login')
      .set('x-client-surface', 'PATIENT_PORTAL')
      .send({ email: patientUser.email, password });
    expect(loginRes.status).toBe(200);
    const { token: patientToken, refreshToken } = loginRes.body;

    const obsRes = await request(app)
      .post('/api/observations')
      .set('Authorization', `Bearer ${patientToken}`)
      .set('x-client-surface', 'PATIENT_PORTAL')
      .send({
        type: 'BLOOD_GLUCOSE',
        numericValue: 116,
        unit: 'mg/dL',
        context: 'FASTING',
        observedAt: new Date().toISOString(),
      });
    expect(obsRes.status).toBe(201);

    const dashRes = await request(app)
      .get('/api/dashboard')
      .set('Authorization', `Bearer ${patientToken}`)
      .set('x-client-surface', 'PATIENT_PORTAL');
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.profile?.fullName).toBe('Pilot Patient One');
    expect(dashRes.body.recentObservations.length).toBeGreaterThanOrEqual(1);

    const journeyRes = await request(app)
      .get('/api/journey/timeline')
      .set('Authorization', `Bearer ${patientToken}`);
    expect(journeyRes.status).toBe(200);

    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ refreshToken });
    expect(logoutRes.status).toBe(200);
  });

  it('Journey 3: Caregiver scoped access allows VIEW_OBSERVATIONS and blocks write escalation', async () => {
    const loginRes = await request(app)
      .post('/api/auth/login')
      .set('x-client-surface', 'ANDROID_APP')
      .send({ email: caregiverUser.email, password });
    expect(loginRes.status).toBe(200);
    const { token: caregiverToken, refreshToken } = loginRes.body;

    const readObs = await request(app)
      .get('/api/observations')
      .set('Authorization', `Bearer ${caregiverToken}`)
      .set('X-Target-Patient-Id', patientUser.id);
    expect(readObs.status).toBe(200);

    const forbiddenWrite = await request(app)
      .post('/api/observations')
      .set('Authorization', `Bearer ${caregiverToken}`)
      .set('X-Target-Patient-Id', patientUser.id)
      .send({
        type: 'BLOOD_GLUCOSE',
        numericValue: 120,
        unit: 'mg/dL',
        context: 'FASTING',
        observedAt: new Date().toISOString(),
      });
    expect(forbiddenWrite.status).toBe(403);

    await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${caregiverToken}`)
      .send({ refreshToken });
  });

  it('Journey 4 & 6: Owner usage summary + export + FIRST_OPEN dedup + cross-tenant/unauthorized security denials', async () => {
    const ownerLogin = await request(app)
      .post('/api/auth/login')
      .set('x-client-surface', 'DOCTOR_PORTAL')
      .send({ email: ownerUser.email, password });
    expect(ownerLogin.status).toBe(200);
    const ownerToken = ownerLogin.body.token;

    // Duplicate FIRST_OPEN submission for same devicePseudoId is deduplicated
    const deviceId = `dev-e2e-${Date.now()}`;
    const firstPost = await request(app)
      .post('/api/monitoring/events')
      .send({ surface: 'ANDROID_APP', eventType: 'FIRST_OPEN', devicePseudoId: deviceId, appVersion: '1.0.4' });
    expect(firstPost.status).toBe(202);
    expect(firstPost.body.deduplicated).toBe(false);

    const dupPost = await request(app)
      .post('/api/monitoring/events')
      .send({ surface: 'ANDROID_APP', eventType: 'FIRST_OPEN', devicePseudoId: deviceId, appVersion: '1.0.4' });
    expect(dupPost.status).toBe(202);
    expect(dupPost.body.deduplicated).toBe(true);

    // Owner summary & export succeed
    const summaryRes = await request(app)
      .get('/api/monitoring/summary')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-practice-id', practiceA.id);
    expect(summaryRes.status).toBe(200);
    expect(summaryRes.body.doctorUsage.doctorNotesCreated).toBeGreaterThanOrEqual(1);
    expect(summaryRes.body.doctorUsage.reportsReviewed).toBeGreaterThanOrEqual(1);
    expect(summaryRes.body.patientUsage.healthDashboardOpens).toBeGreaterThanOrEqual(1);

    const csvRes = await request(app)
      .get('/api/monitoring/export?format=csv')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-practice-id', practiceA.id);
    expect(csvRes.status).toBe(200);
    expect(csvRes.text).toContain('metric,value');

    // Journey 6 Security negative assertions:
    // 1. Cross-tenant practice header mismatch
    const crossTenantRes = await request(app)
      .get('/api/monitoring/summary')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-practice-id', practiceB.id);
    expect(crossTenantRes.status).toBe(403);

    // 2. Non-owner doctor denied analytics
    const docLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: doctorUser.email, password });
    const docMonRes = await request(app)
      .get('/api/monitoring/summary')
      .set('Authorization', `Bearer ${docLogin.body.token}`)
      .set('x-practice-id', practiceA.id);
    expect(docMonRes.status).toBe(403);

    // 3. Unassigned doctor cannot access otherPatientUser
    const unassignedReview = await request(app)
      .post('/api/coordination/doctor/clinical-review')
      .set('Authorization', `Bearer ${docLogin.body.token}`)
      .send({
        patientId: otherPatientUser.id,
        reviewNotes: 'Unauthorized attempt must fail.',
      });
    expect(unassignedReview.status).toBe(403);

    // 4. Invalid/forged bearer token rejected
    const forgedRes = await request(app)
      .get('/api/dashboard')
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(forgedRes.status).toBe(401);
  });
});

