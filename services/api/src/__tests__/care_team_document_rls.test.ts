import crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { app as httpApp } from '../server';
import { withTenantTransaction } from '../db/tenantContext';

describe('care-team document RLS', () => {
  const admin = new PrismaClient();
  let app: PrismaClient;
  let patient: string;
  let otherPatient: string;
  let otherDocumentId: string;
  let practiceId: string;
  let ocrJobId: string;
  let reviewId: string;
  let documentId: string;
  let cgmDeviceId: string;
  let cgmReadingId: string;
  const staff = new Map<string, string>();
  const extra = new Map<string, string>();
  const roles = ['DOCTOR', 'NURSE', 'DIABETES_EDUCATOR', 'CARE_COORDINATOR'];
  const password = `Synthetic-${crypto.randomUUID()}-Aa1!`;

  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL!);
    expect(url.pathname).toBe('/aarogyadamu_test');
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(url.hostname);
    url.username = 'aarogyadamu_app';
    url.password = process.env.APP_RUNTIME_DB_PASSWORD || 'AarogyaAppRuntime2026!';
    app = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    const passwordHash = await bcrypt.hash(password, 10);
    const makeUser = async (clinician: boolean) => admin.user.create({ data: {
      email: `rls-${crypto.randomUUID()}@example.test`, passwordHash,
      isClinician: clinician, isActive: true,
    } });
    patient = (await makeUser(false)).id;
    otherPatient = (await makeUser(false)).id;
    documentId = (await admin.healthDocument.create({ data: {
      userId: patient, title: 'Synthetic RLS fixture', category: 'LAB_REPORT', processingStatus: 'READY',
    } })).id;
    ocrJobId = (await admin.ocrProcessingJob.create({ data: { patientId: patient, documentId } })).id;
    otherDocumentId = (await admin.healthDocument.create({ data: {
      userId: otherPatient, title: 'Other synthetic patient', category: 'LAB_REPORT', processingStatus: 'READY',
    } })).id;
    await admin.auditLog.create({ data: {
      userId: patient, actorId: patient, action: 'SYNTHETIC_RLS_TEST', entityType: 'TEST',
    } });
    cgmDeviceId = (await admin.cgmDeviceConnection.create({ data: {
      patientId: patient, provider: 'MANUAL_CSV', deviceName: 'Synthetic CGM',
    } })).id;
    cgmReadingId = (await admin.cgmGlucoseReading.create({ data: {
      patientId: patient, deviceConnectionId: cgmDeviceId, glucoseValueMgDl: 100,
      glucoseValueMmolL: 5.55, observedAt: new Date(),
    } })).id;
    for (const role of roles) {
      const member = await makeUser(true);
      staff.set(role, member.id);
      await admin.patientCareTeamMember.create({ data: { patientId: patient, userId: member.id, role, status: 'ACTIVE' } });
    }
    for (const [name, role, status] of [['unknown', 'NOT_A_ROLE', 'ACTIVE'], ['inactive', 'NURSE', 'INACTIVE']]) {
      const member = await makeUser(true);
      extra.set(name, member.id);
      await admin.patientCareTeamMember.create({ data: { patientId: patient, userId: member.id, role, status } });
    }
    const expiredMember = await makeUser(true);
    extra.set('expired-member', expiredMember.id);
    await admin.patientCareTeamMember.create({ data: {
      patientId: patient, userId: expiredMember.id, role: 'NURSE', status: 'ACTIVE', expiresAt: new Date('2000-01-01T00:00:00Z'),
    } });
    const assigned = await makeUser(true);
    extra.set('assigned', assigned.id);
    await admin.doctorPatientAssignment.create({ data: { doctorId: assigned.id, patientId: patient, status: 'ACTIVE' } });
    const practice = await admin.practice.create({ data: {
      name: 'Synthetic practice', slug: `rls-${crypto.randomUUID()}`, registrationNumber: 'SYNTHETIC',
    } });
    practiceId = practice.id;
    reviewId = (await admin.clinicalReviewEncounter.create({ data: { patientId: patient, practiceId, checklistJson: '[]' } })).id;
    const peer = await makeUser(true);
    extra.set('practice-peer', peer.id);
    await admin.practiceMembership.createMany({ data: [
      { practiceId, userId: assigned.id, role: 'DOCTOR', isActive: true },
      { practiceId, userId: peer.id, role: 'DOCTOR', isActive: true },
    ] });
    for (const [name, status, expiresAt, permissions] of [
      ['caregiver', 'ACTIVE', null, '["VIEW_DOCUMENTS"]'],
      ['caregiver-observations', 'ACTIVE', null, '["VIEW_OBSERVATIONS"]'],
      ['caregiver-manager', 'ACTIVE', null, '["MANAGE_DOCUMENTS"]'],
      ['expired', 'ACTIVE', new Date('2000-01-01T00:00:00Z'), '["VIEW_DOCUMENTS"]'],
      ['revoked', 'REVOKED', null, '["VIEW_DOCUMENTS"]'],
      ['insufficient', 'ACTIVE', null, '["VIEW_TASKS"]'],
      ['malformed', 'ACTIVE', null, '{invalid'],
      ['object', 'ACTIVE', null, '{"VIEW_DOCUMENTS":true}'],
      ['unknown-permission', 'ACTIVE', null, '["NOT_A_PERMISSION"]'],
    ] as const) {
      const caregiver = await makeUser(false);
      extra.set(name, caregiver.id);
      await admin.caregiverConsent.create({ data: {
        patientId: patient, caregiverEmail: caregiver.email, caregiverName: 'Synthetic caregiver',
        relationship: 'OTHER', status, expiresAt, permissions,
      } });
    }
  });

  afterAll(async () => { await app?.$disconnect(); await admin.$disconnect(); });

  test('restricted role and effective policies', async () => {
    const rows = await app.$queryRawUnsafe<any[]>("SELECT current_database() AS db, current_user AS role, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user");
    expect(rows[0]).toMatchObject({ db: 'aarogyadamu_test', role: 'aarogyadamu_app', rolsuper: false, rolbypassrls: false });
    const policies = await admin.$queryRawUnsafe<any[]>("SELECT policyname, cmd FROM pg_policies WHERE schemaname = 'public' AND tablename = 'HealthDocument' ORDER BY policyname");
    expect(policies.map((p) => p.policyname)).toEqual(['doc_delete_policy', 'doc_insert_policy', 'doc_select_policy', 'doc_update_policy']);
  });

  test.each(roles)('%s reads only their patient document and cannot mutate it', async (role) => {
    const ctx = { userId: staff.get(role)!, role, patientId: patient };
    const visible = await withTenantTransaction(app, ctx, (tx) => tx.healthDocument.findMany({ where: { id: documentId } }));
    expect(visible).toHaveLength(1);
    const cross = await withTenantTransaction(app, { ...ctx, patientId: otherPatient }, (tx) => tx.healthDocument.findMany({ where: { id: otherDocumentId } }));
    expect(cross).toHaveLength(0);
    await expect(withTenantTransaction(app, ctx, (tx) => tx.healthDocument.create({ data: {
      userId: patient, title: 'Denied', category: 'LAB_REPORT', processingStatus: 'READY',
    } }))).rejects.toThrow(/42501|row.level security/i);
    const updated = await withTenantTransaction(app, ctx, (tx) => tx.healthDocument.updateMany({ where: { id: documentId }, data: { title: 'Denied' } }));
    expect(updated.count).toBe(0);
    const deleted = await withTenantTransaction(app, ctx, (tx) => tx.healthDocument.deleteMany({ where: { id: documentId } }));
    expect(deleted.count).toBe(0);
    const audit = await withTenantTransaction(app, ctx, (tx) => tx.auditLog.findMany({ where: { userId: patient } }));
    expect(audit).toHaveLength(0);
  });

  test.each(roles)('%s has document read but not management through HTTP', async (role) => {
    const user = await admin.user.findUniqueOrThrow({ where: { id: staff.get(role)! } });
    const login = await request(httpApp).post('/api/auth/login').send({ email: user.email, password });
    expect(login.status).toBe(200);
    const token = login.body.token;
    const read = await request(httpApp).get('/api/documents').set('Authorization', `Bearer ${token}`).set('X-Target-Patient-Id', patient);
    expect(read.status).toBe(200);
    expect(read.body.documents.some((doc: any) => doc.id === documentId)).toBe(true);
    const write = await request(httpApp).post('/api/documents').set('Authorization', `Bearer ${token}`).set('X-Target-Patient-Id', patient).field('title', 'Denied');
    expect(write.status).toBe(403);
    const cross = await request(httpApp).get('/api/documents').set('Authorization', `Bearer ${token}`).set('X-Target-Patient-Id', otherPatient);
    expect(cross.status).toBe(403);
  });

  test('document routes require valid authentication', async () => {
    expect((await request(httpApp).get('/api/documents')).status).toBe(401);
    expect((await request(httpApp).get('/api/documents').set('Authorization', 'Bearer malformed')).status).toBe(401);
  });

  test.each(['unknown', 'inactive', 'expired-member', 'expired', 'revoked', 'insufficient', 'malformed', 'object', 'unknown-permission'])('%s cannot read the patient document directly', async (name) => {
    const rows = await withTenantTransaction(app, { userId: extra.get(name)!, role: 'DOCTOR', patientId: patient },
      (tx) => tx.healthDocument.findMany({ where: { id: documentId } }));
    expect(rows).toHaveLength(0);
  });

  test.each(['unknown', 'inactive', 'expired-member', 'practice-peer', 'expired', 'revoked', 'insufficient', 'malformed', 'object', 'unknown-permission'])('%s receives HTTP 403 for patient documents', async (name) => {
    const user = await admin.user.findUniqueOrThrow({ where: { id: extra.get(name)! } });
    const login = await request(httpApp).post('/api/auth/login').send({ email: user.email, password });
    expect(login.status).toBe(200);
    const response = await request(httpApp).get('/api/documents')
      .set('Authorization', `Bearer ${login.body.token}`).set('X-Target-Patient-Id', patient);
    expect(response.status).toBe(403);
  });

  test.each(['assigned', 'caregiver'])('%s can read through their independent authorization', async (name) => {
    const rows = await withTenantTransaction(app, { userId: extra.get(name)!, role: name === 'assigned' ? 'DOCTOR' : 'CAREGIVER', patientId: patient },
      (tx) => tx.healthDocument.findMany({ where: { id: documentId } }));
    expect(rows).toHaveLength(1);
  });

  test('patient can read their own document', async () => {
    const rows = await withTenantTransaction(app, { userId: patient, role: 'PATIENT', patientId: patient },
      (tx) => tx.healthDocument.findMany({ where: { id: documentId } }));
    expect(rows).toHaveLength(1);
  });

  test('practice membership alone cannot read patient documents, even in practice context', async () => {
    const rows = await withTenantTransaction(app, { userId: extra.get('practice-peer')!, role: 'DOCTOR', practiceId, patientId: patient },
      (tx) => tx.healthDocument.findMany({ where: { id: documentId } }));
    expect(rows).toHaveLength(0);
  });

  test.each([...roles, 'caregiver', 'practice-peer'])('%s cannot turn document scope or practice membership into CGM access', async (name) => {
    const userId = staff.get(name) || extra.get(name)!;
    const result = await withTenantTransaction(app, { userId, role: 'DOCTOR', patientId: patient }, async (tx) => ({
      devices: await tx.cgmDeviceConnection.count({ where: { id: cgmDeviceId } }),
      readings: await tx.cgmGlucoseReading.count({ where: { id: cgmReadingId } }),
    }));
    expect(result).toEqual({ devices: 0, readings: 0 });
  });

  test.each(['assigned', 'caregiver-observations'])('%s can read CGM via an independent grant', async (name) => {
    const result = await withTenantTransaction(app, { userId: extra.get(name)!, role: 'DOCTOR', patientId: patient }, async (tx) => ({
      devices: await tx.cgmDeviceConnection.count({ where: { id: cgmDeviceId } }),
      readings: await tx.cgmGlucoseReading.count({ where: { id: cgmReadingId } }),
    }));
    expect(result).toEqual({ devices: 1, readings: 1 });
  });

  test.each(roles)('%s can view the OCR job but cannot use document scope to view a clinical review', async (role) => {
    const userId = staff.get(role)!;
    const result = await withTenantTransaction(app, { userId, role, patientId: patient }, async (tx) => ({
      ocr: await tx.ocrProcessingJob.count({ where: { id: ocrJobId } }),
      reviews: await tx.clinicalReviewEncounter.count({ where: { id: reviewId } }),
    }));
    expect(result).toEqual({ ocr: 1, reviews: 0 });
  });

  test('caregiver document-management consent cannot delete a document; an assigned doctor can', async () => {
    const fixture = await admin.healthDocument.create({ data: {
      userId: patient, title: 'Synthetic deletion fixture', category: 'LAB_REPORT', processingStatus: 'READY',
    } });
    const loginAs = async (name: string) => {
      const user = await admin.user.findUniqueOrThrow({ where: { id: extra.get(name)! } });
      const response = await request(httpApp).post('/api/auth/login').send({ email: user.email, password });
      expect(response.status).toBe(200);
      return response.body.token as string;
    };
    const caregiverToken = await loginAs('caregiver-manager');
    const denied = await request(httpApp).delete(`/api/documents/${fixture.id}`)
      .set('Authorization', `Bearer ${caregiverToken}`).set('X-Target-Patient-Id', patient);
    expect(denied.status).toBe(403);
    expect(await admin.healthDocument.findUnique({ where: { id: fixture.id } })).not.toBeNull();
    const doctorToken = await loginAs('assigned');
    const allowed = await request(httpApp).delete(`/api/documents/${fixture.id}`)
      .set('Authorization', `Bearer ${doctorToken}`).set('X-Target-Patient-Id', patient);
    expect(allowed.status).toBe(200);
    expect(await admin.healthDocument.findUnique({ where: { id: fixture.id } })).toBeNull();
  });

  test.each(['unknown', 'inactive', 'expired-member', 'expired', 'revoked', 'malformed', 'object', 'unknown-permission'])('%s cannot insert a patient audit event', async (name) => {
    const actorId = extra.get(name)!;
    const id = crypto.randomUUID();
    await expect(withTenantTransaction(app, { userId: actorId, role: 'CAREGIVER', patientId: patient },
      (tx) => tx.$executeRawUnsafe('INSERT INTO "AuditLog" (id, "userId", "actorId", action, "entityType") VALUES ($1, $2, $3, $4, $5)', id, patient, actorId, 'SYNTHETIC_DENIED', 'TEST')))
      .rejects.toThrow(/42501|row.level security/i);
  });

  test('valid caregiver can record an actor-bound audit event', async () => {
    const actorId = extra.get('caregiver')!;
    const id = crypto.randomUUID();
    const count = await withTenantTransaction(app, { userId: actorId, role: 'CAREGIVER', patientId: patient },
      (tx) => tx.$executeRawUnsafe('INSERT INTO "AuditLog" (id, "userId", "actorId", action, "entityType") VALUES ($1, $2, $3, $4, $5)', id, patient, actorId, 'SYNTHETIC_ALLOWED', 'TEST'));
    expect(count).toBe(1);
  });
});
