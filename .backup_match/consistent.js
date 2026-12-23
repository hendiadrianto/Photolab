import { oklab, SRGB_TO_REC2020 as S2R } from '../engine/src/color.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lin = c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;

const HC = [25, 58, 100, 140, 195, 258, 298, 338];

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

  const step = Math.max(1, Math.floor((w * h) / 30000)) * 4;

  const channelSums = Array.from({ length: 8 }, () => ({
    weight: 0, chroma: 0, light: 0, a: 0, b: 0
  }));

  const zoneSums = Array.from({ length: 3 }, () => ({
    count: 0, a: 0, b: 0, light: 0
  }));

  for (let i = 0; i + 2 < data.length; i += step) {
    const r8 = data[i], g8 = data[i + 1], b8 = data[i + 2];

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

function colorError(m, target) {
  let error = 0;
  let total = 0;

  for (let i = 0; i < 8; i++) {
    const a = m.channels?.[i];
    const b = target.channels?.[i];

    if (!a || !b || a.count < 2 || b.count < 2) continue;

    const weight = Math.min(a.count, b.count);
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

export async function matchTo(params, target, render) {
  let p = cloneParams(params);
  let m = await evaluate(p, render);

  const before = gap(m, target);

  // Exposure matching.
  for (let k = 0; k < 5 && Math.abs(target.ev - m.ev) > 0.02; k++) {
    p.exposure = clamp(
      Math.round((p.exposure + target.ev - m.ev) * 100) / 100,
      -5, 5
    );
    m = await evaluate(p, render);
  }

  // White balance matching using numerical derivatives.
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
      const da = target.a - m.a;
      const db = target.b - m.b;

      if (Math.hypot(da, db) < 0.002) break;

      const dt = (J[1][1] * da - J[0][1] * db) / det;
      const dn = (-J[1][0] * da + J[0][0] * db) / det;

      const next = cloneParams(p);

      next.temp = clamp(Math.round(p.temp + dt),
        Math.max(-100, params.temp - 40),
        Math.min(100, params.temp + 40));

      next.tint = clamp(Math.round(p.tint + dn),
        Math.max(-100, params.tint - 40),
        Math.min(100, params.tint + 40));

      const mm = await evaluate(next, render);

      if (Math.hypot(target.a - mm.a, target.b - mm.b) >=
          Math.hypot(da, db)) break;

      p = next;
      m = mm;
    }
  }

  // Bounded coordinate search for HSL, vibrance and saturation.
  let score = colorError(m, target);
  const controls = [];

  for (const channel of ['hue', 'sat', 'lum']) {
    for (let i = 0; i < 8; i++) {
      if (m.channels?.[i]?.count < 2 ||
          target.channels?.[i]?.count < 2) continue;

      controls.push({ type: 'hsl', channel, index: i });
    }
  }

  controls.push({ type: 'scalar', key: 'vibrance' });
  controls.push({ type: 'scalar', key: 'saturation' });

  const gradingZones = ['shadows', 'midtones', 'highlights', 'global'];

  for (const zone of gradingZones) {
    controls.push({ type: 'grade', zone, key: 's' });
    controls.push({ type: 'grade', zone, key: 'l' });
  }

  const steps = [12, 5];
  let renderCount = 0;
  const MAX_SEARCH_RENDERS = 48;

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

        const candidateScore = colorError(measured, target);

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
        score = colorError(m, target);
      }
    }

    if (renderCount >= MAX_SEARCH_RENDERS) break;
  }

  return {
    params: p,
    before,
    after: gap(m, target),
    colorBefore: colorError(await evaluate(params, render), target),
    colorAfter: colorError(m, target),
    searchRenders: renderCount
  };
}