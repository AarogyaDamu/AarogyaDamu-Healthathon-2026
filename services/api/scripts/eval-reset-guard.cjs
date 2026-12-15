#!/usr/bin/env node
/**
 * Positive safety guard for disposable evaluation synthetic dataset restoration.
 * Refuses production, development, healthathon, unverified remote targets,
 * superuser/BYPASSRLS roles for runtime operations, and prisma migrate reset flows.
 */

const {
  validateExpectedNeonEndpoint,
  normalizeNeonEndpointHost,
} = require('./hosted-db-guard.cjs');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const FORBIDDEN_DB_SUBSTRINGS = [
  'healthathon',
  'health_a_thon',
  'aarogyadamu_prod',
  'production',
  'aarogyadamu_dev',
  'development',
];

function assertSafeEvaluationTarget({
  env = process.env,
  databaseUrl,
  actualDatabaseName,
  actualRoleName,
  isSuperuser = false,
  hasBypassRls = false,
  resetTransient = false,
  confirmDisposableFlag = false,
} = {}) {
  const appEnv = (env.APP_ENV || '').trim().toLowerCase();
  const nodeEnv = (env.NODE_ENV || '').trim().toLowerCase();
  const isTestMode = appEnv === 'test' || (nodeEnv === 'test' && appEnv === 'development');

  if (appEnv === 'production') {
    throw new Error('Evaluation restore refused: APP_ENV=production is strictly prohibited.');
  }
  if (nodeEnv === 'production' && appEnv !== 'staging') {
    throw new Error('Evaluation restore refused: NODE_ENV=production requires APP_ENV=staging.');
  }
  if (!isTestMode && appEnv !== 'staging') {
    throw new Error(
      `Evaluation restore refused: requires APP_ENV='staging' or NODE_ENV='test' (APP_ENV='development'/'test'), got APP_ENV='${appEnv || 'unset'}', NODE_ENV='${nodeEnv || 'unset'}'.`,
    );
  }

  const rawUrl = (databaseUrl || env.DATABASE_URL || '').trim();
  if (!rawUrl) {
    throw new Error('Evaluation restore refused: DATABASE_URL is required.');
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Evaluation restore refused: DATABASE_URL is not a valid URL.');
  }

  if (!['postgresql:', 'postgres:'].includes(parsed.protocol)) {
    throw new Error('Evaluation restore refused: DATABASE_URL must use postgres: or postgresql:.');
  }

  const urlDbName = parsed.pathname.replace(/^\/+/, '').split('/')[0];
  const resolvedDbName = (actualDatabaseName || urlDbName || '').trim();
  if (!resolvedDbName) {
    throw new Error('Evaluation restore refused: target database name is empty.');
  }

  const lowerDb = resolvedDbName.toLowerCase();
  for (const forbidden of FORBIDDEN_DB_SUBSTRINGS) {
    if (lowerDb.includes(forbidden)) {
      throw new Error(`Evaluation restore refused: database '${resolvedDbName}' matches prohibited identifier '${forbidden}'.`);
    }
  }

  const expectedEvalDb = (env.EXPECTED_EVALUATION_DB || '').trim();
  if (expectedEvalDb && resolvedDbName !== expectedEvalDb) {
    throw new Error(
      `Evaluation restore refused: connected database '${resolvedDbName}' does not match EXPECTED_EVALUATION_DB '${expectedEvalDb}'.`,
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (isTestMode) {
    if (!LOCAL_HOSTS.has(host)) {
      throw new Error(`Evaluation restore refused: test mode requires a local host, got '${host}'.`);
    }
    if (!lowerDb.endsWith('_test')) {
      throw new Error(`Evaluation restore refused: test mode requires a '*_test' database, got '${resolvedDbName}'.`);
    }
  } else if (appEnv === 'staging') {
    const expectedNeon = validateExpectedNeonEndpoint(env.EXPECTED_NEON_ENDPOINT);
    const urlNeon = normalizeNeonEndpointHost(host);
    if (urlNeon.baseHost !== expectedNeon.baseHost) {
      throw new Error(
        `Evaluation restore refused: DATABASE_URL host '${host}' does not match EXPECTED_NEON_ENDPOINT '${expectedNeon.baseHost}'.`,
      );
    }
    if (!expectedEvalDb) {
      throw new Error(
        'Evaluation restore refused: APP_ENV=staging requires EXPECTED_EVALUATION_DB to positively confirm the database name.',
      );
    }
  }

  if (isSuperuser || hasBypassRls) {
    throw new Error(
      `Evaluation restore refused: role '${actualRoleName || 'unknown'}' has superuser or BYPASSRLS privileges.`,
    );
  }

  if (resetTransient && !confirmDisposableFlag && env.CONFIRM_DISPOSABLE_EVAL_RESET !== 'true') {
    throw new Error(
      'Evaluation transient reset refused: explicit --confirm-disposable-eval-reset confirmation flag is required.',
    );
  }

  return {
    appEnv,
    databaseName: resolvedDbName,
    host,
    roleName: actualRoleName || decodeURIComponent(parsed.username || ''),
    resetTransient: Boolean(resetTransient),
  };
}

module.exports = {
  assertSafeEvaluationTarget,
  FORBIDDEN_DB_SUBSTRINGS,
};

