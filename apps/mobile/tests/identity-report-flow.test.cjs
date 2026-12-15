const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mobileFile = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('mobile client uses 65s cold-start timeout and separates 408/network failures from credential rejection', () => {
  const client = mobileFile(path.join('src', 'api', 'client.ts'));
  const auth = mobileFile(path.join('app', '(auth)', 'auth.tsx'));

  assert.match(client, /MOBILE_COLD_START_TIMEOUT_MS = 65000/);
  assert.match(auth, /submittingRef\.current/);
  assert.match(auth, /e\.status === 408 \|\| e\.status === 0/);
  assert.match(auth, /slowConnecting/);
});

test('mobile patient screens do not fall back to fake demo names, clinicians, or hardcoded email', () => {
  const profile = mobileFile(path.join('app', '(tabs)', 'profile.tsx'));
  const personalProfile = mobileFile(path.join('app', '(auth)', 'personal-profile.tsx'));
  const home = mobileFile(path.join('app', '(tabs)', 'index.tsx'));

  for (const forbidden of [
    'Pranav Mirage',
    'Maya Mirage',
    'patient@aarogyadamu.in',
    'Dr. Sneha Kulkarni',
  ]) {
    assert.equal(profile.includes(forbidden), false, `profile.tsx should not contain ${forbidden}`);
  }
  assert.equal(personalProfile.includes('Pranav Mirage'), false);
  assert.equal(home.includes('Dr. Rupam Choudhary (Diabetologist)'), false);
  assert.match(profile, /profileError/);
  assert.match(profile, /\/auth\/me/);
});

test('mobile Health Vault surfaces report errors, shows Pending doctor review, and handles scrubbed binary files', () => {
  const health = mobileFile(path.join('app', '(tabs)', 'health.tsx'));
  const client = mobileFile(path.join('src', 'api', 'client.ts'));

  assert.match(health, /Pending doctor review/);
  assert.match(health, /reportsError/);
  assert.match(health, /selectedReportForReview\?\.hasOriginalFile === false/);
  assert.match(health, /\/prescriptions\/\$\{encodeURIComponent\(prescriptionId\)\}\/pdf/);
  assert.match(health, /Prescription PDF/);
  assert.match(client, /responseType\?: 'json' \| 'blob'/);
  assert.match(client, /responseType === 'blob'.*response\.blob\(\)/s);
});

