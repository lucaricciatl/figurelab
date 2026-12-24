// Frame outlines for image (and icon) layers.
// One geometry, so the canvas, the SVG writer and the PDF writer agree exactly.
// Commands are in the layer's own box: (0,0) top-left → (w,h) bottom-right, in mm.

export const FRAME_SHAPES = [
  { id: 'rect', label: 'Rect' },
  { id: 'round', label: 'Round' },
  { id: 'pill', label: 'Pill' },
  { id: 'ellipse', label: 'Ellipse' },
  { id: 'circle', label: 'Circle' },
  { id: 'arch', label: 'Arch' },
  { id: 'hex', label: 'Hex' },
  { id: 'oct', label: 'Oct' },
  { id: 'diamond', label: 'Diamond' },
];

const KAPPA = 0.5523;               // cubic approximation of a quarter circle
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function frameShape(L) {
  const s = L && L.border ? L.border.shape : null;
  return FRAME_SHAPES.some(f => f.id === s) ? s : 'rect';
}

// Largest sensible corner radius for a shape at a given box size.
export function frameMaxRadius(shape, w, h) {
  if (shape === 'arch') return Math.max(0, Math.min(w / 2, h));
  if (shape === 'round' || shape === 'pill') return Math.max(0, Math.min(w, h) / 2);
  return 0;
}

// Radius a shape starts with when it is picked, so it looks like itself immediately.
export function frameSeedRadius(shape, w, h) {
  if (shape === 'arch') return frameMaxRadius('arch', w, h);
  if (shape === 'round') return Math.min(2, frameMaxRadius('round', w, h));
  return 0;
}

// Effective corner radius (mm) of a layer's frame.
export function frameRadius(L) {
  const shape = frameShape(L);
  const b = L.border || {};
  const max = frameMaxRadius(shape, L.w, L.h);
  if (shape === 'pill') return max;
  if (shape !== 'arch' && shape !== 'round') return 0;
  const r = typeof b.radius === 'number' ? b.radius : frameSeedRadius(shape, L.w, L.h);
  return clamp(r, 0, max);
}

function rounded(w, h, r) {
  return roundedCorners(w, h, [r, r, r, r]);
}

// A rectangle whose four corners can have their own radius: [top-left, top-right, bottom-right, bottom-left].
// Zero on a corner leaves it square, so one side of a panel can stay flush with a frame.
export function roundedCorners(w, h, radii) {
  const cap = Math.min(w, h) / 2;
  const [tl, tr, br, bl] = (radii || []).map(r => clamp(Number(r) || 0, 0, cap));
  const kt = KAPPA * tr, kb = KAPPA * br, kl = KAPPA * bl, k0 = KAPPA * tl;
  const out = [];
  out.push({ t: 'M', x: tl, y: 0 });
  out.push({ t: 'L', x: w - tr, y: 0 });
  if (tr > 0.001) out.push({ t: 'C', x1: w - tr + kt, y1: 0, x2: w, y2: tr - kt, x: w, y: tr });
  out.push({ t: 'L', x: w, y: h - br });
  if (br > 0.001) out.push({ t: 'C', x1: w, y1: h - br + kb, x2: w - br + kb, y2: h, x: w - br, y: h });
  out.push({ t: 'L', x: bl, y: h });
  if (bl > 0.001) out.push({ t: 'C', x1: bl - kl, y1: h, x2: 0, y2: h - bl + kl, x: 0, y: h - bl });
  out.push({ t: 'L', x: 0, y: tl });
  if (tl > 0.001) out.push({ t: 'C', x1: 0, y1: tl - k0, x2: tl - k0, y2: 0, x: tl, y: 0 });
  out.push({ t: 'Z' });
  return out;
}

function ellipsePath(cx, cy, rx, ry) {
  const kx = KAPPA * rx, ky = KAPPA * ry;
  return [
    { t: 'M', x: cx + rx, y: cy },
    { t: 'C', x1: cx + rx, y1: cy + ky, x2: cx + kx, y2: cy + ry, x: cx, y: cy + ry },
    { t: 'C', x1: cx - kx, y1: cy + ry, x2: cx - rx, y2: cy + ky, x: cx - rx, y: cy },
    { t: 'C', x1: cx - rx, y1: cy - ky, x2: cx - kx, y2: cy - ry, x: cx, y: cy - ry },
    { t: 'C', x1: cx + kx, y1: cy - ry, x2: cx + rx, y2: cy - ky, x: cx + rx, y: cy },
    { t: 'Z' },
  ];
}

// Closed outline of a frame shape, in layer-local millimetres.
export function frameCmds(shape, w, h, radius = 0) {
  const W = Math.max(0.01, w), H = Math.max(0.01, h);
  switch (shape) {
    case 'round': {
      if (Array.isArray(radius)) {
        if (!radius.some(r => (Number(r) || 0) > 0.001)) break;
        return roundedCorners(W, H, radius);
      }
      const r = clamp(radius, 0, frameMaxRadius('round', W, H));
      if (r <= 0.001) break;
      return rounded(W, H, r);
    }
    case 'pill': {
      const r = Math.min(W, H) / 2;
      if (r <= 0.001) break;
      return rounded(W, H, r);
    }
    case 'ellipse':
      return ellipsePath(W / 2, H / 2, W / 2, H / 2);
    case 'circle': {
      const r = Math.min(W, H) / 2;
      return ellipsePath(W / 2, H / 2, r, r);
    }
    case 'arch': {
      const r = clamp(radius, 0, frameMaxRadius('arch', W, H));
      if (r <= 0.001) break;
      const k = KAPPA * r;
      return [
        { t: 'M', x: 0, y: r },
        { t: 'C', x1: 0, y1: r - k, x2: r - k, y2: 0, x: r, y: 0 },
        { t: 'L', x: W - r, y: 0 },
        { t: 'C', x1: W - r + k, y1: 0, x2: W, y2: r - k, x: W, y: r },
        { t: 'L', x: W, y: H },
        { t: 'L', x: 0, y: H },
        { t: 'Z' },
      ];
    }
    case 'hex': {
      const x0 = W * 0.25, x1 = W * 0.75;
      return [
        { t: 'M', x: x0, y: 0 }, { t: 'L', x: x1, y: 0 },
        { t: 'L', x: W, y: H / 2 }, { t: 'L', x: x1, y: H },
        { t: 'L', x: x0, y: H }, { t: 'L', x: 0, y: H / 2 }, { t: 'Z' },
      ];
    }
    case 'oct': {
      const c = Math.min(W, H) * 0.2929;
      return [
        { t: 'M', x: c, y: 0 }, { t: 'L', x: W - c, y: 0 },
        { t: 'L', x: W, y: c }, { t: 'L', x: W, y: H - c },
        { t: 'L', x: W - c, y: H }, { t: 'L', x: c, y: H },
        { t: 'L', x: 0, y: H - c }, { t: 'L', x: 0, y: c }, { t: 'Z' },
      ];
    }
    case 'diamond':
      return [
        { t: 'M', x: W / 2, y: 0 }, { t: 'L', x: W, y: H / 2 },
        { t: 'L', x: W / 2, y: H }, { t: 'L', x: 0, y: H / 2 }, { t: 'Z' },
      ];
    default:
      break;
  }
  return [
    { t: 'M', x: 0, y: 0 }, { t: 'L', x: W, y: 0 },
    { t: 'L', x: W, y: H }, { t: 'L', x: 0, y: H }, { t: 'Z' },
  ];
}

// ---- renderer adapters -------------------------------------------------------
export function tracePath(ctx, cmds) {
  ctx.beginPath();
  for (const c of cmds) {
    if (c.t === 'M') ctx.moveTo(c.x, c.y);
    else if (c.t === 'L') ctx.lineTo(c.x, c.y);
    else if (c.t === 'C') ctx.bezierCurveTo(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
    else if (c.t === 'Z') ctx.closePath();
  }
}

export function pathD(cmds) {
  return cmds.map(c => {
    if (c.t === 'C') return `C ${n(c.x1)} ${n(c.y1)} ${n(c.x2)} ${n(c.y2)} ${n(c.x)} ${n(c.y)}`;
    if (c.t === 'Z') return 'Z';
    return `${c.t} ${n(c.x)} ${n(c.y)}`;
  }).join(' ');
}
const n = v => Math.round(v * 1000) / 1000;

export function shiftCmds(cmds, dx, dy) {
  if (!dx && !dy) return cmds;
  return cmds.map(c => {
    if (c.t === 'C') return { ...c, x: c.x + dx, y: c.y + dy, x1: c.x1 + dx, y1: c.y1 + dy, x2: c.x2 + dx, y2: c.y2 + dy };
    if (c.t === 'Z') return c;
    return { ...c, x: c.x + dx, y: c.y + dy };
  });
}
