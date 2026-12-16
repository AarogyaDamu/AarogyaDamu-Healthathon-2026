import crypto from 'node:crypto';
import { prisma } from '../db/prisma';
import { runWithTenantContext } from '../db/tenantContext';
import { logAuditEvent } from '../audit/auditLogger';
import { isDurableStorageAvailable, readPrivateFile, savePrivateFile } from './storageService';
import { generatePrescriptionPdfBuffer } from '../utils/pdfGenerator';
import { realtimeNotificationHub } from './realtimeNotificationHub';
import { enqueuePushOutboxJobs, processPendingOutboxJobs } from './notificationOutboxService';

export interface StructuredPrescriptionItem {
  medicineName: string;
  strength?: string;
  dosage: string;
  route?: string;
  frequency: string;
  duration?: string;
  quantity?: string;
  instructions?: string;
  startDate?: string;
  endDate?: string;
  refills?: number;
}

export interface CreatePrescriptionInput {
  patientId: string;
  doctorId: string;
  practiceId?: string | null;
  consultationNoteId?: string | null;
  clinicName?: string | null;
  facilityName?: string | null;
  items: StructuredPrescriptionItem[];
  notes?: string | null;
  authorizeAndIssue?: boolean;
}

function buildMedicationSummary(items: StructuredPrescriptionItem[]): string {
  return items
    .map((item) => {
      const strength = item.strength ? ` ${item.strength}` : '';
      const freq = item.frequency ? ` (${item.frequency})` : '';
      return `${item.medicineName}${strength} ${item.dosage}${freq}`.trim();
    })
    .join('; ');
}

function generatePrescriptionNumber(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `RX-${datePart}-${rand}`;
}

export class PrescriptionService {
  static async verifyDoctorAssignmentAndPractice(doctorId: string, patientId: string, practiceId?: string | null) {
    const assignment = await prisma.doctorPatientAssignment.findFirst({
      where: { doctorId, patientId, status: 'ACTIVE' },
    });
    if (!assignment) {
      throw new Error('Forbidden: Clinician is not actively assigned to this patient.');
    }

    const membership = await prisma.practiceMembership.findFirst({
      where: {
        userId: doctorId,
        isActive: true,
        ...(practiceId ? { practiceId } : {}),
      },
      include: { practice: true },
    });

    let clinicName = membership?.practice?.name || null;
    let facilityName: string | null = null;
    if (membership?.practice?.workingHoursJson) {
      try {
        const meta = JSON.parse(membership.practice.workingHoursJson);
        const primary = Array.isArray(meta?.facilities)
          ? meta.facilities.find((f: any) => f.isPrimary) || meta.facilities[0]
          : null;
        if (primary?.name) facilityName = primary.name;
      } catch {
        // ignore malformed json
      }
    }

    const [doctorUser, patientUser] = await Promise.all([
      prisma.user.findUnique({ where: { id: doctorId }, include: { profile: true } }),
      prisma.user.findUnique({ where: { id: patientId }, include: { profile: true } }),
    ]);

    return {
      practiceId: membership?.practiceId || practiceId || null,
      clinicName,
      facilityName,
      doctorName: doctorUser?.profile?.fullName || doctorUser?.email || 'Attending Clinician',
      patientName: patientUser?.profile?.fullName || patientUser?.email || 'Patient',
    };
  }

  static async createPrescription(input: CreatePrescriptionInput) {
    if (!input.items || input.items.length === 0) {
      throw new Error('At least one medication item is required.');
    }

    if (input.consultationNoteId) {
      const consultation = await prisma.consultationNote.findUnique({ where: { id: input.consultationNoteId } });
      if (!consultation || consultation.userId !== input.patientId || consultation.clinicianId !== input.doctorId) {
        throw new Error('Prescription must reference the authoring clinician’s consultation for this patient.');
      }
      if (consultation.status !== 'APPROVED') {
        throw new Error('Consultation documentation must be explicitly approved before creating a prescription.');
      }
    }

    const ctx = await this.verifyDoctorAssignmentAndPractice(input.doctorId, input.patientId, input.practiceId);
    const prescriptionNumber = generatePrescriptionNumber();

    const created = await runWithTenantContext(
      { userId: input.doctorId, role: 'DOCTOR', patientId: input.patientId, practiceId: ctx.practiceId || undefined },
      async () => {
        return prisma.prescription.create({
          data: {
            prescriptionNumber,
            patientId: input.patientId,
            doctorId: input.doctorId,
            practiceId: ctx.practiceId,
            consultationNoteId: input.consultationNoteId || null,
            clinicName: input.clinicName || ctx.clinicName,
            facilityName: input.facilityName || ctx.facilityName,
            status: 'DRAFT',
            itemsJson: JSON.stringify(input.items),
            notes: input.notes || null,
          },
        });
      },
    );

    await logAuditEvent({
      userId: input.patientId,
      actorId: input.doctorId,
      action: 'PRESCRIPTION_DRAFT_CREATED',
      entityType: 'Prescription',
      entityId: created.id,
      metadata: JSON.stringify({ prescriptionNumber, itemCount: input.items.length }),
    });

    if (input.authorizeAndIssue) {
      return this.issuePrescription(created.id, input.doctorId);
    }

    return created;
  }

  static async updateDraft(
    prescriptionId: string,
    doctorId: string,
    updates: { items?: StructuredPrescriptionItem[]; notes?: string | null },
  ) {
    const existing = await prisma.prescription.findUnique({ where: { id: prescriptionId } });
    if (!existing) throw new Error('Prescription not found.');
    if (existing.doctorId !== doctorId) throw new Error('Forbidden: Only the authoring doctor can modify this draft.');
    if (existing.status !== 'DRAFT') {
      throw new Error('Only DRAFT prescriptions can be edited in place. Use correction for issued prescriptions.');
    }

    return runWithTenantContext(
      { userId: doctorId, role: 'DOCTOR', patientId: existing.patientId, practiceId: existing.practiceId || undefined },
      async () => {
        return prisma.prescription.update({
          where: { id: prescriptionId },
          data: {
            ...(updates.items ? { itemsJson: JSON.stringify(updates.items) } : {}),
            ...(updates.notes !== undefined ? { notes: updates.notes } : {}),
          },
        });
      },
    );
  }

  static async issuePrescription(
    prescriptionId: string,
    doctorId: string,
    options?: { eventType?: 'PRESCRIPTION_ISSUED' | 'PRESCRIPTION_UPDATED'; targetStatus?: 'ISSUED' | 'CORRECTED' },
  ) {
    const existing = await prisma.prescription.findUnique({ where: { id: prescriptionId } });
    if (!existing) throw new Error('Prescription not found.');
    if (existing.doctorId !== doctorId) throw new Error('Forbidden: Only the authoring doctor can issue this prescription.');
    if (!['DRAFT', 'CORRECTED'].includes(existing.status) && options?.targetStatus !== 'CORRECTED') {
      if (existing.status === 'ISSUED') {
        return existing;
      }
      throw new Error(`Cannot issue prescription in status '${existing.status}'.`);
    }

    const ctx = await this.verifyDoctorAssignmentAndPractice(doctorId, existing.patientId, existing.practiceId);
    const items: StructuredPrescriptionItem[] = JSON.parse(existing.itemsJson);
    const now = new Date();
    const finalStatus = options?.targetStatus || 'ISSUED';
    const eventType = options?.eventType || 'PRESCRIPTION_ISSUED';

    const pdfBuffer = generatePrescriptionPdfBuffer({
      prescriptionNumber: existing.prescriptionNumber,
      status: finalStatus,
      issuedAt: now.toISOString(),
      patientName: ctx.patientName,
      doctorName: ctx.doctorName,
      clinicName: existing.clinicName || ctx.clinicName,
      facilityName: existing.facilityName || ctx.facilityName,
      notes: existing.notes,
      reasonForChange: existing.reasonForChange,
      items,
    });

    let storagePath: string | null = null;
    if (isDurableStorageAvailable()) {
      const saved = await savePrivateFile(
        existing.patientId,
        `${existing.prescriptionNumber}.pdf`,
        pdfBuffer,
        'application/pdf',
      );
      storagePath = saved.storagePath;
    }

    const summary = buildMedicationSummary(items);
    const extractedPayload = JSON.stringify({
      prescriptionId: existing.id,
      prescriptionNumber: existing.prescriptionNumber,
      doctorId,
      doctorName: ctx.doctorName,
      clinicName: existing.clinicName || ctx.clinicName,
      facilityName: existing.facilityName || ctx.facilityName,
      status: finalStatus,
      issuedAt: now.toISOString(),
      summary,
      items,
      notes: existing.notes || null,
    });

    const { updatedRx, healthDoc } = await runWithTenantContext(
      { userId: doctorId, role: 'DOCTOR', patientId: existing.patientId, practiceId: ctx.practiceId || undefined },
      async () => {
        return prisma.$transaction(async (tx) => {
          const doc = await tx.healthDocument.create({
            data: {
              userId: existing.patientId,
              title: `Prescription ${existing.prescriptionNumber} — ${ctx.doctorName}`,
              category: 'PRESCRIPTION',
              issuingFacility: existing.clinicName || ctx.clinicName || 'Clinic Prescription',
              reportDate: now,
              notes: summary,
              processingStatus: 'READY',
              extractedData: extractedPayload,
              storagePath,
              fileSizeBytes: pdfBuffer.length,
              mimeType: 'application/pdf',
            },
          });

          const rx = await tx.prescription.update({
            where: { id: existing.id },
            data: {
              status: finalStatus,
              issuedAt: now,
              approvedAt: now,
              approvedBy: ctx.doctorName,
              healthDocumentId: doc.id,
              clinicName: existing.clinicName || ctx.clinicName,
              facilityName: existing.facilityName || ctx.facilityName,
            },
          });

          for (const item of items) {
            await tx.medicationSchedule.create({
              data: {
                userId: existing.patientId,
                medicineName: item.medicineName,
                medicationName: item.medicineName,
                strength: item.strength || null,
                dosage: item.dosage,
                route: item.route || 'ORAL',
                frequency: item.frequency,
                instructions: item.instructions || null,
                prescriber: ctx.doctorName,
                source: 'CLINICIAN_PRESCRIBED',
                status: 'ACTIVE',
                reviewStatus: 'CLINICIAN_REVIEWED',
                reviewedByClinicianId: doctorId,
                reviewedAt: now,
                clinicalReviewNotes: `Issued via Prescription ${existing.prescriptionNumber}`,
                startDate: item.startDate ? new Date(item.startDate) : now,
                endDate: item.endDate ? new Date(item.endDate) : null,
                isActive: true,
              },
            });
          }

          return { updatedRx: rx, healthDoc: doc };
        });
      },
    );

    await logAuditEvent({
      userId: existing.patientId,
      actorId: doctorId,
      action: finalStatus === 'CORRECTED' ? 'PRESCRIPTION_CORRECTED' : 'PRESCRIPTION_ISSUED',
      entityType: 'Prescription',
      entityId: updatedRx.id,
      metadata: JSON.stringify({
        prescriptionNumber: updatedRx.prescriptionNumber,
        healthDocumentId: healthDoc.id,
        practiceId: ctx.practiceId,
      }),
    });

    await this.notifyPatientForPrescription({
      patientId: existing.patientId,
      doctorId,
      doctorName: ctx.doctorName,
      prescription: updatedRx,
      eventType,
    });

    return { ...updatedRx, healthDocument: healthDoc };
  }

  static async correctPrescription(
    prescriptionId: string,
    doctorId: string,
    params: { items: StructuredPrescriptionItem[]; notes?: string | null; reasonForChange: string },
  ) {
    const previous = await prisma.prescription.findUnique({ where: { id: prescriptionId } });
    if (!previous) throw new Error('Prescription not found.');
    if (previous.doctorId !== doctorId) throw new Error('Forbidden: Only the authoring doctor can correct this prescription.');
    if (!['ISSUED', 'CORRECTED'].includes(previous.status)) {
      throw new Error('Only issued prescriptions can be corrected.');
    }

    const ctx = await this.verifyDoctorAssignmentAndPractice(doctorId, previous.patientId, previous.practiceId);
    const newNumber = generatePrescriptionNumber();

    const corrected = await runWithTenantContext(
      { userId: doctorId, role: 'DOCTOR', patientId: previous.patientId, practiceId: ctx.practiceId || undefined },
      async () => {
        await prisma.prescription.update({
          where: { id: previous.id },
          data: { status: 'DISCONTINUED', reasonForChange: `Superseded by ${newNumber}: ${params.reasonForChange}` },
        });
        if (previous.healthDocumentId) {
          const prevDoc = await prisma.healthDocument.findUnique({ where: { id: previous.healthDocumentId } });
          if (prevDoc?.extractedData) {
            try {
              const parsed = JSON.parse(prevDoc.extractedData);
              parsed.status = 'DISCONTINUED';
              parsed.reasonForChange = `Superseded by ${newNumber}`;
              await prisma.healthDocument.update({
                where: { id: prevDoc.id },
                data: { extractedData: JSON.stringify(parsed) },
              });
            } catch {
              // ignore
            }
          }
        }
        return prisma.prescription.create({
          data: {
            prescriptionNumber: newNumber,
            patientId: previous.patientId,
            doctorId,
            practiceId: previous.practiceId,
            consultationNoteId: previous.consultationNoteId,
            clinicName: previous.clinicName || ctx.clinicName,
            facilityName: previous.facilityName || ctx.facilityName,
            status: 'DRAFT',
            itemsJson: JSON.stringify(params.items),
            notes: params.notes !== undefined ? params.notes : previous.notes,
            reasonForChange: params.reasonForChange,
            supersedesId: previous.id,
          },
        });
      },
    );

    return this.issuePrescription(corrected.id, doctorId, {
      eventType: 'PRESCRIPTION_UPDATED',
      targetStatus: 'CORRECTED',
    });
  }

  static async updatePrescriptionStatus(
    prescriptionId: string,
    doctorId: string,
    status: 'CANCELLED' | 'DISCONTINUED',
    reasonForChange: string,
  ) {
    const existing = await prisma.prescription.findUnique({ where: { id: prescriptionId } });
    if (!existing) throw new Error('Prescription not found.');
    if (existing.doctorId !== doctorId) throw new Error('Forbidden: Only the authoring doctor can update this prescription.');

    const ctx = await this.verifyDoctorAssignmentAndPractice(doctorId, existing.patientId, existing.practiceId);

    const updated = await runWithTenantContext(
      { userId: doctorId, role: 'DOCTOR', patientId: existing.patientId, practiceId: ctx.practiceId || undefined },
      async () => {
        const rx = await prisma.prescription.update({
          where: { id: existing.id },
          data: { status, reasonForChange },
        });
        if (existing.healthDocumentId) {
          const doc = await prisma.healthDocument.findUnique({ where: { id: existing.healthDocumentId } });
          if (doc?.extractedData) {
            try {
              const parsed = JSON.parse(doc.extractedData);
              parsed.status = status;
              parsed.reasonForChange = reasonForChange;
              await prisma.healthDocument.update({
                where: { id: doc.id },
                data: { extractedData: JSON.stringify(parsed) },
              });
            } catch {
              // ignore
            }
          }
        }
        return rx;
      },
    );

    await logAuditEvent({
      userId: existing.patientId,
      actorId: doctorId,
      action: `PRESCRIPTION_${status}`,
      entityType: 'Prescription',
      entityId: updated.id,
      metadata: JSON.stringify({ prescriptionNumber: updated.prescriptionNumber, reasonForChange }),
    });

    await this.notifyPatientForPrescription({
      patientId: existing.patientId,
      doctorId,
      doctorName: ctx.doctorName,
      prescription: updated,
      eventType: 'PRESCRIPTION_CANCELLED',
    });

    return updated;
  }

  static async notifyPatientForPrescription(params: {
    patientId: string;
    doctorId: string;
    doctorName: string;
    prescription: { id: string; prescriptionNumber: string; status: string; clinicName?: string | null };
    eventType: 'PRESCRIPTION_ISSUED' | 'PRESCRIPTION_UPDATED' | 'PRESCRIPTION_CANCELLED';
  }) {
    const title =
      params.eventType === 'PRESCRIPTION_CANCELLED'
        ? 'Prescription Update'
        : params.eventType === 'PRESCRIPTION_UPDATED'
          ? 'Updated Prescription'
          : 'New Prescription';
    const message =
      params.eventType === 'PRESCRIPTION_CANCELLED'
        ? `${params.doctorName} updated prescription ${params.prescription.prescriptionNumber} (${params.prescription.status.toLowerCase()}).`
        : `${params.doctorName} has issued a prescription (${params.prescription.prescriptionNumber}) for you.`;
    const link = `/health?tab=MEDICAL_REPORTS&category=PRESCRIPTION&prescriptionId=${params.prescription.id}`;
    const idempotencyKey = `${params.eventType}:${params.prescription.id}:${params.prescription.status}`;

    try {
      const notif = await runWithTenantContext(
        { isSystemWorker: true, workerScope: 'AUDIT_RECORDER', userId: params.patientId, patientId: params.patientId },
        async () => {
          const existing = await prisma.careNotification.findUnique({ where: { idempotencyKey } });
          if (existing) return existing;
          return prisma.careNotification.create({
            data: {
              userId: params.patientId,
              patientId: params.patientId,
              actorId: params.doctorId,
              type: params.eventType,
              category: 'MEDICATION',
              title,
              message,
              link,
              priority: 'HIGH',
              idempotencyKey,
              metadata: JSON.stringify({
                prescriptionId: params.prescription.id,
                prescriptionNumber: params.prescription.prescriptionNumber,
                clinicName: params.prescription.clinicName || null,
                status: params.prescription.status,
              }),
            },
          });
        },
      );

      realtimeNotificationHub.publishToUser(params.patientId, {
        eventType: params.eventType,
        notificationId: notif.id,
        category: 'MEDICATION',
        title,
        message,
        link,
        resourceId: params.prescription.id,
        resourceType: 'PRESCRIPTION',
        status: params.prescription.status,
        timestamp: notif.createdAt.toISOString(),
      });

      const queued = await enqueuePushOutboxJobs({ notificationId: notif.id, userId: params.patientId });
      if (queued > 0) {
        void processPendingOutboxJobs().catch(() => {});
      }
    } catch {
      // Never roll back a valid prescription if notification/push fails
    }
  }

  static async getPrescriptionPdf(prescriptionId: string): Promise<{ buffer: Buffer; filename: string }> {
    const rx = await prisma.prescription.findUnique({ where: { id: prescriptionId } });
    if (!rx) throw new Error('Prescription not found.');

    if (rx.healthDocumentId) {
      const doc = await prisma.healthDocument.findUnique({ where: { id: rx.healthDocumentId } });
      if (doc?.storagePath) {
        const stored = await readPrivateFile(doc.storagePath);
        if (stored) {
          return { buffer: stored.buffer, filename: `${rx.prescriptionNumber}.pdf` };
        }
      }
    }

    const [doctorUser, patientUser] = await Promise.all([
      prisma.user.findUnique({ where: { id: rx.doctorId }, include: { profile: true } }),
      prisma.user.findUnique({ where: { id: rx.patientId }, include: { profile: true } }),
    ]);

    const items: StructuredPrescriptionItem[] = JSON.parse(rx.itemsJson);
    const buffer = generatePrescriptionPdfBuffer({
      prescriptionNumber: rx.prescriptionNumber,
      status: rx.status,
      issuedAt: (rx.issuedAt || rx.createdAt).toISOString(),
      patientName: patientUser?.profile?.fullName || patientUser?.email || 'Patient',
      doctorName: doctorUser?.profile?.fullName || doctorUser?.email || 'Attending Clinician',
      clinicName: rx.clinicName,
      facilityName: rx.facilityName,
      notes: rx.notes,
      reasonForChange: rx.reasonForChange,
      items,
    });

    return { buffer, filename: `${rx.prescriptionNumber}.pdf` };
  }
}

