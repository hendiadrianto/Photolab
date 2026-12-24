// The photo's own tonal starting point, measured from its unedited preview: the exposure that puts
// its mid-tones at middle grey, and the highlight, shadow, white, black and contrast corrections that
// fit its range. Auto applies it; adaptive presets put their look on top of it, so the same preset
// lands at the same result on a dark photo and a bright one.
// Copyright © 2026 the Rembrandt contributors. Licensed under the GNU GPL v3 or later (see LICENSE).
import { clamp, srgbToLinear } from './util.js';
import { toneInv, MIDDLE_GREY as GREY, solveWhiteBalance } from '../engine/src/color.js';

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
  const med = q(0.5), p35 = q(0.35), p65 = q(0.65), p10 = q(0.10), p90 = q(0.90);
  const lo = q(0.02), hi = q(0.98), p995 = q(0.995);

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

  // Blend the median with the centre of the middle 30% of the histogram. The median
  // alone is easily biased by a large black foreground or a bright sky, while the
  // middle band keeps the subject's exposure stable in both cases.
  const midAnchor = med * 0.7 + ((p35 + p65) / 2) * 0.3;
  // Start from the mid-tone, then make the exposure conservative when the upper end
  // is already clipping. Highlight recovery handles the remaining upper-end detail,
  // so exposure itself does not make an otherwise good subject look too dark.
  // Use a gentle lift for mildly dark frames and a stronger curve only for genuinely
  // underexposed frames. This avoids the common failure where a slightly dark photo
  // becomes too bright, while still recovering a very dark frame.
  const exposureDelta = -0.12 - midAnchor;
  let exposure = exposureDelta >= 0
    ? exposureDelta < 0.65 ? exposureDelta * 0.38 : 0.247 + (exposureDelta - 0.65) * 0.62
    : Math.max(-0.52, exposureDelta * 0.5);
  exposure -= clamp((hiClip - 0.005) * 1.8, 0, 0.3);
  exposure -= clamp((p995 - 3.2) * 0.08, 0, 0.2);
  exposure = Math.round(clamp(exposure, -2.5, 2.5) * 100) / 100;
  const h2 = hi + exposure, h995 = p995 + exposure, l2 = lo + exposure;
  const spread = p90 - p10;
  const range = hi - lo;
  const hasTonalRange = range > 1.25;
  return {
    exposure,
    // Highlight recovery responds to both clipped pixels and a compressed top end.
    highlights: hasTonalRange ? Math.round(-clamp(hiClip * 180 + Math.max(0, h2 - 2.7) * 25, 0, 70)) : 0,
    whites: !hasTonalRange ? 0 : h995 < 2.15 ? Math.round(clamp((2.15 - h995) * 18, 0, 30)) :
      -Math.round(clamp((h995 - 3.45) * 11, 0, 22)),
    shadows: !hasTonalRange ? 0 : l2 < -4.1 ? Math.round(clamp((-4.1 - l2) * 18 + loClip * 28, 0, 60)) :
      Math.round(clamp(loClip * 18, 0, 12)),
    blacks: !hasTonalRange ? 0 : l2 > -3.15 ? -Math.round(clamp((l2 + 3.15) * 18 + Math.max(0, loClip - 0.08) * 28, 0, 42)) :
      Math.round(clamp((-3.15 - l2) * 7, 0, 16)),
    contrast: hasTonalRange && spread > 1.5 && spread < 5.2 ? Math.round(clamp((5.2 - spread) * 7, 0, 24)) : 0,
  };
}

// Estimate white balance from low-chroma, mid-tone pixels. These are usually walls,
// clouds, paper or neutral clothing; saturated subjects are deliberately excluded.
export function whiteBalanceBase(sample, mask = null) {
  const step = Math.max(1, Math.floor((sample.w * sample.h) / 60000)) * 4;
  const sum = [0, 0, 0]; let weight = 0, candidates = 0;
  const broad = [0, 0, 0]; let broadWeight = 0;
  for (let i = 0; i < sample.data.length; i += step) {
    const d = sample.data;
    if (d[i + 3] !== undefined && d[i + 3] < 8) continue;
    if (mask) {
      const px = Math.min(mask.w - 1, Math.floor((i / 4 % sample.w) * mask.w / sample.w));
      const py = Math.min(mask.h - 1, Math.floor(Math.floor(i / 4 / sample.w) * mask.h / sample.h));
      const mv = mask.data?.[py * mask.w + px] ?? mask.u8?.[py * mask.w + px] ?? 0;
      if (mv < 128) continue;
    }
    const rgb = [srgbToLinear(d[i] / 255), srgbToLinear(d[i + 1] / 255), srgbToLinear(d[i + 2] / 255)];
    const y = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    if (!mask && y > 0.04 && y < 0.78) { for (let c = 0; c < 3; c++) broad[c] += rgb[c]; broadWeight++; }
    const chroma = (Math.max(...rgb) - Math.min(...rgb)) / Math.max(y, 1e-5);
    if (y < 0.025 || y > 0.82 || chroma > 0.18) continue;
    const w = 1 - chroma / 0.18;
    for (let c = 0; c < 3; c++) sum[c] += rgb[c] * w;
    weight += w; candidates++;
  }
  if (candidates < 12 || weight < 3) {
    if (mask || broadWeight < 12) return { temp: 0, tint: 0, confidence: 0 };
    const wb = solveWhiteBalance(broad.map((v) => v / broadWeight));
    return { temp: Math.round(clamp(wb.temp * 0.35, -45, 45)), tint: Math.round(clamp(wb.tint * 0.35, -32, 32)), confidence: 0.35 };
  }
  const wb = solveWhiteBalance(sum.map((v) => v / weight));
  const confidence = clamp(candidates / Math.max(40, sample.w * sample.h / step * 0.08), 0, 1);
  return {
    temp: Math.round(clamp(wb.temp * confidence, -65, 65)),
    tint: Math.round(clamp(wb.tint * confidence, -45, 45)),
    confidence,
  };
}

// A small, dependency-free fallback for photos without ISO metadata. It measures
// high-frequency luminance changes after skipping strong edges; noisy images have
// consistently elevated residuals across the frame.
export function noiseBase(sample) {
  const w = sample.w, h = sample.h, stride = Math.max(2, Math.floor(Math.max(w, h) / 320));
  const lum = (x, y) => { const i = (y * w + x) * 4; return 0.2126 * srgbToLinear(sample.data[i] / 255) + 0.7152 * srgbToLinear(sample.data[i + 1] / 255) + 0.0722 * srgbToLinear(sample.data[i + 2] / 255); };
  let sum = 0, n = 0;
  for (let y = stride; y < h - stride; y += stride) for (let x = stride; x < w - stride; x += stride) {
    const c = lum(x, y), neighbours = [lum(x - stride, y), lum(x + stride, y), lum(x, y - stride), lum(x, y + stride)];
    const avg = neighbours.reduce((a, v) => a + v, 0) / neighbours.length;
    const residual = Math.abs(c - avg);
    if (residual < 0.08) { sum += residual; n++; }
  }
  return n ? clamp((sum / n - 0.006) / 0.045, 0, 1) : 0;
}

// Small local exposure correction for an AI-selected subject. The global Auto pass
// already handles the frame; this only prevents a very dark or bright subject from
// being left behind by that global decision.
export function maskedExposure(sample, mask) {
  const step = Math.max(1, Math.floor((sample.w * sample.h) / 60000)) * 4;
  const evs = [];
  for (let i = 0; i < sample.data.length; i += step) {
    const px = (i / 4) % sample.w, py = Math.floor(i / 4 / sample.w);
    const mx = Math.min(mask.w - 1, Math.floor(px * mask.w / sample.w));
    const my = Math.min(mask.h - 1, Math.floor(py * mask.h / sample.h));
    if ((mask.data?.[my * mask.w + mx] ?? mask.u8?.[my * mask.w + mx] ?? 0) < 128) continue;
    const d = sample.data, y = 0.2126 * srgbToLinear(d[i] / 255) + 0.7152 * srgbToLinear(d[i + 1] / 255) + 0.0722 * srgbToLinear(d[i + 2] / 255);
    evs.push(Math.log2(Math.max(toneInv(y), 1e-5) / GREY));
  }
  if (evs.length < 20) return 0;
  evs.sort((a, b) => a - b);
  const median = evs[Math.floor(evs.length * 0.5)];
  const delta = -0.12 - median;
  const exposure = delta >= 0
    ? delta < 0.65 ? delta * 0.48 : 0.31 + (delta - 0.65) * 0.7
    : delta * 0.42;
  return Math.round(clamp(exposure, -0.28, 0.5) * 100) / 100;
}

// Tone settings of a preset placed on top of the photo's base (adds; the rest of the preset as is).
export function adapt(settings, base) {
  if (!base) return settings;
  const out = { ...settings };
  out.exposure = Math.round(clamp((settings.exposure || 0) + base.exposure, -5, 5) * 100) / 100;
  for (const k of ['highlights', 'shadows', 'whites', 'blacks', 'contrast']) out[k] = clamp((settings[k] || 0) + base[k], -100, 100);
  return out;
}
