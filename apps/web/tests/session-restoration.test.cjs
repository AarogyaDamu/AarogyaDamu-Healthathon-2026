const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../src/api/client.ts'), 'utf8')
  .replaceAll('import.meta', '__import_meta');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function storage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
  };
}

function setup(fetchImpl) {
  const events = [];
  const localStorage = storage();
  const sessionStorage = storage();
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    __import_meta: { env: {} },
    localStorage,
    sessionStorage,
    fetch: fetchImpl,
    window: { dispatchEvent: event => events.push(event.type) },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    AbortController,
    FormData,
    URL,
    setTimeout,
    clearTimeout,
  });
  return { client: exports, events, localStorage, sessionStorage };
}

const response = (status, body = {}) => ({
  status, ok: status >= 200 && status < 300,
  headers: { get: () => null },
  json: async () => body,
});

test('fresh visit never calls refresh or shows expiration', async () => {
  let calls = 0;
  const { client, events } = setup(async () => { calls++; return response(401); });
  assert.equal(await client.refreshAccessToken(), null);
  assert.equal(calls, 0);
  assert.deepEqual(events, []);
});

test('orphaned CSRF state is not treated as a prior authenticated session', async () => {
  const { client, events, sessionStorage } = setup(async () => response(401));
  sessionStorage.setItem('aarogyadamu_csrf_token', 'orphaned');
  assert.equal(await client.refreshAccessToken(), null);
  assert.deepEqual(events, []);
});

test('confirmed prior session receives an expiration notice on refresh 401', async () => {
  const { client, events, localStorage } = setup(async () => response(401));
  localStorage.setItem('aarogyadamu_session_active', 'true');
  assert.equal(await client.refreshAccessToken(), null);
  assert.deepEqual(events, ['aarogyadamu:session_expired']);
  assert.equal(localStorage.getItem('aarogyadamu_session_active'), null);
});

test('generic refresh 403 and network failure preserve session', async () => {
  for (const fetchImpl of [
    async () => response(403, { error: 'Permission denied' }),
    async () => { throw new Error('offline'); },
  ]) {
    const { client, events, localStorage } = setup(fetchImpl);
    localStorage.setItem('aarogyadamu_session_active', 'true');
    await assert.rejects(client.refreshAccessToken());
    assert.deepEqual(events, []);
    assert.equal(localStorage.getItem('aarogyadamu_session_active'), 'true');
  }
});

test('cookie refresh CSRF rejection clears a confirmed session', async () => {
  const { client, events, localStorage } = setup(async () =>
    response(403, { error: 'CSRF validation failed for cookie-based session refresh.' }));
  localStorage.setItem('aarogyadamu_session_active', 'true');
  assert.equal(await client.refreshAccessToken(), null);
  assert.deepEqual(events, ['aarogyadamu:session_expired']);
});

test('ordinary API 403 does not expire a session', async () => {
  const { client, events, localStorage } = setup(async () =>
    response(403, { error: 'Patient access denied' }));
  localStorage.setItem('aarogyadamu_session_active', 'true');
  await assert.rejects(client.apiFetch('/patient/other'), error => error.status === 403);
  assert.deepEqual(events, ['aarogyadamu:permission_denied']);
  assert.equal(localStorage.getItem('aarogyadamu_session_active'), 'true');
});
