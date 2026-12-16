const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const dashboardSource = fs.readFileSync(
  path.join(__dirname, '../src/pages/DoctorDashboard.tsx'),
  'utf8'
);
const clientSource = fs.readFileSync(
  path.join(__dirname, '../src/api/client.ts'),
  'utf8'
);

test('DoctorDashboard exposes visible Register New Patient buttons in header and roster', () => {
  const matches = dashboardSource.match(/Register New Patient/g) || [];
  assert.ok(matches.length >= 3, 'Expected Register New Patient in header, roster, and modal heading');
  assert.ok(dashboardSource.includes('onClick={openRegisterPatientModal}'));
});

test('DoctorDashboard guided registration preserves UNKNOWN diagnosis and NULL diagnosisYear when omitted', () => {
  assert.ok(dashboardSource.includes("useState('UNKNOWN')"));
  assert.ok(dashboardSource.includes("const parsedYear = regDiagnosisYear.trim() ? Number(regDiagnosisYear.trim()) : null;"));
  assert.ok(dashboardSource.includes("diabetesType: regDiabetesType || 'UNKNOWN'"));
  assert.ok(dashboardSource.includes('diagnosisYear: parsedYear'));
  assert.ok(dashboardSource.includes('Clinic Onboarding &amp; Privacy Notice Acknowledged'));
  assert.ok(dashboardSource.includes('Review Registration Details'));
  assert.ok(dashboardSource.includes('Open Patient Profile'));
});

test('provisionClinicPatient sends structured onboarding payload to /practice/patients/provision', () => {
  assert.ok(clientSource.includes("return apiFetch('/practice/patients/provision'"));
  assert.ok(clientSource.includes('diagnosisYear?: number | null'));
  assert.ok(clientSource.includes('consentAcknowledged?: boolean'));
});

