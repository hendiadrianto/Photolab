import { oklab, SRGB_TO_REC2020 as S2R } from '../engine/src/color.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lin = c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;

const HC = [25, 58, 100, 140, 195, 258, 298, 338];

function isSkinPixel(r8, g8, b8, L, a, bb) {
  // Heuristik kulit lintas ras di ruang OKLab + batas sRGB dasar (hindari highlight klip & bayangan mati).
  if (r8 < 45 || g8 < 30 || b8 < 20) return false;
  if (r8 > 248 && g8 > 248 && b8 > 248) return false;
  if (L < 0.22 || L > 0.90) return false;
  if (r8 <= g8 || g8 <= b8) return false;
  const chroma = Math.hypot(a, bb);
  if (chroma < 0.025 || chroma > 0.24) return false;
  const hue = (Math.atan2(bb, a) * 180 / Math.PI + 360) % 360;
  return hue >= 15 && hue <= 82;
}

function mixWeight(h, i) {
  const c = HC[i];
  const prev = HC[(i + 7) % 8];
  const next = HC[(i + 1) % 8];
  const dl = (c - prev + 360) % 360;
  const dr = (next - c + 360) % 360;
  const d = ((h - c + 540) % 360) - 180;
  const w = d < 0 ? dl : dr;
  return Math.abs(d) >= w ? 0 : 0.5 + 0.5 * Math.cos(d / w * Math.PI);
}

function emptyMeasure() {
  return {
    ev: 0, a: 0, b: 0,
    skinRatio: 0, skinL: 0, skinA: 0, skinB: 0,
    channels: Array.from({ length: 8 }, () => ({
      count: 0, chroma: 0, light: 0, a: 0, b: 0
    })),
    zones: Array.from({ length: 3 }, () => ({
      count: 0, a: 0, b: 0, light: 0
    }))
  };
}

export function measure(data, w, h) {
  const result = emptyMeasure();
  const evs = [];
  let neutralA = 0, neutralB = 0, neutralN = 0;
  let sampledN = 0, skinN = 0, skinL = 0, skinA = 0, skinB = 0;

  const step = Math.max(1, Math.floor((w * h) / 30000)) * 4;

  const channelSums = Array.from({ length: 8 }, () => ({
    weight: 0, chroma: 0, light: 0, a: 0, b: 0
  }));

  const zoneSums = Array.from({ length: 3 }, () => ({
    count: 0, a: 0, b: 0, light: 0
  }));

  for (let i = 0; i + 2 < data.length; i += step) {
    const r8 = data[i], g8 = data[i + 1], b8 = data[i + 2];
    sampledN++;

    const r = lin(r8 / 255);
    const g = lin(g8 / 255);
    const b = lin(b8 / 255);

    const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    evs.push(Math.log2(Math.max(Y, 1e-5)));

    const rgb = [
      S2R[0][0] * r + S2R[0][1] * g + S2R[0][2] * b,
      S2R[1][0] * r + S2R[1][1] * g + S2R[1][2] * b,
      S2R[2][0] * r + S2R[2][1] * g + S2R[2][2] * b
    ];

    const lab = oklab(rgb);
    const L = lab[0];
    const a = lab[1];
    const bb = lab[2];
    const C = Math.hypot(a, bb);
    const hue = (Math.atan2(bb, a) * 180 / Math.PI + 360) % 360;

    if (isSkinPixel(r8, g8, b8, L, a, bb)) {
      skinN++;
      skinL += L;
      skinA += a;
      skinB += bb;
    }

    if (r8 < 250 && g8 < 250 && b8 < 250 &&
        L > 0.3 && L < 0.9 && C < 0.08) {
      const weight = 1 - C / 0.08;
      neutralA += a * weight;
      neutralB += bb * weight;
      neutralN += weight;
    }

    if (C > 0.015 && L > 0.08 && L < 0.98) {
      for (let j = 0; j < 8; j++) {
        const weight = mixWeight(hue, j);
        if (weight <= 0) continue;

        const s = channelSums[j];
        s.weight += weight;
        s.chroma += C * weight;
        s.light += L * weight;
        s.a += a * weight;
        s.b += bb * weight;
      }
    }

    const zone = L < 0.38 ? 0 : L < 0.72 ? 1 : 2;
    const z = zoneSums[zone];
    z.count++;
    z.a += a;
    z.b += bb;
    z.light += L;
  }

  evs.sort((a, b) => a - b);
  result.ev = evs[evs.length >> 1] ?? 0;
  result.a = neutralN ? neutralA / neutralN : 0;
  result.b = neutralN ? neutralB / neutralN : 0;
  result.skinRatio = sampledN ? skinN / sampledN : 0;
  if (skinN > 0) {
    result.skinL = skinL / skinN;
    result.skinA = skinA / skinN;
    result.skinB = skinB / skinN;
  }

  for (let j = 0; j < 8; j++) {
    const s = channelSums[j];
    if (!s.weight) continue;

    result.channels[j] = {
      count: s.weight,
      chroma: s.chroma / s.weight,
      light: s.light / s.weight,
      a: s.a / s.weight,
      b: s.b / s.weight
    };
  }

  for (let j = 0; j < 3; j++) {
    const s = zoneSums[j];
    if (!s.count) continue;

    result.zones[j] = {
      count: s.count,
      a: s.a / s.count,
      b: s.b / s.count,
      light: s.light / s.count
    };
  }

  return result;
}

export const gap = (m, t) => ({
  ev: Math.abs(m.ev - t.ev),
  cast: Math.hypot(m.a - t.a, m.b - t.b) * 100
});

function colorError(m, target, skinProtect = 0.85) {
  let error = 0;
  let total = 0;
  const hasPerson = (m?.skinRatio ?? 0) > 0.04;

  for (let i = 0; i < 8; i++) {
    const a = m.channels?.[i];
    const b = target.channels?.[i];

    if (!a || !b || a.count < 2 || b.count < 2) continue;

    let weight = Math.min(a.count, b.count);
    // Kurangi porsi kanal kulit (0: merah/oranye-merah, 1: kuning/oranye) saat ada orang.
    if (hasPerson && (i === 0 || i === 1)) {
      weight *= (1 - skinProtect * 0.85);
    }

    const dC = (a.chroma - b.chroma) * 4;
    const dL = (a.light - b.light) * 0.5;
    const dA = a.a - b.a;
    const dB = a.b - b.b;

    error += weight * (dC * dC + dL * dL + dA * dA + dB * dB);
    total += weight;
  }

  for (let i = 0; i < 3; i++) {
    const a = m.zones?.[i];
    const b = target.zones?.[i];

    if (!a || !b || a.count < 2 || b.count < 2) continue;

    const weight = Math.min(a.count, b.count) * 0.15;
    const da = a.a - b.a;
    const db = a.b - b.b;
    const dl = a.light - b.light;

    error += weight * (da * da + db * db + dl * dl);
    total += weight;
  }

  return total ? error / total : 0;
}

function cloneParams(params) {
  return {
    ...params,
    hsl: {
      hue: [...(params.hsl?.hue || Array(8).fill(0))],
      sat: [...(params.hsl?.sat || Array(8).fill(0))],
      lum: [...(params.hsl?.lum || Array(8).fill(0))]
    },
    grading: structuredClone(params.grading || {})
  };
}

async function evaluate(p, render) {
  const r = await render(p);
  return measure(r.data, r.w, r.h);
}

export async function matchTo(params, target, render, opts = {}) {
  let p = cloneParams(params);
  let m = await evaluate(p, render);

  const before = gap(m, target);
  const baseExposure = typeof params.exposure === 'number' ? params.exposure : 0;
  const hasPerson = (m?.skinRatio ?? 0) > 0.04;
  const skinProtect = clamp(Number(opts?.skinProtect ?? (hasPerson ? 0.9 : 0.3)), 0, 1);

  // Exposure matching dengan rem ketat saat referensi lebih terang.
  const evWeight = clamp(Number(opts?.evWeight ?? 0.35), 0, 1);
  const maxExposureBoost = Number(opts?.maxExposureBoost ?? 0.25); // batas naik di atas exposure awal
  const maxExposureDrop = Number(opts?.maxExposureDrop ?? 1.1);   // batas turun di bawah exposure awal

  for (let k = 0; k < 4 && Math.abs(target.ev - m.ev) > 0.08; k++) {
    const diff = target.ev - m.ev;
    // Referensi jauh lebih terang -> redam lagi supaya tidak ikut over.
    const factor = diff > 0 ? evWeight * 0.45 : evWeight;
    const clampedDelta = clamp(diff * factor, -0.5, 0.3);
    const nextExp = clamp(
      Math.round((p.exposure + clampedDelta) * 100) / 100,
      clamp(baseExposure - maxExposureDrop, -5, 5),
      clamp(baseExposure + maxExposureBoost, -5, 5)
    );
    if (nextExp === p.exposure) break;
    p.exposure = nextExp;
    m = await evaluate(p, render);
  }

  // White balance matching dengan redaman ekstra bila terdeteksi kulit.
  const wbWeight = clamp(Number(opts?.wbWeight ?? (hasPerson ? 0.45 : 0.65)), 0, 1);
  const D = 12;
  const mt = await evaluate({
    ...p, temp: clamp(p.temp + D, -100, 100)
  }, render);

  const mn = await evaluate({
    ...p, tint: clamp(p.tint + D, -100, 100)
  }, render);

  const J = [
    [(mt.a - m.a) / D, (mn.a - m.a) / D],
    [(mt.b - m.b) / D, (mn.b - m.b) / D]
  ];

  const det = J[0][0] * J[1][1] - J[0][1] * J[1][0];

  if (Math.abs(det) > 1e-9) {
    for (let k = 0; k < 3; k++) {
      const da = (target.a - m.a) * wbWeight;
      const db = (target.b - m.b) * wbWeight;

      if (Math.hypot(da, db) < 0.002) break;

      const dt = (J[1][1] * da - J[0][1] * db) / det;
      const dn = (-J[1][0] * da + J[0][0] * db) / det;

      const next = cloneParams(p);

      next.temp = clamp(Math.round(p.temp + dt),
        Math.max(-100, params.temp - 24),
        Math.min(100, params.temp + 24));

      next.tint = clamp(Math.round(p.tint + dn),
        Math.max(-100, params.tint - 20),
        Math.min(100, params.tint + 20));

      const mm = await evaluate(next, render);

      if (Math.hypot(target.a - mm.a, target.b - mm.b) >=
          Math.hypot(target.a - m.a, target.b - m.b)) break;

      p = next;
      m = mm;
    }
  }

  // Bounded coordinate search prioritizing grading & tone before HSL.
  let score = colorError(m, target, skinProtect);

  const controls = [];
  const gradingZones = ['shadows', 'highlights', 'midtones', 'global'];

  for (const zone of gradingZones) {
    controls.push({ type: 'grade', zone, key: 'l' });
    controls.push({ type: 'grade', zone, key: 's' });
  }

  for (const key of ['contrast', 'shadows', 'blacks', 'highlights', 'vibrance', 'saturation']) {
    if (typeof p[key] === 'number') {
      controls.push({ type: 'scalar', key });
    }
  }

  for (const channel of ['lum', 'sat', 'hue']) {
    for (let i = 0; i < 8; i++) {
      if (hasPerson && skinProtect >= 0.8 && (i === 0 || i === 1)) continue;
      if (m.channels?.[i]?.count < 2 ||
          target.channels?.[i]?.count < 2) continue;

      controls.push({ type: 'hsl', channel, index: i });
    }
  }

  const steps = [18, 10, 4];
  let renderCount = 0;
  const MAX_SEARCH_RENDERS = 110;

  for (const step of steps) {
    for (const control of controls) {
      if (renderCount >= MAX_SEARCH_RENDERS) break;

      let current;

      if (control.type === 'hsl') {
        current = p.hsl[control.channel][control.index];
      } else if (control.type === 'scalar') {
        current = p[control.key] || 0;
      } else {
        current = p.grading?.[control.zone]?.[control.key] || 0;
      }

      let bestValue = current;
      let bestScore = score;

      for (const direction of [-1, 1]) {
        if (renderCount >= MAX_SEARCH_RENDERS) break;

        const candidate = cloneParams(p);
        const value = clamp(current + direction * step, -100, 100);

        if (control.type === 'hsl') {
          candidate.hsl[control.channel][control.index] = value;
        } else if (control.type === 'scalar') {
          candidate[control.key] = value;
        } else {
          candidate.grading[control.zone][control.key] = value;
        }

        const measured = await evaluate(candidate, render);
        renderCount++;

        const candidateScore = colorError(measured, target, skinProtect);

        if (candidateScore < bestScore - 1e-7) {
          bestScore = candidateScore;
          bestValue = value;
        }
      }

      if (bestValue !== current) {
        if (control.type === 'hsl') {
          p.hsl[control.channel][control.index] = bestValue;
        } else if (control.type === 'scalar') {
          p[control.key] = bestValue;
        } else {
          p.grading[control.zone][control.key] = bestValue;
        }

        m = await evaluate(p, render);
        renderCount++;
        score = colorError(m, target, skinProtect);
      }
    }

    if (renderCount >= MAX_SEARCH_RENDERS) break;
  }

  // Kembalikan kanal kulit (0 & 1) ke arah params awal bila terdeteksi orang.
  if (hasPerson && p.hsl && params.hsl) {
    for (const ch of ['hue', 'sat', 'lum']) {
      if (!Array.isArray(p.hsl[ch]) || !Array.isArray(params.hsl[ch])) continue;
      for (const idx of [0, 1]) {
        const orig = params.hsl[ch][idx] ?? 0;
        const cur = p.hsl[ch][idx] ?? orig;
        p.hsl[ch][idx] = clamp(cur + (orig - cur) * skinProtect, -100, 100);
      }
    }
  }

  // Rembrandt trim: tahan hijau & jaga exposure tetap aman.
  const skinTone = clamp(Number(opts?.skinTone ?? -0.45), -1, 1);

  const REMBRANDT_TRIM = {
    tint: hasPerson ? 3 : 6,
    temp: hasPerson ? 1 : (3 + skinTone * 3),
    vibrance: hasPerson ? -2 : 2,
    saturation: -2,
    hueGreen: -14,
    satGreen: -22,
    lumGreen: -6,
    gradeWarmHue: 36,
    gradeWarmSat: hasPerson ? 0 : 2
  };

  if (typeof p.tint === 'number') {
    p.tint = clamp(p.tint + REMBRANDT_TRIM.tint, -100, 100);
  }
  if (typeof p.temp === 'number') {
    p.temp = clamp(p.temp + REMBRANDT_TRIM.temp, -100, 100);
  }
  if (typeof p.vibrance === 'number') {
    p.vibrance = clamp(p.vibrance + REMBRANDT_TRIM.vibrance, -100, 100);
  }
  if (typeof p.saturation === 'number') {
    p.saturation = clamp(p.saturation + REMBRANDT_TRIM.saturation, -100, 100);
  }

  if (p.hsl?.hue && p.hsl?.sat && p.hsl?.lum) {
    p.hsl.hue[2] = clamp((p.hsl.hue[2] ?? 0) + REMBRANDT_TRIM.hueGreen, -100, 100);
    p.hsl.sat[2] = clamp((p.hsl.sat[2] ?? 0) + REMBRANDT_TRIM.satGreen, -100, 100);
    p.hsl.lum[2] = clamp((p.hsl.lum[2] ?? 0) + REMBRANDT_TRIM.lumGreen, -100, 100);

    if (!hasPerson) {
      p.hsl.hue[0] = clamp((p.hsl.hue[0] ?? 0) + (3 + skinTone * 4), -100, 100);
      p.hsl.hue[1] = clamp((p.hsl.hue[1] ?? 0) + (-6 + skinTone * 3), -100, 100);
      p.hsl.sat[0] = clamp((p.hsl.sat[0] ?? 0) + (-6 + skinTone * 8), -100, 100);
      p.hsl.sat[1] = clamp((p.hsl.sat[1] ?? 0) + (-4 + skinTone * 5), -100, 100);
      p.hsl.lum[0] = clamp((p.hsl.lum[0] ?? 0) + (6 - skinTone * 5), -100, 100);
    }
  }

  if (p.grading && !hasPerson) {
    for (const zone of ['highlights', 'midtones']) {
      if (!p.grading[zone]) continue;
      if (typeof p.grading[zone].h === 'number' && (p.grading[zone].s ?? 0) > 0) {
        p.grading[zone].h = REMBRANDT_TRIM.gradeWarmHue;
      }
      if (typeof p.grading[zone].s === 'number' && (p.grading[zone].s ?? 0) > 0) {
        p.grading[zone].s = clamp(
          (p.grading[zone].s ?? 0) + REMBRANDT_TRIM.gradeWarmSat,
          0,
          100
        );
      }
    }
  }

  // Jaminan akhir agar exposure tidak pernah melonjak melebihi batas atas.
  if (typeof p.exposure === 'number') {
    p.exposure = clamp(
      p.exposure,
      clamp(baseExposure - maxExposureDrop, -5, 5),
      clamp(baseExposure + maxExposureBoost, -5, 5)
    );
  }

  m = await evaluate(p, render);

  return {
    params: p,
    before,
    after: gap(m, target),
    colorBefore: colorError(await evaluate(params, render), target, skinProtect),
    colorAfter: colorError(m, target, skinProtect),
    searchRenders: renderCount
  };
}