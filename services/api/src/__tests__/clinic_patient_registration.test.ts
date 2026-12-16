import express from 'express';
import request from 'supertest';

const mockUserFindUnique = jest.fn();
const mockUserCreate = jest.fn();
const mockMembershipFindUnique = jest.fn();
const mockProfileFindUnique = jest.fn();
const mockHealthDocumentCreate = jest.fn();
const mockAssignmentUpsert = jest.fn();
const mockResetUpdateMany = jest.fn();
const mockResetCreate = jest.fn();
const mockTransaction = jest.fn();
const mockAuditLog = jest.fn().mockResolvedValue(undefined);
const mockSendEmail = jest.fn().mockResolvedValue(false);

jest.mock('../middleware/auth', () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.user = req.__testUser || { id: 'doc-1', email: 'doc@clinic.test', isClinician: true };
    next();
  },
}));

jest.mock('../middleware/tenantMiddleware', () => ({
  resolvePracticeContext: (req: any, _res: any, next: any) => {
    req.practiceId = 'practice-1';
    next();
  },
  requirePracticeMembership: (_req: any, _res: any, next: any) => next(),
  requirePracticeRole: (roles: string[]) => (req: any, res: any, next: any) => {
    const role = req.__testRole || 'DOCTOR';
    if (!roles.includes(role)) {
      res.status(403).json({ error: 'Unauthorized: Insufficient practice role' });
      return;
    }
    next();
  },
}));

jest.mock('../db/prisma', () => ({
  prisma: {
    user: { findUnique: mockUserFindUnique, create: mockUserCreate },
    practiceMembership: { findUnique: mockMembershipFindUnique },
    patientProfile: { findUnique: mockProfileFindUnique },
    healthDocument: { create: mockHealthDocumentCreate },
    doctorPatientAssignment: { upsert: mockAssignmentUpsert },
    passwordResetToken: { updateMany: mockResetUpdateMany, create: mockResetCreate },
    $transaction: mockTransaction,
  },
}));

jest.mock('../db/tenantContext', () => ({
  runWithTenantContext: async (_ctx: any, fn: any) => fn(),
}));

jest.mock('../audit/auditLogger', () => ({
  logAuditEvent: mockAuditLog,
}));

jest.mock('../services/emailService', () => ({
  sendClinicActivationEmail: mockSendEmail,
}));

jest.mock('../services/usageMonitoringService', () => ({
  signPracticeAttributionToken: () => 'signed-practice-token',
}));

import practiceRouter from '../routes/practice.routes';

describe('POST /api/practice/patients/provision', () => {
  function buildApp(role = 'DOCTOR') {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      req.__testRole = role;
      req.__testUser = { id: 'doc-1', email: 'doc@clinic.test', isClinician: role !== 'PATIENT' };
      next();
    });
    app.use('/api/practice', practiceRouter);
    return app;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockTransaction.mockImplementation((callback: (tx: any) => Promise<unknown>) => callback({
      user: { findUnique: mockUserFindUnique, create: mockUserCreate },
      healthDocument: { create: mockHealthDocumentCreate },
      doctorPatientAssignment: { upsert: mockAssignmentUpsert },
      passwordResetToken: { updateMany: mockResetUpdateMany, create: mockResetCreate },
    }));
    mockMembershipFindUnique.mockResolvedValue({ practiceId: 'practice-1', userId: 'doc-1', role: 'DOCTOR', isActive: true });
    mockProfileFindUnique.mockResolvedValue({ fullName: 'Dr. Rupam Choudhary' });
    mockUserFindUnique.mockResolvedValue(null);
    mockUserCreate.mockResolvedValue({ id: 'pat-1', email: 'panu.mirge@patient.test' });
    mockHealthDocumentCreate.mockResolvedValue({ id: 'doc-hist-1' });
    mockAssignmentUpsert.mockResolvedValue({ id: 'assign-1', status: 'ACTIVE' });
    mockResetUpdateMany.mockResolvedValue({ count: 0 });
    mockResetCreate.mockResolvedValue({ id: 'tok-1' });
    mockSendEmail.mockResolvedValue(false);
  });

  it('provisions a patient with UNKNOWN diagnosis and NULL diagnosisYear when omitted', async () => {
    const res = await request(buildApp('DOCTOR'))
      .post('/api/practice/patients/provision')
      .send({
        email: 'panu.mirge@patient.test',
        fullName: 'Panu Mirge',
        consentAcknowledged: true,
      });

    expect(res.status).toBe(201);
    expect(res.body.patient).toEqual({ id: 'pat-1', email: 'panu.mirge@patient.test' });
    expect(res.body.emailSent).toBe(false);
    expect(typeof res.body.activationToken).toBe('string');
    expect(mockUserCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          profile: {
            create: expect.objectContaining({
              fullName: 'Panu Mirge',
              diabetesType: 'UNKNOWN',
              diagnosisYear: null,
              primaryClinician: 'Dr. Rupam Choudhary',
            }),
          },
        }),
      }),
    );
    expect(mockHealthDocumentCreate).not.toHaveBeenCalled();
    expect(mockAssignmentUpsert).toHaveBeenCalledTimes(1);
    expect(mockAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'CLINIC_PATIENT_PROVISIONED',
        metadata: expect.objectContaining({ onboardingPrivacyNoticeAcknowledged: true }),
      }),
    );
  });

  it('persists supplied clinical history into HealthDocument without fabricating missing fields', async () => {
    const res = await request(buildApp('DOCTOR'))
      .post('/api/practice/patients/provision')
      .send({
        email: 'panu.mirge@patient.test',
        fullName: 'Panu Mirge',
        existingConditions: 'Hypertension',
        knownAllergies: 'Penicillin',
        medicalHistory: 'Baseline glycemic screening',
        consentAcknowledged: true,
      });

    expect(res.status).toBe(201);
    expect(mockHealthDocumentCreate).toHaveBeenCalledTimes(1);
    expect(mockAssignmentUpsert.mock.invocationCallOrder[0]).toBeLessThan(
      mockHealthDocumentCreate.mock.invocationCallOrder[0],
    );
  });

  it('returns 409 Conflict when patient email is already registered', async () => {
    mockUserFindUnique.mockResolvedValue({ id: 'existing-pat', isClinician: false });
    const res = await request(buildApp('DOCTOR'))
      .post('/api/practice/patients/provision')
      .send({ email: 'panu.mirge@patient.test', fullName: 'Panu Mirge' });

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already registered/i);
  });

  it('returns 403 Forbidden for unauthorized roles such as RECEPTIONIST or PATIENT', async () => {
    const recRes = await request(buildApp('RECEPTIONIST'))
      .post('/api/practice/patients/provision')
      .send({ email: 'panu.mirge@patient.test', fullName: 'Panu Mirge' });
    expect(recRes.status).toBe(403);

    const patRes = await request(buildApp('PATIENT'))
      .post('/api/practice/patients/provision')
      .send({ email: 'panu.mirge@patient.test', fullName: 'Panu Mirge' });
    expect(patRes.status).toBe(403);
  });
});

