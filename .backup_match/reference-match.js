// Reference-image color matching for Rembrandt.
// Local processing only. No network access.

import { measure, matchTo } from './consistent.js';

const MAX_EDGE = 192;

export async function readReferenceImage(file) {
  if (!file || !file.type?.startsWith('image/')) {
    throw new Error('Please choose an image file.');
  }

  const bitmap = await createImageBitmap(file);

  try {
    const scale = Math.min(
      1,
      MAX_EDGE / Math.max(bitmap.width, bitmap.height)
    );

    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;

    const ctx = canvas.getContext('2d', {
      willReadFrequently: true
    });

    if (!ctx) {
      throw new Error('Canvas is unavailable.');
    }

    ctx.drawImage(bitmap, 0, 0, w, h);

    const pixels = ctx.getImageData(0, 0, w, h);

    return {
      measurement: measure(pixels.data, w, h),
      width: w,
      height: h,
      name: file.name
    };
  } finally {
    bitmap.close?.();
  }
}

export async function matchReferenceToPhoto(
  app,
  reference,
  params = app.params
) {
  if (!app?.engine?.L || !app?.img) {
    throw new Error('Open a photo before applying Color Match.');
  }

  const target = reference?.measurement;

  if (!target) {
    throw new Error('Choose a valid reference image first.');
  }

  const render = async (p) => {
    const crop = p.geometry.crop;

    if (!crop?.w || !crop?.h) {
      throw new Error('Invalid photo crop geometry.');
    }

    const aspect = crop.w / crop.h;

    const w = Math.max(
      1,
      Math.round(aspect >= 1 ? MAX_EDGE : MAX_EDGE * aspect)
    );

    const h = Math.max(
      1,
      Math.round(aspect >= 1 ? MAX_EDGE / aspect : MAX_EDGE)
    );

    const pixels = app.engine.readPixels(p, w, h, {
      ...app.outputMats(p, w, h),
      scale: h / crop.h,
      cropTest: true
    });

    return {
      data: new Uint8ClampedArray(
        pixels.buffer,
        pixels.byteOffset,
        pixels.byteLength
      ),
      w,
      h
    };
  };

  return matchTo(params, target, render);
}