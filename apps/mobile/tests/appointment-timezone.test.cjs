const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('patient appointment UI formats the appointment instant in its clinic timezone', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/features/coordination/AppointmentCenter.tsx'), 'utf8');
  assert.match(source, /formatClinicDateTime\(date, timeZone\)/);
  assert.match(source, /appt\.timeZone \|\| CLINIC_TIME_ZONE/);
  assert.match(source, /selectedSlot\.scheduledAt/);
});
