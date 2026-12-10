import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const DOCTOR_EMAIL = 'doctor.pilot@aarogyadamu.test';
const PATIENT_EMAIL = 'patient.pilot@aarogyadamu.test';
const OLD_DOCTOR_NAMES = ['Dr. Ananya Deshmukh', 'Dr. Ananya Deshmukh (Pilot)'];
const OLD_PATIENT_NAMES = ['Aarav Kulkarni', 'Aarav Kulkarni (Pilot)'];
const DOCTOR_NAME = 'Dr. Rupam Choudhary';
const PATIENT_NAME = 'Panu Mirge';

async function main() {
  const accounts = await prisma.user.findMany({
    where: { email: { in: [DOCTOR_EMAIL, PATIENT_EMAIL] } },
    select: {
      id: true,
      email: true,
      isClinician: true,
      isSyntheticDemo: true,
      profile: { select: { userId: true, fullName: true, primaryClinician: true } },
    },
  });

  if (accounts.length !== 2 || new Set(accounts.map((account) => account.email)).size !== 2) {
    throw new Error(`Refusing identity update: expected exactly two unique pilot accounts, found ${accounts.length}.`);
  }

  const doctor = accounts.find((account) => account.email === DOCTOR_EMAIL);
  const patient = accounts.find((account) => account.email === PATIENT_EMAIL);
  if (!doctor || !patient || !doctor.isClinician || patient.isClinician || !doctor.isSyntheticDemo || !patient.isSyntheticDemo) {
    throw new Error('Refusing identity update: exact pilot role/synthetic-account checks failed.');
  }

  const doctorProfileCount = await prisma.patientProfile.count({ where: { userId: doctor.id } });
  const patientProfileCount = await prisma.patientProfile.count({ where: { userId: patient.id } });
  if (doctorProfileCount !== 1 || patientProfileCount !== 1) {
    throw new Error(`Refusing identity update: expected one profile per account, found doctor=${doctorProfileCount}, patient=${patientProfileCount}.`);
  }

  const oldDoctorNameFilter = { in: OLD_DOCTOR_NAMES };
  const oldPatientNameFilter = { in: OLD_PATIENT_NAMES };
  const counts = {
    doctorProfile: await prisma.patientProfile.count({ where: { userId: doctor.id, fullName: oldDoctorNameFilter } }),
    patientProfile: await prisma.patientProfile.count({ where: { userId: patient.id, fullName: oldPatientNameFilter } }),
    patientClinician: await prisma.patientProfile.count({ where: { userId: patient.id, primaryClinician: oldDoctorNameFilter } }),
    consultationPreps: await prisma.consultationPrep.count({ where: { userId: patient.id, clinicianName: oldDoctorNameFilter } }),
    consultationNotes: await prisma.consultationNote.count({ where: { userId: patient.id, clinicianId: doctor.id, clinicianName: oldDoctorNameFilter } }),
  };

  const result = await prisma.$transaction(async (tx) => {
    const doctorProfile = await tx.patientProfile.update({ where: { userId: doctor.id }, data: { fullName: DOCTOR_NAME } });
    const patientProfile = await tx.patientProfile.update({
      where: { userId: patient.id },
      data: { fullName: PATIENT_NAME, primaryClinician: DOCTOR_NAME },
    });
    const consultationPreps = await tx.consultationPrep.updateMany({
      where: { userId: patient.id, clinicianName: oldDoctorNameFilter },
      data: { clinicianName: DOCTOR_NAME },
    });
    const consultationNotes = await tx.consultationNote.updateMany({
      where: { userId: patient.id, clinicianId: doctor.id, clinicianName: oldDoctorNameFilter },
      data: { clinicianName: DOCTOR_NAME },
    });
    return { doctorProfile, patientProfile, consultationPreps, consultationNotes };
  });

  const verified = await prisma.user.findMany({
    where: { email: { in: [DOCTOR_EMAIL, PATIENT_EMAIL] } },
    select: { id: true, email: true, profile: { select: { fullName: true, primaryClinician: true } } },
  });

  console.log(JSON.stringify({
    preservedAccountIds: { doctor: doctor.id, patient: patient.id },
    preflightAffected: counts,
    updated: {
      doctorProfile: result.doctorProfile.fullName,
      patientProfile: result.patientProfile.fullName,
      consultationPreps: result.consultationPreps.count,
      consultationNotes: result.consultationNotes.count,
    },
    verified,
  }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}).finally(async () => {
  await prisma.$disconnect();
});
