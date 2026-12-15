const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mobileFile = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('mobile monitoring uses SecureStore pseudonymous IDs without AsyncStorage and tracks required Android metrics', () => {
  const monitoring = mobileFile(path.join('src', 'api', 'monitoring.ts'));
  const client = mobileFile(path.join('src', 'api', 'client.ts'));
  const index = mobileFile(path.join('app', 'index.tsx'));
  const auth = mobileFile(path.join('app', '(auth)', 'auth.tsx'));
  const home = mobileFile(path.join('app', '(tabs)', 'index.tsx'));

  assert.doesNotMatch(monitoring, /AsyncStorage/);
  assert.match(monitoring, /SecureStore/);
  assert.match(monitoring, /FIRST_OPEN/);
  assert.match(monitoring, /APP_OPEN/);
  assert.match(monitoring, /STARTUP_TIMING/);
  assert.match(monitoring, /LOGIN_LATENCY/);
  assert.match(monitoring, /SYNC_SUCCESS/);
  assert.match(client, /'X-Client-Surface'/);
  assert.match(index, /trackAppStartupTelemetry/);
  assert.match(auth, /trackLoginLatency/);
  assert.match(home, /trackDashboardSyncSuccess/);
});

