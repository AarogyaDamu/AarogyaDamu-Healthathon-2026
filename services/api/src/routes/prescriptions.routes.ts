import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth';
import { resolvePatientContext, AuthorizationError } from '../permissions/evaluator';
import { updateTenantContext } from '../db/tenantContext';
import { prisma } from '../db/prisma';
import { PrescriptionService } from '../services/prescriptionService';

export const prescriptionsRouter = Router();
prescriptionsRouter.use(requireAuth);

const PrescriptionItemInputSchema = z.object({
  medicineName: z.string().trim().min(1, 'Medicine name is required').max(200),
  strength: z.string().trim().max(80).optional(),
  dosage: z.string().trim().min(1, 'Dosage is required').max(120),
  route: z.string().trim().max(60).optional(),
  frequency: z.string().trim().min(1, 'Frequency is required').max(120),
  duration: z.string().trim().max(120).optional(),
  quantity: z.string().trim().max(80).optional(),
  instructions: z.string().trim().max(500).optional(),
  startDate: z.string().trim().optional(),
  endDate: z.string().trim().optional(),
  refills: z.number().int().min(0).max(24).optional(),
});

const CreatePrescriptionSchema = z.object({
  patientId: z.string().uuid(),
  consultationNoteId: z.string().uuid().optional(),
  clinicName: z.string().trim().max(150).optional(),
  facilityName: z.string().trim().max(150).optional(),
  items: z.array(PrescriptionItemInputSchema).min(1),
  notes: z.string().trim().max(2000).optional(),
  authorizeAndIssue: z.boolean().default(false),
});

// GET /api/prescriptions
prescriptionsRouter.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const actor = (req as AuthenticatedRequest).user!;
    const queryPatientId = typeof req.query.patientId === 'string' ? req.query.patientId : undefined;
    if (queryPatientId && !req.headers['x-target-patient-id']) {
      req.headers['x-target-patient-id'] = queryPatientId;
    }

    const { effectivePatientId } = await resolvePatientContext(req, 'VIEW_MEDICATIONS');
    updateTenantContext({ patientId: effectivePatientId });

    const whereClause: any = { patientId: effectivePatientId };
    if (!actor.isClinician) {
      whereClause.status = { not: 'DRAFT' };
    } else if (!req.query.includeDrafts) {
      // Clinician sees their own drafts + issued prescriptions
      whereClause.OR = [{ status: { not: 'DRAFT' } }, { doctorId: actor.id }];
    }

    const list = await prisma.prescription.findMany({
      where: whereClause,
      orderBy: [{ issuedAt: 'desc' }, { createdAt: 'desc' }],
      include: {
        doctor: { select: { id: true, email: true, profile: { select: { fullName: true } } } },
        patient: { select: { id: true, email: true, profile: { select: { fullName: true } } } },
      },
    });

    res.json({
      prescriptions: list.map((rx) => ({
        ...rx,
        items: JSON.parse(rx.itemsJson),
        doctorName: rx.doctor?.profile?.fullName || rx.doctor?.email || 'Attending Clinician',
        patientName: rx.patient?.profile?.fullName || rx.patient?.email || 'Patient',
      })),
    });
  } catch (err: any) {
    const status = err instanceof AuthorizationError || err?.status === 403 ? 403 : 500;
    res.status(status).json({ error: err.message || 'Unable to load prescriptions.' });
  }
});

// POST /api/prescriptions (Create Draft or Authorize & Issue immediately)
prescriptionsRouter.post('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const actor = (req as AuthenticatedRequest).user!;
    if (!actor.isClinician) {
      res.status(403).json({ error: 'Forbidden: Only clinicians can author prescriptions.' });
      return;
    }

    const parsed = CreatePrescriptionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
      return;
    }

    const result = await PrescriptionService.createPrescription({
      patientId: parsed.data.patientId,
      doctorId: actor.id,
      consultationNoteId: parsed.data.consultationNoteId,
      clinicName: parsed.data.clinicName,
      facilityName: parsed.data.facilityName,
      items: parsed.data.items,
      notes: parsed.data.notes,
      authorizeAndIssue: parsed.data.authorizeAndIssue,
    });

    res.status(201).json({ success: true, prescription: result });
  } catch (err: any) {
    const isAuth = err?.message?.includes('Forbidden');
    res.status(isAuth ? 403 : 400).json({ error: err.message || 'Unable to create prescription.' });
  }
});

// PUT /api/prescriptions/:id (Update Draft)
prescriptionsRouter.put('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const actor = (req as AuthenticatedRequest).user!;
    if (!actor.isClinician) {
      res.status(403).json({ error: 'Forbidden: Only clinicians can modify prescriptions.' });
      return;
    }
    const parsed = z.object({
      items: z.array(PrescriptionItemInputSchema).min(1).optional(),
      notes: z.string().trim().max(2000).nullable().optional(),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
      return;
    }

    const updated = await PrescriptionService.updateDraft(req.params.id, actor.id, parsed.data);
    res.json({ success: true, prescription: updated });
  } catch (err: any) {
    const isAuth = err?.message?.includes('Forbidden');
    res.status(isAuth ? 403 : 400).json({ error: err.message || 'Unable to update prescription draft.' });
  }
});

// POST /api/prescriptions/:id/issue (Authorize, Sign & Issue Draft)
prescriptionsRouter.post('/:id/issue', async (req: Request, res: Response): Promise<void> => {
  try {
    const actor = (req as AuthenticatedRequest).user!;
    if (!actor.isClinician) {
      res.status(403).json({ error: 'Forbidden: Only clinicians can issue prescriptions.' });
      return;
    }
    const issued = await PrescriptionService.issuePrescription(req.params.id, actor.id);
    res.json({ success: true, prescription: issued });
  } catch (err: any) {
    const isAuth = err?.message?.includes('Forbidden');
    res.status(isAuth ? 403 : 400).json({ error: err.message || 'Unable to issue prescription.' });
  }
});

// POST /api/prescriptions/:id/correct (Create Corrected Version)
prescriptionsRouter.post('/:id/correct', async (req: Request, res: Response): Promise<void> => {
  try {
    const actor = (req as AuthenticatedRequest).user!;
    if (!actor.isClinician) {
      res.status(403).json({ error: 'Forbidden: Only clinicians can correct prescriptions.' });
      return;
    }
    const parsed = z.object({
      items: z.array(PrescriptionItemInputSchema).min(1),
      notes: z.string().trim().max(2000).nullable().optional(),
      reasonForChange: z.string().trim().min(3).max(500),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
      return;
    }

    const corrected = await PrescriptionService.correctPrescription(req.params.id, actor.id, parsed.data);
    res.status(201).json({ success: true, prescription: corrected });
  } catch (err: any) {
    const isAuth = err?.message?.includes('Forbidden');
    res.status(isAuth ? 403 : 400).json({ error: err.message || 'Unable to correct prescription.' });
  }
});

// POST /api/prescriptions/:id/status (Cancel or Discontinue)
prescriptionsRouter.post('/:id/status', async (req: Request, res: Response): Promise<void> => {
  try {
    const actor = (req as AuthenticatedRequest).user!;
    if (!actor.isClinician) {
      res.status(403).json({ error: 'Forbidden: Only clinicians can cancel or discontinue prescriptions.' });
      return;
    }
    const parsed = z.object({
      status: z.enum(['CANCELLED', 'DISCONTINUED']),
      reasonForChange: z.string().trim().min(3).max(500),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Validation failed', issues: parsed.error.issues });
      return;
    }

    const updated = await PrescriptionService.updatePrescriptionStatus(
      req.params.id,
      actor.id,
      parsed.data.status,
      parsed.data.reasonForChange,
    );
    res.json({ success: true, prescription: updated });
  } catch (err: any) {
    const isAuth = err?.message?.includes('Forbidden');
    res.status(isAuth ? 403 : 400).json({ error: err.message || 'Unable to update prescription status.' });
  }
});

// GET /api/prescriptions/:id
prescriptionsRouter.get('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const actor = (req as AuthenticatedRequest).user!;
    const rx = await prisma.prescription.findUnique({
      where: { id: req.params.id },
      include: {
        doctor: { select: { id: true, email: true, profile: { select: { fullName: true } } } },
        patient: { select: { id: true, email: true, profile: { select: { fullName: true } } } },
      },
    });
    if (!rx) {
      res.status(404).json({ error: 'Prescription not found.' });
      return;
    }
    if (!actor.isClinician && rx.status === 'DRAFT') {
      res.status(403).json({ error: 'Draft prescriptions are not accessible to patients.' });
      return;
    }
    if (rx.patientId !== actor.id && rx.doctorId !== actor.id) {
      req.headers['x-target-patient-id'] = rx.patientId;
      await resolvePatientContext(req, 'VIEW_MEDICATIONS');
    }

    res.json({
      prescription: {
        ...rx,
        items: JSON.parse(rx.itemsJson),
        doctorName: rx.doctor?.profile?.fullName || rx.doctor?.email || 'Attending Clinician',
        patientName: rx.patient?.profile?.fullName || rx.patient?.email || 'Patient',
      },
    });
  } catch (err: any) {
    const status = err instanceof AuthorizationError || err?.status === 403 ? 403 : 500;
    res.status(status).json({ error: err.message || 'Unable to load prescription.' });
  }
});

// GET /api/prescriptions/:id/pdf
prescriptionsRouter.get('/:id/pdf', async (req: Request, res: Response): Promise<void> => {
  try {
    const actor = (req as AuthenticatedRequest).user!;
    const rx = await prisma.prescription.findUnique({ where: { id: req.params.id } });
    if (!rx) {
      res.status(404).json({ error: 'Prescription not found.' });
      return;
    }
    if (!actor.isClinician && rx.status === 'DRAFT') {
      res.status(403).json({ error: 'Draft prescription PDFs are not accessible to patients.' });
      return;
    }
    if (rx.patientId !== actor.id && rx.doctorId !== actor.id) {
      req.headers['x-target-patient-id'] = rx.patientId;
      await resolvePatientContext(req, 'VIEW_MEDICATIONS');
    }

    const { buffer, filename } = await PrescriptionService.getPrescriptionPdf(rx.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(buffer);
  } catch (err: any) {
    const status = err instanceof AuthorizationError || err?.status === 403 ? 403 : 500;
    res.status(status).json({ error: err.message || 'Unable to generate prescription PDF.' });
  }
});

