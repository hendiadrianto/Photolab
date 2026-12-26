// Edit settings model, defaults and built-in presets.
import { uid, clone, deepMerge, nextVersion } from './util.js';
import { aiOn, AI_GROUPS } from './workspace.js';

export const HSL_NAMES = ['Red', 'Orange', 'Yellow', 'Green', 'Cyan', 'Blue', 'Lavender', 'Magenta'];
export const HSL_HUES = [0, 30, 55, 120, 180, 225, 270, 315];

export const ident = () => [[0, 0], [1, 1]];

export function defaultGeometry(aspect = 1.5) {
  return {
    angle: 0, rot90: 0, flipH: false, flipV: false,
    aspect: 'original',
    crop: { cx: 0, cy: 0, w: aspect, h: 1 },
    cropAuto: true,
  };
}

export function defaultParams(aspect = 1.5) {
  return {
    v: 1,
    exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
    temp: 0, tint: 0, vibrance: 0, saturation: 0, bw: false,
    texture: 0, clarity: 0, dehaze: 0, haze: 0,
    // HDR: local tone mapping (see uHdr in engine/src/shaders.js). Photos saved before it have none.
    hdr: { amount: 0, balance: 0, detail: 0 },
    vignette: { amount: 0, midpoint: 50, roundness: 0, feather: 50 },
    grain: { amount: 0, size: 25, roughness: 50 },
    curve: { master: ident(), r: ident(), g: ident(), b: ident() },
    hsl: { hue: Array(8).fill(0), sat: Array(8).fill(0), lum: Array(8).fill(0) },
    // Point Color: picked colours and their changes (see pointColorUniforms in engine/src/pipeline.js).
    pointColor: [],
    grading: {
      shadows: { h: 220, s: 0, l: 0 },
      midtones: { h: 30, s: 0, l: 0 },
      highlights: { h: 45, s: 0, l: 0 },
      global: { h: 30, s: 0, l: 0 },
      blending: 50, balance: 0,
    },
    sharpen: { amount: 0, radius: 1.0, masking: 0 },
    nr: { luma: 0, chroma: 0, speckle: 0 },
    // Lens corrections. profile: 'auto' (the camera's built-in table where Lightroom uses it), true, false.
    optics: { profile: 'auto', distortion: 100, vignetting: 100, ca: true, manualDistortion: 0, manualVignette: 0, manualMidpoint: 50, vertical: 0, horizontal: 0 },
    // Spot removal (Heal / Clone), applied to the source in order; see src/retouch.js.
    retouch: [],
    // Reshape: Liquify strokes and face sculpting (src/warp.js), before spot removal.
    warp: { strokes: [], eyes: 0, face: 0, nose: 0, smile: 0, faces: null },
    // Profile (RAWs): 'color' (Rembrandt Color) or 'standard' (Rembrandt Standard); see PROFILES in color.js.
    profile: 'color',
    // Match my camera: the camera's own colour, learned from its JPEGs (src/camera-match.js). RAWs only.
    cameraLook: false,
    // Look (looks.js): a built-in film look ('film:…') or an imported .cube ('cube:…'), on display colour.
    look: { lut: null, amount: 100 },
    ai: {
      refocus: { amount: 0, radius: -1, scope: 'subject', protect: 30 },
      blur: { amount: 0, focus: -1, range: 12, bokeh: 0, protect: true, sharpen: 0, blades: 0, catseye: 0 },
      enhance: { amount: 0 },
      relight: { near: 0, far: 0, boundary: 50, warmth: 0 },
      // Studio light: a key light from a direction, shaped by the depth map (ai/studio.js).
      light: { preset: 'none', amount: 0, angle: -135, fill: 50, rim: 0, backdrop: 0, warmth: 0 },
      sky: { deepen: 0, warmth: 0, saturation: 0, replace: 'none', amount: 100, relight: 50 },
      atmos: { amount: 0, warmth: 0, lift: 30, depth: 50 },
      rays: { amount: 0, x: 0.72, y: 0.18, length: 50, warmth: 40 },
      skin: { amount: 0 },
      linearMotion: { amount: 0, length: 35, angle: 0 },
      circularMotion: { amount: 0, length: 35, x: 50, y: 50, radius: 50 },
      bg: { mode: 'none', color: '#e9e6e1', image: null, blur: 0 },
    },
    off: {},  // adjustment groups switched off (see GROUPS)
    geometry: defaultGeometry(aspect),
    masks: [],
  };
}

// Adjustment groups that can be switched off as a whole from their section header.
export const GROUPS = {
  light: ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'],
  color: ['temp', 'tint', 'vibrance', 'saturation', 'bw'],
  effects: ['texture', 'clarity', 'dehaze', 'haze', 'vignette', 'grain'],
  hdr: ['hdr'],
  curve: ['curve'],
  mixer: ['hsl', 'pointColor'],
  grading: ['grading'],
  look: ['look'],
  detail: ['sharpen', 'nr'],
  optics: ['optics'],
  retouch: ['retouch'],
  warp: ['warp'],
  refocus: ['ai.refocus'],
  lens: ['ai.blur'],
  background: ['ai.bg'],
  enhance: ['ai.enhance'], relight: ['ai.relight'], studioLight: ['ai.light'], sky: ['ai.sky'], atmos: ['ai.atmos'], rays: ['ai.rays'], skin: ['ai.skin'], linearMotion: ['ai.linearMotion'], circularMotion: ['ai.circularMotion'],
  masks: ['masks'],
};

// The settings as rendered: groups that are switched off fall back to their defaults.
const effCache = new WeakMap();
export function effectiveParams(p) {
  // While AI is off (Settings → Workspace), adjustments that need a model render as switched off.
  const off = aiOn() ? p?.off : { ...p?.off, ...Object.fromEntries(AI_GROUPS.map((g) => [g, true])) };
  if (!off || !Object.values(off).some(Boolean)) return p;
  const key = JSON.stringify(p) + (aiOn() ? '' : '|ai-off');
  const hit = effCache.get(p);
  if (hit && hit.key === key) return hit.value;
  const d = defaultParams();
  const out = { ...p, ai: p.ai ? { ...p.ai } : p.ai };
  for (const [g, paths] of Object.entries(GROUPS)) {
    if (!off[g]) continue;
    for (const path of paths) {
      const [a, b] = path.split('.');
      if (b) out[a] = { ...out[a], [b]: clone(d[a][b]) };
      else out[a] = clone(d[a]);
    }
  }
  effCache.set(p, { key, value: out });
  return out;
}

export function maskAdjDefaults() {
  return {
    exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
    temp: 0, tint: 0, saturation: 0, clarity: 0, dehaze: 0, hue: 30, tintAmt: 0,
  };
}

export const COMP_LABELS = {
  brush: 'Brush', linear: 'Linear gradient', radial: 'Radial gradient',
  color: 'Color range', luminance: 'Luminance range', all: 'Entire image',
  subject: 'Subject', background: 'Background', object: 'Object', depth: 'Depth range', person: 'People',
};

export function newComponent(type, aspect = 1.5, mode = 'add') {
  const base = { id: uid(), type, mode, invert: false };
  switch (type) {
    case 'linear': return { ...base, x0: 0, y0: -0.42, x1: 0, y1: -0.05 };
    case 'radial': return { ...base, cx: 0, cy: 0, rx: Math.min(0.32, aspect * 0.28), ry: 0.24, angle: 0, feather: 50 };
    case 'luminance': return { ...base, lo: 60, hi: 100, feather: 12 };
    case 'color': return { ...base, a: 0, b: 0, L: 0.6, tol: 30, feather: 40, picked: false };
    case 'subject': return base;
    case 'background': return { ...base, type: 'subject', invert: true };
    case 'object': return { ...base, point: null };
    case 'person': return { ...base, parts: ['faceSkin', 'bodySkin'] };
    case 'depth': return { ...base, near: 100, far: 55, feather: 15 };
    default: return base;
  }
}

export function newMask(type, aspect, index) {
  return {
    id: uid(),
    name: `Mask ${index}`,
    visible: true,
    amount: 100,
    comps: [newComponent(type, aspect)],
    brush: { strokes: [], v: nextVersion() },
    adj: maskAdjDefaults(),
  };
}

export function maskHasEffect(m) {
  const d = maskAdjDefaults();
  return Object.keys(d).some((k) => k !== 'hue' && m.adj[k] !== d[k]);
}

// Everything that is not geometry / masks.
export function developSettings(p) {
  const s = clone(p);
  delete s.off;
  // Focus point and background picture belong to one photo.
  if (s.ai) { s.ai.blur.focus = -1; if (s.ai.bg.mode === 'image') s.ai.bg = { ...s.ai.bg, mode: 'none', image: null }; }
  delete s.geometry;
  delete s.masks;
  // Reshape: the face sliders travel, Liquify strokes and the faces they were set on don't.
  if (s.warp) s.warp = { eyes: s.warp.eyes || 0, face: s.warp.face || 0, nose: s.warp.nose || 0, smile: s.warp.smile || 0 };
  return s;
}

export function withSettings(p, settings, aspect) {
  const next = deepMerge(defaultParams(aspect), settings);
  next.geometry = clone(p.geometry);
  next.masks = clone(p.masks);
  // This photo's own strokes and faces (see developSettings).
  next.warp = { ...next.warp, strokes: clone(p.warp?.strokes || []), faces: clone(p.warp?.faces ?? null) };
  return next;
}

const C = (pts) => pts;


// Additional photography presets inspired by the 36-preset collection.
const EXTRA_PRESETS = [
  {group:'Landscape',name:'Beautiful Sunrise',settings:{exposure:.15,contrast:12,highlights:-35,shadows:22,temp:12,vibrance:24,saturation:5,clarity:12,dehaze:8}},
  {group:'Landscape',name:'Cinematic HDR',settings:{contrast:28,highlights:-45,shadows:35,whites:12,blacks:-18,clarity:24,dehaze:16,vibrance:18}},
  {group:'Landscape',name:'Black and White HDR',settings:{bw:true,contrast:35,highlights:-35,shadows:28,whites:18,blacks:-24,clarity:25,dehaze:12}},
  {group:'Landscape',name:'The Summit',settings:{contrast:18,highlights:-30,shadows:22,whites:12,blacks:-12,texture:24,clarity:25,dehaze:20,vibrance:12}},
  {group:'Landscape',name:'Rising Star',settings:{exposure:.1,contrast:25,highlights:-25,shadows:12,blacks:-20,vibrance:22,clarity:18,dehaze:14}},
  {group:'Landscape',name:'Green Hills',settings:{contrast:10,highlights:-25,shadows:20,vibrance:25,hsl:{hue:[0,-5,-8,0,0,0,0,0],sat:[0,8,22,12,0,0,0,0],lum:[0,5,8,0,0,0,0,0]}}},
  {group:'Street',name:'Street View',settings:{exposure:.15,contrast:12,highlights:-32,shadows:15,temp:4,clarity:15,vibrance:12}},
  {group:'Street',name:'Busy City',settings:{exposure:.2,contrast:18,highlights:-35,shadows:24,whites:12,clarity:18,dehaze:8,vibrance:18}},
  {group:'Street',name:'Street Blue',settings:{contrast:24,highlights:-25,shadows:-8,temp:-12,tint:4,saturation:-8,clarity:22,dehaze:12,grading:{shadows:{h:210,s:24,l:0},highlights:{h:195,s:12,l:0}}}},
  {group:'Street',name:'Eric Kim Street',settings:{contrast:32,highlights:-25,shadows:-15,blacks:-22,texture:18,clarity:24,saturation:-8}},
  {group:'Portrait',name:'Portrait',settings:{exposure:.1,contrast:8,highlights:-25,shadows:15,texture:-8,clarity:-5,vibrance:10,temp:3}},
  {group:'Portrait',name:'Shutter Pulse Cinematic',settings:{contrast:18,highlights:-30,shadows:15,blacks:-12,saturation:-12,clarity:8,grain:{amount:12,size:24},grading:{shadows:{h:205,s:18,l:0},highlights:{h:35,s:18,l:0}}}},
  {group:'Portrait',name:'Mobile Portrait',settings:{exposure:.15,contrast:5,highlights:-20,shadows:20,texture:-12,clarity:-8,vibrance:12,saturation:-4}},
  {group:'Portrait',name:'Creamy Portrait',settings:{exposure:.15,contrast:-8,highlights:-25,shadows:20,whites:12,blacks:5,temp:5,texture:-18,clarity:-12,vibrance:8}},
  {group:'Portrait',name:'Shadowze',settings:{bw:true,contrast:18,highlights:-20,shadows:-8,blacks:-18,clarity:12,grain:{amount:12}}},
  {group:'Portrait',name:'Contrast Noir',settings:{bw:true,contrast:42,highlights:-28,shadows:-18,whites:15,blacks:-32,clarity:24,texture:15}},
  {group:'Newborn',name:'Tiny Smile',settings:{exposure:.2,contrast:-8,highlights:-25,shadows:24,whites:12,blacks:5,temp:5,texture:-18,clarity:-12,saturation:-8}},
  {group:'Newborn',name:'WeEdit Newborn',settings:{exposure:.15,contrast:-10,highlights:-25,shadows:25,whites:15,temp:6,texture:-22,clarity:-14,vibrance:5}},
  {group:'Newborn',name:'Whispys',settings:{exposure:.25,contrast:-12,highlights:-28,shadows:30,whites:18,temp:8,tint:2,texture:-18,clarity:-12,vibrance:8}},
  {group:'Wedding',name:'Mini Enlighten',settings:{exposure:.2,contrast:-5,highlights:-28,shadows:25,whites:15,blacks:5,temp:5,vibrance:10,clarity:-6}},
  {group:'Wedding',name:'Take A Vow',settings:{exposure:.15,contrast:5,highlights:-25,shadows:20,whites:12,temp:8,tint:3,texture:-10,vibrance:8}},
  {group:'Wedding',name:'Greater Than Gatsby Wedding',settings:{exposure:.1,contrast:10,highlights:-25,shadows:18,whites:10,blacks:-5,temp:4,vibrance:12,texture:-8,clarity:-5,grading:{highlights:{h:42,s:12,l:0},shadows:{h:25,s:8,l:0}}}},
  {group:'Food',name:"Dani's Cookings",settings:{contrast:12,highlights:-20,shadows:15,whites:10,temp:5,vibrance:18,saturation:5,texture:12,clarity:8}},
  {group:'Food',name:'Food',settings:{exposure:.15,contrast:12,highlights:-25,shadows:15,whites:12,vibrance:25,saturation:8,texture:15,clarity:10}},
  {group:'Night',name:'City at Night',settings:{exposure:.15,contrast:20,highlights:-35,shadows:22,blacks:-15,temp:-5,vibrance:18,clarity:15,dehaze:12,nr:{luma:20,chroma:25}}},
  {group:'Night',name:'Milky Way',settings:{exposure:.35,contrast:28,highlights:15,shadows:-35,whites:25,blacks:-30,temp:-12,vibrance:20,dehaze:25,clarity:20,nr:{luma:25,chroma:30}}},
  {group:'Travel',name:'Travel by Nomanbefore',settings:{exposure:.15,contrast:8,highlights:-25,shadows:25,vibrance:18,temp:5,clarity:8}},
  {group:'Travel',name:'Travel Presets',settings:{contrast:16,highlights:-25,shadows:20,whites:8,blacks:-10,vibrance:20,clarity:12,dehaze:8}},
  {group:'Travel',name:'Bali Mood',settings:{contrast:18,highlights:-25,shadows:-8,blacks:-12,temp:10,saturation:-12,vibrance:12,grain:{amount:16,size:25},grading:{shadows:{h:25,s:12,l:0},highlights:{h:38,s:15,l:0}}}},
  {group:'Creative',name:'35mm',settings:{contrast:-8,highlights:-25,shadows:15,blacks:12,saturation:-8,texture:8,grain:{amount:22,size:28,roughness:55},curve:{master:C([[0,.08],[.25,.24],[.75,.78],[1,.94]])}}},
  {group:'Creative',name:'Seeped in Sepia',settings:{bw:true,contrast:8,highlights:-20,shadows:12,grading:{shadows:{h:32,s:22,l:0},midtones:{h:35,s:25,l:0},highlights:{h:42,s:18,l:0}}}},
  {group:'Creative',name:'Holga',settings:{contrast:28,highlights:-20,shadows:-15,blacks:-25,saturation:-18,clarity:12,grain:{amount:35,size:35},vignette:{amount:-35}}},
  {group:'Creative',name:'Historian',settings:{bw:true,contrast:18,highlights:-18,shadows:12,blacks:-12,grain:{amount:28,size:30},curve:{master:C([[0,.08],[.5,.48],[1,.94]])}}},
  {group:'Creative',name:'Desert Sun',settings:{exposure:.1,contrast:15,highlights:-25,shadows:12,temp:18,vibrance:22,saturation:8,grading:{highlights:{h:42,s:24,l:0},shadows:{h:28,s:12,l:0}}}},
  {group:'Creative',name:'Kodachrome',settings:{contrast:22,highlights:-20,shadows:8,blacks:-15,temp:8,vibrance:24,saturation:8,texture:10,clarity:8,grain:{amount:10,size:20}}},
  {group:'Creative',name:'Kodak Portra',settings:{contrast:-8,highlights:-28,shadows:20,whites:8,blacks:8,temp:6,tint:4,vibrance:8,saturation:-8,texture:-8,clarity:-8,grain:{amount:12,size:22},grading:{shadows:{h:28,s:8,l:0},highlights:{h:38,s:10,l:0}}}},
];


export const PRESETS = [
  { group: 'Color', name: 'Natural', settings: { contrast: 8, highlights: -12, shadows: 12, vibrance: 14, clarity: 6 } },
  { group: 'Color', name: 'Vivid', settings: { contrast: 18, vibrance: 34, saturation: 6, clarity: 12, dehaze: 6, highlights: -10 } },
  { group: 'Color', name: 'Landscape Pop', settings: { highlights: -35, shadows: 28, clarity: 22, dehaze: 14, vibrance: 26, hsl: { sat: [0, 0, 6, 12, 10, 14, 0, 0], lum: [0, 0, 0, 0, 0, -12, 0, 0] } } },
  { group: 'Color', name: 'Portrait Glow', settings: { exposure: 0.1, highlights: -14, shadows: 16, texture: -22, clarity: -10, vibrance: 8, temp: 4, hsl: { lum: [0, 10, 0, 0, 0, 0, 0, 0], sat: [0, -6, 0, 0, 0, 0, 0, 0] } } },
  { group: 'Color', name: 'Clean Editorial', settings: { contrast: 6, highlights: -18, shadows: 10, whites: 6, blacks: -4, texture: 8, clarity: 4, vibrance: 10, saturation: -4, temp: 2, hsl: { sat: [0, 0, -4, -12, -8, -8, 0, 0], lum: [0, 6, 0, 2, 0, -2, 0, 0] } } },
  { group: 'Color', name: 'Soft Daylight', settings: { exposure: 0.15, contrast: -8, highlights: -22, shadows: 24, whites: 8, blacks: 6, temp: 5, tint: 2, vibrance: 10, saturation: -5, texture: -10, clarity: -12, vignette: { amount: -8 } } },
  { group: 'Mood', name: 'Golden Hour', settings: { temp: 22, tint: 4, vibrance: 12, highlights: -15, grading: { highlights: { h: 40, s: 24, l: 0 }, shadows: { h: 15, s: 10, l: 0 } }, vignette: { amount: -12 } } },
  { group: 'Mood', name: 'Cool Morning', settings: { temp: -16, tint: -2, highlights: -18, shadows: 10, grading: { shadows: { h: 205, s: 18, l: 0 }, highlights: { h: 50, s: 6, l: 0 } } } },
  // Core looks
  { group: 'Core', name: 'Moody', settings: {
    exposure: -0.18, contrast: 32, highlights: -38, shadows: -18,
    blacks: -18, saturation: -12, clarity: 16, dehaze: 8,
    vignette: { amount: -24 },
    grading: { shadows: { h: 212, s: 28, l: -6 }, highlights: { h: 36, s: 20, l: 2 }, balance: -8 }
  } },
  { group: 'Core', name: 'Cinematic', settings: {
    contrast: 32, highlights: -32, shadows: 12, blacks: -16,
    vibrance: 22, saturation: 4, dehaze: 10,
    grading: { shadows: { h: 202, s: 30, l: -5 }, highlights: { h: 34, s: 32, l: 4 }, balance: 12 },
    hsl: { hue: [0, -8, -6, 16, 2, -12, -6, 0], sat: [-6, 4, 8, 22, 10, 14, 4, 0], lum: [-4, -4, -4, 8, 5, -6, -4, 0] }
  } },
  { group: 'Core', name: 'Dramatic', settings: {
    contrast: 42, highlights: -28, shadows: -12, whites: 14,
    blacks: -28, clarity: 24, texture: 16, dehaze: 12,
    saturation: 6, vignette: { amount: -18 }
  } },
  { group: 'Core', name: 'Vintage', settings: {
    contrast: -8, highlights: -24, shadows: 18, whites: -8,
    blacks: 12, temp: 12, tint: 4, vibrance: 8, saturation: -14,
    grain: { amount: 22, size: 26 },
    grading: { shadows: { h: 28, s: 12, l: 2 }, highlights: { h: 42, s: 16, l: 2 } }
  } },
  { group: 'Core', name: 'Cool', settings: {
    temp: -18, tint: -4, contrast: 16, highlights: -24,
    shadows: 14, whites: 6, blacks: -10, vibrance: 14, saturation: -6,
    grading: { shadows: { h: 210, s: 24, l: -2 }, highlights: { h: 195, s: 12, l: 2 } }
  } },
  { group: 'Core', name: 'Bright', settings: {
    exposure: 0.25, contrast: -6, highlights: -28, shadows: 28,
    whites: 14, blacks: 8, vibrance: 20, saturation: 4,
    texture: -4, clarity: 4
  } },

  { group: 'Core', name: 'Green Orange', settings: {
    exposure: -0.05, contrast: 26, highlights: -28, shadows: 8,
    whites: 8, blacks: -16, temp: 6, tint: 3,
    vibrance: 28, saturation: 5, clarity: 12, dehaze: 6,
    hsl: {
      hue: [0, 2, -24, -14, -8, -18, 0, 0],
      sat: [4, 30, -18, 24, -12, -30, -12, -8],
      lum: [0, 12, -8, -10, -4, -14, -4, 0]
    },
    grading: {
      shadows: { h: 155, s: 22, l: -5 },
      midtones: { h: 32, s: 14, l: 1 },
      highlights: { h: 38, s: 30, l: 4 },
      balance: 16
    },
    curve: {
      master: C([[0, 0], [0.25, 0.22], [0.5, 0.5], [0.75, 0.79], [1, 0.98]]),
      b: C([[0, 0.015], [0.5, 0.49], [1, 0.97]])
    }
  } },


  // New Core collection — distinct muted color recipes.
  { group: 'Core', name: 'Classic Cinematic', settings: {
    exposure: -0.08, contrast: 20, highlights: -38, shadows: -8,
    whites: -10, blacks: -14, vibrance: -8, saturation: -12,
    clarity: -5, dehaze: 3,
    hsl: {
      hue: [0, -5, -12, -12, -8, -10, -4, 0],
      sat: [-8, 4, -32, -24, -12, -24, -12, -8],
      lum: [0, 5, -8, -8, -2, -12, -4, 0]
    },
    grading: {
      shadows: {h: 205, s: 22, l: -5},
      midtones: {h: 32, s: 12, l: 0},
      highlights: {h: 40, s: 18, l: 2},
      blending: 65, balance: 8
    },
    curve: {
      master: C([[0,0.025],[0.22,0.19],[0.5,0.49],[0.76,0.79],[1,0.97]]),
      b: C([[0,0.025],[0.5,0.49],[1,0.97]])
    },
    vignette: {amount:-14}, grain: {amount:8,size:23}
  } },

  { group: 'Core', name: 'Dark Cinematic', settings: {
    exposure: -0.28, contrast: 24, highlights: -42, shadows: -18,
    whites: -16, blacks: -24, vibrance: -12, saturation: -18,
    clarity: -4, dehaze: 5,
    hsl: {
      hue: [0,-8,-16,-18,-12,-14,-6,0],
      sat: [-12,-2,-38,-32,-18,-30,-16,-12],
      lum: [-4,0,-12,-14,-8,-18,-8,-4]
    },
    grading: {
      shadows: {h: 210,s: 26,l:-8},
      midtones: {h: 30,s: 10,l:-2},
      highlights: {h: 36,s: 18,l:0},
      blending: 60,balance:-12
    },
    curve: {
      master: C([[0,0.012],[0.2,0.14],[0.5,0.45],[0.76,0.74],[1,0.94]]),
      b: C([[0,0.018],[0.5,0.47],[1,0.95]])
    },
    vignette: {amount:-22}, grain: {amount:10,size:25}
  } },

  { group: 'Core', name: 'Dark Vintage', settings: {
    exposure:-0.16, contrast:10, highlights:-35, shadows:8,
    whites:-12, blacks:8, temp:7, tint:3,
    vibrance:-8, saturation:-20, texture:-5, clarity:-8,
    hsl: {
      hue:[0,3,-10,-12,-5,-8,0,0],
      sat:[-12,-8,-28,-30,-18,-22,-12,-12],
      lum:[2,7,-5,-8,0,-10,0,0]
    },
    grading: {
      shadows:{h:28,s:17,l:1},
      midtones:{h:34,s:13,l:1},
      highlights:{h:42,s:19,l:3},
      blending:70,balance:5
    },
    curve:{master:C([[0,0.075],[0.24,0.23],[0.5,0.5],[0.76,0.78],[1,0.95]])},
    grain:{amount:24,size:28,roughness:55}, vignette:{amount:-18}
  } },

  { group: 'Core', name: 'Dark Aesthetic', settings: {
    exposure:-0.22, contrast:17, highlights:-32, shadows:-12,
    whites:-12, blacks:-18, temp:-2, vibrance:-12,
    saturation:-22, texture:4, clarity:3, dehaze:4,
    hsl: {
      hue:[0,-5,-12,-8,-8,-12,-4,0],
      sat:[-14,-12,-30,-28,-18,-25,-14,-12],
      lum:[-2,2,-8,-10,-5,-12,-5,0]
    },
    grading: {
      shadows:{h:218,s:14,l:-5},
      midtones:{h:220,s:5,l:-1},
      highlights:{h:42,s:9,l:1},
      blending:60,balance:-8
    },
    curve:{master:C([[0,0.025],[0.25,0.21],[0.5,0.48],[0.75,0.77],[1,0.96]])},
    vignette:{amount:-20}
  } },

  { group: 'Core', name: 'Dark Orange', settings: {
    exposure:-0.18, contrast:20, highlights:-38, shadows:-10,
    whites:-12, blacks:-20, temp:5, tint:3,
    vibrance:-5, saturation:-15, clarity:-3, dehaze:4,
    hsl: {
      hue:[0,-8,-22,-18,-12,-18,-8,0],
      sat:[-12,8,-38,-32,-18,-28,-14,-10],
      lum:[-2,8,-12,-12,-5,-16,-6,0]
    },
    grading: {
      shadows:{h:205,s:18,l:-6},
      midtones:{h:28,s:20,l:0},
      highlights:{h:35,s:25,l:2},
      blending:65,balance:18
    },
    curve:{master:C([[0,0.02],[0.24,0.18],[0.5,0.48],[0.76,0.78],[1,0.96]])},
    vignette:{amount:-18}, grain:{amount:8,size:24}
  } },

  { group: 'Core', name: 'Soft Clean', settings: {
    exposure:0.16, contrast:-10, highlights:-28, shadows:25,
    whites:9, blacks:7, temp:2, tint:2,
    vibrance:5, saturation:-10, texture:-8, clarity:-12, dehaze:-2,
    hsl: {
      hue:[0,0,-6,-8,0,-4,0,0],
      sat:[-8,-8,-20,-18,-10,-12,-8,-8],
      lum:[3,9,5,5,3,2,2,0]
    },
    grading: {
      shadows:{h:190,s:5,l:2},
      midtones:{h:38,s:5,l:2},
      highlights:{h:45,s:8,l:3},
      blending:75,balance:12
    },
    curve:{master:C([[0,0.055],[0.25,0.27],[0.5,0.52],[0.75,0.78],[1,0.97]])}
  } },

  { group: 'Core', name: 'Soft Moody', settings: {
    exposure:-0.08, contrast:5, highlights:-36, shadows:18,
    whites:-5, blacks:5, temp:3, vibrance:-5, saturation:-18,
    texture:-6, clarity:-10, dehaze:1,
    hsl: {
      hue:[0,-4,-12,-10,-5,-8,-3,0],
      sat:[-12,-8,-28,-25,-14,-18,-10,-10],
      lum:[2,5,-5,-5,0,-8,-3,0]
    },
    grading: {
      shadows:{h:205,s:13,l:-2},
      midtones:{h:32,s:9,l:1},
      highlights:{h:42,s:12,l:2},
      blending:70,balance:-2
    },
    curve:{master:C([[0,0.06],[0.24,0.23],[0.5,0.49],[0.76,0.77],[1,0.95]])},
    vignette:{amount:-12}, grain:{amount:8,size:24}
  } },

  { group: 'Core', name: 'Dark Green', settings: {
    exposure:-0.22, contrast:21, highlights:-35, shadows:-14,
    whites:-12, blacks:-22, temp:-3, tint:-4,
    vibrance:-8, saturation:-17, clarity:4, dehaze:5,
    hsl: {
      hue:[0,-8,-18,18,-10,-16,-5,0],
      sat:[-12,-8,-28,-5,-18,-28,-12,-12],
      lum:[-2,3,-10,-12,-5,-14,-5,0]
    },
    grading: {
      shadows:{h:145,s:20,l:-7},
      midtones:{h:155,s:10,l:-2},
      highlights:{h:48,s:10,l:1},
      blending:65,balance:-10
    },
    curve:{master:C([[0,0.018],[0.25,0.18],[0.5,0.47],[0.76,0.76],[1,0.95]])},
    vignette:{amount:-20}
  } },

  { group: 'Core', name: 'White Green', settings: {
    exposure:0.22, contrast:-12, highlights:-30, shadows:28,
    whites:15, blacks:8, temp:1, tint:-3,
    vibrance:-2, saturation:-12, texture:-8, clarity:-10,
    hsl: {
      hue:[0,-2,-12,12,-8,-10,0,0],
      sat:[-10,-8,-25,-18,-12,-15,-8,-8],
      lum:[3,8,5,12,5,3,2,0]
    },
    grading: {
      shadows:{h:150,s:8,l:3},
      midtones:{h:120,s:6,l:2},
      highlights:{h:48,s:7,l:4},
      blending:75,balance:18
    },
    curve:{master:C([[0,0.065],[0.25,0.28],[0.5,0.53],[0.75,0.79],[1,0.98]])}
  } },

  { group: 'Core', name: 'Soft Green', settings: {
    exposure:0.10, contrast:-7, highlights:-28, shadows:22,
    whites:7, blacks:5, temp:1, tint:-3,
    vibrance:2, saturation:-13, texture:-5, clarity:-9,
    hsl: {
      hue:[0,-3,-12,15,-8,-10,-3,0],
      sat:[-10,-8,-25,-12,-12,-15,-8,-8],
      lum:[2,7,2,9,3,0,0,0]
    },
    grading: {
      shadows:{h:150,s:12,l:1},
      midtones:{h:135,s:9,l:2},
      highlights:{h:45,s:9,l:2},
      blending:72,balance:8
    },
    curve:{master:C([[0,0.045],[0.25,0.26],[0.5,0.51],[0.75,0.78],[1,0.97]])},
    vignette:{amount:-8}
  } },

  { group: 'Mood', name: 'Teal & Orange', settings: {
  contrast: 34, vibrance: 38, saturation: 14, dehaze: 12,
  grading: {
    shadows: { h: 202, s: 48, l: -5 },
    highlights: { h: 32, s: 52, l: 5 },
    balance: 18
  },
  hsl: {
    hue: [0, -12, -8, 38, 4, -24, -12, 0],
    sat: [-10, 12, 18, 48, 18, 24, 12, 8],
    lum: [0, -4, -6, 10, 8, -8, -5, 0]
  }
} },
{ group: 'Creative', name: 'Cyberpunk', settings: {
  contrast: 48, vibrance: 52, saturation: 28, dehaze: 20,
  grading: {
    shadows: { h: 190, s: 68, l: -10 },
    highlights: { h: 315, s: 65, l: 6 },
    balance: -10
  },
  hsl: {
    hue: [0, -20, -28, 20, -14, 30, 14, 0],
    sat: [8, 22, 38, 32, 16, 52, 44, 22],
    lum: [-10, -10, -14, 8, 4, -12, -10, 0]
  }
} },
  { group: 'Mood', name: 'Quiet Luxury', settings: { contrast: 10, highlights: -24, shadows: 8, whites: -8, blacks: 4, temp: 4, vibrance: 4, saturation: -14, texture: 10, clarity: 6, dehaze: 2, hsl: { sat: [0, -6, -10, -18, -10, -12, 0, 0], lum: [0, 4, 0, -2, 0, -4, 0, 0] }, vignette: { amount: -10 } } },
  { group: 'Mood', name: 'Night Cinema', settings: { exposure: -0.1, contrast: 18, highlights: -28, shadows: -10, whites: -12, blacks: -10, temp: -4, tint: 3, vibrance: 6, saturation: -10, clarity: 10, dehaze: 5, vignette: { amount: -18 }, grain: { amount: 10, size: 24 }, grading: { shadows: { h: 205, s: 16, l: -4 }, highlights: { h: 38, s: 12, l: 0 } } } },
  { group: 'Film', name: 'Soft Matte', settings: { contrast: -12, highlights: -10, saturation: -10, curve: { master: C([[0, 0.07], [0.28, 0.26], [0.75, 0.78], [1, 0.95]]) }, grain: { amount: 12 } } },
  { group: 'Film', name: 'Faded Film', settings: { contrast: -6, temp: 6, saturation: -14, curve: { master: C([[0, 0.1], [0.5, 0.5], [1, 0.92]]), b: C([[0, 0.06], [1, 0.95]]) }, grading: { shadows: { h: 200, s: 12, l: 0 } }, grain: { amount: 26, size: 30 }, vignette: { amount: -10 } } },
  { group: 'Film', name: 'Chrome', settings: { contrast: 24, saturation: -8, vibrance: 10, highlights: -20, hsl: { sat: [10, -10, -12, -10, 0, 12, 0, 0], lum: [-6, 0, 0, -8, 0, -10, 0, 0] }, grain: { amount: 10 } } },
  { group: 'Film', name: 'Warm Analog', settings: { exposure: 0.05, contrast: -4, highlights: -18, shadows: 12, whites: -4, blacks: 8, temp: 8, tint: 3, vibrance: 8, saturation: -8, texture: -4, clarity: -5, curve: { master: C([[0, 0.06], [0.25, 0.24], [0.72, 0.76], [1, 0.94]]), b: C([[0, 0.08], [0.5, 0.48], [1, 0.9]]) }, grain: { amount: 18, size: 24, roughness: 55 }, vignette: { amount: -8 } } },
  { group: 'Film', name: 'Street Chrome', settings: { contrast: 26, highlights: -18, shadows: -4, whites: 10, blacks: -14, temp: -3, tint: 2, vibrance: 18, saturation: -6, texture: 18, clarity: 16, dehaze: 8, hsl: { sat: [4, 4, -8, -18, 0, 12, 0, 0], lum: [-4, 2, -4, -8, 0, -10, 0, 0] }, grain: { amount: 8, size: 20 }, vignette: { amount: -14 } } },
  { group: 'B&W', name: 'B&W Classic', settings: { bw: true, contrast: 14, clarity: 8 } },
  { group: 'B&W', name: 'B&W High Contrast', settings: { bw: true, contrast: 46, clarity: 26, blacks: -22, whites: 18, hsl: { lum: [0, 0, 0, 0, 0, -45, 0, 0] }, grain: { amount: 14 } } },
  { group: 'B&W', name: 'B&W Soft', settings: { bw: true, contrast: -12, highlights: -22, shadows: 22, curve: { master: C([[0, 0.05], [1, 0.97]]) }, grain: { amount: 10 } } },

  // Wedding & Graduation — based on the user's actual edit
  {
    group: 'Wedding & Wisuda',
    name: 'Wedding Skin Cool Editorial',
    settings: {
      exposure: 0.82, contrast: 17, highlights: 23, shadows: -1,
      whites: -18, blacks: 49, temp: -25, tint: 0,
      vibrance: 60, saturation: -37, texture: -28, clarity: -29,
      dehaze: 18, haze: 0, bw: false,
      hdr: { amount: 0, balance: 0, detail: 0 },
      vignette: { amount: -5, midpoint: 50, roundness: 0, feather: 50 },
      grain: { amount: 0, size: 25, roughness: 50 },
      curve: {
        master: [[0, 0.015], [0.2581452400453629, 0.24805007442351312], [0.49215895129788306, 0.5024293468844506], [0.7305046819871471, 0.7539188015845514], [1, 0.985]],
        r: [[0, 0], [0.21677964733492944, 0.19319768105783774], [0.4793135120022681, 0.48255403580204137], [0.7423282746345766, 0.776151841686618], [1, 1]],
        g: [[0, 0], [0.23879857217111894, 0.22049343970514113], [0.45607240738407256, 0.4705640731319305], [0.7380218505859375, 0.7266447005733367], [1, 1]],
        b: [[0, 0], [0.2537078857421875, 0.21630662487399188], [0.4519609020602319, 0.4467323057113155], [0.7320723995085685, 0.7271273213048135], [1, 1]]
      },
      hsl: {
        hue: [2, -45, -46, -47, -5, 4, 2, 5],
        sat: [-32, -33, -27, -37, -16, -19, -28, 8],
        lum: [5, -60, -100, -35, 4, 5, 3, 5]
      },
      pointColor: [],
      grading: {
        shadows: { h: 52, s: 25, l: 1 },
        midtones: { h: 37, s: 10, l: 0 },
        highlights: { h: 66, s: 0, l: 3 },
        global: { h: 0, s: 0, l: 0 },
        blending: 67, balance: 14
      },
      sharpen: { amount: 51, radius: 1.6, masking: 89 },
      nr: { luma: 10, chroma: 15, speckle: 5 },
      optics: {
        profile: 'auto', distortion: 100, vignetting: 100, ca: true,
        manualDistortion: 0, manualVignette: 0, manualMidpoint: 50,
        vertical: 0, horizontal: 0
      },
      profile: 'color',
      cameraLook: false,
      look: { lut: null, amount: 100 }
    }
  },
  ...EXTRA_PRESETS,
];


// Named color characters for the complete preset collection.
// HSL channel order: red, orange, yellow, green, aqua, blue, purple, magenta.
const PRESET_COLOR_PROFILES = {
  natural: { sat:[0,-3,-5,-6,0,-2,0,0] },
  vivid: { sat:[2,5,3,4,5,5,2,2] },
  landscape: { hue:[0,-2,-8,8,-5,-8,0,0], sat:[0,2,-8,12,8,8,-4,-4], lum:[0,5,2,3,4,-8,0,0] },
  sunrise: { hue:[0,-3,-8,5,-4,-6,0,0], sat:[0,5,-8,8,4,5,-3,-3], lum:[0,5,0,3,2,-5,0,0], grading:{highlights:{h:38,s:18,l:2},shadows:{h:205,s:8,l:-1}} },
  green: { hue:[0,-4,-10,10,-8,-8,0,0], sat:[0,2,-12,14,6,4,-5,-5], lum:[0,4,0,6,2,-4,0,0] },
  street: { hue:[0,-4,-8,4,-5,-8,0,0], sat:[-4,2,-8,-8,2,4,-5,-5], lum:[0,2,-2,-4,0,-6,0,0] },
  streetBlue: { hue:[0,-5,-10,4,-8,-12,0,0], sat:[-5,-4,-8,-12,8,12,-5,-5], lum:[0,2,-2,-4,3,-5,0,0], grading:{shadows:{h:205,s:20,l:-2},highlights:{h:195,s:10,l:1}} },
  portrait: { hue:[0,1,-3,-5,0,0,0,0], sat:[-5,-4,-10,-12,-5,-8,-5,-5], lum:[2,8,2,-2,0,0,0,0], grading:{highlights:{h:38,s:8,l:2},shadows:{h:210,s:5,l:0}} },
  creamy: { hue:[0,2,-4,-8,0,0,0,0], sat:[-6,-5,-12,-16,-8,-10,-6,-6], lum:[2,10,2,-2,0,0,0,0], grading:{highlights:{h:40,s:12,l:3},shadows:{h:30,s:5,l:1}} },
  newborn: { hue:[0,1,-4,-8,0,0,0,0], sat:[-8,-6,-12,-16,-8,-10,-8,-8], lum:[2,10,2,-3,0,0,0,0], grading:{highlights:{h:42,s:10,l:3},shadows:{h:35,s:5,l:1}} },
  wedding: { hue:[0,1,-5,-8,0,0,0,0], sat:[-8,-6,-12,-15,-8,-10,-8,-8], lum:[2,8,2,-2,0,0,0,0], grading:{highlights:{h:42,s:12,l:3},shadows:{h:28,s:7,l:1}} },
  food: { hue:[0,2,-5,-8,0,-3,0,0], sat:[2,8,-8,-12,0,-5,-4,-4], lum:[0,5,0,-3,0,-3,0,0], grading:{highlights:{h:38,s:12,l:2},shadows:{h:28,s:5,l:0}} },
  night: { hue:[0,-5,-8,-5,8,-10,0,0], sat:[-5,-8,-10,-12,10,12,2,2], lum:[0,-2,-4,-8,3,-8,0,0], grading:{shadows:{h:210,s:20,l:-4},highlights:{h:195,s:8,l:0}} },
  milky: { hue:[0,-3,-8,-8,10,-12,0,0], sat:[-4,-6,-10,-12,12,16,2,2], lum:[0,-2,-4,-8,5,-10,0,0], grading:{shadows:{h:220,s:14,l:-3},highlights:{h:205,s:8,l:1}} },
  travel: { hue:[0,-2,-6,4,-4,-6,0,0], sat:[0,3,-8,5,3,5,-3,-3], lum:[0,4,0,3,2,-5,0,0], grading:{highlights:{h:38,s:12,l:2},shadows:{h:205,s:8,l:0}} },
  bali: { hue:[0,-4,-8,6,-4,-8,0,0], sat:[-4,2,-12,5,2,5,-4,-4], lum:[0,3,-2,2,2,-6,0,0], grading:{shadows:{h:28,s:12,l:0},highlights:{h:40,s:16,l:2}} },
  film: { hue:[0,2,-5,-8,0,-3,0,0], sat:[-8,-6,-12,-14,-8,-10,-5,-5], lum:[2,5,0,-2,0,-3,0,0], grading:{shadows:{h:205,s:10,l:1},highlights:{h:38,s:12,l:2}} },
  sepia: { hue:[0,0,0,0,0,0,0,0], sat:[-20,-20,-20,-20,-20,-20,-20,-20], grading:{shadows:{h:30,s:22,l:1},midtones:{h:35,s:25,l:1},highlights:{h:42,s:18,l:2}} },
  desert: { hue:[0,3,-8,-12,-4,-8,0,0], sat:[-4,8,-8,-14,-5,-8,-4,-4], lum:[0,5,0,-4,0,-5,0,0], grading:{highlights:{h:42,s:22,l:3},shadows:{h:28,s:10,l:0}} },
  kodachrome: { hue:[0,2,-8,-8,0,-5,0,0], sat:[-2,8,-10,-10,0,4,-3,-3], lum:[0,4,-2,-3,0,-5,0,0], grading:{highlights:{h:38,s:14,l:2},shadows:{h:205,s:8,l:0}} },
  portra: { hue:[0,2,-5,-8,0,-3,0,0], sat:[-8,-5,-12,-14,-8,-10,-5,-5], lum:[2,8,0,-3,0,-3,0,0], grading:{highlights:{h:38,s:12,l:2},shadows:{h:28,s:8,l:1}} },
  moody: { hue:[0,-4,-8,4,-4,-8,0,0], sat:[-8,-8,-14,-16,-8,-8,-5,-5], lum:[0,2,-3,-5,-2,-8,0,0], grading:{shadows:{h:212,s:28,l:-5},highlights:{h:36,s:18,l:2}} },
  cinematic: { hue:[0,-8,-10,12,-4,-12,-4,0], sat:[-8,-2,-10,-18,8,10,-4,-4], lum:[0,2,-4,-5,3,-8,-2,0], grading:{shadows:{h:202,s:30,l:-4},highlights:{h:34,s:28,l:3}} },
  dramatic: { hue:[0,-3,-8,4,-4,-8,0,0], sat:[-3,4,-8,-10,0,3,-3,-3], lum:[0,0,-3,-5,-2,-8,0,0], grading:{shadows:{h:215,s:12,l:-4},highlights:{h:38,s:10,l:1}} },
  vintage: { hue:[0,2,-8,-10,0,-5,0,0], sat:[-14,-10,-16,-18,-12,-14,-8,-8], lum:[3,6,0,-3,0,-4,0,0], grading:{shadows:{h:28,s:14,l:2},highlights:{h:42,s:18,l:3}} },
  cool: { hue:[0,-5,-10,-4,8,-12,0,0], sat:[-8,-10,-12,-12,10,12,0,0], lum:[0,-2,-4,-4,3,-6,0,0], grading:{shadows:{h:210,s:24,l:-2},highlights:{h:195,s:12,l:1}} },
  bright: { hue:[0,0,-5,-5,0,-3,0,0], sat:[-3,2,-8,-8,0,0,-3,-3], lum:[2,6,2,0,2,0,0,0], grading:{highlights:{h:42,s:8,l:3},shadows:{h:35,s:4,l:1}} },
  teal: { hue:[0,-10,-12,18,-4,-18,-8,0], sat:[-10,8,-10,-18,18,22,-4,-4], lum:[0,0,-4,-6,4,-8,-2,0], grading:{shadows:{h:202,s:48,l:-5},highlights:{h:32,s:48,l:5}} },
  cyber: { hue:[0,-18,-24,18,-12,28,12,0], sat:[4,18,28,22,18,38,30,18], lum:[-6,-8,-10,4,4,-8,-5,0], grading:{shadows:{h:190,s:62,l:-8},highlights:{h:315,s:58,l:5}} },
  luxury: { hue:[0,0,-5,-8,0,-4,0,0], sat:[-8,-8,-14,-18,-10,-12,-6,-6], lum:[0,4,0,-3,0,-4,0,0], grading:{highlights:{h:40,s:10,l:2},shadows:{h:30,s:6,l:0}} },
  monochrome: { sat:[-100,-100,-100,-100,-100,-100,-100,-100] },
  bwSoft: { sat:[-100,-100,-100,-100,-100,-100,-100,-100], lum:[2,5,0,0,0,-3,0,0] },
};

const PRESET_COLOR_PROFILE_BY_NAME = {
  'Natural':'natural', 'Vivid':'vivid', 'Landscape Pop':'landscape',
  'Portrait Glow':'portrait', 'Clean Editorial':'natural', 'Soft Daylight':'portrait',
  'Golden Hour':'sunrise', 'Cool Morning':'cool',
  'Moody':'moody', 'Cinematic':'cinematic', 'Dramatic':'dramatic',
  'Vintage':'vintage', 'Cool':'cool', 'Bright':'bright',
  'Teal & Orange':'teal', 'Cyberpunk':'cyber',
  'Quiet Luxury':'luxury', 'Night Cinema':'night',
  'Soft Matte':'bwSoft', 'Faded Film':'film', 'Chrome':'street',
  'Warm Analog':'vintage', 'Street Chrome':'street', 'B&W Classic':'monochrome',
  'B&W High Contrast':'monochrome', 'B&W Soft':'bwSoft',
  'Wedding Skin Cool Editorial':'wedding',
  'Beautiful Sunrise':'sunrise', 'Cinematic HDR':'cinematic',
  'Black and White HDR':'monochrome', 'The Summit':'landscape',
  'Rising Star':'landscape', 'Green Hills':'green',
  'Street View':'street', 'Busy City':'street', 'Street Blue':'streetBlue',
  'Eric Kim Street':'street', 'Portrait':'portrait',
  'Shutter Pulse Cinematic':'cinematic', 'Mobile Portrait':'portrait',
  'Creamy Portrait':'creamy', 'Shadowze':'monochrome', 'Contrast Noir':'monochrome',
  'Tiny Smile':'newborn', 'WeEdit Newborn':'newborn', 'Whispys':'newborn',
  'Mini Enlighten':'wedding', 'Take A Vow':'wedding',
  'Greater Than Gatsby Wedding':'wedding',
  "Dani's Cookings":'food', 'Food':'food',
  'City at Night':'night', 'Milky Way':'milky',
  'Travel by Nomanbefore':'travel', 'Travel Presets':'travel', 'Bali Mood':'bali',
  '35mm':'film', 'Seeped in Sepia':'sepia', 'Holga':'vintage',
  'Historian':'monochrome', 'Desert Sun':'desert',
  'Kodachrome':'kodachrome', 'Kodak Portra':'portra',
};

function applyPresetColorCharacters(presets) {
  for (const preset of presets) {
    const profile = PRESET_COLOR_PROFILES[PRESET_COLOR_PROFILE_BY_NAME[preset.name]];
    if (!profile) continue;
    const settings = preset.settings;
    const old = settings.hsl || {};
    const add = (a, b) => b.map((v, i) => Math.max(-100, Math.min(100, (a?.[i] || 0) + v)));
    settings.hsl = {
      ...old,
      ...(profile.hue ? {hue:add(old.hue, profile.hue)} : {}),
      ...(profile.sat ? {sat:add(old.sat, profile.sat)} : {}),
      ...(profile.lum ? {lum:add(old.lum, profile.lum)} : {}),
    };
    if (profile.grading) {
      settings.grading = {...(settings.grading || {}), ...profile.grading};
    }
  }
}
applyPresetColorCharacters(PRESETS);

export function aspectRatioOf(g, imgAspect) {
  const natural = g.rot90 % 2 ? 1 / imgAspect : imgAspect;
  if (g.aspect === 'original') return natural;
  if (g.aspect === 'free') return null;
  const [a, b] = g.aspect.split(':').map(Number);
  return a / b;
}
