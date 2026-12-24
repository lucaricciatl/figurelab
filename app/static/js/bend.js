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

// Where the point (u,v) of the flat sheet lands, in local millimetres.
// A positive amount curls the surface away from the viewer, a negative one towards them.
export function bendPoint(L, u, v) {
  const w = Math.max(1e-3, Number(L.w) || 1);
  const h = Math.max(1e-3, Number(L.h) || 1);
  let x = (u - 0.5) * w;
  let y = (v - 0.5) * h;
  let z = 0;                                  // out of the page, + towards the viewer
  if (!hasBend(L)) return { x: x + w / 2, y: y + h / 2, z: 0 };
  const a = Number(L.bend.amount) || 0;       // -1 … 1
  const D = bendCamera(L);

  if (L.bend.kind === 'wave') {
    z = -a * Math.max(w, h) * 0.35 * Math.sin(u * Math.PI * 2);
  } else if (L.bend.kind === 'arch') {
    const sweep = a * Math.PI * 1.0;
    const sgn = Math.sign(sweep) || 1;
    const R = h / Math.max(1e-6, Math.abs(sweep));
    const th = (v - 0.5) * Math.abs(sweep);
    y = R * Math.sin(th);
    z = -R * (1 - Math.cos(th)) * sgn;
  } else {
    const sweep = a * Math.PI * 1.0;
    const sgn = Math.sign(sweep) || 1;
    const R = w / Math.max(1e-6, Math.abs(sweep));
    const th = (u - 0.5) * Math.abs(sweep);
    x = R * Math.sin(th);
    z = -R * (1 - Math.cos(th)) * sgn;
  }

  const f = D / Math.max(1e-6, D - z);        // pinhole projection: nearer is bigger
  return { x: x * f + w / 2, y: y * f + h / 2, z };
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
