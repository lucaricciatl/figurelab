// Bending an object.
// A bend is a non-affine warp of the layer's own box, described by a kind and an amount, so it can be
// drawn by the same mesh painter the manual deform uses and baked the same way for SVG and PDF.
// The mapping works in the layer's local millimetres: (u,v) in [0,1]² -> a point in the box.

export const BEND_KINDS = [
  { id: 'arc', label: 'Arc' },
  { id: 'wave', label: 'Wave' },
  { id: 'arch', label: 'Arch' },
];

export function bendCfg(L) {
  if (!L.bend || typeof L.bend !== 'object') L.bend = { kind: 'arc', amount: 0 };
  if (!BEND_KINDS.some(k => k.id === L.bend.kind)) L.bend.kind = 'arc';
  if (!Number.isFinite(L.bend.amount)) L.bend.amount = 0;
  return L.bend;
}

export function hasBend(L) {
  return !!(L && L.bend && Math.abs(Number(L.bend.amount) || 0) > 0.002);
}

// Where the point (u,v) of the flat layer ends up, in local millimetres.
export function bendPoint(L, u, v) {
  const w = Math.max(1e-3, Number(L.w) || 1);
  const h = Math.max(1e-3, Number(L.h) || 1);
  const x = u * w;
  const y = v * h;
  if (!hasBend(L)) return { x, y };
  const b = L.bend;
  const a = Number(b.amount) || 0;          // -1 … 1
  // u centred: -1 at the left edge, +1 at the right
  const t = u * 2 - 1;
  if (b.kind === 'wave') {
    // one full sine across the width, displaced along the layer's own height
    return { x, y: y + a * h * 0.5 * Math.sin(u * Math.PI * 2) };
  }
  if (b.kind === 'arch') {
    // the middle swells outwards, pushing both edges in a little
    const bulge = a * 0.35 * (1 - t * t);
    const cx = w / 2, cy = h / 2;
    return { x: cx + (x - cx) * (1 + bulge), y: cy + (y - cy) * (1 + bulge) };
  }
  // arc: the ends lift (or drop) while the middle stays put, so long figures curve like a banana
  return { x, y: y + a * w * 0.25 * (1 - t * t) };
}

// Local bounding box of the bent layer, so the raster and the exports are not clipped.
export function bendBounds(L, steps = 16) {
  const w = Math.max(1e-3, Number(L.w) || 1);
  const h = Math.max(1e-3, Number(L.h) || 1);
  if (!hasBend(L)) return { x: 0, y: 0, w, h };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i <= steps; i++) {
    for (let j = 0; j <= steps; j++) {
      const p = bendPoint(L, i / steps, j / steps);
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
    }
  }
  return { x: x0, y: y0, w: Math.max(1e-3, x1 - x0), h: Math.max(1e-3, y1 - y0) };
}

export function resetBend(L) {
  if (L.bend) L.bend.amount = 0;
}

// Layers whose content is a rectangle that can be bent (lines and arrows have their own curve/wave).
export function canBend(L) {
  if (!L) return false;
  return ['image', 'rect', 'ellipse', 'text', 'label', 'svg', 'callout'].includes(L.type);
}
