// Lightweight regression checks for Auto Tone, Auto WB and noise fallback.
// Run with: OPENSSL_CONF=/dev/null node scripts/check-adapt.mjs
import assert from 'node:assert/strict';

globalThis.window = {};
globalThis.matchMedia = () => ({ matches: false });
globalThis.document = { documentElement: { dataset: {} } };
const { toneBase, whiteBalanceBase, noiseBase } = await import('../src/adapt.js');

const sample = (fn, w = 96, h = 64) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, v = fn(x, y);
    data[i] = data[i + 1] = data[i + 2] = v;
    data[i + 3] = 255;
  }
  return { data, w, h };
};

const flat = toneBase(sample(() => 128));
assert.equal(flat.highlights, 0);
assert.equal(flat.blacks, 0);
assert.equal(flat.contrast, 0);

const blown = toneBase(sample((x) => x < 18 ? 40 : 255));
assert.ok(blown.exposure < -1, 'blown highlights should reduce exposure');
assert.ok(blown.highlights < 0, 'blown highlights should be recovered');

const dark = toneBase(sample((x) => x < 18 ? 2 : 35));
assert.ok(dark.exposure > 1, 'underexposed image should be lifted');

const neutral = whiteBalanceBase(sample(() => 128));
assert.ok(Math.abs(neutral.temp) < 5 && Math.abs(neutral.tint) < 5, 'neutral image should remain neutral');

const clean = sample((x, y) => 80 + ((x + y) % 8));
const noisy = sample((x, y) => 80 + ((x * 31 + y * 17) % 40));
assert.ok(noiseBase(noisy) >= noiseBase(clean), 'noisy image should not score below clean image');

console.log('adapt regression OK');
