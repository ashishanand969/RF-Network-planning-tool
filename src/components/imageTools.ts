import type { PlanImage, Wall } from '../lib/types';
import { assignMaterials, detectWalls, type DetectOptions } from '../lib/wallDetect';
import { uid } from '../lib/defaults';

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode image — use PNG, JPG or SVG.'));
    img.src = src;
  });
}

export function readFileAsDataUrl(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(f);
  });
}

export async function planImageFromFile(f: File): Promise<PlanImage> {
  const ok = /\.(png|jpe?g|svg)$/i.test(f.name) || /^image\/(png|jpeg|svg\+xml)$/.test(f.type);
  if (!ok) throw new Error('Unsupported layout format — upload PNG, JPG or SVG.');
  if (f.size > 25 * 1024 * 1024) throw new Error('Layout file is larger than 25 MB.');
  const src = await readFileAsDataUrl(f);
  const img = await loadImage(src);
  let w = img.naturalWidth;
  let h = img.naturalHeight;
  if (!w || !h) {
    // SVG without intrinsic size
    w = 1600;
    h = 1000;
  }
  if (w < 50 || h < 50) throw new Error('Layout image is too small (min 50 × 50 px).');
  return { src, width: w, height: h, fileName: f.name };
}

/** Rasterise (downscaled) and run draft wall detection; returns walls in plan pixels. */
export async function detectDraftWalls(image: PlanImage, opts: DetectOptions = {}): Promise<Wall[]> {
  const img = await loadImage(image.src);
  const maxSide = 1400;
  const k = Math.min(1, maxSide / Math.max(image.width, image.height));
  const w = Math.round(image.width * k);
  const h = Math.round(image.height * k);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h);
  const segs = detectWalls({ width: w, height: h, data: data.data }, opts);
  const mats = assignMaterials(segs);
  return segs.map((s, i) => ({
    id: uid('dw'),
    a: { x: s.a.x / k, y: s.a.y / k },
    b: { x: s.b.x / k, y: s.b.y / k },
    materialId: mats[i],
    draft: true,
  }));
}
