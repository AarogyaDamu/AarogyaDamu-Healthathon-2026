const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const path = require('node:path');
const { assertSafeTestDatabase, validateDatabaseUrl } = require('./test-db-guard.cjs');

const rootDir = path.resolve(__dirname, '../../..');
const apiDir = path.resolve(__dirname, '..');
const token = crypto.randomBytes(32).toString('hex');
const configuredTestDatabaseUrl = process.env.AAROGYADAMU_TEST_DATABASE_URL ||
  'postgresql://aarogyadamu_app:AarogyaAppRuntime2026!@127.0.0.1:55432/aarogyadamu_test?schema=public&sslmode=disable';
const configuredMigrationDatabaseUrl = process.env.AAROGYADAMU_TEST_MIGRATION_DATABASE_URL ||
  'postgresql://aarogyadamu:local-audit-password@127.0.0.1:55432/aarogyadamu_test?schema=public&sslmode=disable';
const testDatabaseUrl = `${configuredTestDatabaseUrl}${configuredTestDatabaseUrl.includes('?') ? '&' : '?'}connection_limit=5&pool_timeout=60`;
const migrationDatabaseUrl = `${configuredMigrationDatabaseUrl}${configuredMigrationDatabaseUrl.includes('?') ? '&' : '?'}connection_limit=5&pool_timeout=60`;
const environment = {
  ...process.env,
  NODE_ENV: 'test',
  DATABASE_URL: testDatabaseUrl,
  AAROGYADAMU_TEST_ADMIN_DATABASE_URL: migrationDatabaseUrl,
  AAROGYADAMU_TEST_TOKEN: token,
  ALLOWED_ORIGINS: 'http://localhost:5173,http://localhost:8081',
  ENABLE_DEV_DEMO_MODE: 'false',
  ALLOW_DEMO_AUTH: 'false',
  JWT_SECRET: 'test-only-secret-that-is-long-enough-for-jwt-signing',
  RLS_CONTEXT_SECRET: 'aarogya_rls_signing_secret_super_secure_2026_production_key_minimum_32_chars',
  DOCTOR_INVITATION_SECRET: 'test-doctor-invitation-secret-long-enough',
  DOCTOR_INVITATION_ADMIN_KEY: 'test-admin-provisioning-key-that-is-long-enough',
  EMAIL_PROVIDER: 'disabled',
  RESEND_API_KEY: 'test-only-resend-api-key',
  EMAIL_FROM: 'security-test@aarogyadamu.local',
  WEB_APP_URL: 'http://localhost:5173',
  API_PUBLIC_URL: 'http://localhost:4000',
};
delete environment.ADMIN_DATABASE_URL;
delete environment.MIGRATION_DATABASE_URL;

function run(command, args, cwd = apiDir, env = environment) {
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}

assertSafeTestDatabase(environment);

const migrationEnvironment = { ...environment, DATABASE_URL: migrationDatabaseUrl };
assertSafeTestDatabase(migrationEnvironment);
run(process.execPath, [path.join(__dirname, 'prisma-command.cjs'), 'migrate', 'reset', '--force', '--skip-seed', '--skip-generate'], apiDir, migrationEnvironment);
const parsedTestUrl = new URL(testDatabaseUrl);
const parsedMigrationUrl = new URL(migrationDatabaseUrl);
const desiredAppRolePassword = parsedTestUrl.password ? decodeURIComponent(parsedTestUrl.password) : '';
if (parsedTestUrl.username === 'aarogyadamu_app' && desiredAppRolePassword) {
  environment.APP_RUNTIME_DB_PASSWORD = desiredAppRolePassword;
}
const ownerEnvironment = {
  ...environment,
  DATABASE_URL: migrationDatabaseUrl,
};
const allowRolePasswordSync = process.env.CI === 'true' || process.env.AAROGYADAMU_SYNC_TEST_ROLE_PASSWORD === 'true';
if (
  allowRolePasswordSync &&
  parsedTestUrl.username === 'aarogyadamu_app' &&
  desiredAppRolePassword &&
  desiredAppRolePassword !== 'AarogyaAppRuntime2026!'
) {
  // Re-validate both endpoints and ensure role synchronization stays strictly scoped to the same isolated local *_test target.
  const safeTestTarget = validateDatabaseUrl(testDatabaseUrl, 'AAROGYADAMU_TEST_DATABASE_URL');
  const safeMigrationTarget = validateDatabaseUrl(migrationDatabaseUrl, 'AAROGYADAMU_TEST_MIGRATION_DATABASE_URL');
  if (parsedTestUrl.host !== parsedMigrationUrl.host || safeTestTarget.databaseName !== safeMigrationTarget.databaseName) {
    throw new Error('Refusing test role password sync: test and migration URLs must target the same local *_test database instance.');
  }
  const syncRoleScript = [
    "const { PrismaClient } = require('@prisma/client');",
    'const prisma = new PrismaClient();',
    "const pwd = process.env.AAROGYADAMU_SYNC_APP_ROLE_PASSWORD || '';",
    "const escaped = pwd.replace(/'/g, \"''\");",
    "prisma.$executeRawUnsafe(\"ALTER ROLE aarogyadamu_app WITH PASSWORD '\" + escaped + \"'\")",
    '.then(() => prisma.$disconnect())',
    '.catch(async (err) => { console.error(err); await prisma.$disconnect(); process.exit(1); });',
  ].join(' ');
  run(process.execPath, ['-e', syncRoleScript], apiDir, {
    ...ownerEnvironment,
    AAROGYADAMU_SYNC_APP_ROLE_PASSWORD: desiredAppRolePassword,
  });
}
const userArgs = process.argv.slice(2);
const jestBin = path.join(rootDir, 'node_modules', 'jest', 'bin', 'jest.js');
if (userArgs.length > 0) {
  const onlyRestrictedIntegration =
    userArgs.length === 1 && userArgs[0].includes('doctor_patient_registration_integration');
  run(process.execPath, [jestBin, '--runInBand', '--detectOpenHandles', ...userArgs], apiDir, onlyRestrictedIntegration ? environment : ownerEnvironment);
} else {
  // 1) Run suites that seed fixtures with DATABASE_URL as test DB owner while testing aarogyadamu_app via APP_RUNTIME_DB_PASSWORD
  run(
    process.execPath,
    [jestBin, '--runInBand', '--detectOpenHandles', '--testPathIgnorePatterns', 'doctor_patient_registration_integration\\.test\\.ts$'],
    apiDir,
    ownerEnvironment,
  );
  // 2) Run strict restricted-role API integration acceptance with DATABASE_URL=aarogyadamu_app and AAROGYADAMU_TEST_ADMIN_DATABASE_URL=owner
  run(
    process.execPath,
    [jestBin, '--runInBand', '--detectOpenHandles', 'src/__tests__/doctor_patient_registration_integration.test.ts'],
    apiDir,
    environment,
  );
  // 3) Run root integration tests
  run(process.execPath, [path.join(rootDir, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'tests/integration/api.test.ts'], rootDir, ownerEnvironment);
}
