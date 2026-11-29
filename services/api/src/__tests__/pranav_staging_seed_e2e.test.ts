import bcrypt from 'bcryptjs';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { app } from '../server';
import { withTenantTransaction } from '../db/tenantContext';
import {
  DEMO_DOCTOR_EMAIL,
  DEMO_PATIENT_EMAIL,
  PRANAV_PATIENT_EMAIL,
  PRANAV_PATIENT_NAME,
  ensureStagingDemoDoctor,
} from '../services/stagingDemoSeed';
import { SarvamOcrService } from '../services/sarvamOcrService';

describe('Pranav Mirge Staging Seed, Assignment, Report Sharing & RLS Acceptance (aarogyadamu_test)', () => {
  let adminPrisma: PrismaClient;
  let appPrisma: PrismaClient;
  let originalProvider: string | undefined;
  let originalApiKey: string | undefined;

  const pranavPassword = 'PranavAcceptancePass2026!';
  const otherDoctorEmail = `dr.unassigned.pranav.${Date.now()}@aarogyadamu.local`;
  const otherDoctorPassword = 'UnassignedDocPass2026!';
  const unauthorizedCaregiverEmail = `cg.unauth.pranav.${Date.now()}@aarogyadamu.local`;
  const unauthorizedCaregiverPassword = 'UnauthCaregiverPass2026!';

  let doctorUser: any;
  let pranavUser: any;
  let rameshUser: any;
  let otherDoctorUser: any;
  let unauthorizedCaregiverUser: any;

  let doctorToken: string;
  let pranavToken: string;
  let rameshToken: string;
  let otherDoctorToken: string;
  let unauthorizedCaregiverToken: string;
  let uploadedDocId: string;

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

    const adminUrl = buildRoleDbUrl(process.env.ADMIN_DATABASE_URL?.trim() || rawUrl, targetDb);
    const appUrl = buildRoleDbUrl(
      rawUrl,
      targetDb,
      'aarogyadamu_app',
      process.env.APP_RUNTIME_DB_PASSWORD || 'AarogyaAppRuntime2026!',
    );
    adminPrisma = new PrismaClient({ datasources: { db: { url: adminUrl } } });
    appPrisma = new PrismaClient({ datasources: { db: { url: appUrl } } });

    // Clean up any prior pmirge@aarogyadamu.com test user to test fresh provisioning + repair
    const existingPranav = await adminPrisma.user.findUnique({
      where: { email: PRANAV_PATIENT_EMAIL },
    });
    if (existingPranav) {
      await adminPrisma.user.delete({ where: { id: existingPranav.id } });
    }

    // Create pmirge@aarogyadamu.com WITHOUT a PatientProfile and WITHOUT DoctorPatientAssignment
    // to prove ensureStagingDemoDoctor repairs missing profile & assignment without rotating password
    const pranavHash = await bcrypt.hash(pranavPassword, 10);
    await adminPrisma.user.create({
      data: {
        email: PRANAV_PATIENT_EMAIL,
        passwordHash: pranavHash,
        isClinician: false,
        isActive: true,
        isSyntheticDemo: true,
      },
    });

    const [docHash, cgHash] = await Promise.all([
      bcrypt.hash(otherDoctorPassword, 10),
      bcrypt.hash(unauthorizedCaregiverPassword, 10),
    ]);

    otherDoctorUser = await adminPrisma.user.create({
      data: {
        email: otherDoctorEmail,
        passwordHash: docHash,
        isClinician: true,
        isActive: true,
        isSyntheticDemo: true,
        profile: { create: { fullName: 'Dr. Unassigned Clinician', diabetesType: 'UNKNOWN' } },
      },
    });

    unauthorizedCaregiverUser = await adminPrisma.user.create({
      data: {
        email: unauthorizedCaregiverEmail,
        passwordHash: cgHash,
        isClinician: false,
        isActive: true,
        isSyntheticDemo: true,
        profile: { create: { fullName: 'Unauthorized Caregiver', diabetesType: 'UNKNOWN' } },
      },
    });

    originalProvider = process.env.MEDICAL_REPORT_OCR_PROVIDER;
    originalApiKey = process.env.SARVAM_API_KEY;
    process.env.MEDICAL_REPORT_OCR_PROVIDER = 'sarvam';
    process.env.SARVAM_API_KEY = 'synthetic-test-sarvam-key-12345';
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (originalProvider === undefined) delete process.env.MEDICAL_REPORT_OCR_PROVIDER;
    else process.env.MEDICAL_REPORT_OCR_PROVIDER = originalProvider;
    if (originalApiKey === undefined) delete process.env.SARVAM_API_KEY;
    else process.env.SARVAM_API_KEY = originalApiKey;

    if (uploadedDocId) {
      await adminPrisma.healthDocument.deleteMany({ where: { id: uploadedDocId } }).catch(() => {});
    }
    if (pranavUser?.id) {
      await adminPrisma.user.deleteMany({ where: { id: pranavUser.id } }).catch(() => {});
    }
    await adminPrisma.user
      .deleteMany({
        where: {
          email: {
            in: [
              'demo.patient1@aarogyadamu.local',
              'demo.patient2@aarogyadamu.local',
              'demo.patient3@aarogyadamu.local',
              'meera.joshi@family.aarogyadamu.local',
            ],
          },
        },
      })
      .catch(() => {});
    if (otherDoctorUser?.id) {
      await adminPrisma.user.deleteMany({ where: { id: otherDoctorUser.id } }).catch(() => {});
    }
    if (unauthorizedCaregiverUser?.id) {
      await adminPrisma.user.deleteMany({ where: { id: unauthorizedCaregiverUser.id } }).catch(() => {});
    }
    await adminPrisma.$disconnect();
    await appPrisma.$disconnect();
  });

  it('verifies PostgreSQL aarogyadamu_app runtime role is non-superuser and does not bypass RLS', async () => {
    const roles = (await appPrisma.$queryRawUnsafe(
      `SELECT current_user::text AS current_user, r.rolsuper, r.rolbypassrls
       FROM pg_catalog.pg_roles r WHERE r.rolname = current_user`,
    )) as Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>;
    expect(roles.length).toBe(1);
    expect(roles[0].current_user).toBe('aarogyadamu_app');
    expect(roles[0].rolsuper).toBe(false);
    expect(roles[0].rolbypassrls).toBe(false);
  });

  it('idempotently repairs Pranav Mirge profile and active assignment to Dr. Rupam Choudhary without rotating passwords or transferring synthetic data', async () => {
    const { prisma } = await import('../db/prisma');
    const result1 = await ensureStagingDemoDoctor(prisma, {
      doctorPassword: 'DemoPassword123!',
      patientPassword: 'DemoPassword123!',
      rotatePasswords: true,
    });
    expect(result1.success).toBe(true);
    expect(result1.doctorEmail).toBe(DEMO_DOCTOR_EMAIL);
    expect(result1.pranavPatient).toBeTruthy();
    expect(result1.pranavPatient?.email).toBe(PRANAV_PATIENT_EMAIL);
    expect(result1.pranavPatient?.name).toBe(PRANAV_PATIENT_NAME);
    expect(result1.pranavPatient?.assignedToDoctor).toBe(true);

    // Run a second time to verify idempotency (no duplicate users or assignments)
    const result2 = await ensureStagingDemoDoctor(prisma, {});
    expect(result2.success).toBe(true);
    expect(result2.pranavPatient?.id).toBe(result1.pranavPatient?.id);

    doctorUser = await adminPrisma.user.findUnique({ where: { email: DEMO_DOCTOR_EMAIL } });
    pranavUser = await adminPrisma.user.findUnique({ where: { email: PRANAV_PATIENT_EMAIL } });
    rameshUser = await adminPrisma.user.findUnique({ where: { email: DEMO_PATIENT_EMAIL } });

    const assignments = await adminPrisma.doctorPatientAssignment.findMany({
      where: { doctorId: doctorUser.id, patientId: pranavUser.id },
    });
    expect(assignments).toHaveLength(1);
    expect(assignments[0].status).toBe('ACTIVE');

    // Verify Pranav did NOT inherit Ramesh's observations, care plans, or documents
    const [pranavObsCount, pranavDocCount, pranavPlanCount] = await Promise.all([
      adminPrisma.healthObservation.count({ where: { userId: pranavUser.id } }),
      adminPrisma.healthDocument.count({ where: { userId: pranavUser.id } }),
      adminPrisma.carePlan.count({ where: { patientId: pranavUser.id } }),
    ]);
    expect(pranavObsCount).toBe(0);
    expect(pranavDocCount).toBe(0);
    expect(pranavPlanCount).toBe(0);
  });

  it('completes the full doctor-to-Pranav report upload, persistence, patient retrieval, re-login, and RLS denial journey', async () => {
    // 1. Doctor & Patient logins succeed (Pranav uses his original unrotated password)
    const docLogin = await loginAs(DEMO_DOCTOR_EMAIL, 'DemoPassword123!');
    doctorToken = docLogin.token;

    const pranavLogin = await loginAs(PRANAV_PATIENT_EMAIL, pranavPassword);
    pranavToken = pranavLogin.token;

    const rameshLogin = await loginAs(DEMO_PATIENT_EMAIL, 'DemoPassword123!');
    rameshToken = rameshLogin.token;

    otherDoctorToken = (await loginAs(otherDoctorEmail, otherDoctorPassword)).token;
    unauthorizedCaregiverToken = (await loginAs(unauthorizedCaregiverEmail, unauthorizedCaregiverPassword)).token;

    // 2. Patient authentication resolves to Pranav Mirge across /me, /profile, /dashboard
    const meRes = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${pranavToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.id).toBe(pranavUser.id);
    expect(meRes.body.user.email).toBe(PRANAV_PATIENT_EMAIL);
    expect(meRes.body.profile.fullName).toBe(PRANAV_PATIENT_NAME);

    const profileRes = await request(app).get('/api/profile').set('Authorization', `Bearer ${pranavToken}`);
    expect(profileRes.status).toBe(200);
    expect(profileRes.body.profile.fullName).toBe(PRANAV_PATIENT_NAME);

    const patientDashRes = await request(app).get('/api/dashboard').set('Authorization', `Bearer ${pranavToken}`);
    expect(patientDashRes.status).toBe(200);
    expect(patientDashRes.body.profile.fullName).toBe(PRANAV_PATIENT_NAME);

    // 3. Doctor assigned-patient list includes Pranav Mirge AND preserves Ramesh, Suresh, Sunita
    const docDashRes = await request(app)
      .get('/api/coordination/doctor/dashboard')
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(docDashRes.status).toBe(200);
    const pranavEntry = docDashRes.body.patients.find((p: any) => p.patientId === pranavUser.id);
    expect(pranavEntry).toBeTruthy();
    expect(pranavEntry.name).toBe(PRANAV_PATIENT_NAME);
    expect(pranavEntry.email).toBe(PRANAV_PATIENT_EMAIL);
    expect(docDashRes.body.patients.some((p: any) => p.email === DEMO_PATIENT_EMAIL)).toBe(true);

    // 4. Doctor uploads synthetic report under Pranav Mirge's Patient ID
    jest.spyOn(SarvamOcrService as any, 'callSarvamDocumentAiV1').mockResolvedValue({
      text: 'AAROGYADAMU SYNTHETIC DEMO REPORT — NOT FOR CLINICAL USE\nPatient: Pranav Mirge\nHbA1c: 6.4 %\nFasting Glucose: 108 mg/dL',
      sarvamJobId: `sarvam-pranav-${Date.now()}`,
      pagesProcessed: 1,
    });

    const uploadRes = await request(app)
      .post('/api/ocr/extract-temporary')
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('X-Target-Patient-Id', pranavUser.id)
      .field('title', 'AAROGYADAMU SYNTHETIC DEMO REPORT — NOT FOR CLINICAL USE')
      .field('issuingFacility', 'AarogyaDamu Synthetic Diagnostics')
      .field('saveToPatientRecord', 'true')
      .attach('file', Buffer.from('%PDF-1.4\n% Synthetic Report\n'), {
        filename: 'Synthetic_Pranav_Report.pdf',
        contentType: 'application/pdf',
      });

    expect(uploadRes.status).toBe(200);
    expect(uploadRes.body.savedToPatientRecord).toBe(true);
    expect(uploadRes.body.document?.id).toBeTruthy();
    uploadedDocId = uploadRes.body.document.id;

    // 5. Doctor sees the saved document ID under Pranav
    const docDocsRes = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('X-Target-Patient-Id', pranavUser.id);
    expect(docDocsRes.status).toBe(200);
    const docView = docDocsRes.body.documents.find((d: any) => d.id === uploadedDocId);
    expect(docView).toBeTruthy();
    expect(docView.doctorReviewStatus).toBe('PENDING');

    // 6. Patient (Pranav) sees the exact same document ID and does NOT see Ramesh's documents
    const pranavDocsRes = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${pranavToken}`);
    expect(pranavDocsRes.status).toBe(200);
    expect(pranavDocsRes.body.documents).toHaveLength(1);
    expect(pranavDocsRes.body.documents[0].id).toBe(uploadedDocId);
    expect(pranavDocsRes.body.documents[0].doctorReviewStatus).toBe('PENDING');

    // 7. Refresh & re-login preserve the exact persisted report
    const relogin = await loginAs(PRANAV_PATIENT_EMAIL, pranavPassword);
    const afterReloginDocs = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${relogin.token}`);
    expect(afterReloginDocs.status).toBe(200);
    expect(afterReloginDocs.body.documents.some((d: any) => d.id === uploadedDocId)).toBe(true);

    // 8. RLS & authorization denial for other patient, unassigned doctor, and unauthorized caregiver
    const otherPatientDocs = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${rameshToken}`);
    expect(otherPatientDocs.status).toBe(200);
    expect(otherPatientDocs.body.documents.some((d: any) => d.id === uploadedDocId)).toBe(false);

    const crossTarget = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${rameshToken}`)
      .set('X-Target-Patient-Id', pranavUser.id);
    expect(crossTarget.status).toBe(403);

    const unassignedDoc = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${otherDoctorToken}`)
      .set('X-Target-Patient-Id', pranavUser.id);
    expect(unassignedDoc.status).toBe(403);

    const unauthCaregiver = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${unauthorizedCaregiverToken}`)
      .set('X-Target-Patient-Id', pranavUser.id);
    expect(unauthCaregiver.status).toBe(403);

    // 9. Direct PostgreSQL RLS enforcement under aarogyadamu_app runtime role
    const rlsAsPranav = await withTenantTransaction(
      appPrisma,
      { userId: pranavUser.id, patientId: pranavUser.id, role: 'PATIENT' },
      (tx) => tx.healthDocument.findMany({ where: { id: uploadedDocId } }),
    );
    expect(rlsAsPranav).toHaveLength(1);

    const rlsAsRamesh = await withTenantTransaction(
      appPrisma,
      { userId: rameshUser.id, patientId: rameshUser.id, role: 'PATIENT' },
      (tx) => tx.healthDocument.findMany({ where: { id: uploadedDocId } }),
    );
    expect(rlsAsRamesh).toHaveLength(0);

    const rlsAsUnassignedDoctor = await withTenantTransaction(
      appPrisma,
      { userId: otherDoctorUser.id, patientId: pranavUser.id, role: 'DOCTOR' },
      (tx) => tx.healthDocument.findMany({ where: { id: uploadedDocId } }),
    );
    expect(rlsAsUnassignedDoctor).toHaveLength(0);
  });
});
