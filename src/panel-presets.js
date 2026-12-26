// Presets: hover to preview on the photo, click to apply. Thumbnails render with the real engine.
import { el } from './util.js';
import { section, iconButton, button, popMenu, slider } from './ui.js';
import { prefs, savePrefs } from './account.js';
import { readRecipe } from './recipe.js';
import { importPresetFiles } from './lrpresets.js';
import { PRESETS, developSettings, withSettings } from './params.js';

const KEY = 'lumen:presets';
const FAV_KEY = 'lumen:preset-favorites';

function loadUser() {
  try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; }
}
function saveUser(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage full */ }
}
function loadFavorites() {
  try { return new Set(JSON.parse(localStorage.getItem(FAV_KEY) || '[]')); } catch { return new Set(); }
}
function saveFavorites(set) {
  try { localStorage.setItem(FAV_KEY, JSON.stringify([...set])); } catch { /* storage full */ }
}

function exportPresetFile(presets, filename = 'PhotoLab-presets') {
  const data = {
    format: 'rembrandt-presets',
    version: 1,
    exportedAt: new Date().toISOString(),
    presets: presets.map(({ name, group, settings, adaptive, lr, partial }) => ({
      name, group: group || 'Your presets',
      settings: developSettings(settings),
      ...(adaptive !== undefined ? { adaptive } : {}),
      ...(lr ? { lr: true, partial: true } : {}),
    })),
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filename.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '') || 'PhotoLab-presets'}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const presetKey = (p) => p.id || `builtin:${p.group || ''}:${p.name}`;

// Built-in presets followed by the user's own.
export const allPresets = () => [...PRESETS, ...loadUser().map((p) => ({ ...p, group: p.lr ? lrGroup(p) : 'Your presets' }))];
// Imported Lightroom presets keep their Lightroom group, in sections of their own.
const lrGroup = (p) => `Lightroom · ${p.group || 'Imported'}`;

const PRESET_BADGE = {
  Color: { icon: 'drop', color: 'linear-gradient(135deg,#ff5f9e,#a55cff)' },
  Mood: { icon: 'sun', color: 'linear-gradient(135deg,#ffc04d,#ff7a1a)' },
  Film: { icon: 'fx', color: 'linear-gradient(135deg,#c08457,#7a4b2a)' },
  'B&W': { icon: 'contrast', color: 'linear-gradient(135deg,#d4d4d8,#52525b)' },
};

export function buildPresetsPanel(app) {
  const root = el('div', { class: 'panel-view' });
  let cards = [];
  const intensities = new Map();
  let activePreset = null;
  let presetBase = null;
  let selectedPreset = null;
  let selectedStrength = 100;

  function syncActivePreset() {
    const active = app.images[app.cur]?.presetFilter;
    if (!active?.preset) return;

    selectedPreset = active.preset;
    selectedStrength = active.amount ?? 100;
    intensities.set(presetKey(active.preset), selectedStrength);
  }

  let favoritesOnly = false;

  // Blend the original photo settings with the complete preset result.
  function curveValue(points, x) {
    if (!points?.length) return x;
    if (x <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
      const [x1, y1] = points[i - 1], [x2, y2] = points[i];
      if (x <= x2) {
        const t = x2 === x1 ? 0 : (x - x1) / (x2 - x1);
        return y1 + (y2 - y1) * t;
      }
    }
    return points[points.length - 1][1];
  }

  function blendValue(a, b, t, key = '') {
    if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * t;

    if (Array.isArray(a) && Array.isArray(b)) {
      if (['master', 'r', 'g', 'b'].includes(key) &&
          a.every(v => Array.isArray(v) && v.length === 2) &&
          b.every(v => Array.isArray(v) && v.length === 2)) {
        return b.map(([x, y]) => [x, curveValue(a, x) + (y - curveValue(a, x)) * t]);
      }
      if (a.length === b.length) return b.map((v, i) => blendValue(a[i], v, t, key));
      return t < 0.5 ? a : b;
    }

    if (a && b && typeof a === 'object' && typeof b === 'object') {
      const out = {};
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (!(k in a)) out[k] = b[k];
        else if (!(k in b)) out[k] = a[k];
        else out[k] = blendValue(a[k], b[k], t, k);
      }
      return out;
    }

    return t < 0.5 ? a : b;
  }

  function blendSettings(base, target, amount) {
    return blendValue(base, target, Math.max(0, Math.min(100, amount)) / 100);
  }

  // Presets only modify global tone and color; all other edits stay untouched.
  const PRESET_FIELDS = [
    'exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks',
    'temp', 'tint', 'vibrance', 'saturation', 'bw',
    'hsl', 'pointColor', 'grading', 'curve',
  ];

  function copyPresetData(value) {
    return value == null ? value : JSON.parse(JSON.stringify(value));
  }

  function makeTarget(p, base) {
    const target = copyPresetData(base);
    const styled = withSettings(base, app.presetLook(p), app.img.aspect);
    for (const field of PRESET_FIELDS) {
      if (field in styled) target[field] = copyPresetData(styled[field]);
    }
    return target;
  }

  function lookFor(p, amount = 100) {
    const key = presetKey(p);
    if (activePreset?.key === key) {
      return blendSettings(activePreset.base, activePreset.target, amount);
    }
    const base = copyPresetData(presetBase || app.params);
    return blendSettings(base, makeTarget(p, base), amount);
  }

  function applyPreset(p, amount) {
  selectedPreset = p;
  selectedStrength = amount;
  intensities.set(presetKey(p), amount);

  app.setPresetFilter({
    preset: p,
    amount,
  });

  renderThumbs();
  cards.forEach((item) => {
    const active = presetKey(item.preset) === presetKey(p);
    item.cv.closest('.preset')?.classList.toggle('active', active);
  });
  }

  function card(p, user) {
    const cv = el('canvas', { class: 'preset-thumb', width: 1, height: 1 });
    const key = presetKey(p);
    const activeKey = () => {
      const active = app.images[app.cur]?.presetFilter;
      return active?.preset ? presetKey(active.preset) : null;
    };
    const amount = () => intensities.get(key) ?? 100;
    const favorite = loadFavorites().has(key);

    const star = iconButton('star', favorite ? 'Remove from favorites' : 'Add to favorites', (e) => {
      e.stopPropagation();
      const set = loadFavorites();
      if (set.has(key)) set.delete(key); else set.add(key);
      saveFavorites(set);
      build();
    }, 'sm preset-fav' + (favorite ? ' on' : ''));

    const c = el('button', { class: 'preset', title: `Apply ${p.name}` },
      cv, el('span', { class: 'preset-name' }, p.name), star,
      user ? iconButton('download', 'Export preset', (e) => {
        e.stopPropagation();
        exportPresetFile([p], p.name);
        app.toast(`Exported “${p.name}”`);
      }, 'sm preset-export') : null,
      user ? iconButton('trash', 'Delete preset', (e) => {
        e.stopPropagation();
        saveUser(loadUser().filter((x) => x.id !== p.id));
        build();
      }, 'sm preset-del') : null
    );

    const markActive = () => {
      const active = activeKey() === key;
      c.classList.toggle('active', active);
      c.title = active ? `✓ Active: ${p.name}` : `Apply ${p.name}`;
    };

    markActive();

    // c.addEventListener('mouseenter', () => {
    //   app.previewPresetFilter({
    //   preset: p,
    //   amount: amount(),
    //   });
    // });

    // c.addEventListener('mouseleave', () => {
    //   app.previewPresetFilter(undefined);
    // });

    c.addEventListener('click', () => {
      app.previewSettings(null);
      const amount = intensities.get(key) ?? 100;
      applyPreset(p, amount);
      const range = root.querySelector('.preset-intensity input[type="range"]');
      const value = root.querySelector('.preset-intensity input.val');
      renderThumbs();
    });

    cards.push({ cv, preset: p, amount, done: false });
    return c;
  }

  function build() {
    syncActivePreset();
    root.textContent = '';
    cards = [];

    const intensityCtl = slider({
      label: 'Intensity',
      min: 0, max: 100, def: 100,
      get: () => selectedStrength,
      set: (v) => {
  selectedStrength = v;

  if (!selectedPreset) return;

  intensities.set(presetKey(selectedPreset), v);

  app.previewPresetFilter({
    preset: selectedPreset,
    amount: v,
  });
},

commit: () => {
  if (!selectedPreset) return;

  app.setPresetFilter({
    preset: selectedPreset,
    amount: selectedStrength,
  });

  renderThumbs();
},
      format: (v) => `${Math.round(v)}%`,
    });
    intensityCtl.el.classList.add('preset-intensity');
    root.append(intensityCtl.el);
    const user = loadUser();
    // Import presets exported by PhotoLab.
    const importPhotoLab = () => {
      const input = el('input', { type: 'file', accept: '.json,application/json' });
      input.addEventListener('change', async () => {
        const file = input.files?.[0];
        if (!file) return;
        try {
          const data = JSON.parse(await file.text());
          if (data.format !== 'rembrandt-presets' || data.version !== 1 ||
              !Array.isArray(data.presets) || !data.presets.length) {
            throw new Error('Invalid PhotoLab preset file');
          }
          const valid = data.presets.filter((p) =>
            typeof p.name === 'string' && p.name.trim() &&
            p.settings && typeof p.settings === 'object' && !Array.isArray(p.settings)
          );
          if (!valid.length) throw new Error('No valid presets found');

          const list = loadUser();
          for (const p of valid) {
            list.push({
              id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
              name: p.name.trim(),
              group: p.group || 'Your presets',
              settings: developSettings(p.settings),
              ...(p.adaptive !== undefined ? { adaptive: p.adaptive } : {}),
              ...(p.lr ? { lr: true, partial: true } : {}),
            });
          }
          saveUser(list);
          build();
          app.toast(`Imported ${valid.length} preset${valid.length === 1 ? '' : 's'}`);
        } catch (err) {
          app.toast(`Couldn't import preset: ${err.message}`);
        }
      });
      input.click();
    };

    // Lightroom .xmp / .lrtemplate presets, or zip packs of them (lrpresets.js).
    const importLr = () => {
      const input = el('input', { type: 'file', multiple: true, accept: '.xmp,.lrtemplate,.zip,application/zip' });
      input.addEventListener('change', async () => {
        if (!input.files.length) return;
        try {
          const r = await importPresetFiles([...input.files]);
          if (!r.presets.length) { app.toast('No Lightroom presets found in those files'); return; }
          // Same name in the same group: the new one replaces the old.
          const key = (p) => `${p.group || ''}|${p.name}`;
          const fresh = new Set(r.presets.map(key));
          const list = loadUser().filter((p) => !(p.lr && fresh.has(key(p))));
          let n = 0;
          for (const p of r.presets) list.push({ id: `${Date.now().toString(36)}${(n++).toString(36)}`, name: p.name, group: p.group, lr: true, partial: true, settings: p.settings });
          saveUser(list);
          build();
          const groups = new Set(r.presets.map((p) => p.group || 'Imported')).size;
          const left = r.missing.length ? ` Not brought over: ${r.missing.map(([what, c]) => `${what} (${c})`).join(', ')}.` : '';
          app.toast(`Imported ${r.presets.length} preset${r.presets.length === 1 ? '' : 's'}${groups > 1 ? ` in ${groups} groups` : ''}.${left}`, { ms: left ? 10000 : 5000 });
        } catch (err) { app.toast(`Couldn't import: ${err.message}`); }
      });
      input.click();
    };
    // Extras live in one ⋯ menu so the panel stays a grid of looks.
    const more = iconButton('more', 'Preset options', (e) => {
      e.stopPropagation();
      popMenu(e.currentTarget, [
        { label: 'Fit presets to each photo', checked: prefs.adaptivePresets !== false, onClick: () => { prefs.adaptivePresets = prefs.adaptivePresets === false; savePrefs(); cards.forEach((c) => { c.done = false; }); renderThumbs(); app.toast(prefs.adaptivePresets ? 'Presets now start from each photo’s own exposure and tones' : 'Presets apply their exact values'); } },
        { label: 'Show favorites only', checked: favoritesOnly, onClick: () => { favoritesOnly = !favoritesOnly; build(); } },
        { label: 'Use the look of a photo…', icon: 'photos', onClick: fromPhoto },
        { label: 'Import PhotoLab presets…', icon: 'upload', onClick: importPhotoLab },
        { label: 'Export all your presets…', icon: 'download', onClick: () => {
          const all = loadUser();
          if (!all.length) { app.toast('No custom presets to export'); return; }
          exportPresetFile(all);
          app.toast(`Exported ${all.length} presets`);
        } },
        { label: 'Import Lightroom presets…', icon: 'presets', onClick: importLr },
      ]);
    }, 'sm');
    const mine = section('Your presets', { id: 'presets-user', right: more, badge: { icon: 'save', color: 'linear-gradient(135deg,#34d399,#0ea5e9)' } });
    const nameInput = el('input', { class: 'text-input', id: 'presetName', value: `My preset ${user.length + 1}`, spellcheck: 'false', 'aria-label': 'Preset name' });
    const save = () => {
      const name = nameInput.value.trim();
      if (!name) return;
      saveUser([...user, { id: Date.now().toString(36), name, settings: developSettings(app.params), adaptive: false }]);
      app.toast(`Saved “${name}”`);
      build();
    };
    const form = el('div', { class: 'preset-save', hidden: true }, nameInput, button('Save', save, 'sm primary'));
    nameInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') save();
      if (e.key === 'Escape') form.hidden = true;
    });
    const open = button('Save current look', () => {
      form.hidden = false;
      open.hidden = true;
      nameInput.focus();
      nameInput.select();
    }, 'sm ghost', 'save');
    // "How was this edited?": the recipe inside a photo exported from Rembrandt (recipe.js).
    const fromPhoto = () => {
      const input = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
      input.addEventListener('change', async () => {
        const file = input.files[0];
        if (!file) return;
        const r = await readRecipe(file);
        if (!r) { app.toast('That photo has no Rembrandt recipe. Export with “Include how it was edited” to add one.'); return; }
        app.applySettings(r.settings);
        const name = file.name.replace(/\.[^.]+$/, '');
        app.toast(`Look of “${name}”: ${r.text.slice(0, 3).join(', ')}${r.text.length > 3 ? '…' : ''}`, {
          ms: 7000,
          action: { label: 'Save as preset', onClick: () => { saveUser([...loadUser(), { id: Date.now().toString(36), name, settings: r.settings }]); build(); } },
        });
      });
      input.click();
    };
    mine.body.append(open, form);
    const visible = (p) => !favoritesOnly || loadFavorites().has(presetKey(p));
    const own = user.filter((p) => !p.lr && visible(p));
    if (own.length) mine.body.append(el('div', { class: 'preset-grid' }, own.map((p) => card(p, true))));
    root.append(mine.el);

    // Imported Lightroom presets: one collapsed section per Lightroom group.
    const imported = user.filter((p) => p.lr);
    for (const g of [...new Set(imported.map(lrGroup))]) {
      const list = imported.filter((p) => lrGroup(p) === g && visible(p));
      if (!list.length) continue;
      const s = section(g, { id: 'presets-lr-' + g, open: false, badge: { icon: 'presets', color: 'linear-gradient(135deg,#31a8ff,#0a5bd6)' } });
      s.body.append(el('div', { class: 'preset-grid' }, list.map((p) => card(p, true))));
      root.append(s.el);
    }

    const groups = [...new Set(PRESETS.filter(visible).map((p) => p.group))];
    for (const g of groups) {
      const s = section(g, { id: 'presets-' + g, badge: PRESET_BADGE[g] || PRESET_BADGE.Color });
      s.body.append(el('div', { class: 'preset-grid' }, PRESETS.filter((p) => p.group === g && visible(p)).map((p) => card(p, false))));
      root.append(s.el);
    }

    renderThumbs();
  }

  let job = 0;
  function renderThumbs() {
    const my = ++job;
    let i = 0;
    const step = () => {
      if (my !== job || !app.img || !root.isConnected) return;
      let c = cards[i++];
      // Cards in collapsed sections wait until their section opens.
      while (c && (c.done || !c.cv.offsetParent)) c = cards[i++];
      if (!c) { app.requestRender(); return; }
      c.done = true;
      const params = app.presetFilterParams(app.params, {
        preset: c.preset,
        amount: c.amount(),
      });
      params.masks = [];
      const img = app.renderSmall(params, 144);
      if (img) {
        c.cv.width = img.width;
        c.cv.height = img.height;
        c.cv.getContext('2d').putImageData(img, 0, 0);
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // Opening a section renders the thumbnails it shows.
  root.addEventListener('click', (e) => { if (e.target.closest('.sec-head')) requestAnimationFrame(renderThumbs); });
  build();
  return { el: root, refresh: () => {}, rebuild: build, thumbs: () => { cards.forEach((c) => { c.done = false; }); renderThumbs(); } };
}
