const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

/**
 * Compile workspace TypeScript contracts inside EAS Build containers because
 * packages/contracts/dist is gitignored and excluded from EAS source archives.
 */
function main() {
  const cwd = process.cwd();
  const repoRoot = fs.existsSync(path.join(cwd, 'packages', 'contracts', 'package.json'))
    ? cwd
    : path.resolve(__dirname, '..', '..', '..');

  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  execFileSync(npmBin, ['run', 'build:contracts'], {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

main();
