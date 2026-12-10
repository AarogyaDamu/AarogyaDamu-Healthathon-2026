#!/usr/bin/env node
/**
 * Idempotent synthetic clinic seeder for the zero-cost Local Pilot.
 * Refuses to run outside local development or against any non-local database.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const apiDir = path.join(root, 'services/api');
const pilotEnvPath = path.join(apiDir, '.env.local-pilot');
const logsDir = path.join(apiDir, 'logs');
const credsPath = path.join(logsDir, 'local-pilot-credentials.txt');

if (!fs.existsSync(pilotEnvPath)) {
  throw new Error('Missing services/api/.env.local-pilot. Run local pilot setup first.');
}
const pilotEnv = {};
for (const line of fs.readFileSync(pilotEnvPath, 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
  if (m) pilotEnv[m[1]] = m[2].trim();
}

if (
  process.env.NODE_ENV === 'production' ||
  pilotEnv.NODE_ENV !== 'development' ||
  pilotEnv.APP_ENV !== 'development'
) {
  throw new Error('Refusing local pilot seed: strictly restricted to local development.');
}

const adminDbUrl = new URL(pilotEnv.ADMIN_DATABASE_URL || pilotEnv.MIGRATION_DATABASE_URL || '');
if (
  !['127.0.0.1', 'localhost', '::1'].includes(adminDbUrl.hostname) ||
  adminDbUrl.pathname !== '/aarogyadamu_local_pilot'
) {
  throw new Error(`Refusing local pilot seed against unexpected database target: ${adminDbUrl.hostname}${adminDbUrl.pathname}`);
}
// Windows local PostgreSQL does not have TLS credentials. Keep this override
// strictly scoped to the loopback-only pilot target validated above.
adminDbUrl.searchParams.set('sslmode', 'disable');

const bcrypt = require(require.resolve('bcryptjs', { paths: [apiDir, root] }));
const { PrismaClient } = require(require.resolve('@prisma/client', { paths: [apiDir, root] }));

function getOrCreateOperatorPassword() {
  if (process.env.LOCAL_PILOT_SEED_PASSWORD) {
    return process.env.LOCAL_PILOT_SEED_PASSWORD;
  }
  if (fs.existsSync(credsPath)) {
    const match = fs.readFileSync(credsPath, 'utf8').match(/^Password:\s*(.+)$/m);
    if (match && match[1]) return match[1].trim();
  }
  return `Pilot#${crypto.randomBytes(6).toString('hex')}!`;
}

async function seed() {
  const prisma = new PrismaClient({ datasources: { db: { url: adminDbUrl.toString() } } });
  const operatorPassword = getOrCreateOperatorPassword();
  const passwordHash = await bcrypt.hash(operatorPassword, 10);

  try {
    const owner = await prisma.user.upsert({
      where: { email: 'owner.pilot@aarogyadamu.test' },
      update: { passwordHash, isClinician: true, isSyntheticDemo: true, isActive: true },
      create: {
        email: 'owner.pilot@aarogyadamu.test',
        passwordHash,
        isClinician: true,
        isSyntheticDemo: true,
        isActive: true,
      },
    });

    const doctor = await prisma.user.upsert({
      where: { email: 'doctor.pilot@aarogyadamu.test' },
      update: { passwordHash, isClinician: true, isSyntheticDemo: true, isActive: true },
      create: {
        email: 'doctor.pilot@aarogyadamu.test',
        passwordHash,
        isClinician: true,
        isSyntheticDemo: true,
        isActive: true,
      },
    });

    const receptionist = await prisma.user.upsert({
      where: { email: 'reception.pilot@aarogyadamu.test' },
      update: { passwordHash, isClinician: true, isSyntheticDemo: true, isActive: true },
      create: {
        email: 'reception.pilot@aarogyadamu.test',
        passwordHash,
        isClinician: true,
        isSyntheticDemo: true,
        isActive: true,
      },
    });

    const patient = await prisma.user.upsert({
      where: { email: 'patient.pilot@aarogyadamu.test' },
      update: { passwordHash, isClinician: false, isSyntheticDemo: true, isActive: true },
      create: {
        email: 'patient.pilot@aarogyadamu.test',
        passwordHash,
        isClinician: false,
        isSyntheticDemo: true,
        isActive: true,
      },
    });

    const caregiver = await prisma.user.upsert({
      where: { email: 'caregiver.pilot@aarogyadamu.test' },
      update: { passwordHash, isClinician: false, isSyntheticDemo: true, isActive: true },
      create: {
        email: 'caregiver.pilot@aarogyadamu.test',
        passwordHash,
        isClinician: false,
        isSyntheticDemo: true,
        isActive: true,
      },
    });

    await prisma.patientProfile.upsert({
      where: { userId: owner.id },
      update: { fullName: 'Pilot Clinic Owner' },
      create: { userId: owner.id, fullName: 'Pilot Clinic Owner' },
    });

    await prisma.patientProfile.upsert({
      where: { userId: doctor.id },
      update: { fullName: 'Dr. Rupam Choudhary' },
      create: { userId: doctor.id, fullName: 'Dr. Rupam Choudhary' },
    });

    await prisma.patientProfile.upsert({
      where: { userId: receptionist.id },
      update: { fullName: 'Pilot Front Desk' },
      create: { userId: receptionist.id, fullName: 'Pilot Front Desk' },
    });

    await prisma.patientProfile.upsert({
      where: { userId: patient.id },
      update: {
        fullName: 'Panu Mirge',
        diabetesType: 'TYPE_2',
        diagnosisYear: 2021,
        primaryClinician: 'Dr. Rupam Choudhary',
        knownAllergies: 'None documented (Synthetic)',
      },
      create: {
        userId: patient.id,
        fullName: 'Panu Mirge',
        diabetesType: 'TYPE_2',
        diagnosisYear: 2021,
        primaryClinician: 'Dr. Rupam Choudhary',
        knownAllergies: 'None documented (Synthetic)',
      },
    });

    await prisma.patientProfile.upsert({
      where: { userId: caregiver.id },
      update: { fullName: 'Meera Kulkarni (Pilot Caregiver)' },
      create: { userId: caregiver.id, fullName: 'Meera Kulkarni (Pilot Caregiver)' },
    });

    const facilityPayload = JSON.stringify({
      workingHours: [
        { day: 'MON', isOpen: true, openTime: '09:00', closeTime: '18:00' },
        { day: 'TUE', isOpen: true, openTime: '09:00', closeTime: '18:00' },
        { day: 'WED', isOpen: true, openTime: '09:00', closeTime: '18:00' },
        { day: 'THU', isOpen: true, openTime: '09:00', closeTime: '18:00' },
        { day: 'FRI', isOpen: true, openTime: '09:00', closeTime: '18:00' },
        { day: 'SAT', isOpen: true, openTime: '09:00', closeTime: '14:00' },
      ],
      facilities: [
        {
          id: 'fac-pilot-1',
          name: 'Local Pilot Main Wing',
          address: '100 Synthetic Pilot Way',
          city: 'Pune',
          state: 'Maharashtra',
          postalCode: '411001',
          phone: '+91-00000-00001',
          isPrimary: true,
        },
      ],
    });

    const practice = await prisma.practice.upsert({
      where: { slug: 'local-pilot-diabetes-clinic' },
      update: {
        name: 'Local Pilot Diabetes Clinic',
        registrationNumber: 'PILOT-SYNTH-2026-001',
        council: 'Synthetic Pilot Registry',
        specialty: 'Diabetology & Metabolic Care',
        address: '100 Synthetic Pilot Way',
        city: 'Pune',
        state: 'Maharashtra',
        postalCode: '411001',
        phone: '+91-00000-00001',
        workingHoursJson: facilityPayload,
      },
      create: {
        name: 'Local Pilot Diabetes Clinic',
        slug: 'local-pilot-diabetes-clinic',
        registrationNumber: 'PILOT-SYNTH-2026-001',
        council: 'Synthetic Pilot Registry',
        specialty: 'Diabetology & Metabolic Care',
        address: '100 Synthetic Pilot Way',
        city: 'Pune',
        state: 'Maharashtra',
        postalCode: '411001',
        phone: '+91-00000-00001',
        workingHoursJson: facilityPayload,
      },
    });

    for (const [userId, role] of [
      [owner.id, 'OWNER'],
      [doctor.id, 'DOCTOR'],
      [receptionist.id, 'RECEPTIONIST'],
    ]) {
      await prisma.practiceMembership.upsert({
        where: { practiceId_userId: { practiceId: practice.id, userId } },
        update: { role, isActive: true },
        create: { practiceId: practice.id, userId, role, isActive: true },
      });
    }

    await prisma.doctorPatientAssignment.upsert({
      where: { doctorId_patientId: { doctorId: doctor.id, patientId: patient.id } },
      update: { status: 'ACTIVE', activatedAt: new Date(), endedAt: null },
      create: {
        doctorId: doctor.id,
        patientId: patient.id,
        status: 'ACTIVE',
        activatedAt: new Date(),
      },
    });

    const activeGrantKey = `${patient.id}:caregiver.pilot@aarogyadamu.test`;
    const permissionsJson = JSON.stringify([
      'VIEW_OBSERVATIONS',
      'VIEW_TASKS',
      'COMPLETE_TASKS',
      'VIEW_MEDICATIONS',
      'VIEW_CARE_PLAN',
    ]);
    await prisma.caregiverConsent.upsert({
      where: { activeGrantKey },
      update: {
        caregiverName: 'Meera Kulkarni (Pilot Caregiver)',
        relationship: 'Spouse (Synthetic)',
        status: 'ACTIVE',
        permissions: permissionsJson,
        acceptedAt: new Date(),
      },
      create: {
        patientId: patient.id,
        caregiverEmail: 'caregiver.pilot@aarogyadamu.test',
        activeGrantKey,
        caregiverName: 'Meera Kulkarni (Pilot Caregiver)',
        relationship: 'Spouse (Synthetic)',
        status: 'ACTIVE',
        permissions: permissionsJson,
        acceptedAt: new Date(),
      },
    });

    fs.mkdirSync(logsDir, { recursive: true });
    fs.writeFileSync(
      credsPath,
      [
        'AarogyaDamu Local Pilot — Synthetic Test Accounts (LOCAL ONLY)',
        '============================================================',
        `Clinic: Local Pilot Diabetes Clinic (slug: local-pilot-diabetes-clinic)`,
        `Password: ${operatorPassword}`,
        '',
        'Accounts:',
        '- Clinic Owner:  owner.pilot@aarogyadamu.test',
        '- Doctor:        doctor.pilot@aarogyadamu.test',
        '- Receptionist:  reception.pilot@aarogyadamu.test',
        '- Patient:       patient.pilot@aarogyadamu.test',
        '- Caregiver:     caregiver.pilot@aarogyadamu.test',
      ].join('\n') + '\n',
      'utf8'
    );

    console.log('LOCAL_PILOT_SEEDED=true');
    console.log(`CREDENTIALS_FILE=${credsPath}`);
  } finally {
    await prisma.$disconnect();
  }
}

seed().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
