// Image deformation: a four-corner (projective) warp.
// The quad is stored normalised to the layer box — [0,0]=top-left … [1,1]=bottom-right — so a
// layer can be resized or rotated after it was deformed and the warp follows.
// One geometry, used by the canvas renderer and by the warp editor.

import { hasBend } from './bend.js';

export const UNIT_QUAD = [
  { x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 },
];

export function warpQuad(L) {
  const q = L && Array.isArray(L.quad) ? L.quad : null;
  if (!q || q.length !== 4) return UNIT_QUAD.map(p => ({ ...p }));
  return q.map(p => ({ x: Number(p.x) || 0, y: Number(p.y) || 0 }));
}

export function isWarped(L) {
  const q = warpQuad(L);
  return q.some((p, i) => Math.abs(p.x - UNIT_QUAD[i].x) > 1e-4 || Math.abs(p.y - UNIT_QUAD[i].y) > 1e-4);
}

export function resetWarp(L) { delete L.quad; }

// Projective mapping of the unit square onto the quad (Heckbert, "Fundamentals of Texture
// Mapping", square→quad).  Returns {a,b,c,d,e,f,g,h} with
//   x = (a*u + c*v + e) / (g*u + h*v + 1),  y = (b*u + d*v + f) / (g*u + h*v + 1)
export function squareToQuad(q) {
  const [p0, p1, p2, p3] = q;
  const dx3 = p0.x - p1.x + p2.x - p3.x;
  const dy3 = p0.y - p1.y + p2.y - p3.y;
  if (Math.abs(dx3) < 1e-9 && Math.abs(dy3) < 1e-9) {
    // parallelogram: an affine map is enough
    return {
      a: p1.x - p0.x, b: p1.y - p0.y,
      c: p3.x - p0.x, d: p3.y - p0.y,
      e: p0.x, f: p0.y, g: 0, h: 0,
    };
  }
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x;
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y;
  const det = dx1 * dy2 - dx2 * dy1 || 1e-9;
  const g = (dx3 * dy2 - dx2 * dy3) / det;
  const h = (dx1 * dy3 - dx3 * dy1) / det;
  return {
    a: p1.x - p0.x + g * p1.x, b: p1.y - p0.y + g * p1.y,
    c: p3.x - p0.x + h * p3.x, d: p3.y - p0.y + h * p3.y,
    e: p0.x, f: p0.y, g, h,
  };
}

export function mapPoint(m, u, v) {
  const den = m.g * u + m.h * v + 1 || 1e-9;
  return {
    x: (m.a * u + m.c * v + m.e) / den,
    y: (m.b * u + m.d * v + m.f) / den,
  };
}

// Affine matrix taking the source triangle (s0,s1,s2) onto the destination triangle.
function triangleMatrix(s0, s1, s2, d0, d1, d2) {
  const den = (s1.x - s0.x) * (s2.y - s0.y) - (s2.x - s0.x) * (s1.y - s0.y) || 1e-9;
  const a = ((d1.x - d0.x) * (s2.y - s0.y) - (d2.x - d0.x) * (s1.y - s0.y)) / den;
  const c = ((d2.x - d0.x) * (s1.x - s0.x) - (d1.x - d0.x) * (s2.x - s0.x)) / den;
  const b = ((d1.y - d0.y) * (s2.y - s0.y) - (d2.y - d0.y) * (s1.y - s0.y)) / den;
  const d = ((d2.y - d0.y) * (s1.x - s0.x) - (d1.y - d0.y) * (s2.x - s0.x)) / den;
  return { a, b, c, d, e: d0.x - a * s0.x - c * s0.y, f: d0.y - b * s0.x - d * s0.y };
}

function triPath(ctx, t, overlap) {
  const cx = (t[0].x + t[1].x + t[2].x) / 3, cy = (t[0].y + t[1].y + t[2].y) / 3;
  ctx.beginPath();
  t.forEach((p, i) => {
    const dx = p.x - cx, dy = p.y - cy;
    const d = Math.hypot(dx, dy) || 1;
    const x = p.x + (dx / d) * overlap, y = p.y + (dy / d) * overlap;
    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  });
  ctx.closePath();
}

/** Draw `src` (an image or canvas) through the quad, in the layer's local mm coordinates.
 *  `srcRect` selects the source sub-rectangle in source pixels; `quad` is 4 points in mm. */
// Lambert shading from the surface normal of one mesh triangle: how much of the light from the
// upper left is lost because the face turned away. `light` is a unit direction in mm space.
const DEFAULT_LIGHT = [-0.42, -0.55, 0.72];

function normalOf(a, b, c) {
  const ux = b.x - a.x, uy = b.y - a.y, uz = (b.z || 0) - (a.z || 0);
  const vx = c.x - a.x, vy = c.y - a.y, vz = (c.z || 0) - (a.z || 0);
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (!len) return null;
  nx /= len; ny /= len; nz /= len;
  if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
  return { nx, ny, nz };
}

function specularAlpha(a, b, c, light) {
  const n = normalOf(a, b, c);
  if (!n) return 0;
  const L = light || DEFAULT_LIGHT;
  const lam = Math.max(0, n.nx * L[0] + n.ny * L[1] + n.nz * L[2]);
  return Math.min(0.34, Math.pow(lam, 14) * 0.55);
}

function shadeAlpha(a, b, c, light) {
  const n = normalOf(a, b, c);
  if (!n) return 0;
  const nx = n.nx, ny = n.ny, nz = n.nz;
  const L = light || DEFAULT_LIGHT;
  const lam = Math.max(0, nx * L[0] + ny * L[1] + nz * L[2]);
  // ambient keeps the far side readable; the gap between 0.34 and 1.0 is what reads as depth
  const shade = 0.34 + 0.66 * lam;
  return Math.min(0.72, 1 - shade);
}

export function drawWarped(ctx, src, srcRect, quad, opts = {}) {
  const m = squareToQuad(quad);
  return drawMesh(ctx, src, srcRect, (u, v) => mapPoint(m, u, v), opts);
}

// Same mesh painter with an arbitrary destination mapping: (u,v) in [0,1]² -> local mm.
// Bends and any other non-affine warp go through here.
export function drawMapped(ctx, src, srcRect, at, opts = {}) {
  return drawMesh(ctx, src, srcRect, at, opts);
}

function drawMesh(ctx, src, srcRect, at, opts = {}) {
  const N = Math.max(1, opts.subdiv || 12);
  const sAt = (u, v) => ({ x: srcRect.x + u * srcRect.w, y: srcRect.y + v * srcRect.h });
  // cells are nudged apart by ~1 screen pixel so the antialiased clip edges never leave seams;
  // the caller knows the px/mm ratio, 0.12 mm is only a fallback
  const overlap = opts.overlap ?? 0.12;
  const shade = !!opts.shade && typeof Path2D === 'function';
  const outline = shade ? new Path2D() : null;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const u0 = i / N, u1 = (i + 1) / N, v0 = j / N, v1 = (j + 1) / N;
      const d00 = at(u0, v0), d10 = at(u1, v0), d11 = at(u1, v1), d01 = at(u0, v1);
      const s00 = sAt(u0, v0), s10 = sAt(u1, v0), s11 = sAt(u1, v1), s01 = sAt(u0, v1);
      const tris = [
        [[s00, s10, s11], [d00, d10, d11]],
        [[s00, s11, s01], [d00, d11, d01]],
      ];
      for (const [st, dt] of tris) {
        ctx.save();
        triPath(ctx, dt, overlap);
        ctx.clip();
        const t = triangleMatrix(st[0], st[1], st[2], dt[0], dt[1], dt[2]);
        ctx.transform(t.a, t.b, t.c, t.d, t.e, t.f);
        ctx.drawImage(src, 0, 0);
        ctx.restore();
        if (outline) outline.moveTo(dt[0].x, dt[0].y), outline.lineTo(dt[1].x, dt[1].y), outline.lineTo(dt[2].x, dt[2].y), outline.closePath();
      }
    }
  }
  // A surface that leaves the page plane catches less light. The shading is painted as one smooth
  // gradient across the whole silhouette: a per-cell overlay leaves a visible mesh of seams.
  if (shade) shadeSurface(ctx, outline, at, opts);
}

function shadeSurface(ctx, outline, at, opts) {
  const axis = opts.shadeAxis === 'y' ? 'y' : 'x';
  const S = 48;
  const pAt = axis === 'y' ? t => at(0.5, t) : t => at(t, 0.5);
  const eps = 1 / 220;
  const normalAt = t => {
    const p = axis === 'y' ? at(0.5, t) : at(t, 0.5);
    const a = axis === 'y' ? at(0.5, Math.min(1, t + eps)) : at(Math.min(1, t + eps), 0.5);
    const b = axis === 'y' ? at(0.5, Math.max(0, t - eps)) : at(Math.max(0, t - eps), 0.5);
    // tangent along the bend, and one across it, give the surface normal
    const p2 = axis === 'y' ? at(0.5 + eps, t) : at(t, 0.5 + eps);
    return normalOf3(p, a, b, p2);
  };
  const L = opts.light || DEFAULT_LIGHT;
  const start = pAt(0), endP = pAt(1);
  if (!start || !endP || Math.hypot(endP.x - start.x, endP.y - start.y) < 1e-6) return;

  const dark = ctx.createLinearGradient(start.x, start.y, endP.x, endP.y);
  const light = ctx.createLinearGradient(start.x, start.y, endP.x, endP.y);
  let anyDark = false, anyLight = false;
  for (let i = 0; i <= S; i++) {
    const t = i / S;
    const n = normalAt(t);
    if (!n) continue;
    const lam = Math.max(0, n.nx * L[0] + n.ny * L[1] + n.nz * L[2]);
    // ambient floor keeps the far side readable; the gap to 1 is what reads as depth
    const a = Math.min(0.72, Math.max(0, 1 - (0.34 + 0.66 * lam)));
    const s = Math.min(0.34, Math.pow(lam, 14) * 0.55);
    dark.addColorStop(t, `rgba(0,0,0,${a.toFixed(3)})`);
    light.addColorStop(t, `rgba(255,255,255,${s.toFixed(3)})`);
    if (a > 0.01) anyDark = true;
    if (s > 0.01) anyLight = true;
  }
  ctx.save();
  // fill the silhouette itself: clip() only limits a path, and fill() paints the *current* path,
  // which would be whichever triangle happened to be traced last
  ctx.globalCompositeOperation = 'source-atop';
  if (anyDark) { ctx.fillStyle = dark; ctx.fill(outline); }
  if (anyLight) { ctx.fillStyle = light; ctx.fill(outline); }
  ctx.restore();
}

// Normal of the patch around p, from two tangents on the surface (3D points).
function normalOf3(p, a, b, c) {
  const tx = (a.x - b.x), ty = (a.y - b.y), tz = ((a.z || 0) - (b.z || 0));
  const sx = (c.x - p.x), sy = (c.y - p.y), sz = ((c.z || 0) - (p.z || 0));
  let nx = ty * sz - tz * sy;
  let ny = tz * sx - tx * sz;
  let nz = tx * sy - ty * sx;
  const len = Math.hypot(nx, ny, nz);
  if (!len) return null;
  nx /= len; ny /= len; nz /= len;
  if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
  return { nx, ny, nz };
}

// Corners of the layer box, in local mm, for the editor overlay.
export function quadToLocal(q, w, h) {
  return q.map(p => ({ x: p.x * w, y: p.y * h }));
}

// ------------------------------------------------------------------ 3D tilt
// The layer is treated as a flat plane that can be turned about its horizontal (X) and vertical
// (Y) axis and seen by a simple pinhole camera. A rotated plane projects to a quad, so the same
// projective machinery that renders a manual deform renders the tilt — no 3D pipeline needed.
export function has3d(L) {
  return !!L && (Math.abs(Number(L.rotX) || 0) > 0.01 || Math.abs(Number(L.rotY) || 0) > 0.01);
}

export function tiltQuad(L) {
  const w = Math.max(1e-3, Number(L.w) || 1);
  const h = Math.max(1e-3, Number(L.h) || 1);
  const ax = (Number(L.rotX) || 0) * Math.PI / 180;
  const ay = (Number(L.rotY) || 0) * Math.PI / 180;
  const D = 2.6 * Math.max(w, h);          // camera distance: ~45° of tilt looks natural
  const cosX = Math.cos(ax), sinX = Math.sin(ax);
  const cosY = Math.cos(ay), sinY = Math.sin(ay);
  const corners = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
  return corners.map(([x0, y0]) => {
    const y1 = y0 * cosX;                  // rotate about X (the plane starts at z = 0)
    const z1 = y0 * sinX;
    const x2 = x0 * cosY + z1 * sinY;      // then about Y
    const z2 = -x0 * sinY + z1 * cosY;
    const f = D / Math.max(1e-6, D - z2);
    return { x: (x2 * f) / w + 0.5, y: (y1 * f) / h + 0.5 };
  });
}

// The quad that is actually drawn: the manual deform, with the 3D tilt applied on top.
export function layerQuad(L) {
  const base = warpQuad(L);
  if (!has3d(L)) return base;
  const m = squareToQuad(base);
  return tiltQuad(L).map(p => mapPoint(m, p.x, p.y));
}

export function isDeformed(L) {
  return has3d(L) || isWarped(L) || hasBend(L);
}

export function resetTilt(L) {
  L.rotX = 0;
  L.rotY = 0;
}
