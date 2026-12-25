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

// Walk a closed path backwards: same outline, opposite winding.
function reverseCmds(cmds) {
  const segs = [];
  let start = null, cur = null;
  for (const c of cmds) {
    if (c.t === 'M') { start = { x: c.x, y: c.y }; cur = start; }
    else if (c.t === 'L') { segs.push({ t: 'L', from: cur, to: { x: c.x, y: c.y } }); cur = { x: c.x, y: c.y }; }
    else if (c.t === 'C') {
      segs.push({ t: 'C', from: cur, c1: { x: c.x1, y: c.y1 }, c2: { x: c.x2, y: c.y2 }, to: { x: c.x, y: c.y } });
      cur = { x: c.x, y: c.y };
    }
  }
  if (!segs.length) return cmds;
  const out = [{ t: 'M', x: segs[0].from.x, y: segs[0].from.y }];
  for (let i = segs.length - 1; i >= 0; i--) {
    const sg = segs[i];
    if (sg.t === 'L') out.push({ t: 'L', x: sg.from.x, y: sg.from.y });
    else out.push({ t: 'C', x1: sg.c2.x, y1: sg.c2.y, x2: sg.c1.x, y2: sg.c1.y, x: sg.from.x, y: sg.from.y });
  }
  out.push({ t: 'Z' });
  return out;
}

// Outline of a hole, in the base layer's local millimetres.
// The hole is walked the other way round from the outline so that overlapping holes stay open:
// with the same winding the nonzero rule would fill the overlap back in, and with even-odd two
// overlapping holes cancel each other out in the middle — the old hole would look cut by the new one.
export function holeCmds(h) {
  const w = Math.max(0.01, h.rx * 2), hh = Math.max(0.01, h.ry * 2);
  const shape = h.kind === 'ellipse' ? 'ellipse' : (h.radius > 0 ? 'round' : 'rect');
  return reverseCmds(place(frameCmds(shape, w, hh, h.radius || 0), w, hh, h.cx, h.cy, h.ang));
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

// Outline of the shape itself, without its holes.
export function baseCmds(L) {
  if (L.type === 'ellipse') return frameCmds('ellipse', L.w, L.h, 0);
  return frameCmds(cornerRadii(L).some(r => r > 0) ? 'round' : 'rect', L.w, L.h, cornerRadii(L));
}

export function shapeCmds(L) {
  let out = baseCmds(L);
  const cuts = Array.isArray(L.cuts) ? L.cuts : [];
  for (const h of cuts) out = out.concat(holeCmds(h));
  return out;
}

// Do two holes of this shape overlap? Their union is what a cutter does, so a pair that overlaps
// must be erased together, not XOR-ed against each other.
export function holesOverlap(L) {
  const cuts = Array.isArray(L.cuts) ? L.cuts : [];
  const box = h => {
    const a = (h.ang || 0) * Math.PI / 180;
    const cos = Math.abs(Math.cos(a)), sin = Math.abs(Math.sin(a));
    const hx = h.rx * cos + h.ry * sin;
    const hy = h.rx * sin + h.ry * cos;
    return { x0: h.cx - hx, y0: h.cy - hy, x1: h.cx + hx, y1: h.cy + hy };
  };
  for (let i = 0; i < cuts.length; i++) {
    const a = box(cuts[i]);
    for (let j = i + 1; j < cuts.length; j++) {
      const b2 = box(cuts[j]);
      if (a.x0 < b2.x1 - 0.01 && b2.x0 < a.x1 - 0.01 && a.y0 < b2.y1 - 0.01 && b2.y0 < a.y1 - 0.01) return true;
    }
  }
  return false;
}

// Does a hole reach outside the shape? Then the cut has to be clipped to the outline, otherwise a
// hole that straddles the edge leaves a crescent of itself sitting outside the shape.
export function holeCrossesEdge(L, h) {
  const box = layerBoxOf(L);
  const a = (h.ang || 0) * Math.PI / 180;
  const cos = Math.cos(a), sin = Math.sin(a);
  const corners = [[-h.rx, -h.ry], [h.rx, -h.ry], [h.rx, h.ry], [-h.rx, h.ry]];
  for (const [dx0, dy0] of corners) {
    const dx = dx0 * cos - dy0 * sin, dy = dx0 * sin + dy0 * cos;
    const x = h.cx + dx, y = h.cy + dy;
    if (x < -0.001 || y < -0.001 || x > box.w + 0.001 || y > box.h + 0.001) return true;
  }
  return false;
}

// Does this hole swallow the whole shape? Then the shape has nothing left to draw.
export function holeCoversBase(L, h) {
  const w = Math.max(0.01, L.w), hh = Math.max(0.01, L.h);
  const a = -(h.ang || 0) * Math.PI / 180;
  const cos = Math.cos(a), sin = Math.sin(a);
  for (const [x, y] of [[0, 0], [w, 0], [w, hh], [0, hh]]) {
    const dx = x - h.cx, dy = y - h.cy;
    const u = (dx * cos - dy * sin) / Math.max(1e-6, h.rx);
    const v = (dx * sin + dy * cos) / Math.max(1e-6, h.ry);
    const inside = h.kind === 'ellipse' ? (u * u + v * v <= 1) : (Math.abs(u) <= 1 && Math.abs(v) <= 1);
    if (!inside) return false;
  }
  return true;
}

function layerBoxOf(L) {
  return { w: Math.max(0.01, L.w), h: Math.max(0.01, L.h) };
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
