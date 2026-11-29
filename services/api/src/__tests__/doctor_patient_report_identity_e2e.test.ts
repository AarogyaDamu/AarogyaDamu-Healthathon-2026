import bcrypt from 'bcryptjs';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { app } from '../server';
import { SarvamOcrService } from '../services/sarvamOcrService';

describe('Doctor–Patient Identity, Login, Report Persistence & Review Status E2E (PostgreSQL 18 + RLS)', () => {
  let adminPrisma: PrismaClient;
  let originalProvider: string | undefined;
  let originalApiKey: string | undefined;

  const runId = Date.now();
  const doctorPassword = 'DoctorE2eStrongPassword2026!';
  const patientPassword = 'PranavE2eStrongPassword2026!';
  const otherPatientPassword = 'OtherPatientStrongPassword2026!';
  const caregiverPassword = 'CaregiverUnconsented2026!';
  const unassignedDoctorPassword = 'UnassignedDoctorStrong2026!';

  const doctorEmail = `dr.e2e.${runId}@aarogyadamu.local`;
  const patientEmail = `pmirge.e2e.${runId}@aarogyadamu.com`;
  const otherPatientEmail = `other.patient.${runId}@aarogyadamu.local`;
  const caregiverEmail = `caregiver.stranger.${runId}@aarogyadamu.local`;
  const unassignedDoctorEmail = `dr.unassigned.${runId}@aarogyadamu.local`;

  let doctorUser: any;
  let patientUser: any;
  let otherPatientUser: any;
  let caregiverUser: any;
  let unassignedDoctorUser: any;

  let doctorToken: string;
  let patientToken: string;
  let otherPatientToken: string;
  let caregiverToken: string;
  let unassignedDoctorToken: string;

  let createdDocumentId: string;
  let practiceId: string;

  function buildRoleDbUrl(rawUrl: string, targetDb: string) {
    const u = new URL(rawUrl);
    u.pathname = `/${targetDb}`;
    return u.toString();
  }

  async function loginAs(email: string, password: string) {
    const res = await request(app).post('/api/auth/login').send({ email, password });
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.refreshToken).toBeTruthy();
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
    adminPrisma = new PrismaClient({ datasources: { db: { url: adminUrl } } });

    const [docHash, patHash, otherHash, cgHash, unHash] = await Promise.all([
      bcrypt.hash(doctorPassword, 10),
      bcrypt.hash(patientPassword, 10),
      bcrypt.hash(otherPatientPassword, 10),
      bcrypt.hash(caregiverPassword, 10),
      bcrypt.hash(unassignedDoctorPassword, 10),
    ]);

    const practice = await adminPrisma.practice.create({
      data: {
        name: `E2E Clinic ${runId}`,
        slug: `e2e-clinic-${runId}`,
        registrationNumber: `REG-E2E-${runId}`,
      },
    });
    practiceId = practice.id;

    doctorUser = await adminPrisma.user.create({
      data: {
        email: doctorEmail,
        passwordHash: docHash,
        isClinician: true,
        isActive: true,
        isSyntheticDemo: true,
        profile: {
          create: {
            fullName: 'Dr. Rupam Choudhary',
            diabetesType: 'UNKNOWN',
          },
        },
      },
    });
    await adminPrisma.practiceMembership.create({
      data: {
        practiceId,
        userId: doctorUser.id,
        role: 'DOCTOR',
        isActive: true,
      },
    });

    patientUser = await adminPrisma.user.create({
      data: {
        email: patientEmail,
        passwordHash: patHash,
        isClinician: false,
        isActive: true,
        isSyntheticDemo: true,
        profile: {
          create: {
            fullName: 'Pranav Mirge',
            diabetesType: 'TYPE_2',
            diagnosisYear: 2022,
            primaryClinician: 'Dr. Rupam Choudhary',
            targetFastingMin: 80,
            targetFastingMax: 130,
            targetPostMealMax: 180,
          },
        },
      },
    });

    otherPatientUser = await adminPrisma.user.create({
      data: {
        email: otherPatientEmail,
        passwordHash: otherHash,
        isClinician: false,
        isActive: true,
        isSyntheticDemo: true,
        profile: {
          create: {
            fullName: 'Other Synthetic Patient',
            diabetesType: 'TYPE_2',
          },
        },
      },
    });

    caregiverUser = await adminPrisma.user.create({
      data: {
        email: caregiverEmail,
        passwordHash: cgHash,
        isClinician: false,
        isActive: true,
        isSyntheticDemo: true,
      },
    });

    unassignedDoctorUser = await adminPrisma.user.create({
      data: {
        email: unassignedDoctorEmail,
        passwordHash: unHash,
        isClinician: true,
        isActive: true,
        isSyntheticDemo: true,
        profile: {
          create: {
            fullName: 'Dr. Unassigned Control',
            diabetesType: 'UNKNOWN',
          },
        },
      },
    });
    await adminPrisma.practiceMembership.create({
      data: {
        practiceId,
        userId: unassignedDoctorUser.id,
        role: 'DOCTOR',
        isActive: true,
      },
    });

    doctorToken = (await loginAs(doctorEmail, doctorPassword)).token;
    patientToken = (await loginAs(patientEmail, patientPassword)).token;
    otherPatientToken = (await loginAs(otherPatientEmail, otherPatientPassword)).token;
    caregiverToken = (await loginAs(caregiverEmail, caregiverPassword)).token;
    unassignedDoctorToken = (await loginAs(unassignedDoctorEmail, unassignedDoctorPassword)).token;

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

    if (adminPrisma) {
      const userIds = [
        doctorUser?.id,
        patientUser?.id,
        otherPatientUser?.id,
        caregiverUser?.id,
        unassignedDoctorUser?.id,
      ].filter(Boolean);
      if (createdDocumentId) {
        await adminPrisma.healthDocument.deleteMany({ where: { id: createdDocumentId } });
      }
      await adminPrisma.doctorPatientAssignment.deleteMany({
        where: { patientId: { in: [patientUser?.id, otherPatientUser?.id].filter(Boolean) } },
      });
      await adminPrisma.authSession.deleteMany({ where: { userId: { in: userIds } } });
      await adminPrisma.auditLog.deleteMany({
        where: { OR: [{ userId: { in: userIds } }, { actorId: { in: userIds } }] },
      });
      await adminPrisma.patientProfile.deleteMany({ where: { userId: { in: userIds } } });
      await adminPrisma.practiceMembership.deleteMany({ where: { userId: { in: userIds } } });
      await adminPrisma.user.deleteMany({ where: { id: { in: userIds } } });
      if (practiceId) {
        await adminPrisma.practice.deleteMany({ where: { id: practiceId } });
      }
      await adminPrisma.$disconnect();
    }
  });

  it('blocks unassigned doctors from reading or uploading reports for Pranav Mirge before assignment', async () => {
    const dashBefore = await request(app)
      .get('/api/coordination/doctor/dashboard?search=Pranav')
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(dashBefore.status).toBe(200);
    expect(dashBefore.body.patients).toEqual([]);

    const profileDenied = await request(app)
      .get('/api/profile')
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('X-Target-Patient-Id', patientUser.id);
    expect(profileDenied.status).toBe(403);

    const docsDenied = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('X-Target-Patient-Id', patientUser.id);
    expect(docsDenied.status).toBe(403);
  });

  it('connects doctor and Pranav Mirge via ACTIVE assignment and returns authentic user identity in /api/profile and /api/dashboard', async () => {
    await adminPrisma.doctorPatientAssignment.create({
      data: {
        doctorId: doctorUser.id,
        patientId: patientUser.id,
        status: 'ACTIVE',
        activatedAt: new Date(),
      },
    });

    const dashRes = await request(app)
      .get('/api/coordination/doctor/dashboard?search=Pranav')
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.patients).toHaveLength(1);
    expect(dashRes.body.patients[0].patientId).toBe(patientUser.id);
    expect(dashRes.body.patients[0].name).toBe('Pranav Mirge');
    expect(dashRes.body.patients[0].email).toBe(patientEmail);

    const profileRes = await request(app)
      .get('/api/profile')
      .set('Authorization', `Bearer ${patientToken}`);
    expect(profileRes.status).toBe(200);
    expect(profileRes.body.user).toEqual(
      expect.objectContaining({
        id: patientUser.id,
        email: patientEmail,
        isClinician: false,
      }),
    );
    expect(profileRes.body.profile.fullName).toBe('Pranav Mirge');

    const patientDashRes = await request(app)
      .get('/api/dashboard')
      .set('Authorization', `Bearer ${patientToken}`);
    expect(patientDashRes.status).toBe(200);
    expect(patientDashRes.body.user.email).toBe(patientEmail);
    expect(patientDashRes.body.profile.fullName).toBe('Pranav Mirge');
  });

  it('persists a doctor-uploaded temporary OCR report directly to Pranav Mirge and makes it immediately visible on patient side with PENDING review status', async () => {
    const sarvamSpy = jest
      .spyOn(SarvamOcrService as any, 'callSarvamDocumentAiV1')
      .mockResolvedValue({
        text: 'Patient: Pranav Mirge\nHbA1c: 6.9 %\nFasting Blood Glucose: 118 mg/dL',
        sarvamJobId: `sarvam-e2e-${runId}`,
        pagesProcessed: 1,
      });

    const fakePdfBuffer = Buffer.from('%PDF-1.4\n% Synthetic E2E Test Report\n');
    const uploadRes = await request(app)
      .post('/api/ocr/extract-temporary')
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('X-Target-Patient-Id', patientUser.id)
      .field('title', 'Pranav HbA1c Follow-Up Report')
      .field('issuingFacility', 'AarogyaDamu Diagnostics')
      .field('saveToPatientRecord', 'true')
      .attach('file', fakePdfBuffer, {
        filename: 'Pranav_HbA1c_Report.pdf',
        contentType: 'application/pdf',
      });

    expect(sarvamSpy).toHaveBeenCalledTimes(1);
    expect(uploadRes.status).toBe(200);
    expect(uploadRes.body.savedToPatientRecord).toBe(true);
    expect(uploadRes.body.temporaryCleanedUp).toBe(true);
    expect(uploadRes.body.document?.id).toBeTruthy();
    createdDocumentId = uploadRes.body.document.id;

    // Doctor sees exact same persisted record under Pranav Mirge
    const docDocsRes = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('X-Target-Patient-Id', patientUser.id);
    expect(docDocsRes.status).toBe(200);
    const doctorViewDoc = docDocsRes.body.documents.find((d: any) => d.id === createdDocumentId);
    expect(doctorViewDoc).toBeTruthy();
    expect(doctorViewDoc.title).toBe('Pranav HbA1c Follow-Up Report');
    expect(doctorViewDoc.processingStatus).toBe('COMPLETED');
    expect(doctorViewDoc.doctorReviewStatus).toBe('PENDING');
    expect(doctorViewDoc.hasOriginalFile).toBe(false);

    // Patient (Pranav Mirge) sees the exact same record on initial load
    const patientDocsRes = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${patientToken}`);
    expect(patientDocsRes.status).toBe(200);
    const patientViewDoc = patientDocsRes.body.documents.find((d: any) => d.id === createdDocumentId);
    expect(patientViewDoc).toBeTruthy();
    expect(patientViewDoc.title).toBe('Pranav HbA1c Follow-Up Report');
    expect(patientViewDoc.processingStatus).toBe('COMPLETED');
    expect(patientViewDoc.doctorReviewStatus).toBe('PENDING');
    expect(patientViewDoc.hasOriginalFile).toBe(false);

    // Logout & re-login preserves persisted report and identity
    const relogin = await loginAs(patientEmail, patientPassword);
    const afterReloginDocsRes = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${relogin.token}`);
    expect(afterReloginDocsRes.status).toBe(200);
    expect(afterReloginDocsRes.body.documents.some((d: any) => d.id === createdDocumentId)).toBe(true);
  });

  it('enforces RLS and authorization boundaries against other patients, unassigned doctors, and unconsented caregivers', async () => {
    const otherDocsRes = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${otherPatientToken}`);
    expect(otherDocsRes.status).toBe(200);
    expect(otherDocsRes.body.documents.some((d: any) => d.id === createdDocumentId)).toBe(false);

    const crossTargetRes = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${otherPatientToken}`)
      .set('X-Target-Patient-Id', patientUser.id);
    expect(crossTargetRes.status).toBe(403);

    const unassignedRes = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${unassignedDoctorToken}`)
      .set('X-Target-Patient-Id', patientUser.id);
    expect(unassignedRes.status).toBe(403);

    const caregiverDeniedRes = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${caregiverToken}`)
      .set('X-Target-Patient-Id', patientUser.id);
    expect(caregiverDeniedRes.status).toBe(403);
  });

  it('updates doctorReviewStatus to REVIEWED for both doctor and patient after clinician review', async () => {
    const reviewRes = await request(app)
      .post(`/api/documents/${createdDocumentId}/review`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({
        reviewStatus: 'REVIEWED',
        clinicalNotes: 'Continue Metformin 500mg BD',
      });
    expect(reviewRes.status).toBe(200);

    const patientAfterReview = await request(app)
      .get('/api/documents')
      .set('Authorization', `Bearer ${patientToken}`);
    expect(patientAfterReview.status).toBe(200);
    const updated = patientAfterReview.body.documents.find((d: any) => d.id === createdDocumentId);
    expect(updated.doctorReviewStatus).toBe('REVIEWED');
    expect(updated.extractedData?.doctorNotes).toBe('Continue Metformin 500mg BD');
  });
});
