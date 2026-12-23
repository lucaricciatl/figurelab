// Image assets: loading from disk/browser, plus the vignette compositing cache.
import { state, uid, PT_TO_MM } from './model.js';

const vignetteCache = new Map();
const MAX_VIG = 2200;

function decodeImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('could not decode image'));
    img.src = src;
  });
}

export async function registerAsset(id, meta) {
  const img = await decodeImage(meta.dataUrl);
  const a = {
    id, dataUrl: meta.dataUrl, img,
    width: img.naturalWidth, height: img.naturalHeight,
    name: meta.name || 'image', path: meta.path || '', dpi: meta.dpi || 300,
  };
  state.assets.set(id, a);
  return a;
}

export async function assetFromPath(path) {
  const r = await fetch('/api/load-image', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }),
  });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || 'load failed');
  const id = uid('a');
  const a = await registerAsset(id, j);
  a.path = path;
  return a;
}

export async function assetFromFile(file) {
  const dataUrl = await new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(file);
  });
  const id = uid('a');
  const a = await registerAsset(id, { dataUrl, name: file.name, dpi: 300 });
  return a;
}

// ---- SVG assets (imported icons): kept as source so the renderer, the SVG writer and
// retinting all work from the original vector, not a bitmap.
function svgSize(svgText) {
  const tag = /<svg[^>]*>/i.exec(svgText);
  const attrs = tag ? tag[0] : '';
  const w = parseFloat((/width="([\d.]+)(px)?"/i.exec(attrs) || [])[1]);
  const h = parseFloat((/height="([\d.]+)(px)?"/i.exec(attrs) || [])[1]);
  const vb = /viewBox="([-\d.\s]+)"/i.exec(attrs);
  if (vb) {
    const parts = vb[1].trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4) return { w: parts[2], h: parts[3] };
  }
  return { w: w || 100, h: h || 100 };
}

export function svgDataUrl(svgText, color) {
  let src = String(svgText || '');
  if (color) src = src.replace(/currentColor/gi, color);
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(src);
}

export async function registerSvgAsset(id, svgText, color = '') {
  const { w, h } = svgSize(svgText);
  const img = await decodeImage(svgDataUrl(svgText, color));
  const a = { id, svg: svgText, img, width: w, height: h, name: 'SVG', isSvg: true, color };
  state.assets.set(id, a);
  return a;
}

export async function retintSvgAsset(id, color) {
  const a = state.assets.get(id);
  if (!a || !a.isSvg) return null;
  const img = await decodeImage(svgDataUrl(a.svg, color));
  a.img = img;
  a.color = color;
  return a;
}

export function getAsset(L) {
  return L && L.assetId ? state.assets.get(L.assetId) || null : null;
}

// Natural placement: physical size at the file's own dpi, capped to the page.
export function placementSize(asset, doc) {
  const ppm = (asset.dpi && asset.dpi > 1) ? asset.dpi : 300;
  let w = asset.width / ppm * 25.4;
  let h = asset.height / ppm * 25.4;
  const maxW = doc.widthMm * 0.72, maxH = doc.heightMm * 0.72;
  if (w > maxW) { const k = maxW / w; w *= k; h *= k; }
  if (h > maxH) { const k = maxH / h; w *= k; h *= k; }
  return { w, h };
}

// ------------------------------------------------------------------ vignette
function vigKey(L) {
  return [
    L.assetId, JSON.stringify(L.crop), JSON.stringify(L.vignette),
    L.w.toFixed(4), L.h.toFixed(4),
  ].join('|');
}

/** Returns an offscreen canvas holding the cropped image with the vignette
 *  applied, or null when the layer needs no compositing. */
export function vignetteCanvas(L) {
  const v = L.vignette;
  if (!v || !v.on) return null;
  const a = getAsset(L);
  if (!a) return null;
  // never bake a vignette from an image that isn't decoded yet: the empty result would be
  // cached under a key that stays valid once the pixels arrive
  if (!a.img || !a.img.complete || !a.img.naturalWidth) return null;
  const key = vigKey(L);
  const hit = vignetteCache.get(key);
  if (hit) {
    // a cached canvas can lose its backing store under memory pressure: reusing it would paint
    // nothing at all, so drop it and composite again
    const hg = hit.getContext('2d');
    if (hg && hg.isContextLost && hg.isContextLost()) vignetteCache.delete(key);
    else return hit;
  }

  const cr = L.crop || { x: 0, y: 0, w: 1, h: 1 };
  const sx = cr.x * a.width, sy = cr.y * a.height;
  const sw = Math.max(1, cr.w * a.width), sh = Math.max(1, cr.h * a.height);

  // Render at native crop resolution, capped so huge files stay interactive.
  const k = Math.min(1, MAX_VIG / Math.max(sw, sh));
  const W = Math.max(2, Math.round(sw * k)), H = Math.max(2, Math.round(sh * k));

  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  // a failed allocation leaves a zero-sized canvas; caching that would blank the layer
  if (c.width !== W || c.height !== H) return null;
  const g = c.getContext('2d');
  if (!g || (g.isContextLost && g.isContextLost())) return null;   // lost backing store: retry next frame, don't cache
  g.imageSmoothingQuality = 'high';
  g.drawImage(a.img, sx, sy, sw, sh, 0, 0, W, H);

  // r is a fraction of the frame: 1.0 = ellipse/rect inscribed in the image edges
  const r = Math.max(0.02, v.r ?? 0.9) * 0.5;
  const cx = v.cx ?? 0.5, cy = v.cy ?? 0.5;
  const feather = Math.max(0, Math.min(1, v.feather ?? 0.45));
  const sigma = feather * r * Math.min(W, H) * 0.5;

  if (v.mode === 'shade') {
    // Classic vignette: transparent centre, darkened edges.
    g.save();
    g.scale(W, H);
    const grad = g.createRadialGradient(cx, cy, Math.max(0, r * (1 - feather)), cx, cy, r);
    const amt = Math.max(0, Math.min(1, v.amount ?? 0.65));
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(0.65, `rgba(0,0,0,${(amt * 0.35).toFixed(4)})`);
    grad.addColorStop(1, `rgba(0,0,0,${amt.toFixed(4)})`);
    g.fillStyle = grad;
    g.fillRect(0, 0, 1, 1);
    g.restore();
  } else {
    // Feather mask: keep the shape, make the rest transparent.
    const m = document.createElement('canvas');
    m.width = W; m.height = H;
    const mg = m.getContext('2d');
    if (sigma > 0.5) mg.filter = `blur(${sigma.toFixed(1)}px)`;
    mg.fillStyle = '#fff';
    if (v.shape === 'rect') {
      const x = (cx - r) * W, y = (cy - r) * H, w = 2 * r * W, h = 2 * r * H;
      mg.fillRect(x, y, w, h);
    } else {
      mg.beginPath();
      mg.ellipse(cx * W, cy * H, r * W, r * H, 0, 0, Math.PI * 2);
      mg.fill();
    }
    // (r already halved above, so 100% reaches the frame edges)
    g.globalCompositeOperation = v.invert ? 'destination-out' : 'destination-in';
    g.drawImage(m, 0, 0);
    g.globalCompositeOperation = 'source-over';
  }

  if (v.mode === 'mask' && v.amount > 0 && v.amount < 1) {
    // Optional softness of the whole layer under the mask (amount acts as opacity scale)
    // kept out of the alpha path on purpose: mask handles transparency, opacity is global.
  }

  if (vignetteCache.size > 8) {
    const first = vignetteCache.keys().next().value;
    vignetteCache.delete(first);
  }
  vignetteCache.set(key, c);
  return c;
}

export function clearVignetteCache() { vignetteCache.clear(); }

// A downscaled thumbnail data URL for the layer list (cached on the asset).
export function thumbUrl(L, max = 56) {
  const a = getAsset(L);
  if (!a || a.isSvg) return null;
  if (a._thumb) return a._thumb;
  const k = max / Math.max(a.width, a.height);
  const c = document.createElement('canvas');
  c.width = Math.max(2, Math.round(a.width * k));
  c.height = Math.max(2, Math.round(a.height * k));
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(a.img, 0, 0, c.width, c.height);
  a._thumb = c.toDataURL('image/png');
  return a._thumb;
}

export { PT_TO_MM };
