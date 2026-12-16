import { authorizeAgentAction } from '../ai/agent/agentAuthorizationService';
import { prisma } from '../server';

jest.mock('../server', () => ({
  prisma: {
    user: { findUnique: jest.fn() },
    doctorPatientAssignment: { findFirst: jest.fn() },
    patientCareTeamMember: { findFirst: jest.fn() },
  },
}));

describe('agent care-team scope', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ isActive: true });
    (prisma.doctorPatientAssignment.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.patientCareTeamMember.findFirst as jest.Mock).mockResolvedValue({ role: 'DOCTOR', status: 'ACTIVE' });
  });

  it.each(['tool_schedule_reminder', 'tool_query_health_summary'] as const)(
    'does not turn a document-view membership into %s authority', async toolName => {
      const result = await authorizeAgentAction({
        actorId: 'doctor', targetPatientId: 'patient', actorRole: 'CLINICIAN', toolName,
      });
      expect(result.authorized).toBe(false);
      expect(result.errorCode).toBe('UNASSIGNED_CLINICIAN');
      expect(prisma.patientCareTeamMember.findFirst).not.toHaveBeenCalled();
    },
  );

  it('still permits an active assigned doctor', async () => {
    (prisma.doctorPatientAssignment.findFirst as jest.Mock).mockResolvedValue({ status: 'ACTIVE' });
    const result = await authorizeAgentAction({
      actorId: 'doctor', targetPatientId: 'patient', actorRole: 'CLINICIAN',
      toolName: 'tool_schedule_reminder',
    });
    expect(result.authorized).toBe(true);
  });

  it('does not turn nurse document access into an agent write grant', async () => {
    const result = await authorizeAgentAction({
      actorId: 'nurse', targetPatientId: 'patient', actorRole: 'NURSE' as any,
      toolName: 'tool_schedule_reminder',
    });
    expect(result.authorized).toBe(false);
    expect(result.errorCode).toBe('UNASSIGNED_CARE_TEAM');
  });
});
