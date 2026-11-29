const { spawnSync } = require('node:child_process');
const path = require('node:path');

const mobileDir = path.resolve(__dirname, '..');
const expoCli = require.resolve('expo/bin/cli');

const result = spawnSync(
  process.execPath,
  [expoCli, 'export', '--platform', 'web', '--clear'],
  {
    cwd: mobileDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      EXPO_NO_TELEMETRY: '1',
    },
  }
);

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 0);
