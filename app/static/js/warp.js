// Image deformation: a four-corner (projective) warp.
// The quad is stored normalised to the layer box — [0,0]=top-left … [1,1]=bottom-right — so a
// layer can be resized or rotated after it was deformed and the warp follows.
// One geometry, used by the canvas renderer and by the warp editor.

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
export function drawWarped(ctx, src, srcRect, quad, opts = {}) {
  const N = Math.max(1, opts.subdiv || 12);
  const m = squareToQuad(quad);
  // source grid (pixels) and destination grid (mm), both N+1 square
  const at = (u, v) => mapPoint(m, u, v);
  const sAt = (u, v) => ({ x: srcRect.x + u * srcRect.w, y: srcRect.y + v * srcRect.h });
  // each cell is nudged outwards a little: without the overlap the antialiased clip edges of
  // neighbouring triangles leave a visible grid of hairline seams
  const overlap = opts.overlap ?? 0.12;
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
      }
    }
  }
}

// Corners of the layer box, in local mm, for the editor overlay.
export function quadToLocal(q, w, h) {
  return q.map(p => ({ x: p.x * w, y: p.y * h }));
}
