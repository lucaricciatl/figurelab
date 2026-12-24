// Merge a selection into ONE object.
// The parts are painted exactly as they appear (rotation, 3D tilt, deform, frames, opacity, blend)
// into a single raster that becomes one image layer in the union box — so what looked like several
// objects becomes a single one that can be moved, scaled and exported as a unit.
import { state, uid, selLayers, selectionBounds, layerDefaults, addLayer, pushUndo, changed, emit,
  selectMany, groups } from './model.js';
import { paintLayer } from './render.js';
import { registerAsset } from './assets.js';

export const MERGE_DPI = 300;

export async function mergeSelection(dpi = MERGE_DPI) {
  // paint in page order, not in the order the objects were clicked: the selection list follows the
  // clicks, so merging it as-is can stack the bottom layer on top of the rest
  const pageOrder = state.doc.layers.map(l => l.id);
  const layers = selLayers().filter(l => l.visible)
    .sort((a, b) => pageOrder.indexOf(a.id) - pageOrder.indexOf(b.id));
  if (!layers.length) return null;
  const b = selectionBounds(layers);
  const ppm = dpi / 25.4;
  const W = Math.max(1, Math.round(b.w * ppm));
  const H = Math.max(1, Math.round(b.h * ppm));

  // an image can only be painted once it is decoded
  await Promise.all(layers.filter(l => l.type === 'image').map(async L => {
    const a = state.assets.get(L.assetId);
    if (a && !a.img) { try { await registerAsset(a.id, a); } catch (_) {} }
  }));

  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d');
  ctx.scale(ppm, ppm);
  ctx.translate(-b.x, -b.y);
  for (const L of layers) paintLayer(ctx, L);

  const asset = await registerAsset(uid('a'), { dataUrl: cv.toDataURL('image/png'), name: 'Merged' });
  pushUndo();
  const merged = layerDefaults('image', {
    assetId: asset.id, name: 'Merged', path: '',
    x: b.x, y: b.y, w: b.w, h: b.h,
  });

  const ids = new Set(layers.map(l => l.id));
  const order = state.doc.layers.slice();
  const topIdx = Math.max(...order.map((l, i) => (ids.has(l.id) ? i : -1)));
  const insertAt = order.slice(0, topIdx + 1).filter(l => !ids.has(l.id)).length;
  const rest = order.filter(l => !ids.has(l.id));
  rest.splice(insertAt, 0, merged);
  state.doc.layers = rest;
  state.doc.groups = groups().filter(g => state.doc.layers.some(l => l.gid === g.id));
  state.sel = merged.id;
  state.selIds = [merged.id];
  changed();
  emit('layers');
  emit('selection');
  return merged;
}
