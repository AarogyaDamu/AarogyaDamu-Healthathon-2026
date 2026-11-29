import { resolvePatientContext } from '../permissions/evaluator';
import { prisma } from '../db/prisma';

jest.mock('../db/prisma', () => ({ prisma: {
  user: { findUnique: jest.fn() },
  doctorPatientAssignment: { findUnique: jest.fn() },
  patientCareTeamMember: { findFirst: jest.fn() },
  caregiverConsent: { findFirst: jest.fn(), updateMany: jest.fn() },
} }));

describe('care-team patient permission boundary', () => {
  const req = { user: { id: 'staff', isClinician: true }, headers: { 'x-target-patient-id': 'patient' } } as any;

  beforeEach(() => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ email: 'staff@example.com', isClinician: true });
    (prisma.doctorPatientAssignment.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.caregiverConsent.findFirst as jest.Mock).mockResolvedValue(null);
  });

  test.each(['DOCTOR', 'NURSE', 'DIABETES_EDUCATOR', 'CARE_COORDINATOR'])('%s can view documents for their patient', async (role) => {
    (prisma.patientCareTeamMember.findFirst as jest.Mock).mockResolvedValue({ role });
    await expect(resolvePatientContext(req, 'VIEW_DOCUMENTS')).resolves.toMatchObject({ effectivePatientId: 'patient' });
    expect(prisma.patientCareTeamMember.findFirst).toHaveBeenCalledWith({ where: {
      patientId: 'patient', userId: 'staff', status: 'ACTIVE',
      OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
    } });
  });

  test.each(['DOCTOR', 'NURSE', 'DIABETES_EDUCATOR', 'CARE_COORDINATOR', 'DIETITIAN', 'UNKNOWN', ''])('%s does not inherit document management', async (role) => {
    (prisma.patientCareTeamMember.findFirst as jest.Mock).mockResolvedValue({ role });
    await expect(resolvePatientContext(req, 'MANAGE_DOCUMENTS')).rejects.toMatchObject({ status: 403 });
  });

  test.each(['DIETITIAN', 'UNKNOWN', ''])('%s cannot inherit document access', async (role) => {
    (prisma.patientCareTeamMember.findFirst as jest.Mock).mockResolvedValue({ role });
    await expect(resolvePatientContext(req, 'VIEW_DOCUMENTS')).rejects.toMatchObject({ status: 403 });
  });

  test('inactive or missing membership does not authorize', async () => {
    (prisma.patientCareTeamMember.findFirst as jest.Mock).mockResolvedValue(null);
    await expect(resolvePatientContext(req, 'VIEW_DOCUMENTS')).rejects.toMatchObject({ status: 403 });
  });

  test('active doctor assignment remains independent', async () => {
    (prisma.doctorPatientAssignment.findUnique as jest.Mock).mockResolvedValue({ status: 'ACTIVE' });
    await expect(resolvePatientContext(req, 'MANAGE_DOCUMENTS')).resolves.toMatchObject({ effectivePatientId: 'patient' });
  });
});
