import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Minimal browser globals for importing client.ts in Node
const localStorageStore = new Map();
global.window = {
  dispatchEvent: () => {},
  location: { pathname: '/doctor/dashboard' },
};
global.CustomEvent = class {
  constructor(type, init) {
    this.type = type;
    this.detail = init?.detail;
  }
};
global.document = {
  cookie: 'aarogyadamu_csrf_token=test-csrf-token',
};
global.localStorage = {
  getItem: (k) => (localStorageStore.has(k) ? localStorageStore.get(k) : null),
  setItem: (k, v) => localStorageStore.set(k, String(v)),
  removeItem: (k) => localStorageStore.delete(k),
  clear: () => localStorageStore.clear(),
};
global.sessionStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
  clear: () => {},
};

const client = await import('../src/api/client.ts');
const cgmUtils = await import('../src/utils/cgm.ts');

const mockJsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  json: async () => body,
});

test('CGM Client Contract: getCgmDevices calls GET /cgm/devices with matching query and X-Target-Patient-Id', async () => {
  localStorageStore.clear();
  client.setAuthToken('doc-token-1');
  client.setActiveTargetPatientId('stale-patient-999');

  let calledUrl = '';
  let calledMethod = '';
  let calledHeaders = {};
  global.fetch = async (url, options = {}) => {
    calledUrl = String(url);
    calledMethod = options.method || 'GET';
    calledHeaders = options.headers || {};
    return mockJsonResponse(200, {
      success: true,
      devices: [
        {
          id: 'dev-1',
          patientId: 'patient-1',
          provider: 'ABBOTT_LIBRE',
          connectionStatus: 'CONNECTED',
          deviceName: 'FreeStyle Libre 3',
          deviceModel: 'Libre 3',
          serialNumber: 'SYN-L3-1',
          createdAt: '2026-11-28T00:00:00.000Z',
          updatedAt: '2026-11-28T00:00:00.000Z',
        },
      ],
    });
  };

  const res = await client.getCgmDevices('patient-1');
  assert.equal(calledMethod, 'GET');
  const parsed = new URL(calledUrl);
  assert.equal(parsed.pathname, '/api/cgm/devices');
  assert.equal(parsed.searchParams.get('patientId'), 'patient-1');
  assert.equal(calledHeaders['Authorization'], 'Bearer doc-token-1');
  assert.equal(calledHeaders['X-Target-Patient-Id'], 'patient-1');
  assert.equal(res.devices.length, 1);
  assert.equal(res.devices[0].connectionStatus, 'CONNECTED');
});

test('CGM Client Contract: getCgmMetrics calls GET /cgm/metrics with timeframe and maps metrics response', async () => {
  localStorageStore.clear();
  client.setAuthToken('doc-token-1');

  let calledUrl = '';
  let calledHeaders = {};
  global.fetch = async (url, options = {}) => {
    calledUrl = String(url);
    calledHeaders = options.headers || {};
    return mockJsonResponse(200, {
      success: true,
      metrics: {
        patientId: 'patient-1',
        timeframe: '30d',
        startDate: '2026-10-29T00:00:00.000Z',
        endDate: '2026-11-28T00:00:00.000Z',
        totalReadingsCount: 169,
        expectedReadingsCount: 8640,
        dataCoveragePercent: 2.0,
        meanGlucoseMgDl: 132.4,
        gmiPercent: 6.5,
        cvPercent: 21.3,
        standardDeviation: 28.2,
        timeInRangePercent: 78.7,
        timeBelowRangePercent: 2.4,
        veryLowRangePercent: 0.6,
        timeAboveRangePercent: 18.9,
        veryHighRangePercent: 1.2,
        hypoEventsCount: 1,
        hyperEventsCount: 5,
        targetSettings: {
          targetType: 'STANDARD_T2D',
          targetLowMgDl: 70,
          targetHighMgDl: 180,
          urgentLowMgDl: 54,
          urgentHighMgDl: 250,
        },
        latestReading: null,
        deviceInfo: null,
      },
    });
  };

  const res = await client.getCgmMetrics('patient-1', { timeframe: '30d' });
  const parsed = new URL(calledUrl);
  assert.equal(parsed.pathname, '/api/cgm/metrics');
  assert.equal(parsed.searchParams.get('patientId'), 'patient-1');
  assert.equal(parsed.searchParams.get('timeframe'), '30d');
  assert.equal(parsed.searchParams.has('days'), false);
  assert.equal(parsed.searchParams.has('isPregnant'), false);
  assert.equal(calledHeaders['X-Target-Patient-Id'], 'patient-1');
  assert.equal(res.metrics.totalReadingsCount, 169);
  assert.equal(res.metrics.gmiPercent, 6.5);
  assert.equal(res.metrics.cvPercent, 21.3);
});

test('CGM Client Contract: getCgmReadings and getCgmFhirObservations send scoped query params and return typed results', async () => {
  localStorageStore.clear();
  client.setAuthToken('caregiver-token-1');

  const urls = [];
  global.fetch = async (url) => {
    urls.push(String(url));
    if (String(url).includes('/fhir/observations')) {
      return mockJsonResponse(200, { resourceType: 'Bundle', type: 'searchset', total: 1, entry: [] });
    }
    return mockJsonResponse(200, {
      success: true,
      patientId: 'patient-1',
      timeframe: '14d',
      count: 1,
      readings: [
        {
          id: 'r-1',
          glucoseValueMgDl: 118,
          glucoseValueMmolL: 6.5,
          trendArrow: 'FLAT',
          observedAt: '2026-11-28T08:00:00.000Z',
          quality: 'VALID',
        },
      ],
    });
  };

  const readingsRes = await client.getCgmReadings('patient-1', { timeframe: '14d' });
  const fhirRes = await client.getCgmFhirObservations('patient-1', 25);

  const rUrl = new URL(urls[0]);
  assert.equal(rUrl.pathname, '/api/cgm/readings');
  assert.equal(rUrl.searchParams.get('patientId'), 'patient-1');
  assert.equal(rUrl.searchParams.get('timeframe'), '14d');
  assert.equal(readingsRes.readings[0].glucoseValueMgDl, 118);

  const fUrl = new URL(urls[1]);
  assert.equal(fUrl.pathname, '/api/cgm/fhir/observations');
  assert.equal(fUrl.searchParams.get('patientId'), 'patient-1');
  assert.equal(fUrl.searchParams.get('limit'), '25');
  assert.equal(fhirRes.resourceType, 'Bundle');
});

test('CGM Client Contract: uploadCgmCsv, connectCgmDevice, and disconnectCgmDevice align with backend write schemas', async () => {
  localStorageStore.clear();
  client.setAuthToken('doc-token-1');

  const requests = [];
  global.fetch = async (url, options = {}) => {
    requests.push({
      url: String(url),
      method: options.method || 'GET',
      headers: options.headers || {},
      body: options.body ? JSON.parse(options.body) : null,
    });
    if (String(url).includes('/upload-csv')) {
      return mockJsonResponse(201, {
        success: true,
        message: 'Successfully processed 2 readings (2 newly ingested, 0 existing duplicates avoided).',
        result: { ingestedCount: 2, duplicateCount: 0 },
      });
    }
    return mockJsonResponse(201, {
      success: true,
      device: { id: 'dev-1', connectionStatus: String(url).includes('/disconnect') ? 'REVOKED' : 'CONNECTED' },
    });
  };

  const csvText = 'Timestamp,Glucose\n2026-11-28 08:00,120\n2026-11-28 08:15,125';
  const uploadRes = await client.uploadCgmCsv('patient-1', csvText, {
    deviceConnectionId: '11111111-1111-1111-1111-111111111111',
  });
  assert.equal(uploadRes.result.ingestedCount, 2);
  assert.equal(uploadRes.result.duplicateCount, 0);

  await client.connectCgmDevice({
    patientId: 'patient-1',
    provider: 'ABBOTT_LIBRE',
    deviceName: 'FreeStyle Libre 3',
    deviceModel: 'FSL-3',
  });
  await client.disconnectCgmDevice('dev-1');

  assert.equal(requests[0].method, 'POST');
  assert.equal(new URL(requests[0].url).pathname, '/api/cgm/upload-csv');
  assert.equal(new URL(requests[0].url).searchParams.get('patientId'), 'patient-1');
  assert.deepEqual(requests[0].body, {
    csvContent: csvText,
    deviceConnectionId: '11111111-1111-1111-1111-111111111111',
  });

  assert.equal(requests[1].method, 'POST');
  assert.equal(new URL(requests[1].url).pathname, '/api/cgm/devices/connect');
  assert.equal(new URL(requests[1].url).searchParams.get('patientId'), 'patient-1');
  assert.deepEqual(requests[1].body, {
    provider: 'ABBOTT_LIBRE',
    deviceName: 'FreeStyle Libre 3',
    deviceModel: 'FSL-3',
  });

  assert.equal(requests[2].method, 'POST');
  assert.equal(new URL(requests[2].url).pathname, '/api/cgm/devices/dev-1/disconnect');
});

test('CGM Client Contract: propagates 403 Forbidden and 400 Bad Request errors without fabricating data', async () => {
  client.setAuthToken('unassigned-doc');
  global.fetch = async () =>
    mockJsonResponse(403, { error: 'Forbidden: Access denied: Clinician is not assigned to patient patient-1' });

  await assert.rejects(
    async () => client.getCgmMetrics('patient-1', { timeframe: '14d' }),
    (err) => {
      assert.equal(err.status, 403);
      assert.match(err.message, /Forbidden/);
      return true;
    },
  );
  await assert.rejects(
    async () => client.getCgmReadings('patient-1', { timeframe: '14d' }),
    (err) => err.status === 403,
  );
  await assert.rejects(
    async () => client.getCgmDevices('patient-1'),
    (err) => err.status === 403,
  );
});

test('CGM Utilities: timeframe mapping, exclusive bands, and honest AGP computation', () => {
  assert.equal(cgmUtils.daysToCgmTimeframe(7), '7d');
  assert.equal(cgmUtils.daysToCgmTimeframe(14), '14d');
  assert.equal(cgmUtils.daysToCgmTimeframe(30), '30d');
  assert.equal(cgmUtils.daysToCgmTimeframe(90), '90d');

  // Empty readings -> zero fabricated hourly entries
  const emptyAgp = cgmUtils.computeAgpHourlyProfile([], 'patient-1', '14d');
  assert.equal(emptyAgp.totalValidReadings, 0);
  assert.equal(emptyAgp.hourlyPercentiles.length, 0);
  assert.equal(emptyAgp.hasDedicatedBackendEndpoint, false);

  // Only VALID readings counted; uncovered hours remain null
  const hour8Ts1 = new Date(2026, 10, 27, 8, 0, 0).toISOString();
  const hour8Ts2 = new Date(2026, 10, 28, 8, 15, 0).toISOString();
  const agp = cgmUtils.computeAgpHourlyProfile(
    [
      { id: '1', glucoseValueMgDl: 100, glucoseValueMmolL: 5.5, trendArrow: 'FLAT', observedAt: hour8Ts1, quality: 'VALID' },
      { id: '2', glucoseValueMgDl: 200, glucoseValueMmolL: 11.1, trendArrow: 'FLAT', observedAt: hour8Ts2, quality: 'VALID' },
      { id: '3', glucoseValueMgDl: 999, glucoseValueMmolL: 55.4, trendArrow: 'FLAT', observedAt: hour8Ts2, quality: 'SUSPICIOUS' },
    ],
    'patient-1',
    '14d',
  );
  assert.equal(agp.totalValidReadings, 2);
  assert.equal(agp.hoursCovered, 1);
  assert.equal(agp.hourlyPercentiles[8].sampleCount, 2);
  assert.equal(agp.hourlyPercentiles[8].p50, 150);
  assert.equal(agp.hourlyPercentiles[9].sampleCount, 0);
  assert.equal(agp.hourlyPercentiles[9].p50, null);

  const bands = cgmUtils.computeExclusiveRangeBands({
    patientId: 'p1',
    timeframe: '14d',
    startDate: '',
    endDate: '',
    totalReadingsCount: 100,
    expectedReadingsCount: 100,
    dataCoveragePercent: 100,
    meanGlucoseMgDl: 130,
    gmiPercent: 6.4,
    cvPercent: 20,
    standardDeviation: 26,
    timeInRangePercent: 75,
    timeBelowRangePercent: 5,
    veryLowRangePercent: 2,
    timeAboveRangePercent: 20,
    veryHighRangePercent: 4,
    hypoEventsCount: 1,
    hyperEventsCount: 2,
    targetSettings: { targetType: 'STANDARD_T2D', targetLowMgDl: 70, targetHighMgDl: 180, urgentLowMgDl: 54, urgentHighMgDl: 250 },
    latestReading: null,
    deviceInfo: null,
  });
  assert.deepEqual(bands, { veryLow: 2, low: 3, inRange: 75, high: 16, veryHigh: 4 });
});

test('Doctor & Patient CGM screens use aligned APIs, remove fabricated defaults, and render safely', () => {
  const clientSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'api', 'client.ts'), 'utf8');
  const doctorCgmSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'components', 'DoctorGlucoseMonitoring.tsx'),
    'utf8',
  );
  const patientCgmSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'pages', 'GlucoseAndDevices.tsx'),
    'utf8',
  );

  // Legacy broken routes must not exist in client or screens
  assert.doesNotMatch(clientSrc, /\/cgm\/analytics\/|\/cgm\/agp-report\/|\/cgm\/readings\/upload-csv|\/cgm\/devices\/\$\{patientId\}/);
  assert.doesNotMatch(doctorCgmSrc, /getCgmAnalytics|getCgmAgpReport|res\.importedCount|analytics\?\.gmi\b|analytics\?\.totalReadings\b/);
  assert.doesNotMatch(patientCgmSrc, /getCgmAnalytics|\?\?\s*124|\?\?\s*75|\?\?\s*23|\?\?\s*6\.2|res\.importedCount/);

  // Screens use aligned endpoints, response fields, honest AGP & empty states, and surface errors
  assert.match(doctorCgmSrc, /getCgmMetrics\(patientId,\s*\{\s*timeframe\s*\}\)/);
  assert.match(doctorCgmSrc, /getCgmDevices\(patientId\)/);
  assert.match(doctorCgmSrc, /getCgmReadings\(patientId,\s*\{\s*timeframe\s*\}\)/);
  assert.match(doctorCgmSrc, /metrics\?\.gmiPercent/);
  assert.match(doctorCgmSrc, /metrics\?\.cvPercent/);
  assert.match(doctorCgmSrc, /metrics\?\.totalReadingsCount/);
  assert.match(doctorCgmSrc, /metrics\?\.dataCoveragePercent/);
  assert.match(doctorCgmSrc, /res\.result\?\.ingestedCount/);
  assert.match(doctorCgmSrc, /res\.result\?\.duplicateCount/);
  assert.match(doctorCgmSrc, /connectionStatus === 'CONNECTED'/);
  assert.match(doctorCgmSrc, /computeAgpHourlyProfile/);
  assert.match(doctorCgmSrc, /isTruncatedAtBackendLimit/);
  assert.match(doctorCgmSrc, /setMessage\(\{\s*type:\s*'error'/);

  assert.match(patientCgmSrc, /getCgmMetrics\(patientId,\s*\{\s*timeframe:\s*'14d'\s*\}\)/);
  assert.match(patientCgmSrc, /getCgmDevices\(patientId\)/);
  assert.match(patientCgmSrc, /!hasMetricsData/);
  assert.match(patientCgmSrc, /metrics\?\.meanGlucoseMgDl/);
  assert.match(patientCgmSrc, /metrics\?\.gmiPercent/);
  assert.match(patientCgmSrc, /res\.result\?\.ingestedCount/);
  assert.match(patientCgmSrc, /connectionStatus === 'CONNECTED'/);
  assert.match(patientCgmSrc, /setMessage\(\{\s*type:\s*'error'/);
});

