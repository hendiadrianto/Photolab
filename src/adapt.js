// The photo's own tonal starting point, measured from its unedited preview: the exposure that puts
// its mid-tones at middle grey, and the highlight, shadow, white, black and contrast corrections that
// fit its range. Auto applies it; adaptive presets put their look on top of it, so the same preset
// lands at the same result on a dark photo and a bright one.
// Copyright © 2026 the Rembrandt contributors. Licensed under the GNU GPL v3 or later (see LICENSE).
import { clamp, srgbToLinear } from './util.js';
import {
  toneInv, MIDDLE_GREY as GREY, solveWhiteBalance,
  oklab, SRGB_TO_REC2020, hueToOkDir,
} from '../engine/src/color.js';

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
  const midAnchor = q(0.30) * 0.65 + med * 0.35;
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
  if (hiClip < 0.05) exposure = Math.max(exposure, -0.18);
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
    temp: Math.round(clamp(wb.temp * Math.max(0.75, confidence), -65, 65)),
    tint: Math.round(clamp(wb.tint * Math.max(0.75, confidence), -45, 45)),
    confidence,
  };
}


// Estimate restrained HSL, RGB curve and zone grading corrections from the
// unedited image. Corrections are relative to the image's own mid-tone colour,
// so naturally warm or colourful photographs are not forced into a preset.
export function colorBase(sample) {
  const identity = [[0, 0], [1, 1]];
  const curve = { master: identity, r: identity, g: identity, b: identity };
  const hsl = {
    hue: Array(8).fill(0),
    sat: Array(8).fill(0),
    lum: Array(8).fill(0),
  };
  const grading = {
    shadows: { h: 220, s: 0, l: 0 },
    midtones: { h: 30, s: 0, l: 0 },
    highlights: { h: 45, s: 0, l: 0 },
    global: { h: 30, s: 0, l: 0 },
    blending: 50,
    balance: 0,
  };

  if (!sample?.data || !sample.w || !sample.h)
    return { hsl, curve, grading };

  const centres = [25, 58, 100, 140, 195, 258, 298, 338];
  const bins = centres.map(() => ({ chroma: 0, weight: 0 }));
  const zones = Array.from({ length: 3 }, () => ({
    a: 0, b: 0, weight: 0,
    rgb: [0, 0, 0],
  }));
  const step = Math.max(1, Math.floor(sample.w * sample.h / 60000)) * 4;
  const d = sample.data;

  for (let i = 0; i + 2 < d.length; i += step) {
    if (d[i + 3] !== undefined && d[i + 3] < 8) continue;

    const rgb = [
      srgbToLinear(d[i] / 255),
      srgbToLinear(d[i + 1] / 255),
      srgbToLinear(d[i + 2] / 255),
    ];
    const Y = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    if (Y < 0.008 || Y > 0.95) continue;

    const rec = SRGB_TO_REC2020.map(row =>
      row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2]
    );
    const [L, a, b] = oklab(rec);
    const C = Math.hypot(a, b);

    // Only low-chroma pixels are reliable indicators of a colour cast.
    if (C < 0.055 && L > 0.12 && L < 0.92) {
      const z = L < 0.38 ? 0 : L < 0.72 ? 1 : 2;
      const w = 1 - C / 0.055;
      zones[z].a += a * w;
      zones[z].b += b * w;
      zones[z].weight += w;
      for (let c = 0; c < 3; c++) zones[z].rgb[c] += rgb[c] * w;
    }

    // HSL hue bins use the same Oklab hue centres as the editor shader.
    if (C > 0.025) {
      const hue = (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
      let best = -1, bestWeight = 0;
      for (let k = 0; k < 8; k++) {
        let delta = ((hue - centres[k] + 540) % 360) - 180;
        const prev = centres[(k + 7) % 8];
        const next = centres[(k + 1) % 8];
        const left = (centres[k] - prev + 360) % 360;
        const right = (next - centres[k] + 360) % 360;
        const width = delta < 0 ? left : right;
        const w = Math.abs(delta) >= width ? 0 :
          0.5 + 0.5 * Math.cos(delta / width * Math.PI);
        if (w > bestWeight) { best = k; bestWeight = w; }
      }
      if (best >= 0) {
        bins[best].chroma += C * bestWeight;
        bins[best].weight += bestWeight;
      }
    }
  }

  // Correct only a meaningful difference between tonal zones.
  const means = zones.map(z => z.weight > 8
    ? [z.a / z.weight, z.b / z.weight]
    : null);
  const valid = means.filter(Boolean);
  if (valid.length >= 2) {
    const global = [
      valid.reduce((v, x) => v + x[0], 0) / valid.length,
      valid.reduce((v, x) => v + x[1], 0) / valid.length,
    ];

    const toHue = (a, b) => {
      let bestHue = 0, bestDot = -Infinity;
      const n = Math.hypot(a, b) || 1;
      for (let h = 0; h < 360; h += 2) {
        const dir = hueToOkDir(h);
        const dot = (dir[0] * a + dir[1] * b) / n;
        if (dot > bestDot) { bestDot = dot; bestHue = h; }
      }
      return bestHue;
    };

    for (let z = 0; z < 3; z++) {
      if (!means[z]) continue;
      const da = means[z][0] - global[0];
      const db = means[z][1] - global[1];
      const amount = Math.hypot(da, db);
      if (amount < 0.006) continue;

      const sat = Math.round(clamp(amount * 1000, 0, 5));
      const grade = {
        h: toHue(-da, -db),
        s: sat,
        l: 0,
      };
      grading[z === 0 ? 'shadows' : z === 1 ? 'midtones' : 'highlights'] = grade;
    }
  }

  // Gently restrain unusually strong yellow/green contamination.
  // Orange is deliberately protected because it commonly contains skin.
  const averages = bins.map(x => x.weight > 5 ? x.chroma / x.weight : 0);
  const populated = averages.filter(x => x > 0).sort((a, b) => a - b);
  if (populated.length >= 4) {
    const baseline = populated[Math.floor(populated.length * 0.5)];
    for (const k of [2, 3]) {
      if (averages[k] > baseline * 1.65 && averages[k] > 0.075) {
        hsl.sat[k] = -Math.round(clamp((averages[k] / baseline - 1.65) * 7, 0, 7));
      }
    }
  }

  return { hsl, curve, grading };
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

// Regional exposure correction using a target sRGB brightness.
export function maskedExposure(
  sample,
  mask,
  {
    invert = false,
    baseExposure = 0,
    target = 60,
    low = 45,
    high = 75,
  } = {},
) {
  if (!sample?.data || !mask?.w || !mask?.h) return 0;

  const step = Math.max(1, Math.floor((sample.w * sample.h) / 60000)) * 4;
  const values = [];
  const d = sample.data;
  const maskData = mask.u8 || mask.data;

  for (let i = 0; i + 3 < d.length; i += step) {
    if (d[i + 3] < 8) continue;

    const px = (i / 4) % sample.w;
    const py = Math.floor(i / 4 / sample.w);
    const mx = Math.min(mask.w - 1, Math.floor(px * mask.w / sample.w));
    const my = Math.min(mask.h - 1, Math.floor(py * mask.h / sample.h));
    const mi = my * mask.w + mx;

    const value = mask.u8
      ? (maskData[mi] ?? 0)
      : (maskData?.[mi] ?? 0) * 255;

    if (invert ? value >= 128 : value < 128) continue;

    const y =
      0.2126 * srgbToLinear(d[i] / 255) +
      0.7152 * srgbToLinear(d[i + 1] / 255) +
      0.0722 * srgbToLinear(d[i + 2] / 255);

    const brightness = y <= 0.0031308
      ? 12.92 * y
      : 1.055 * Math.pow(y, 1 / 2.4) - 0.055;

    values.push(brightness * 100);
  }

  if (values.length < 20) return 0;

  values.sort((a, b) => a - b);
  const median = values[Math.floor(values.length * 0.5)];

  if (median >= low && median <= high) return 0;

  const currentLinear = srgbToLinear(clamp(median / 100, 0.001, 1));
  const targetLinear = srgbToLinear(target / 100);

  const delta = Math.log2(targetLinear / currentLinear) - baseExposure;

  return Math.round(clamp(delta, -1.0, 1.0) * 100) / 100;
}


// Tone settings of a preset placed on top of the photo's base (adds; the rest of the preset as is).
export function adapt(settings, base) {
  if (!base) return settings;
  const out = { ...settings };
  out.exposure = Math.round(clamp((settings.exposure || 0) + base.exposure, -5, 5) * 100) / 100;
  for (const k of ['highlights', 'shadows', 'whites', 'blacks', 'contrast']) out[k] = clamp((settings[k] || 0) + base[k], -100, 100);
  return out;
}
