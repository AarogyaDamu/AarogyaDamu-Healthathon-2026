import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webSrc = (rel) => fs.readFileSync(path.join(__dirname, '..', 'src', rel), 'utf8');

test('web auth requests allow 65s cold-start timeout, surface slow notice at 2.5s, and avoid duplicate submits', () => {
  const apiClient = webSrc(path.join('api', 'client.ts'));
  const authPage = webSrc(path.join('pages', 'Auth.tsx'));

  assert.match(apiClient, /export const WEB_AUTH_TIMEOUT_MS = 65000;/);
  assert.match(apiClient, /const WEB_SLOW_REQUEST_NOTICE_MS = 2500;/);
  assert.match(apiClient, /\/auth\/login/);
  assert.match(apiClient, /\/auth\/refresh/);
  assert.match(apiClient, /\/auth\/me/);
  assert.match(apiClient, /resolveWebRequestTimeoutMs/);

  assert.match(authPage, /submittingRef\.current/);
  assert.match(authPage, /authError\.status === 408 \|\| authError\.status === 0/);
  assert.match(authPage, /slowAuthWait && busy/);
  assert.doesNotMatch(authPage, /15 seconds/);
});

test('doctor upload checks persisted document.id and patient Health page displays explicit Pending doctor review status and errors', () => {
  const doctorDash = webSrc(path.join('pages', 'DoctorDashboard.tsx'));
  const webHealth = webSrc(path.join('pages', 'Health.tsx'));

  assert.match(doctorDash, /if \(tempResponse\.savedToPatientRecord\)/);
  assert.match(doctorDash, /if \(!tempResponse\.document\?\.id\)/);
  assert.match(doctorDash, /Pending doctor review/);

  assert.match(webHealth, /Pending doctor review/);
  assert.match(webHealth, /Doctor Reviewed/);
  assert.match(webHealth, /Doctor: Needs Attention/);
  assert.match(webHealth, /documentsError/);
  assert.match(webHealth, /selectedDocForViewing\.hasOriginalFile === false/);
});

test('patient web Home and PDF summary contain zero hardcoded Ramesh or fabricated glucose fallbacks', () => {
  const home = webSrc(path.join('pages', 'Home.tsx'));
  const pdf = webSrc(path.join('utils', 'generateConsultationPdf.ts'));

  assert.doesNotMatch(home, /'Ramesh'|'134 mg\/dL'|'6\.3%'|'127 mg\/dL'|'Dr\. Rupam Choudhary \(Diabetologist\)'/);
  assert.doesNotMatch(pdf, /'Ramesh Deshmukh'|'Dr\. Rupam Choudhary \(Diabetologist\)'/);
});
