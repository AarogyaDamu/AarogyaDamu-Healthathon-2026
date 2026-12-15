const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const mobileDir = path.resolve(__dirname, '..');
const distIndexPath = path.join(mobileDir, 'dist', 'index.html');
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
if ((result.status ?? 0) !== 0) {
  process.exit(result.status ?? 1);
}

// Enhance single-page Expo web shell with PWA manifest & Apple Web App installation metadata
if (fs.existsSync(distIndexPath)) {
  let html = fs.readFileSync(distIndexPath, 'utf8');
  if (/<title>[\s\S]*?<\/title>/i.test(html)) {
    html = html.replace(/<title>[\s\S]*?<\/title>/i, '<title>Diabetes Care — Your Personal Diabetes Management Companion</title>');
  }
  if (!html.includes('rel="manifest"')) {
    const pwaTags = [
      '  <meta name="theme-color" content="#004D4D" />',
      '  <meta name="description" content="Diabetes Care — Your Personal Diabetes Management Companion for glucose tracking, medications, and clinician coordination." />',
      '  <meta name="mobile-web-app-capable" content="yes" />',
      '  <meta name="apple-mobile-web-app-capable" content="yes" />',
      '  <meta name="apple-mobile-web-app-status-bar-style" content="default" />',
      '  <meta name="apple-mobile-web-app-title" content="Diabetes Care" />',
      '  <link rel="icon" type="image/png" href="/icons/icon-192.png" />',
      '  <link rel="manifest" href="/manifest.json" />',
      '  <link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png" />',
    ].join('\n');
    html = html.replace('</head>', `${pwaTags}\n</head>`);
  }
  fs.writeFileSync(distIndexPath, html, 'utf8');
}

process.exit(0);
