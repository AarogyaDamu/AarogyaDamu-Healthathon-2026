import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import app, { prisma } from '../server';
import { runWithTenantContext, withTenantTransaction } from '../db/tenantContext';

describe('restricted-role doctor patient registration acceptance', () => {
  let fixtureAdmin: PrismaClient;
  let doctor: { id: string; email: string };
  let foreignPatient: { id: string };
  let practiceId: string;
  let patientId: string;
  const suffix = crypto.randomUUID();
  const doctorEmail = `doctor.${suffix}@synthetic.aarogyadamu.local`;
  const patientEmail = `patient.${suffix}@synthetic.aarogyadamu.local`;
  const foreignEmail = `foreign.${suffix}@synthetic.aarogyadamu.local`;
  const doctorPassword = 'SyntheticDoctorPass2026!';
  const patientPassword = 'SyntheticPatientPass2026!';

  beforeAll(async () => {
    const appUrl = new URL(process.env.DATABASE_URL || '');
    const adminUrl = new URL(process.env.AAROGYADAMU_TEST_ADMIN_DATABASE_URL || '');
    const allowedHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
    const appDb = appUrl.pathname.replace(/^\//, '').split('?')[0];
    const adminDb = adminUrl.pathname.replace(/^\//, '').split('?')[0];
    if (
      !allowedHosts.has(appUrl.hostname) ||
      !allowedHosts.has(adminUrl.hostname) ||
      !appDb.endsWith('_test') ||
      appDb !== adminDb ||
      decodeURIComponent(appUrl.username) !== 'aarogyadamu_app' ||
      !['local_admin', 'aarogyadamu'].includes(decodeURIComponent(adminUrl.username))
    ) {
      throw new Error('Integration acceptance requires restricted app and fixture-admin roles on one local *_test database.');
    }

    fixtureAdmin = new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } });
    const passwordHash = await bcrypt.hash(doctorPassword, 10);
    doctor = await fixtureAdmin.user.create({
      data: {
        email: doctorEmail,
        passwordHash,
        isClinician: true,
        isSyntheticDemo: true,
        profile: { create: { fullName: 'Synthetic Local Doctor' } },
      },
      select: { id: true, email: true },
    });
    const practice = await fixtureAdmin.practice.create({
      data: {
        name: `Synthetic Acceptance Clinic ${suffix}`,
        slug: `synthetic-acceptance-${suffix}`,
        registrationNumber: `SYN-${suffix}`,
        specialty: 'Diabetology',
        city: 'Pune',
        state: 'MH',
        memberships: { create: [{ userId: doctor.id, role: 'OWNER', isActive: true }] },
      },
      select: { id: true },
    });
    practiceId = practice.id;
    foreignPatient = await fixtureAdmin.user.create({
      data: {
        email: foreignEmail,
        passwordHash,
        isSyntheticDemo: true,
        profile: { create: { fullName: 'Synthetic Other-Tenant Patient' } },
      },
      select: { id: true },
    });
  });

  afterAll(async () => {
    if (patientId) {
      await fixtureAdmin.doctorPatientAssignment.deleteMany({ where: { patientId } });
      await fixtureAdmin.user.delete({ where: { id: patientId } });
    }
    if (doctor?.id) await fixtureAdmin.doctorPatientAssignment.deleteMany({ where: { doctorId: doctor.id } });
    if (foreignPatient?.id) await fixtureAdmin.user.delete({ where: { id: foreignPatient.id } });
    if (doctor?.id) await fixtureAdmin.user.delete({ where: { id: doctor.id } });
    if (practiceId) await fixtureAdmin.practice.delete({ where: { id: practiceId } });
    await fixtureAdmin?.$disconnect();
  });

  it('logs in, provisions and activates a patient, persists history, isolates tenants and rejects replay', async () => {
    const noContextUsers = await prisma.user.findMany({ select: { id: true } });
    expect(noContextUsers).toEqual([]);

    const doctorLogin = await request(app).post('/api/auth/login').send({ email: doctorEmail, password: doctorPassword });
    expect(doctorLogin.status).toBe(200);
    const doctorToken = doctorLogin.body.token as string;

    const loginScopeMismatch = await withTenantTransaction(
      prisma,
      { isSystemWorker: true, workerScope: 'LOGIN_WORKER', loginEmail: foreignEmail },
      (tx) => tx.user.findMany({ select: { email: true } }),
    );
    expect(loginScopeMismatch).toEqual([{ email: foreignEmail }]);

    const requestBody = {
      email: patientEmail,
      fullName: 'Synthetic Local Patient',
      dateOfBirth: '1981-04-23',
      diabetesType: 'TYPE_2_DIABETES',
      knownAllergies: 'Synthetic allergy entry',
      existingConditions: 'Synthetic hypertension entry',
      currentMedications: 'Synthetic medication entry',
      medicalHistory: 'Synthetic registration history',
      consentAcknowledged: true,
    };
    const provision = await request(app)
      .post('/api/practice/patients/provision')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send(requestBody);
    expect(provision.status).toBe(201);
    expect(provision.body.emailSent).toBe(false);
    expect(typeof provision.body.activationToken).toBe('string');
    patientId = provision.body.patient.id;

    const duplicate = await request(app)
      .post('/api/practice/patients/provision')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send(requestBody);
    expect(duplicate.status).toBe(409);

    const activated = await request(app)
      .post('/api/practice/activate-account')
      .send({ token: provision.body.activationToken, password: patientPassword });
    expect(activated.status).toBe(200);
    const replay = await request(app)
      .post('/api/practice/activate-account')
      .send({ token: provision.body.activationToken, password: 'DifferentSyntheticPass2026!' });
    expect(replay.status).toBe(400);

    const patientLogin = await request(app).post('/api/auth/login').send({ email: patientEmail, password: patientPassword });
    expect(patientLogin.status).toBe(200);
    const patientToken = patientLogin.body.token as string;
    const unauthorizedProvision = await request(app)
      .post('/api/practice/patients/provision')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ ...requestBody, email: `patient-denied.${suffix}@synthetic.aarogyadamu.local` });
    expect(unauthorizedProvision.status).toBe(403);

    const roster = await request(app)
      .get('/api/coordination/doctor/patients')
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(roster.status).toBe(200);
    expect(roster.body.patients.some((entry: { patientId: string }) => entry.patientId === patientId)).toBe(true);

    const profile = await request(app)
      .get(`/api/coordination/doctor/patients/${patientId}`)
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(profile.status).toBe(200);
    expect(profile.body.patient.profile.fullName).toBe(requestBody.fullName);

    await runWithTenantContext({ userId: doctor.id, role: 'DOCTOR', practiceId }, async () => {
      const crossTenant = await prisma.user.findMany({ where: { id: foreignPatient.id }, select: { id: true } });
      expect(crossTenant).toEqual([]);
    });

    const persisted = await fixtureAdmin.patientProfile.findUnique({ where: { userId: patientId } });
    expect(persisted?.dateOfBirth?.toISOString().slice(0, 10)).toBe('1981-04-23');
    expect(persisted?.knownAllergies).toBe(requestBody.knownAllergies);
    expect(persisted?.diagnosisYear).toBeNull();
    const history = await fixtureAdmin.healthDocument.findFirst({
      where: { userId: patientId, category: 'CLINICAL_HISTORY' },
    });
    expect(history?.notes).toContain('Synthetic registration history');
    expect(history?.notes).toContain('Synthetic hypertension entry');
    const assignment = await fixtureAdmin.doctorPatientAssignment.findUnique({
      where: { doctorId_patientId: { doctorId: doctor.id, patientId } },
    });
    expect(assignment?.status).toBe('ACTIVE');
    expect(await fixtureAdmin.auditLog.findFirst({
      where: { userId: patientId, action: 'CLINIC_PATIENT_PROVISIONED' },
    })).not.toBeNull();

    const rollbackId = crypto.randomUUID();
    await expect(withTenantTransaction(
      prisma,
      { userId: doctor.id, role: 'DOCTOR', patientId },
      async (tx) => {
        await tx.healthDocument.create({
          data: { id: rollbackId, userId: patientId, title: 'Rollback-only synthetic row', category: 'CLINICAL_HISTORY' },
        });
        throw new Error('synthetic rollback assertion');
      },
    )).rejects.toThrow('synthetic rollback assertion');
    expect(await fixtureAdmin.healthDocument.findUnique({ where: { id: rollbackId } })).toBeNull();
  });
});
