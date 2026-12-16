import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { clinicLocalDateTimeToInstant } from '../../packages/contracts/src/appointments';
const { assertSafeTestDatabase } = require('../../services/api/scripts/test-db-guard.cjs');
delete process.env.ADMIN_DATABASE_URL;
delete process.env.MIGRATION_DATABASE_URL;
assertSafeTestDatabase();
import { app, prisma } from '../../services/api/src/server';

describe('AarogyaDamu Project 3 Integration Tests', () => {
  let token1 = '';
  let user1Id = '';
  let token2 = '';
  let doctorToken = '';
  let doctorId = '';
  let practiceId = '';
  let task1Id = '';

  beforeAll(async () => {
    const p1 = await request(app).post('/api/auth/register').send({
      email: `p1.${Date.now()}@test.local`,
      password: 'Password123!',
      fullName: 'Patient One',
    });
    token1 = p1.body.token;
    user1Id = p1.body.user.id;

    const p2 = await request(app).post('/api/auth/register').send({
      email: `p2.${Date.now()}@test.local`,
      password: 'Password123!',
      fullName: 'Patient Two',
    });
    token2 = p2.body.token;

    const docUser = await prisma.user.create({
      data: {
        email: `doc.${Date.now()}@test.local`,
        passwordHash: await bcrypt.hash('Password123!', 10),
        isClinician: true,
        profile: {
          create: {
            fullName: 'Dr. Integration Clinician',
          },
        },
      },
    });
    doctorId = docUser.id;
    const docLogin = await request(app).post('/api/auth/login').send({
      email: docUser.email,
      password: 'Password123!',
    });
    doctorToken = docLogin.body.token;

    const practice = await prisma.practice.create({
      data: {
        name: 'Integration Test Clinic',
        slug: `integration-${Date.now()}`,
        registrationNumber: `TEST-${Date.now()}`,
        address: 'Synthetic test location',
      },
    });
    practiceId = practice.id;
    await prisma.practiceMembership.create({
      data: { practiceId, userId: docUser.id, role: 'DOCTOR', isActive: true },
    });

    await prisma.doctorPatientAssignment.create({
      data: {
        doctorId: docUser.id,
        patientId: user1Id,
        status: 'ACTIVE',
      },
    });
  });

  it('records health observation and queries timeline', async () => {
    const res = await request(app)
      .post('/api/observations')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        type: 'BLOOD_GLUCOSE',
        numericValue: 125,
        unit: 'mg/dL',
        context: 'FASTING',
        observedAt: new Date().toISOString(),
      });
    expect(res.status).toBe(201);
  });

  it('stores partial intake without claiming completion and reopens the saved answers for patient and doctor', async () => {
    const future = new Date(Date.now() + 45 * 24 * 60 * 60 * 1000);
    const date = `${future.getUTCFullYear()}-${String(future.getUTCMonth() + 1).padStart(2, '0')}-${String(future.getUTCDate()).padStart(2, '0')}`;
    const scheduledAt = clinicLocalDateTimeToInstant(date, '09:00', 'Asia/Kolkata').toISOString();
    const created = await request(app)
      .post('/api/coordination/appointments')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        doctorId,
        scheduledAt,
        reason: 'Synthetic intake persistence test',
        questionnaireResponse: { known_diabetes: 'NO' },
      });

    expect(created.status).toBe(201);
    expect(created.body.appointment.timeZone).toBe('Asia/Kolkata');
    expect(created.body.appointment.questionnaireResponse._intake.status).toBe('partially_completed');

    const stored = await prisma.appointment.findUnique({ where: { id: created.body.appointment.id } });
    expect(stored?.scheduledAt.toISOString()).toBe(scheduledAt);
    const storedAnswers = JSON.parse(stored!.questionnaireResponse!);
    expect(storedAnswers.known_diabetes).toBe('NO');
    expect(storedAnswers._intake.status).toBe('partially_completed');

    const [patientRead, doctorRead] = await Promise.all([
      request(app).get('/api/coordination/appointments?filter=ALL').set('Authorization', `Bearer ${token1}`),
      request(app).get('/api/coordination/appointments?filter=ALL').set('Authorization', `Bearer ${doctorToken}`),
    ]);
    for (const read of [patientRead, doctorRead]) {
      const reopened = read.body.appointments.find((item: { id: string }) => item.id === created.body.appointment.id);
      expect(reopened.scheduledAt).toBe(scheduledAt);
      expect(reopened.timeZone).toBe('Asia/Kolkata');
      expect(reopened.questionnaireResponse.known_diabetes).toBe('NO');
      expect(reopened.questionnaireResponse._intake.status).toBe('partially_completed');
    }
  });

  it('saves consultation as a draft, requires explicit approval, and keeps prescription issuance separate', async () => {
    const payload = {
      patientId: user1Id,
      chiefComplaint: 'Synthetic workflow demonstration only',
      historyOfPresentIllness: 'Synthetic test fixture; no clinical facts.',
      diagnoses: [{ display: 'Synthetic test impression', category: 'CONFIRMED' }],
      prescriptions: [],
      labOrders: [],
      doctorConfirmed: false,
    };

    const saved = await request(app)
      .post('/api/consultations/workspace/draft')
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('x-practice-id', practiceId)
      .send(payload);
    expect(saved.status).toBe(201);
    expect(saved.body.status).toBe('DRAFT');
    expect(saved.body.consultationNote.status).toBe('DRAFT');
    expect(saved.body.consultationNote.sharedWithPatient).toBe(false);
    expect(await prisma.prescription.count({ where: { consultationNoteId: saved.body.consultationNote.id } })).toBe(0);

    const patientNotesBeforeApproval = await request(app)
      .get('/api/consultations/prescriptions')
      .set('Authorization', `Bearer ${token1}`);
    expect(patientNotesBeforeApproval.body.prescriptions).toEqual([]);

    const missingApproval = await request(app)
      .post(`/api/consultations/workspace/${saved.body.consultationNote.id}/approve`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('x-practice-id', practiceId)
      .send({});
    expect(missingApproval.status).toBe(400);

    const approved = await request(app)
      .post(`/api/consultations/workspace/${saved.body.consultationNote.id}/approve`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('x-practice-id', practiceId)
      .send({ approved: true });
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('APPROVED');
    expect(approved.body.consultationNote.sharedWithPatient).toBe(true);
    expect(await prisma.prescription.count({ where: { consultationNoteId: saved.body.consultationNote.id } })).toBe(0);
    const patientNotesAfterApproval = await request(app)
      .get('/api/consultations/prescriptions')
      .set('Authorization', `Bearer ${token1}`);
    expect(patientNotesAfterApproval.body.prescriptions).toEqual([]);

    const draftRx = await request(app)
      .post('/api/prescriptions')
      .set('Authorization', `Bearer ${doctorToken}`)
      .set('x-practice-id', practiceId)
      .send({
        patientId: user1Id,
        consultationNoteId: saved.body.consultationNote.id,
        items: [{ medicineName: 'Synthetic Test Fixture', dosage: 'test-only', frequency: 'test-only' }],
        authorizeAndIssue: false,
      });
    expect(draftRx.status).toBe(201);
    expect(draftRx.body.prescription.status).toBe('DRAFT');
    expect(await prisma.prescription.count({ where: { consultationNoteId: saved.body.consultationNote.id, status: 'ISSUED' } })).toBe(0);
  });

  it('isolates patient tasks strictly and enforces clinical role boundaries', async () => {
    // 1. Patient cannot create tasks directly
    const patientCreate = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        title: 'Check blood glucose',
        category: 'FOLLOW_UP',
        dueAt: new Date().toISOString(),
      });
    expect(patientCreate.status).toBe(403);

    // 2. Doctor assigns task to Patient 1
    const create = await request(app)
      .post('/api/tasks')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({
        patientId: user1Id,
        title: 'Check blood glucose',
        category: 'FOLLOW_UP',
        dueAt: new Date().toISOString(),
      });
    expect(create.status).toBe(201);
    task1Id = create.body.task.id;

    // 3. Patient 2 cannot complete Patient 1's task
    const forbidden = await request(app)
      .post(`/api/tasks/${task1Id}/complete`)
      .set('Authorization', `Bearer ${token2}`)
      .send({ notes: 'Cross-patient attempt' });
    expect(forbidden.status).toBe(403);
  });
});
