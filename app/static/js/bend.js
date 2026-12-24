// Bending an object in 3D.
// The layer is a sheet of paper: a bend wraps it around a cylinder (or ripples it), so the surface
// leaves the page plane and is then seen through the same pinhole camera the 3D tilt uses. The ends
// foreshorten, the silhouette curves and the middle stays put — a bend in space, not a squash of the
// picture. The mapping works in the layer's local millimetres: (u,v) in [0,1]² -> a point in the box.

export const BEND_KINDS = [
  { id: 'arc', label: 'Curl' },     // wraps left↔right: the ends turn away from the viewer
  { id: 'wave', label: 'Ripple' },  // a sine in depth across the width
  { id: 'arch', label: 'Lean' },    // wraps top↔bottom: the edges lean back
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

// Camera distance — the same rule the 3D tilt uses, so a bent layer sits in one consistent space.
export function bendCamera(L) {
  // a fairly close camera: the foreshortening of the curled part is the whole point of a 3D bend,
  // and a long lens (2.6×, as the tilt uses) flattens it into something that reads as 2D
  return 1.3 * Math.max(1e-3, Math.max(Number(L.w) || 1, Number(L.h) || 1));
}

// Which edge of the layer stays put: 'start' (left / top), 'centre' or 'end' (right / bottom).
export function bendAnchor(L) {
  const a = L && L.bend ? L.bend.anchor : null;
  return a === 'start' || a === 'end' ? a : 'centre';
}

// Where the point (u,v) of the flat sheet lands, in local millimetres.
// A positive amount curls the surface away from the viewer, a negative one towards them.
// The anchored edge keeps its place exactly: it is where the wrap angle is zero.
export function bendPoint(L, u, v) {
  const w = Math.max(1e-3, Number(L.w) || 1);
  const h = Math.max(1e-3, Number(L.h) || 1);
  const flatX = u * w, flatY = v * h;
  if (!hasBend(L)) return { x: flatX, y: flatY, z: 0 };
  const a = Number(L.bend.amount) || 0;       // -1 … 1
  const D = bendCamera(L);
  const anchor = bendAnchor(L);
  const sweep = a * Math.PI * 1.0;
  const sgn = Math.sign(sweep) || 1;
  const mag = Math.abs(sweep);
  const kind = L.bend.kind;

  let X = flatX, Y = flatY, z = 0;
  if (kind === 'wave') {
    // a ripple in depth; the phase follows the anchor so the chosen edge is a node of the sine
    const phase = anchor === 'start' ? 0 : anchor === 'end' ? 1 : 0.5;
    z = -a * Math.max(w, h) * 0.35 * Math.sin((u - phase) * Math.PI * 2);
  } else if (kind === 'arch') {
    // wrap about the horizontal axis: top / middle / bottom stays put
    const R = h / Math.max(1e-6, mag);
    const base = anchor === 'start' ? 0 : anchor === 'end' ? h : h / 2;
    const t = anchor === 'start' ? v : anchor === 'end' ? v - 1 : v - 0.5;
    Y = base + R * Math.sin(t * mag);
    z = -R * (1 - Math.cos(t * mag)) * sgn;
  } else {
    // curl about the vertical axis: left / centre / right stays put
    const R = w / Math.max(1e-6, mag);
    const base = anchor === 'start' ? 0 : anchor === 'end' ? w : w / 2;
    const t = anchor === 'start' ? u : anchor === 'end' ? u - 1 : u - 0.5;
    X = base + R * Math.sin(t * mag);
    z = -R * (1 - Math.cos(t * mag)) * sgn;
  }

  // project about the layer centre: the anchor has z = 0 there, so it does not move at all
  const cx = X - w / 2, cy = Y - h / 2;
  const f = D / Math.max(1e-6, D - z);
  return { x: cx * f + w / 2, y: cy * f + h / 2, z };
}

// Local bounding box of the bent layer, so the raster and the exports are never clipped.
export function bendBounds(L, steps = 18) {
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

// Which way the light gradient of the bend runs ('y' for a lean, 'x' for a curl or ripple).
export function bendAxis(L) {
  return L && L.bend && L.bend.kind === 'arch' ? 'y' : 'x';
}

export function resetBend(L) {
  if (L.bend) L.bend.amount = 0;
}

// Layers whose content is a rectangle that can be bent (lines and arrows have their own curve/wave).
export function canBend(L) {
  if (!L) return false;
  return ['image', 'rect', 'ellipse', 'text', 'label', 'svg', 'callout'].includes(L.type);
}
