const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

test('release DAMU renderer is bundled locally and can construct its scene geometry', () => {
  const root = path.join(__dirname, '..');
  const nativeSource = fs.readFileSync(path.join(root, 'src/components/DamuAvatar/DamuAvatar.native.tsx'), 'utf8');
  const bundleSource = fs.readFileSync(path.join(root, 'src/components/DamuAvatar/threeBundle.ts'), 'utf8');
  assert.doesNotMatch(nativeSource, /<script\s+src="https?:/);
  assert.match(nativeSource, /!sceneReady\s*&&\s*\(/);
  const compiled = ts.transpileModule(bundleSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const context = { exports: {} };
  vm.runInNewContext(compiled, context);
  const renderer = {};
  vm.runInNewContext(context.exports.THREE_BUNDLE, renderer, { timeout: 5000 });
  assert.ok(new renderer.THREE.Group());
  assert.ok(new renderer.THREE.SphereGeometry(1, 8, 6));
});
