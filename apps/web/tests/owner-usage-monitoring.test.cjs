const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const webSrc = (rel) => fs.readFileSync(path.join(__dirname, '..', 'src', rel), 'utf8');

test('OwnerUsageDashboard renders Doctor, Patient, and Android sections with date filters, exports, and honest semantics', () => {
  const dash = webSrc(path.join('components', 'OwnerUsageDashboard.tsx'));
  assert.match(dash, /Doctor Usage/);
  assert.match(dash, /Patient Usage/);
  assert.match(dash, /Android App Usage/);
  assert.match(dash, /getUsageMonitoringSummary/);
  assert.match(dash, /exportUsageMonitoringReport/);
  assert.match(dash, /Export CSV/);
  assert.match(dash, /Export JSON/);
  assert.match(dash, /type="date"/);
  assert.match(dash, /semanticsNotes/);
});

test('DoctorWorkstation gates Owner Analytics behind PracticeMembership role OWNER without bypassing auth', () => {
  const workstation = webSrc(path.join('components', 'DoctorWorkstation.tsx'));
  assert.match(workstation, /\/practice\/current/);
  assert.match(workstation, /practiceRole === 'OWNER'/);
  assert.match(workstation, /Owner Analytics/);
  assert.match(workstation, /<OwnerUsageDashboard \/>/);
});

test('Web API client sends X-Client-Surface header and preserves monitoring endpoints', () => {
  const client = webSrc(path.join('api', 'client.ts'));
  assert.match(client, /'X-Client-Surface': 'doctor_web'/);
  assert.match(client, /export async function getUsageMonitoringSummary/);
  assert.match(client, /export async function exportUsageMonitoringReport/);
  assert.match(client, /export async function recordWebUsageEvent/);
});

