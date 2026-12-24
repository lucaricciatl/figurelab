// Cutting one shape out of another.
// A hole is a rect or an ellipse in the base shape's own coordinates (millimetres from its top-left),
// possibly rotated about its own centre. Base outline and holes become one command list that every
// writer fills with the even-odd rule, so the canvas, the SVG and the PDF agree exactly.
import { frameCmds } from './frame.js';

const KAPPA = 0.5523;

function place(cmds, w, h, cx, cy, angDeg) {
  const a = (angDeg || 0) * Math.PI / 180;
  const cos = Math.cos(a), sin = Math.sin(a);
  const T = (x, y) => {
    const dx = x - w / 2, dy = y - h / 2;
    return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
  };
  return cmds.map(c => {
    if (c.t === 'Z') return c;
    const p = T(c.x, c.y);
    if (c.t === 'C') {
      const a1 = T(c.x1, c.y1), a2 = T(c.x2, c.y2);
      return { t: 'C', x1: a1.x, y1: a1.y, x2: a2.x, y2: a2.y, x: p.x, y: p.y };
    }
    return { t: c.t, x: p.x, y: p.y };
  });
}

// Outline of a hole, in the base layer's local millimetres.
export function holeCmds(h) {
  const w = Math.max(0.01, h.rx * 2), hh = Math.max(0.01, h.ry * 2);
  const shape = h.kind === 'ellipse' ? 'ellipse' : (h.radius > 0 ? 'round' : 'rect');
  return place(frameCmds(shape, w, hh, h.radius || 0), w, hh, h.cx, h.cy, h.ang);
}

// Base outline plus every hole, as one list of M / L / C / Z commands.
// Radius of each corner of a rectangle: [top-left, top-right, bottom-right, bottom-left].
// `corners` holds the four values when they were set one by one, otherwise `radius` applies to all.
export function cornerRadii(L, w = L.w, h = L.h) {
  const cap = Math.max(0, Math.min(w, h) / 2);
  const clampR = v => Math.max(0, Math.min(Number(v) || 0, cap));
  if (Array.isArray(L.corners) && L.corners.length === 4) return L.corners.map(clampR);
  const r = clampR(L.radius || 0);
  return [r, r, r, r];
}

export function hasPerCorner(L) {
  if (!Array.isArray(L.corners) || L.corners.length !== 4) return false;
  const r = cornerRadii(L);
  return new Set(r.map(v => v.toFixed(3))).size > 1;
}

export function shapeCmds(L) {
  const base = L.type === 'ellipse'
    ? frameCmds('ellipse', L.w, L.h, 0)
    : frameCmds(cornerRadii(L).some(r => r > 0) ? 'round' : 'rect', L.w, L.h, cornerRadii(L));
  const cuts = Array.isArray(L.cuts) ? L.cuts : [];
  let out = base;
  for (const h of cuts) out = out.concat(holeCmds(h));
  return out;
}

// Is a point already in local (mm) coordinates inside one of the holes?
export function pointInHole(L, lx, ly) {
  const cuts = Array.isArray(L.cuts) ? L.cuts : [];
  for (const h of cuts) {
    const a = -(h.ang || 0) * Math.PI / 180;
    const cos = Math.cos(a), sin = Math.sin(a);
    const dx = lx - h.cx, dy = ly - h.cy;
    const u = (dx * cos - dy * sin) / Math.max(1e-6, h.rx);
    const v = (dx * sin + dy * cos) / Math.max(1e-6, h.ry);
    if (h.kind === 'ellipse') {
      if (u * u + v * v <= 1) return true;
    } else if (Math.abs(u) <= 1 && Math.abs(v) <= 1) {
      return true;
    }
  }
  return false;
}

// A hole from a cutter layer, expressed in `base`'s coordinates.
export function holeFromCutter(base, cutter, centers) {
  const bc = centers.base, cc = centers.cutter;
  const a = -(base.rot || 0) * Math.PI / 180;
  const cos = Math.cos(a), sin = Math.sin(a);
  const dx = cc.x - bc.x, dy = cc.y - bc.y;
  return {
    kind: cutter.type === 'ellipse' ? 'ellipse' : 'rect',
    cx: base.w / 2 + dx * cos - dy * sin,
    cy: base.h / 2 + dx * sin + dy * cos,
    rx: Math.max(0.01, cutter.w / 2),
    ry: Math.max(0.01, cutter.h / 2),
    ang: (cutter.rot || 0) - (base.rot || 0),
    radius: cutter.type === 'rect' ? (cutter.radius || 0) : 0,
  };
}
