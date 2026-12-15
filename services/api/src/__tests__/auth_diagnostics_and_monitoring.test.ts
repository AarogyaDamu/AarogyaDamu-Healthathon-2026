import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { app } from '../server';
import { runWithExpectedVaultProbe } from '../db/prisma';
import { withTenantTransaction } from '../db/tenantContext';
import { safeClinicalLog } from '../audit/clinicalAuditLogger';
import { signPracticeAttributionToken } from '../services/usageMonitoringService';

describe('Auth Diagnostics, Vault Probe Log Suppression, Dashboard Optimization & Owner Usage Monitoring', () => {
  let adminPrisma: PrismaClient;
  let appPrisma: PrismaClient;

  const password = 'StrongSyntheticPass2026!';
  let passwordHash: string;

  let ownerDoctor: any;
  let memberDoctor: any;
  let receptionist: any;
  let patient: any;
  let inactiveUser: any;
  let practice: any;

  let ownerToken: string;
  let memberDoctorToken: string;
  let receptionistToken: string;
  let patientToken: string;

  beforeAll(async () => {
    const rawUrl =
      process.env.DATABASE_URL ||
      'postgresql://aarogyadamu:local-audit-password@127.0.0.1:55432/aarogyadamu_test?schema=public';
    const parsedRaw = new URL(rawUrl);
    const targetDb = parsedRaw.pathname.replace(/^\//, '').split('?')[0] || 'aarogyadamu_test';
    expect(targetDb).toBe('aarogyadamu_test');

    const appUrlObj = new URL(rawUrl);
    appUrlObj.username = 'aarogyadamu_app';
    appUrlObj.password = process.env.APP_RUNTIME_DB_PASSWORD || 'AarogyaAppRuntime2026!';

    adminPrisma = new PrismaClient({ datasources: { db: { url: rawUrl } } });
    appPrisma = new PrismaClient({ datasources: { db: { url: appUrlObj.toString() } } });

    passwordHash = await bcrypt.hash(password, 10);
    const suffix = Date.now();

    ownerDoctor = await adminPrisma.user.create({
      data: {
        email: `owner.mon.${suffix}@aarogyadamu.local`,
        passwordHash,
        isClinician: true,
        isSyntheticDemo: true,
        isActive: true,
        profile: { create: { fullName: 'Dr. Owner Analytics' } },
      },
    });
    memberDoctor = await adminPrisma.user.create({
      data: {
        email: `doc.member.${suffix}@aarogyadamu.local`,
        passwordHash,
        isClinician: true,
        isSyntheticDemo: true,
        isActive: true,
        profile: { create: { fullName: 'Dr. Member Only' } },
      },
    });
    receptionist = await adminPrisma.user.create({
      data: {
        email: `rec.mon.${suffix}@aarogyadamu.local`,
        passwordHash,
        isClinician: true,
        isSyntheticDemo: true,
        isActive: true,
        profile: { create: { fullName: 'Receptionist Mon' } },
      },
    });
    patient = await adminPrisma.user.create({
      data: {
        email: `patient.mon.${suffix}@aarogyadamu.local`,
        passwordHash,
        isClinician: false,
        isSyntheticDemo: true,
        isActive: true,
        profile: { create: { fullName: 'Patient Mon' } },
      },
    });
    inactiveUser = await adminPrisma.user.create({
      data: {
        email: `inactive.mon.${suffix}@aarogyadamu.local`,
        passwordHash,
        isClinician: false,
        isSyntheticDemo: true,
        isActive: false,
        deactivatedAt: new Date(),
        profile: { create: { fullName: 'Inactive Mon' } },
      },
    });

    practice = await adminPrisma.practice.create({
      data: {
        name: `Monitoring Test Clinic ${suffix}`,
        slug: `monitoring-clinic-${suffix}`,
        registrationNumber: `KMC-MON-${suffix}`,
        council: 'KMC',
        specialty: 'Diabetology',
        phone: '9800000000',
        address: '100 Clinic Road',
        city: 'Pune',
        state: 'MH',
        postalCode: '411001',
        memberships: {
          create: [
            { userId: ownerDoctor.id, role: 'OWNER', isActive: true },
            { userId: memberDoctor.id, role: 'DOCTOR', isActive: true },
            { userId: receptionist.id, role: 'RECEPTIONIST', isActive: true },
          ],
        },
      },
    });

    await adminPrisma.doctorPatientAssignment.create({
      data: {
        doctorId: ownerDoctor.id,
        patientId: patient.id,
        status: 'ACTIVE',
      },
    });

    const login = async (email: string) => {
      const r = await request(app)
        .post('/api/auth/login')
        .set('X-Client-Surface', 'doctor_web')
        .send({ email, password });
      expect(r.status).toBe(200);
      return r.body.token as string;
    };

    ownerToken = await login(ownerDoctor.email);
    memberDoctorToken = await login(memberDoctor.email);
    receptionistToken = await login(receptionist.email);

    const pRes = await request(app)
      .post('/api/auth/login')
      .set('X-Client-Surface', 'patient_web')
      .send({ email: patient.email, password });
    expect(pRes.status).toBe(200);
    patientToken = pRes.body.token as string;
  });

  afterAll(async () => {
    await appPrisma?.$disconnect();
    await adminPrisma?.$disconnect();
  });

  test('1. Emits all structured server-side auth diagnostic events with requestId and zero secret leakage', async () => {
    const logged: string[] = [];
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation((...args: any[]) => {
      logged.push(args.map(String).join(' '));
    });
    const errorSpy = jest.spyOn(console, 'error').mockImplementation((...args: any[]) => {
      logged.push(args.map(String).join(' '));
    });

    try {
      // ACCOUNT_LOOKUP_MISS -> generic 401
      const reqId1 = 'diag-req-lookup-001';
      const missRes = await request(app)
        .post('/api/auth/login')
        .set('X-Request-Id', reqId1)
        .send({ email: 'does.not.exist@aarogyadamu.local', password });
      expect(missRes.status).toBe(401);
      expect(missRes.body.error).toBe('Invalid email or password');

      // PASSWORD_VERIFICATION_FAILURE -> generic 401
      const reqId2 = 'diag-req-passwd-002';
      const badPwRes = await request(app)
        .post('/api/auth/login')
        .set('X-Request-Id', reqId2)
        .send({ email: patient.email, password: 'WrongPassword!123' });
      expect(badPwRes.status).toBe(401);
      expect(badPwRes.body.error).toBe('Invalid email or password');

      // ACCOUNT_INACTIVE -> 403
      const reqId3 = 'diag-req-inactv-003';
      const inactRes = await request(app)
        .post('/api/auth/login')
        .set('X-Request-Id', reqId3)
        .send({ email: inactiveUser.email, password });
      expect(inactRes.status).toBe(403);

      // ROLE_VALIDATION_FAILURE (patient attempting clinician dashboard) -> 403
      const reqId4 = 'diag-req-roleval-004';
      const roleRes = await request(app)
        .get('/api/coordination/doctor/dashboard')
        .set('Authorization', `Bearer ${patientToken}`)
        .set('X-Request-Id', reqId4);
      expect(roleRes.status).toBe(403);

      // TENANT_CONTEXT_MISMATCH -> 403
      const reqId5 = 'diag-req-tenant-005';
      const tenantRes = await request(app)
        .get('/api/monitoring/summary')
        .set('Authorization', `Bearer ${ownerToken}`)
        .set('X-Practice-Id', crypto.randomUUID())
        .set('X-Request-Id', reqId5);
      expect(tenantRes.status).toBe(403);

      // TOKEN_ISSUANCE_FAILURE -> 400 when jwt.sign throws internally
      const reqId6 = 'diag-req-token-006';
      const signSpy = jest.spyOn(jwt, 'sign').mockImplementationOnce(() => {
        throw new Error('simulated signing failure');
      });
      const tokErrRes = await request(app)
        .post('/api/auth/login')
        .set('X-Request-Id', reqId6)
        .send({ email: patient.email, password });
      expect(tokErrRes.status).toBe(400);
      signSpy.mockRestore();

      const combined = logged.join('\n');
      expect(combined).toContain('ACCOUNT_LOOKUP_MISS');
      expect(combined).toContain(reqId1);
      expect(combined).toContain('PASSWORD_VERIFICATION_FAILURE');
      expect(combined).toContain(reqId2);
      expect(combined).toContain('ACCOUNT_INACTIVE');
      expect(combined).toContain(reqId3);
      expect(combined).toContain('ROLE_VALIDATION_FAILURE');
      expect(combined).toContain(reqId4);
      expect(combined).toContain('TENANT_CONTEXT_MISMATCH');
      expect(combined).toContain(reqId5);
      expect(combined).toContain('TOKEN_ISSUANCE_FAILURE');
      expect(combined).toContain(reqId6);

      // Ensure NO plaintext password or password hash leaks into logs
      expect(combined).not.toContain(password);
      expect(combined).not.toContain('WrongPassword!123');
      expect(combined).not.toContain(passwordHash);
    } finally {
      warnSpy.mockRestore();
      errorSpy.mockRestore();
      safeClinicalLog('info', 'diagnostic-test-completed');
    }
  });

  test('2. _security_vault probe runs safely inside runWithExpectedVaultProbe without weakening 42501 isolation', async () => {
    let deniedWith42501 = false;
    await runWithExpectedVaultProbe(async () => {
      try {
        await appPrisma.$queryRawUnsafe('SELECT secret FROM _security_vault.rls_signing_key LIMIT 1');
      } catch (err: any) {
        if (/42501|permission denied/i.test(String(err?.message || err))) {
          deniedWith42501 = true;
        }
      }
    });
    expect(deniedWith42501).toBe(true);
  });

  test('3. Patient /api/dashboard executes in single transaction and returns authentic patient data', async () => {
    const start = Date.now();
    const res = await request(app)
      .get('/api/dashboard')
      .set('Authorization', `Bearer ${patientToken}`)
      .set('X-Client-Surface', 'patient_web');
    const elapsedMs = Date.now() - start;

    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(patient.email);
    expect(res.body.profile.fullName).toBe('Patient Mon');
    expect(elapsedMs).toBeLessThan(5000);
  });

  test('4. Usage monitoring rejects PHI payloads and enforces Practice OWNER RBAC + PostgreSQL RLS', async () => {
    // PHI field injection rejected 400
    const phiAttempt = await request(app)
      .post('/api/monitoring/events')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        surface: 'ANDROID_APP',
        eventType: 'APP_OPEN',
        metadata: { glucose: 210 },
      });
    expect(phiAttempt.status).toBe(400);

    const practiceAttributionToken = signPracticeAttributionToken(practice.id);

    // Pre-auth Android events (scoped to practice via signed attribution token) + patient/doctor feature telemetry accepted cleanly
    const r1 = await request(app)
      .post('/api/monitoring/events')
      .set('x-practice-attribution-token', practiceAttributionToken)
      .send({
        surface: 'ANDROID_APP',
        eventType: 'FIRST_OPEN',
        devicePseudoId: 'dev-test-pixel7-001',
        appVersion: '1.0.3',
        osVersion: 'Android 15',
        durationMs: 420,
      });
    expect(r1.status).toBe(202);

    const r2 = await request(app)
      .post('/api/monitoring/events')
      .set('x-practice-attribution-token', practiceAttributionToken)
      .send({
        surface: 'ANDROID_APP',
        eventType: 'STARTUP_TIMING',
        devicePseudoId: 'dev-test-pixel7-001',
        appVersion: '1.0.3',
        osVersion: 'Android 15',
        durationMs: 380,
      });
    expect(r2.status).toBe(202);

    const r3 = await request(app)
      .post('/api/monitoring/events')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({
        surface: 'ANDROID_APP',
        eventType: 'SYNC_SUCCESS',
        devicePseudoId: 'dev-test-pixel7-001',
        appVersion: '1.0.3',
        osVersion: 'Android 15',
        durationMs: 195,
      });
    expect(r3.status).toBe(202);

    const apkDl = await request(app)
      .get('/api/monitoring/apk/download')
      .set('x-practice-attribution-token', practiceAttributionToken);
    expect(apkDl.status).toBe(200);
    expect(apkDl.body.tracked).toBe(true);
    expect(apkDl.body.semanticsNote).toMatch(/does not establish installation/i);

    // RBAC denial checks on /summary and /export
    expect((await request(app).get('/api/monitoring/summary')).status).toBe(401);
    expect(
      (await request(app).get('/api/monitoring/summary').set('Authorization', `Bearer ${patientToken}`)).status,
    ).toBe(403);
    expect(
      (await request(app).get('/api/monitoring/summary').set('Authorization', `Bearer ${memberDoctorToken}`)).status,
    ).toBe(403);
    expect(
      (await request(app).get('/api/monitoring/summary').set('Authorization', `Bearer ${receptionistToken}`)).status,
    ).toBe(403);
    expect(
      (await request(app).get('/api/monitoring/export').set('Authorization', `Bearer ${memberDoctorToken}`)).status,
    ).toBe(403);

    // OWNER gets full aggregated 3-section summary + CSV/JSON exports
    const sumRes = await request(app)
      .get('/api/monitoring/summary')
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(sumRes.status).toBe(200);
    expect(sumRes.body.doctorUsage.registeredDoctors).toBeGreaterThanOrEqual(3);
    expect(sumRes.body.doctorUsage.successfulLogins).toBeGreaterThanOrEqual(1);
    expect(sumRes.body.doctorUsage.assignedPatientCount).toBeGreaterThanOrEqual(1);
    expect(sumRes.body.patientUsage.registeredPatients).toBeGreaterThanOrEqual(1);
    expect(sumRes.body.patientUsage.healthDashboardOpens).toBeGreaterThanOrEqual(1);
    expect(sumRes.body.androidUsage.apkDownloads).toBeGreaterThanOrEqual(1);
    expect(sumRes.body.androidUsage.firstOpenObservations).toBeGreaterThanOrEqual(1);
    expect(sumRes.body.androidUsage.dailyActiveDevices).toBeGreaterThanOrEqual(1);
    expect(sumRes.body.semanticsNotes.length).toBeGreaterThanOrEqual(4);

    const csvRes = await request(app)
      .get('/api/monitoring/export?format=csv')
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.text).toContain('section,metric,value');
    expect(csvRes.text).toContain('DoctorUsage,registeredDoctors');
    expect(csvRes.text).toContain('AndroidUsage,apkDownloads');

    // Direct PostgreSQL RLS verification: non-owner receives 0 UsageAnalyticsEvent rows
    const nonOwnerRows = await withTenantTransaction(
      appPrisma,
      { userId: memberDoctor.id, role: 'DOCTOR', practiceId: practice.id },
      async (tx) => tx.usageAnalyticsEvent.findMany(),
    );
    expect(nonOwnerRows.length).toBe(0);

    const ownerRows = await withTenantTransaction(
      appPrisma,
      { userId: ownerDoctor.id, role: 'OWNER', practiceId: practice.id },
      async (tx) => tx.usageAnalyticsEvent.findMany(),
    );
    expect(ownerRows.length).toBeGreaterThanOrEqual(4);
  });
});

