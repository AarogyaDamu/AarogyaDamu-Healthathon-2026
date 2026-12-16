const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CLINIC_TIME_ZONE, clinicLocalDateTimeToInstant, formatClinicDateTime } = require('../../../packages/contracts/dist/appointments.js');

test('doctor and patient applications display the same persisted appointment instant in the clinic timezone', () => {
  const doctorSource = fs.readFileSync(path.join(__dirname, '../src/components/DoctorAppointments.tsx'), 'utf8');
  const patientSource = fs.readFileSync(path.join(__dirname, '../../mobile/src/features/coordination/AppointmentCenter.tsx'), 'utf8');
  assert.match(doctorSource, /formatClinicDateTime\(scheduled, clinicTimeZone\)/);
  assert.match(doctorSource, /appt\.timeZone \|\| CLINIC_TIME_ZONE/);
  assert.match(patientSource, /formatClinicDateTime\(date, timeZone\)/);
  assert.match(patientSource, /appt\.timeZone \|\| CLINIC_TIME_ZONE/);

  const savedInstant = clinicLocalDateTimeToInstant('2026-12-09', '09:00', CLINIC_TIME_ZONE);
  assert.equal(savedInstant.toISOString(), '2026-12-09T03:30:00.000Z');
  const doctorDisplay = formatClinicDateTime(savedInstant, CLINIC_TIME_ZONE);
  const patientDisplay = formatClinicDateTime(savedInstant, CLINIC_TIME_ZONE);
  assert.equal(doctorDisplay, 'Wed, 9 Dec, 2026, 09:00 am');
  assert.equal(patientDisplay, doctorDisplay);
});
test('clinic-local time conversion handles daylight-saving gaps and repeated wall times', () => {
  assert.throws(() => clinicLocalDateTimeToInstant('2026-03-08', '02:30', 'America/New_York'), /does not exist/);
  assert.equal(
    clinicLocalDateTimeToInstant('2026-11-01', '01:30', 'America/New_York').toISOString(),
    '2026-11-01T05:30:00.000Z',
  );
});
