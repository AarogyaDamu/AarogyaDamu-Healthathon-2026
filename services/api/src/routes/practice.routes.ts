import { Router, Request, Response } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { requireAuth } from '../middleware/auth';
import { resolvePracticeContext, requirePracticeMembership, requirePracticeRole, TenantRequest } from '../middleware/tenantMiddleware';
import { PracticeService } from '../services/practiceService';
import { logAuditEvent } from '../audit/auditLogger';
import { prisma } from '../db/prisma';
import { runWithTenantContext } from '../db/tenantContext';
import { hashToken } from '../services/authSessions';
import { signPracticeAttributionToken } from '../services/usageMonitoringService';
import { sendClinicActivationEmail } from '../services/emailService';
import { DoctorOnboardingSchema, WorkingHourDaySchema } from '@aarogyadamu/contracts';

const router = Router();

/**
 * Dedicated strict update DTO with an explicit field allow-list.
 * Prevents modification of:
 * - practice ID, tenant identity, slug, owner identity
 * - role, membership, administrative attributes
 * - registrationNumber, council (immutable clinical license identifiers)
 * - subscription, billing, security, or clinical approval fields
 */
export const PracticeProfileUpdateSchema = z.object({
  practiceName: z.string().min(2).max(120).optional(),
  specialty: z.string().min(2).max(100).optional(),
  qualifications: z.string().max(200).optional(),
  address: z.string().min(5).max(255).optional(),
  city: z.string().min(2).max(100).optional(),
  state: z.string().min(2).max(100).optional(),
  postalCode: z.string().regex(/^\d{6}$/, 'Must be a valid 6-digit Indian PIN code').optional(),
  phone: z.string().min(10).max(15).optional(),
  consultationFeeInr: z.number().int().min(0).max(50000).optional(),
  workingDays: z.array(z.string()).min(1).max(7).optional(),
  workingHours: z.array(WorkingHourDaySchema).optional(),
}).strict();

const StaffInviteSchema = z.object({
  email: z.string().email(),
  role: z.enum(['DOCTOR', 'RECEPTIONIST']).default('RECEPTIONIST'),
  fullName: z.string().trim().min(2).max(120).optional(),
}).strict();

const FacilityItemSchema = z.object({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(2).max(120),
  address: z.string().trim().max(255).optional(),
  city: z.string().trim().max(100).optional(),
  state: z.string().trim().max(100).optional(),
  postalCode: z.string().regex(/^\d{6}$/, 'Must be a valid 6-digit PIN code').optional(),
  phone: z.string().trim().min(7).max(20).optional(),
  isPrimary: z.boolean().optional(),
}).strict();

const UpdateFacilitiesSchema = z.object({
  facilities: z.array(FacilityItemSchema).min(1).max(20),
}).strict();

const AssignClinicPatientSchema = z.object({
  patientId: z.string().uuid(),
  doctorId: z.string().uuid(),
  deactivatePrevious: z.boolean().optional(),
}).strict();

const ClinicPatientProvisionSchema = z.object({
  email: z.string().email(),
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(7).max(20).optional(),
  emergencyContactName: z.string().trim().max(120).optional(),
  dateOfBirth: z.string().trim().max(32).optional(),
  diabetesType: z.string().trim().max(64).optional(),
  diagnosisYear: z.number().int().min(1900).max(2100).nullable().optional(),
  knownAllergies: z.string().trim().max(500).optional(),
  medicalHistory: z.string().trim().max(2000).optional(),
  existingConditions: z.string().trim().max(1000).optional(),
  currentMedications: z.string().trim().max(1000).optional(),
  preferredLanguage: z.string().trim().max(16).optional(),
  consentAcknowledged: z.boolean().optional(),
}).strict();

const AccountActivationSchema = z.object({
  token: z.string().trim().min(16),
  password: z.string().min(10, 'Password must be at least 10 characters long'),
  email: z.string().email().optional(),
}).strict();

/**
 * POST /api/practice/activate-account
 * Allows an onboarded patient or clinic staff member with a valid single-use
 * activation token to set their own password (never a hardcoded default password).
 */
router.post('/activate-account', async (req: Request, res: Response) => {
  try {
    const parsed = AccountActivationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
      return;
    }

    const tokenHash = hashToken(parsed.data.token);
    const expectedEmail = parsed.data.email?.trim().toLowerCase();
    const now = new Date();
    const newHash = await bcrypt.hash(parsed.data.password, 10);

    const activated = await runWithTenantContext(
      { isSystemWorker: true, workerScope: 'INVITATION_WORKER' },
      async () => {
        const record = await prisma.passwordResetToken.findUnique({
          where: { tokenHash },
          include: { user: { select: { id: true, email: true, isClinician: true } } },
        });
        if (!record || record.usedAt || record.expiresAt <= now) {
          return { status: 'invalid' as const };
        }
        if (expectedEmail && record.user.email.toLowerCase() !== expectedEmail) {
          return { status: 'email_mismatch' as const };
        }
        const ok = await prisma.$transaction(async (tx) => {
          const claimed = await tx.passwordResetToken.updateMany({
            where: { id: record.id, usedAt: null, expiresAt: { gt: now } },
            data: { usedAt: now },
          });
          if (claimed.count !== 1) return false;

          await tx.user.update({
            where: { id: record.userId },
            data: { passwordHash: newHash, isActive: true },
          });
          await tx.authSession.updateMany({
            where: { userId: record.userId, revokedAt: null },
            data: { revokedAt: now },
          });
          return true;
        });
        if (!ok) return { status: 'invalid' as const };
        return { status: 'ok' as const, user: record.user };
      },
    );

    if (activated.status === 'email_mismatch') {
      res.status(403).json({ error: 'Activation token does not match the specified account email.' });
      return;
    }
    if (activated.status !== 'ok') {
      res.status(400).json({ error: 'Activation token is invalid, expired, or already used.' });
      return;
    }

    await logAuditEvent({
      userId: activated.user.id,
      actorId: activated.user.id,
      action: 'CLINIC_ACCOUNT_ACTIVATED',
      entityType: 'User',
      entityId: activated.user.id,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });

    res.json({
      success: true,
      email: activated.user.email,
      isClinician: activated.user.isClinician,
      message: 'Account activated successfully. You may now sign in.',
    });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

// All remaining routes require authenticated session
router.use(requireAuth);

/**
 * GET /api/practice/current
 * Returns the practice profile and membership details of the authenticated doctor or staff.
 */
router.get('/current', resolvePracticeContext, async (req: TenantRequest, res: Response) => {
  try {
    const data = await PracticeService.getDoctorPractice(req.user!.id);
    if (!data) {
      res.json({
        hasPractice: false,
        practice: null,
        message: 'Clinician onboarding required',
      });
      return;
    }

    res.json({
      hasPractice: true,
      membershipId: data.membershipId,
      role: data.role,
      practice: data.practice,
      facilities: data.facilities,
      activeStaffCount: data.activeStaffCount,
      practiceAttributionToken: signPracticeAttributionToken(data.practice.id),
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * POST /api/practice/onboard
 * Onboards clinician and registers their practice profile and owner membership.
 */
router.post('/onboard', async (req: TenantRequest, res: Response) => {
  try {
    const parsed = DoctorOnboardingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
      return;
    }

    const result = await PracticeService.onboardPractice(req.user!.id, parsed.data);
    await logAuditEvent({
      userId: req.user!.id,
      actorId: req.user!.id,
      action: 'PRACTICE_ONBOARDED',
      entityType: 'Practice',
      entityId: result.practice.id,
      metadata: { practiceName: result.practice.name },
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });
    res.status(201).json({
      success: true,
      message: 'Practice onboarded successfully',
      practice: result.practice,
      membership: result.membership,
    });
  } catch (error: any) {
    res.status(400).json({ error: error.message });
  }
});

/**
 * PUT /api/practice/profile
 * Updates clinic settings, consultation fees, and working hours.
 */
router.put(
  '/profile',
  resolvePracticeContext,
  requirePracticeMembership,
  requirePracticeRole(['OWNER', 'DOCTOR']),
  async (req: TenantRequest, res: Response) => {
    try {
      const parsed = PracticeProfileUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
        return;
      }

      const updated = await PracticeService.updatePractice(
        req.user!.id,
        req.practiceId!,
        parsed.data,
      );
      res.json({ success: true, practice: updated });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  },
);

/**
 * GET /api/practice/staff
 * Lists all staff members in the practice.
 */
router.get(
  '/staff',
  resolvePracticeContext,
  requirePracticeMembership,
  async (req: TenantRequest, res: Response) => {
    try {
      const staff = await PracticeService.listStaff(req.user!.id, req.practiceId!);
      res.json({ success: true, staff });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  },
);

/**
 * POST /api/practice/staff
 * Adds a new staff member (e.g. Receptionist) with subscription quota enforcement.
 */
router.post(
  '/staff',
  resolvePracticeContext,
  requirePracticeMembership,
  requirePracticeRole(['OWNER']),
  async (req: TenantRequest, res: Response) => {
    try {
      const parsed = StaffInviteSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
        return;
      }

      const membership = await PracticeService.addStaffMember(
        req.user!.id,
        req.practiceId!,
        parsed.data.email,
        parsed.data.role,
      );

      await logAuditEvent({
        userId: req.user!.id,
        actorId: req.user!.id,
        action: 'PRACTICE_STAFF_ADDED',
        entityType: 'PracticeMembership',
        entityId: membership.id,
        metadata: { practiceId: req.practiceId!, staffUserId: membership.userId, role: parsed.data.role },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });

      res.status(201).json({
        success: true,
        message: 'Staff member added successfully',
        membership,
      });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  },
);

/**
 * DELETE /api/practice/staff/:userId
 * Revokes/deactivates a staff member's access to the practice (OWNER only).
 */
router.delete(
  '/staff/:userId',
  resolvePracticeContext,
  requirePracticeMembership,
  requirePracticeRole(['OWNER']),
  async (req: TenantRequest, res: Response) => {
    try {
      const updated = await PracticeService.deactivateStaffMember(
        req.user!.id,
        req.practiceId!,
        req.params.userId,
      );

      await logAuditEvent({
        userId: req.user!.id,
        actorId: req.user!.id,
        action: 'PRACTICE_STAFF_REVOKED',
        entityType: 'PracticeMembership',
        entityId: updated.id,
        metadata: { practiceId: req.practiceId!, targetUserId: req.params.userId },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });

      res.json({ success: true, message: 'Staff access revoked successfully', membership: updated });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  },
);

/**
 * POST /api/practice/patients/provision
 * Clinician-initiated clinic patient onboarding returning a single-use activation token.
 */
router.post(
  '/patients/provision',
  resolvePracticeContext,
  requirePracticeMembership,
  requirePracticeRole(['OWNER', 'DOCTOR']),
  async (req: TenantRequest, res: Response) => {
    try {
      const parsed = ClinicPatientProvisionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
        return;
      }

      const result = await PracticeService.provisionClinicPatient({
        clinicianId: req.user!.id,
        practiceId: req.practiceId!,
        email: parsed.data.email,
        fullName: parsed.data.fullName,
        phone: parsed.data.phone,
        emergencyContactName: parsed.data.emergencyContactName,
        dateOfBirth: parsed.data.dateOfBirth,
        diabetesType: parsed.data.diabetesType,
        diagnosisYear: parsed.data.diagnosisYear ?? null,
        knownAllergies: parsed.data.knownAllergies,
        medicalHistory: parsed.data.medicalHistory,
        existingConditions: parsed.data.existingConditions,
        currentMedications: parsed.data.currentMedications,
        preferredLanguage: parsed.data.preferredLanguage,
        consentAcknowledged: parsed.data.consentAcknowledged,
      });

      await logAuditEvent({
        userId: result.patient.id,
        actorId: req.user!.id,
        action: 'CLINIC_PATIENT_PROVISIONED',
        entityType: 'User',
        entityId: result.patient.id,
        metadata: {
          practiceId: req.practiceId!,
          onboardingPrivacyNoticeAcknowledged: Boolean(parsed.data.consentAcknowledged),
        },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });

      const emailSent = await sendClinicActivationEmail({
        email: result.patient.email,
        recipientName: parsed.data.fullName,
        token: result.activationToken,
        role: 'PATIENT',
      });

      res.status(201).json({
        success: true,
        patient: result.patient,
        activationToken: result.activationToken,
        expiresAt: result.expiresAt,
        emailSent,
        practiceAttributionToken: signPracticeAttributionToken(req.practiceId!),
      });
    } catch (error: any) {
      const msg = String(error?.message || 'Unable to register patient');
      const status = msg.includes('already registered') ? 409 : msg.includes('Unauthorized') ? 403 : 400;
      res.status(status).json({ error: msg });
    }
  },
);

/**
 * PUT /api/practice/facilities
 * Configures one or more clinic facilities for appointments and care workflows.
 */
router.put(
  '/facilities',
  resolvePracticeContext,
  requirePracticeMembership,
  requirePracticeRole(['OWNER', 'DOCTOR']),
  async (req: TenantRequest, res: Response) => {
    try {
      const parsed = UpdateFacilitiesSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
        return;
      }

      const facilities = await PracticeService.updatePracticeFacilities(
        req.user!.id,
        req.practiceId!,
        parsed.data.facilities,
      );

      await logAuditEvent({
        userId: req.user!.id,
        actorId: req.user!.id,
        action: 'PRACTICE_FACILITIES_UPDATED',
        entityType: 'Practice',
        entityId: req.practiceId!,
        metadata: { facilityCount: facilities.length },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });

      res.json({ success: true, facilities });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  },
);

/**
 * POST /api/practice/staff/invite
 * Invites an existing or new clinician/staff member to the clinic (OWNER only).
 * For new accounts, returns a single-use 24h activation token.
 */
router.post(
  '/staff/invite',
  resolvePracticeContext,
  requirePracticeMembership,
  requirePracticeRole(['OWNER']),
  async (req: TenantRequest, res: Response) => {
    try {
      const parsed = StaffInviteSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
        return;
      }

      const result = await PracticeService.inviteStaffMember({
        ownerUserId: req.user!.id,
        practiceId: req.practiceId!,
        email: parsed.data.email,
        fullName: parsed.data.fullName,
        role: parsed.data.role,
      });

      await logAuditEvent({
        userId: result.staffUser.id,
        actorId: req.user!.id,
        action: 'PRACTICE_STAFF_INVITED',
        entityType: 'PracticeMembership',
        entityId: result.membership.id,
        metadata: {
          practiceId: req.practiceId!,
          role: parsed.data.role,
          requiresActivation: result.requiresActivation,
        },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });

      const emailSent =
        result.requiresActivation && result.activationToken
          ? await sendClinicActivationEmail({
              email: result.staffUser.email,
              recipientName: result.staffUser.fullName,
              token: result.activationToken,
              role: parsed.data.role,
            })
          : false;

      res.status(201).json({
        success: true,
        emailSent,
        ...result,
      });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  },
);

/**
 * GET /api/practice/patients
 * Lists active patient-doctor assignments within this clinic practice.
 */
router.get(
  '/patients',
  resolvePracticeContext,
  requirePracticeMembership,
  async (req: TenantRequest, res: Response) => {
    try {
      const patients = await PracticeService.listClinicPatients(req.user!.id, req.practiceId!);
      res.json({ success: true, patients });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  },
);

/**
 * POST /api/practice/patients/assign
 * Assigns or reassigns a patient to a clinician inside the same clinic practice.
 */
router.post(
  '/patients/assign',
  resolvePracticeContext,
  requirePracticeMembership,
  requirePracticeRole(['OWNER', 'DOCTOR']),
  async (req: TenantRequest, res: Response) => {
    try {
      const parsed = AssignClinicPatientSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
        return;
      }

      const assignment = await PracticeService.assignOrReassignPatient({
        actorUserId: req.user!.id,
        practiceId: req.practiceId!,
        patientId: parsed.data.patientId,
        targetDoctorId: parsed.data.doctorId,
        deactivatePrevious: parsed.data.deactivatePrevious,
      });

      await logAuditEvent({
        userId: parsed.data.patientId,
        actorId: req.user!.id,
        action: 'CLINIC_PATIENT_ASSIGNED',
        entityType: 'DoctorPatientAssignment',
        entityId: assignment.id,
        metadata: { practiceId: req.practiceId!, doctorId: parsed.data.doctorId },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });

      res.json({ success: true, assignment });
    } catch (error: any) {
      const msg = String(error?.message || '');
      res.status(msg.includes('Forbidden') ? 403 : 400).json({ error: msg });
    }
  },
);

/**
 * DELETE /api/practice/patients/:patientId/assignment
 * Revokes an active doctor-patient assignment in this practice.
 */
router.delete(
  '/patients/:patientId/assignment',
  resolvePracticeContext,
  requirePracticeMembership,
  requirePracticeRole(['OWNER', 'DOCTOR']),
  async (req: TenantRequest, res: Response) => {
    try {
      const doctorId = typeof req.query.doctorId === 'string' ? req.query.doctorId : undefined;
      const result = await PracticeService.revokePatientAssignment({
        actorUserId: req.user!.id,
        practiceId: req.practiceId!,
        patientId: req.params.patientId,
        doctorId,
      });

      await logAuditEvent({
        userId: req.params.patientId,
        actorId: req.user!.id,
        action: 'CLINIC_PATIENT_ASSIGNMENT_REVOKED',
        entityType: 'DoctorPatientAssignment',
        entityId: req.params.patientId,
        metadata: { practiceId: req.practiceId!, doctorId: doctorId || req.user!.id },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });

      res.json({ success: true, ...result });
    } catch (error: any) {
      const msg = String(error?.message || '');
      res.status(msg.includes('Forbidden') ? 403 : 400).json({ error: msg });
    }
  },
);

export default router;

