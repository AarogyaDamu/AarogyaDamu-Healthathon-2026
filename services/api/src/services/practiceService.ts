import { DoctorOnboardingInput, PracticeRole } from '@aarogyadamu/contracts';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { prisma } from '../db/prisma';
import { runWithTenantContext } from '../db/tenantContext';
import { hashToken } from './authSessions';

export interface ClinicFacilityInput {
  id: string;
  name: string;
  address?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  phone?: string;
  isPrimary?: boolean;
}

function parsePracticeWorkingData(raw: string | null | undefined): {
  workingHours: unknown[] | null;
  facilities: ClinicFacilityInput[];
} {
  if (!raw) return { workingHours: null, facilities: [] };
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return { workingHours: parsed, facilities: [] };
    }
    if (parsed && typeof parsed === 'object') {
      return {
        workingHours: Array.isArray((parsed as any).workingHours) ? (parsed as any).workingHours : null,
        facilities: Array.isArray((parsed as any).facilities) ? (parsed as any).facilities : [],
      };
    }
  } catch {
    // Ignore malformed JSON
  }
  return { workingHours: null, facilities: [] };
}

export class PracticeService {
  /**
   * Retrieves active practice profile and membership for an authenticated user.
   */
  static async getDoctorPractice(userId: string) {
    const membership = await prisma.practiceMembership.findFirst({
      where: { userId, isActive: true },
      include: {
        practice: {
          include: {
            _count: {
              select: { memberships: { where: { isActive: true } } },
            },
          },
        },
      },
    });

    if (!membership) {
      return null;
    }

    const parsedMeta = parsePracticeWorkingData(membership.practice.workingHoursJson);
    const defaultFacility: ClinicFacilityInput = {
      id: `${membership.practice.id}-primary`,
      name: `${membership.practice.name} (Primary)`,
      address: membership.practice.address || undefined,
      city: membership.practice.city || undefined,
      state: membership.practice.state || undefined,
      postalCode: membership.practice.postalCode || undefined,
      phone: membership.practice.phone || undefined,
      isPrimary: true,
    };

    return {
      membershipId: membership.id,
      role: membership.role as PracticeRole,
      practice: membership.practice,
      facilities: parsedMeta.facilities.length > 0 ? parsedMeta.facilities : [defaultFacility],
      activeStaffCount: membership.practice._count.memberships,
    };
  }

  /**
   * Onboards a clinician and creates the practice and owner membership.
   */
  static async onboardPractice(userId: string, input: DoctorOnboardingInput) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, isClinician: true, email: true },
    });

    if (!user) {
      throw new Error('User not found');
    }

    // Verify user doesn't already own an active practice
    const existingMembership = await prisma.practiceMembership.findFirst({
      where: { userId, role: 'OWNER', isActive: true },
    });

    if (existingMembership) {
      throw new Error('User is already registered as an owner of an active practice');
    }

    // Ensure user is marked as clinician
    if (!user.isClinician) {
      await prisma.user.update({
        where: { id: userId },
        data: { isClinician: true },
      });
    }

    const slugBase = input.practiceName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'clinic';
    const slug = `${slugBase}-${Math.random().toString(36).substring(2, 7)}`;

    const result = await prisma.$transaction(async (tx) => {
      const practice = await tx.practice.create({
        data: {
          name: input.practiceName,
          slug,
          registrationNumber: input.registrationNumber,
          council: input.council,
          specialty: input.specialty,
          qualifications: input.qualifications,
          address: input.address,
          city: input.city,
          state: input.state,
          postalCode: input.postalCode,
          phone: input.phone,
          consultationFeeInr: input.consultationFeeInr,
          workingDays: input.workingDays.join(','),
          workingHoursJson: input.workingHours ? JSON.stringify(input.workingHours) : null,
        },
      });

      const membership = await tx.practiceMembership.create({
        data: {
          practiceId: practice.id,
          userId,
          role: 'OWNER',
          isActive: true,
        },
      });

      return { practice, membership };
    });

    return result;
  }

  /**
   * Updates practice profile details. Caller must have OWNER or DOCTOR role.
   */
  static async updatePractice(
    userId: string,
    practiceId: string,
    updates: Partial<DoctorOnboardingInput>,
  ) {
    const membership = await prisma.practiceMembership.findUnique({
      where: {
        practiceId_userId: { practiceId, userId },
      },
    });

    if (!membership || !membership.isActive || (membership.role !== 'OWNER' && membership.role !== 'DOCTOR')) {
      throw new Error('Unauthorized: Only clinic owners and doctors can modify practice settings');
    }

    const data: any = {};
    if (updates.practiceName) data.name = updates.practiceName;
    if (updates.registrationNumber) data.registrationNumber = updates.registrationNumber;
    if (updates.council) data.council = updates.council;
    if (updates.specialty) data.specialty = updates.specialty;
    if (updates.qualifications) data.qualifications = updates.qualifications;
    if (updates.address) data.address = updates.address;
    if (updates.city) data.city = updates.city;
    if (updates.state) data.state = updates.state;
    if (updates.postalCode) data.postalCode = updates.postalCode;
    if (updates.phone) data.phone = updates.phone;
    if (typeof updates.consultationFeeInr === 'number') data.consultationFeeInr = updates.consultationFeeInr;
    if (updates.workingDays) data.workingDays = updates.workingDays.join(',');
    if (updates.workingHours) data.workingHoursJson = JSON.stringify(updates.workingHours);

    const updated = await prisma.practice.update({
      where: { id: practiceId },
      data,
    });

    return updated;
  }

  /**
   * Adds a staff member (e.g. Receptionist) to the practice.
   */
  static async addStaffMember(
    ownerUserId: string,
    practiceId: string,
    staffEmail: string,
    role: PracticeRole = 'RECEPTIONIST',
  ) {
    // 1. Verify caller is OWNER
    const ownerMembership = await prisma.practiceMembership.findUnique({
      where: {
        practiceId_userId: { practiceId, userId: ownerUserId },
      },
    });

    if (!ownerMembership || !ownerMembership.isActive || ownerMembership.role !== 'OWNER') {
      throw new Error('Unauthorized: Only the practice owner can add staff members');
    }

    // 2. Find user by email
    const staffUser = await prisma.user.findUnique({
      where: { email: staffEmail.toLowerCase().trim() },
    });

    if (!staffUser) {
      throw new Error(`User with email "${staffEmail}" does not have a Diabetes Care account. Please invite them to register first.`);
    }

    // 4. Create or reactivate membership
    const existing = await prisma.practiceMembership.findUnique({
      where: {
        practiceId_userId: { practiceId, userId: staffUser.id },
      },
    });

    if (existing) {
      if (existing.isActive) {
        throw new Error('User is already an active member of this practice');
      }
      return await prisma.practiceMembership.update({
        where: { id: existing.id },
        data: { isActive: true, role },
      });
    }

    return await prisma.practiceMembership.create({
      data: {
        practiceId,
        userId: staffUser.id,
        role,
        isActive: true,
      },
    });
  }

  /**
   * Lists all active staff members for a practice.
   */
  static async listStaff(userId: string, practiceId: string) {
    // Caller must be an active member
    const membership = await prisma.practiceMembership.findUnique({
      where: {
        practiceId_userId: { practiceId, userId },
      },
    });

    if (!membership || !membership.isActive) {
      throw new Error('Unauthorized: User is not an active member of this practice');
    }

    const members = await prisma.practiceMembership.findMany({
      where: { practiceId, isActive: true },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            profile: {
              select: { fullName: true },
            },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    return members.map((m) => ({
      membershipId: m.id,
      userId: m.userId,
      email: m.user.email,
      fullName: m.user.profile?.fullName || m.user.email.split('@')[0],
      role: m.role as PracticeRole,
      joinedAt: m.createdAt,
    }));
  }

  /**
   * Deactivates/revokes a staff member's access to the practice (OWNER only).
   * Prevents self-lockout if the user is the sole active OWNER.
   */
  static async deactivateStaffMember(
    ownerUserId: string,
    practiceId: string,
    targetUserId: string,
  ) {
    const ownerMembership = await prisma.practiceMembership.findUnique({
      where: {
        practiceId_userId: { practiceId, userId: ownerUserId },
      },
    });

    if (!ownerMembership || !ownerMembership.isActive || ownerMembership.role !== 'OWNER') {
      throw new Error('Unauthorized: Only the practice owner can revoke staff access');
    }

    const target = await prisma.practiceMembership.findUnique({
      where: {
        practiceId_userId: { practiceId, userId: targetUserId },
      },
    });

    if (!target || !target.isActive) {
      throw new Error('Staff membership not found or already inactive');
    }

    if (target.role === 'OWNER') {
      const activeOwners = await prisma.practiceMembership.count({
        where: { practiceId, role: 'OWNER', isActive: true },
      });
      if (activeOwners <= 1) {
        throw new Error('Cannot remove the sole active practice owner');
      }
    }

    return prisma.practiceMembership.update({
      where: { id: target.id },
      data: { isActive: false },
    });
  }

  /**
   * Provisions a real clinic patient account with an unguessable temporary secret
   * and a single-use activation token (never a hardcoded password), and binds them
   * to the issuing doctor in this clinic.
   */
  static async provisionClinicPatient(params: {
    clinicianId: string;
    practiceId: string;
    email: string;
    fullName: string;
    phone?: string;
    emergencyContactName?: string;
    dateOfBirth?: string;
    diabetesType?: string;
    diagnosisYear?: number | null;
    knownAllergies?: string;
    medicalHistory?: string;
    existingConditions?: string;
    currentMedications?: string;
    preferredLanguage?: string;
    consentAcknowledged?: boolean;
  }) {
    const {
      clinicianId,
      practiceId,
      email,
      fullName,
      phone,
      emergencyContactName,
      dateOfBirth,
      diabetesType,
      diagnosisYear,
      knownAllergies,
      medicalHistory,
      existingConditions,
      currentMedications,
      preferredLanguage,
    } = params;
    const membership = await prisma.practiceMembership.findUnique({
      where: { practiceId_userId: { practiceId, userId: clinicianId } },
    });
    if (!membership || !membership.isActive || (membership.role !== 'OWNER' && membership.role !== 'DOCTOR')) {
      throw new Error('Unauthorized: Only an active practice doctor or owner can onboard patients');
    }

    const normalizedEmail = email.toLowerCase().trim();
    const clinicianProfile = await prisma.patientProfile.findUnique({
      where: { userId: clinicianId },
      select: { fullName: true },
    });

    const parsedDob = dateOfBirth?.trim() ? new Date(dateOfBirth.trim()) : null;
    if (parsedDob && Number.isNaN(parsedDob.getTime())) {
      throw new Error('Invalid date of birth format.');
    }

    const activationToken = crypto.randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const randomPasswordHash = await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), 10);

    const patient = await runWithTenantContext(
      { isSystemWorker: true, workerScope: 'INVITATION_WORKER', userId: clinicianId, practiceId },
      async () => {
        return prisma.$transaction(async (tx) => {
          const existing = await tx.user.findUnique({
            where: { email: normalizedEmail },
            select: { id: true, isClinician: true },
          });
          if (existing?.isClinician) {
            throw new Error('Email belongs to a clinician account and cannot be onboarded as a patient.');
          }
          if (existing) {
            throw new Error('A patient with this email is already registered.');
          }

          const userRecord = await tx.user.create({
            data: {
              email: normalizedEmail,
              passwordHash: randomPasswordHash,
              isClinician: false,
              isSyntheticDemo: false,
              isActive: true,
              profile: {
                create: {
                  fullName: fullName.trim(),
                  diabetesType: diabetesType?.trim() || 'UNKNOWN',
                  diagnosisYear: typeof diagnosisYear === 'number' ? diagnosisYear : null,
                  ...(parsedDob ? { dateOfBirth: parsedDob } : {}),
                  primaryClinician: clinicianProfile?.fullName || null,
                  ...(knownAllergies?.trim() ? { knownAllergies: knownAllergies.trim() } : {}),
                  ...(emergencyContactName?.trim() ? { emergencyContactName: emergencyContactName.trim() } : {}),
                  ...(phone?.trim() ? { emergencyContactPhone: phone.trim() } : {}),
                  ...(preferredLanguage?.trim() ? { preferredLanguage: preferredLanguage.trim() } : {}),
                },
              },
            },
            select: { id: true, email: true },
          });

          // Establish the signed clinical relationship before writing history.
          // HealthDocument RLS allows an assigned clinician to insert for this patient.
          await tx.doctorPatientAssignment.upsert({
            where: {
              doctorId_patientId: { doctorId: clinicianId, patientId: userRecord.id },
            },
            update: { status: 'ACTIVE', activatedAt: new Date(), endedAt: null },
            create: {
              doctorId: clinicianId,
              patientId: userRecord.id,
              status: 'ACTIVE',
              activatedAt: new Date(),
            },
          });

          const historySections: string[] = [];
          if (existingConditions?.trim()) historySections.push(`Existing Conditions: ${existingConditions.trim()}`);
          if (knownAllergies?.trim()) historySections.push(`Allergies: ${knownAllergies.trim()}`);
          if (currentMedications?.trim()) historySections.push(`Current Medications: ${currentMedications.trim()}`);
          if (medicalHistory?.trim()) historySections.push(`Medical History: ${medicalHistory.trim()}`);

          if (historySections.length > 0) {
            await tx.healthDocument.create({
              data: {
                userId: userRecord.id,
                title: 'Initial Registration Clinical Intake',
                category: 'CLINICAL_HISTORY',
                notes: historySections.join('\n'),
                processingStatus: 'READY',
                extractedData: JSON.stringify({
                  source: 'CLINIC_REGISTRATION',
                  existingConditions: existingConditions?.trim() || null,
                  knownAllergies: knownAllergies?.trim() || null,
                  currentMedications: currentMedications?.trim() || null,
                  medicalHistory: medicalHistory?.trim() || null,
                  consentAcknowledged: Boolean(params.consentAcknowledged),
                }),
              },
            });
          }

          await tx.passwordResetToken.updateMany({
            where: { userId: userRecord.id, usedAt: null },
            data: { usedAt: new Date() },
          });
          await tx.passwordResetToken.create({
            data: {
              userId: userRecord.id,
              tokenHash: hashToken(activationToken),
              expiresAt,
            },
          });

          return userRecord;
        });
      },
    );

    return {
      patient,
      activationToken,
      expiresAt,
    };
  }

  /**
   * Updates clinic facility list without breaking existing workingHoursJson structure.
   */
  static async updatePracticeFacilities(
    userId: string,
    practiceId: string,
    facilities: ClinicFacilityInput[],
  ) {
    const membership = await prisma.practiceMembership.findUnique({
      where: { practiceId_userId: { practiceId, userId } },
      include: { practice: true },
    });

    if (!membership || !membership.isActive || (membership.role !== 'OWNER' && membership.role !== 'DOCTOR')) {
      throw new Error('Unauthorized: Only clinic owners and doctors can manage facilities');
    }

    const parsedMeta = parsePracticeWorkingData(membership.practice.workingHoursJson);
    const sanitized = facilities.map((f, idx) => ({
      id: (f.id || `fac-${idx + 1}`).trim(),
      name: f.name.trim(),
      address: f.address?.trim() || undefined,
      city: f.city?.trim() || undefined,
      state: f.state?.trim() || undefined,
      postalCode: f.postalCode?.trim() || undefined,
      phone: f.phone?.trim() || undefined,
      isPrimary: idx === 0 ? (f.isPrimary ?? true) : Boolean(f.isPrimary),
    }));

    await prisma.practice.update({
      where: { id: practiceId },
      data: {
        workingHoursJson: JSON.stringify({
          workingHours: parsedMeta.workingHours,
          facilities: sanitized,
        }),
      },
    });

    return sanitized;
  }

  /**
   * Invites or provisions a doctor/staff member in the practice (OWNER only).
   * If user does not yet have an account, creates them with an unguessable temporary secret
   * and returns a single-use 24h activation token bound to this clinic.
   */
  static async inviteStaffMember(params: {
    ownerUserId: string;
    practiceId: string;
    email: string;
    role: 'DOCTOR' | 'RECEPTIONIST';
    fullName?: string;
  }) {
    const { ownerUserId, practiceId, email, role, fullName } = params;
    const ownerMembership = await prisma.practiceMembership.findUnique({
      where: { practiceId_userId: { practiceId, userId: ownerUserId } },
      include: { practice: { select: { name: true } } },
    });

    if (!ownerMembership || !ownerMembership.isActive || ownerMembership.role !== 'OWNER') {
      throw new Error('Unauthorized: Only the practice owner can invite staff members');
    }

    const normalizedEmail = email.toLowerCase().trim();
    const existing = await prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true, email: true, isClinician: true },
    });

    if (existing) {
      const membership = await this.addStaffMember(ownerUserId, practiceId, normalizedEmail, role);
      return {
        membership,
        requiresActivation: false,
        activationToken: null as string | null,
        expiresAt: null as Date | null,
        staffUser: { id: existing.id, email: existing.email },
      };
    }

    const displayName = fullName?.trim();
    if (!displayName || displayName.length < 2) {
      throw new Error('Full name is required when inviting a new clinician or staff account.');
    }

    const activationToken = crypto.randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const randomPasswordHash = await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), 10);

    const created = await runWithTenantContext(
      { isSystemWorker: true, workerScope: 'INVITATION_WORKER', userId: ownerUserId, practiceId },
      async () =>
        prisma.$transaction(async (tx) => {
          const staffUser = await tx.user.create({
            data: {
              email: normalizedEmail,
              passwordHash: randomPasswordHash,
              isClinician: true,
              isSyntheticDemo: false,
              isActive: true,
              profile: {
                create: {
                  fullName: displayName,
                  diabetesType: 'NOT_APPLICABLE',
                  primaryClinician: ownerMembership.practice.name,
                },
              },
            },
            select: { id: true, email: true },
          });

          const membership = await tx.practiceMembership.create({
            data: {
              practiceId,
              userId: staffUser.id,
              role,
              isActive: true,
            },
          });

          await tx.passwordResetToken.create({
            data: {
              userId: staffUser.id,
              tokenHash: hashToken(activationToken),
              expiresAt,
            },
          });

          return { staffUser, membership };
        }),
    );

    return {
      membership: created.membership,
      requiresActivation: true,
      activationToken,
      expiresAt,
      staffUser: created.staffUser,
    };
  }

  /**
   * Lists patients currently or previously assigned to clinicians within this clinic.
   */
  static async listClinicPatients(userId: string, practiceId: string) {
    const membership = await prisma.practiceMembership.findUnique({
      where: { practiceId_userId: { practiceId, userId } },
    });
    if (!membership || !membership.isActive) {
      throw new Error('Unauthorized: User is not an active member of this practice');
    }

    const staff = await prisma.practiceMembership.findMany({
      where: { practiceId, isActive: true },
      select: { userId: true },
    });
    const staffIds = staff.map((s) => s.userId);
    if (staffIds.length === 0) return [];

    return runWithTenantContext(
      { isSystemWorker: true, workerScope: 'INVITATION_WORKER', userId, practiceId },
      async () => {
        const assignments = await prisma.doctorPatientAssignment.findMany({
          where: { doctorId: { in: staffIds }, status: 'ACTIVE' },
          include: {
            doctor: { select: { id: true, email: true, profile: { select: { fullName: true } } } },
            patient: {
              select: {
                id: true,
                email: true,
                profile: { select: { fullName: true, diabetesType: true, emergencyContactPhone: true } },
              },
            },
          },
          orderBy: { activatedAt: 'desc' },
        });
        return assignments.map((a) => ({
          assignmentId: a.id,
          patientId: a.patientId,
          patientName: a.patient.profile?.fullName || a.patient.email,
          patientEmail: a.patient.email,
          diabetesType: a.patient.profile?.diabetesType || 'UNKNOWN',
          doctorId: a.doctorId,
          doctorName: a.doctor.profile?.fullName || a.doctor.email,
          activatedAt: a.activatedAt,
        }));
      },
    );
  }

  /**
   * Assigns or reassigns a patient to a clinician inside the SAME clinic practice.
   */
  static async assignOrReassignPatient(params: {
    actorUserId: string;
    practiceId: string;
    patientId: string;
    targetDoctorId: string;
    deactivatePrevious?: boolean;
  }) {
    const { actorUserId, practiceId, patientId, targetDoctorId, deactivatePrevious = true } = params;

    const actorMembership = await prisma.practiceMembership.findUnique({
      where: { practiceId_userId: { practiceId, userId: actorUserId } },
    });
    if (!actorMembership || !actorMembership.isActive || (actorMembership.role !== 'OWNER' && actorMembership.role !== 'DOCTOR')) {
      throw new Error('Unauthorized: Only clinic owners and doctors can assign patients');
    }

    const targetDocMembership = await prisma.practiceMembership.findUnique({
      where: { practiceId_userId: { practiceId, userId: targetDoctorId } },
      include: {
        user: { select: { id: true, isClinician: true, isActive: true } },
      },
    });
    if (!targetDocMembership || !targetDocMembership.isActive || (targetDocMembership.role !== 'OWNER' && targetDocMembership.role !== 'DOCTOR') || !targetDocMembership.user.isClinician || !targetDocMembership.user.isActive) {
      throw new Error('Target doctor must be an active clinician in this practice');
    }

    const clinicMembers = await prisma.practiceMembership.findMany({
      where: { practiceId },
      select: { userId: true },
    });
    const clinicDoctorIds = clinicMembers.map((m) => m.userId);

    return runWithTenantContext(
      { isSystemWorker: true, workerScope: 'INVITATION_WORKER', userId: actorUserId, practiceId },
      async () => {
        const patient = await prisma.user.findUnique({
          where: { id: patientId },
          select: { id: true, isClinician: true, isActive: true },
        });
        if (!patient || patient.isClinician || !patient.isActive) {
          throw new Error('Active patient record not found');
        }

        const targetDoctorProfile = await prisma.patientProfile.findUnique({
          where: { userId: targetDoctorId },
          select: { fullName: true },
        });

        // Security check: verify patient already belongs to this clinic or actor's practice
        const existingClinicLink = await prisma.doctorPatientAssignment.findFirst({
          where: { patientId, doctorId: { in: clinicDoctorIds } },
          select: { id: true },
        });
        const anyActiveLink = await prisma.doctorPatientAssignment.findFirst({
          where: { patientId, status: 'ACTIVE' },
          select: { doctorId: true },
        });
        if (!existingClinicLink && anyActiveLink && !clinicDoctorIds.includes(anyActiveLink.doctorId)) {
          throw new Error('Forbidden: Patient is assigned to another clinic practice');
        }

        const now = new Date();
        if (deactivatePrevious) {
          await prisma.doctorPatientAssignment.updateMany({
            where: {
              patientId,
              doctorId: { in: clinicDoctorIds, not: targetDoctorId },
              status: 'ACTIVE',
            },
            data: { status: 'ENDED', endedAt: now },
          });
        }

        const assignment = await prisma.doctorPatientAssignment.upsert({
          where: { doctorId_patientId: { doctorId: targetDoctorId, patientId } },
          update: { status: 'ACTIVE', activatedAt: now, endedAt: null },
          create: {
            doctorId: targetDoctorId,
            patientId,
            status: 'ACTIVE',
            activatedAt: now,
          },
        });

        await prisma.patientProfile.updateMany({
          where: { userId: patientId },
          data: { primaryClinician: targetDoctorProfile?.fullName || null },
        });

        return assignment;
      },
    );
  }

  /**
   * Revokes a doctor's active assignment to a clinic patient.
   */
  static async revokePatientAssignment(params: {
    actorUserId: string;
    practiceId: string;
    patientId: string;
    doctorId?: string;
  }) {
    const { actorUserId, practiceId, patientId, doctorId } = params;
    const actorMembership = await prisma.practiceMembership.findUnique({
      where: { practiceId_userId: { practiceId, userId: actorUserId } },
    });
    if (!actorMembership || !actorMembership.isActive || (actorMembership.role !== 'OWNER' && actorMembership.role !== 'DOCTOR')) {
      throw new Error('Unauthorized: Only clinic owners and doctors can revoke patient assignments');
    }

    const targetDocId = doctorId || actorUserId;
    if (actorMembership.role !== 'OWNER' && targetDocId !== actorUserId) {
      throw new Error('Forbidden: Only a clinic owner can revoke another doctor’s assignment');
    }

    return runWithTenantContext(
      { isSystemWorker: true, workerScope: 'INVITATION_WORKER', userId: actorUserId, practiceId },
      async () => {
        const res = await prisma.doctorPatientAssignment.updateMany({
          where: { doctorId: targetDocId, patientId, status: 'ACTIVE' },
          data: { status: 'REVOKED', endedAt: new Date() },
        });
        if (res.count === 0) {
          throw new Error('Active doctor-patient assignment not found');
        }
        return { revoked: res.count };
      },
    );
  }
}

