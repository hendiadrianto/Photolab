// The photo's own tonal starting point, measured from its unedited preview: the exposure that puts
// its mid-tones at middle grey, and the highlight, shadow, white, black and contrast corrections that
// fit its range. Auto applies it; adaptive presets put their look on top of it, so the same preset
// lands at the same result on a dark photo and a bright one.
// Copyright © 2026 the Rembrandt contributors. Licensed under the GNU GPL v3 or later (see LICENSE).
import { clamp, srgbToLinear } from './util.js';
import { toneInv, MIDDLE_GREY as GREY } from '../engine/src/color.js';

// `sample`: { data (RGBA bytes), w, h } of the photo with no edits.
export function toneBase(sample) {
  const evs = [];
  const step = Math.max(1, Math.floor((sample.w * sample.h) / 60000)) * 4;
  for (let i = 0; i < sample.data.length; i += step) {
    const d = sample.data;
    // Transparent padding in a preview is not part of the photograph. It can otherwise
    // make the black point look clipped and pull Auto much too far down.
    if (d[i + 3] !== undefined && d[i + 3] < 8) continue;
    const Y = 0.2126 * srgbToLinear(d[i] / 255) + 0.7152 * srgbToLinear(d[i + 1] / 255) + 0.0722 * srgbToLinear(d[i + 2] / 255);
    evs.push(Math.log2(Math.max(toneInv(Y), 1e-5) / GREY));
  }
  if (!evs.length) return { exposure: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, contrast: 0 };
  evs.sort((a, b) => a - b);
  const q = (t) => evs[Math.min(evs.length - 1, Math.floor(t * (evs.length - 1)))];
  const med = q(0.5), p10 = q(0.10), p90 = q(0.90), lo = q(0.02), hi = q(0.98), p995 = q(0.995);

  // A clipped channel is useful information that a luminance percentile alone misses.
  // Count it separately from the tone values so a white sky cannot cause Auto to raise
  // exposure just because most of the frame is dark foreground.
  let brightClip = 0, darkClip = 0, n = 0;
  for (let i = 0; i < sample.data.length; i += step) {
    const d = sample.data;
    if (d[i + 3] !== undefined && d[i + 3] < 8) continue;
    const max = Math.max(d[i], d[i + 1], d[i + 2]);
    const min = Math.min(d[i], d[i + 1], d[i + 2]);
    brightClip += max >= 252;
    darkClip += min <= 3;
    n++;
  }
  const hiClip = brightClip / n, loClip = darkClip / n;

  // Start from the mid-tone, then make the exposure conservative when the upper end
  // is already clipping. This avoids the common Auto failure: dark subjects + blown sky.
  let exposure = (-0.25 - med) * 0.82;
  exposure -= clamp((hiClip - 0.003) * 2.8, 0, 0.45);
  exposure -= clamp((p995 - 3.1) * 0.12, 0, 0.3);
  exposure = Math.round(clamp(exposure, -2.5, 2.5) * 100) / 100;
  const h2 = hi + exposure, h995 = p995 + exposure, l2 = lo + exposure;
  const spread = p90 - p10;
  const range = hi - lo;
  const hasTonalRange = range > 1.25;
  return {
    exposure,
    // Highlight recovery responds to both clipped pixels and a compressed top end.
    highlights: hasTonalRange ? Math.round(-clamp(hiClip * 260 + Math.max(0, h2 - 2.55) * 34, 0, 80)) : 0,
    whites: !hasTonalRange ? 0 : h995 < 2.05 ? Math.round(clamp((2.05 - h995) * 22, 0, 35)) :
      -Math.round(clamp((h995 - 3.35) * 14, 0, 25)),
    shadows: !hasTonalRange ? 0 : l2 < -4.0 ? Math.round(clamp((-4.0 - l2) * 20 + loClip * 35, 0, 65)) :
      Math.round(clamp(loClip * 18, 0, 12)),
    blacks: !hasTonalRange ? 0 : l2 > -3.15 ? -Math.round(clamp((l2 + 3.15) * 22 + Math.max(0, loClip - 0.08) * 35, 0, 50)) :
      Math.round(clamp((-3.15 - l2) * 8, 0, 18)),
    contrast: hasTonalRange && spread < 5.2 ? Math.round(clamp((5.2 - spread) * 8, 0, 28)) : 0,
  };
}

// Tone settings of a preset placed on top of the photo's base (adds; the rest of the preset as is).
export function adapt(settings, base) {
  if (!base) return settings;
  const out = { ...settings };
  out.exposure = Math.round(clamp((settings.exposure || 0) + base.exposure, -5, 5) * 100) / 100;
  for (const k of ['highlights', 'shadows', 'whites', 'blacks', 'contrast']) out[k] = clamp((settings[k] || 0) + base[k], -100, 100);
  return out;
}
