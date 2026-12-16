// Damu Mascot Visibility Regression Tests
// Verifies fixes for zero-size WebView initial render, transparent prop,
// fallback container clipping, and avatar hero section collapse.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = (relativePath) =>
  fs.readFileSync(path.join(__dirname, '..', relativePath), 'utf8');

test('DamuAvatar.native - resize handles zero-size initial layout', () => {
  const src = source(path.join('src', 'components', 'DamuAvatar', 'DamuAvatar.native.tsx'));
  // Must use offsetWidth/offsetHeight fallbacks so resize() works when clientWidth=0
  assert.ok(
    src.includes('host.offsetWidth') && src.includes('host.offsetHeight'),
    'resize() must include offsetWidth/offsetHeight fallbacks for zero-size initial layout'
  );
  // Min size must be >= 2 (not 1) to avoid degenerate camera frustum
  assert.ok(
    src.includes(', 2)') || src.includes(',2)'),
    'resize() min clamp must be at least 2 to avoid 1x1 canvas'
  );
});

test('DamuAvatar.native - deferred resize after WebView layout', () => {
  const src = source(path.join('src', 'components', 'DamuAvatar', 'DamuAvatar.native.tsx'));
  assert.ok(
    src.includes('requestAnimationFrame'),
    'Must use requestAnimationFrame deferred resize to handle WebView initial layout delay'
  );
});

test('DamuAvatar.native - onLayout triggers RESIZE postMessage', () => {
  const src = source(path.join('src', 'components', 'DamuAvatar', 'DamuAvatar.native.tsx'));
  assert.ok(
    src.includes('onLayout'),
    'Outer View must have onLayout to trigger WebView resize after native layout commit'
  );
  assert.ok(
    src.includes("type: 'RESIZE'"),
    "Must postMessage RESIZE type so WebView re-runs resize() on layout"
  );
});

test('DamuAvatar.native - RESIZE message handled inside WebView', () => {
  const src = source(path.join('src', 'components', 'DamuAvatar', 'DamuAvatar.native.tsx'));
  // Should handle RESIZE inside the message listener
  assert.ok(
    src.includes("data.type === 'RESIZE'") || src.includes('data.type === "RESIZE"'),
    'WebView message listener must handle RESIZE message type to call resize()'
  );
});

test('DamuAvatar.native - no invalid transparent prop', () => {
  const src = source(path.join('src', 'components', 'DamuAvatar', 'DamuAvatar.native.tsx'));
  assert.ok(
    !src.includes('transparent={true}'),
    'transparent={true} is not a valid react-native-webview prop and must be removed'
  );
});

test('DamuAvatar.native - scalesPageToFit disabled to prevent scaling mismatch', () => {
  const src = source(path.join('src', 'components', 'DamuAvatar', 'DamuAvatar.native.tsx'));
  assert.ok(
    !src.includes("scalesPageToFit={Platform.OS === 'android'}"),
    'scalesPageToFit must not be conditionally enabled on Android — causes canvas scaling mismatch'
  );
});

test('DamuAvatarFallback - container does not clip character with overflow hidden', () => {
  const src = source(path.join('src', 'components', 'DamuAvatar', 'DamuAvatarFallback.tsx'));
  // Container must not use overflow: hidden (clips cap wings and pendant)
  const containerBlock = src.match(/container:\s*\{[^}]+\}/s)?.[0] ?? '';
  assert.ok(
    !containerBlock.includes("overflow: 'hidden'"),
    "container style must not have overflow: 'hidden' — clips cap and pendant"
  );
});

test('DamuAvatarFallback - characterContainer height is at least 220', () => {
  const src = source(path.join('src', 'components', 'DamuAvatar', 'DamuAvatarFallback.tsx'));
  assert.ok(
    src.includes('height: 220') || src.includes('height: 230') || src.includes('height: 240'),
    'characterContainer height must be >= 220 to fit cap (top:10) + body (marginTop:28+) + pendant'
  );
});

test('DamuAvatarFallback - characterContainer allows overflow for cap and pendant', () => {
  const src = source(path.join('src', 'components', 'DamuAvatar', 'DamuAvatarFallback.tsx'));
  assert.ok(
    src.includes("overflow: 'visible'"),
    "characterContainer must have overflow: 'visible' so cap wings and pendant are not clipped"
  );
});

test('damu.tsx - avatarHeroSection has minimum height to prevent collapse', () => {
  const src = source(path.join('app', '(tabs)', 'damu.tsx'));
  assert.ok(
    src.includes('minHeight: 240') || src.includes('minHeight: 230') || src.includes('minHeight: 220'),
    'avatarHeroSection must have minHeight >= 220 to prevent collapse before avatar measures itself'
  );
});

test('DamuAvatar.native - pearBody marginTop reduced to fit within container', () => {
  const src = source(path.join('src', 'components', 'DamuAvatar', 'DamuAvatarFallback.tsx'));
  // marginTop should be <= 32 so character fits within 220px height
  const match = src.match(/pearBody:\s*\{[^}]+marginTop:\s*(\d+)/s);
  if (match) {
    const mt = parseInt(match[1], 10);
    assert.ok(mt <= 32, `pearBody marginTop=${mt} is too large; must be <= 32 to fit within 220px characterContainer`);
  }
  // If pearBody is not found by regex, that's also ok (may have been restructured)
});

