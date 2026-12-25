// Canvas renderer: page, layers, vignette compositing, rulers, selection chrome.
import {
  state, PX_PER_MM, PT_TO_MM, layerCenter, layerSize, layerCorners, layerBBox,
  hitLayer, selLayer, selLayers, rotPt, curveCtrl, curvePointAt, arrowPoints, arrowSegments, effWeight, canRotate, canTilt,
  arrowEndGeometry, tipStraight, gridCfg, dashArray,
} from './model.js';
import { fontStack } from './fonts.js';
import { getAsset, vignetteCanvas } from './assets.js';
import { drawRich, layoutRich } from './richtext.js';
import { frameShape, frameCmds, frameRadius, tracePath } from './frame.js';
import { shapeCmds, baseCmds, holeCmds, hasPerCorner } from './cut.js';
import { hasBend, bendPoint, bendBounds, canBend, bendAxis, bendCamera } from './bend.js';
import { isWarped, has3d, isDeformed, layerQuad, warpQuad, quadToLocal, drawWarped, drawMapped, squareToQuad, mapPoint } from './warp.js';

// Frame outline of an image/icon layer, or null when it is a plain rectangle.
export function layerFrameCmds(L) {
  const shape = frameShape(L);
  return { shape, cmds: frameCmds(shape, L.w, L.h, frameRadius(L)) };
}

function strokeFrame(ctx, L, cmds) {
  ctx.save();
  ctx.strokeStyle = L.border.color || '#111';
  ctx.lineWidth = Math.max(0.02, L.border.w ?? 0.3);
  ctx.lineJoin = 'miter';
  ctx.lineCap = 'butt';
  ctx.setLineDash(dashArray({ strokeW: L.border.w ?? 0.3, dash: L.border.dash, dashStyle: L.border.dashStyle }));
  tracePath(ctx, cmds);
  ctx.stroke();
  ctx.restore();
}

export const els = {};
export const canvasState = { cv: null, ctx: null, w: 0, h: 0, dpr: 1 };

export function scalePxPerMm() { return state.view.zoom * PX_PER_MM; }
export function docToScreen(p) {
  const S = scalePxPerMm();
  return { x: state.view.panX + p.x * S, y: state.view.panY + p.y * S };
}
export function screenToDoc(x, y) {
  const S = scalePxPerMm();
  return { x: (x - state.view.panX) / S, y: (y - state.view.panY) / S };
}
export function mmToScreen(v) { return v * scalePxPerMm(); }
export function screenToMm(v) { return v / scalePxPerMm(); }

export function fitCanvas() {
  const cv = canvasState.cv;
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return false;
  if (canvasState.w === w && canvasState.h === h && canvasState.dpr === dpr) return false;
  canvasState.w = w; canvasState.h = h; canvasState.dpr = dpr;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  return true;
}

// ------------------------------------------------------------------ text metrics
let measureCtx = null;
export function syncTextMetrics(L) {
  if (L.type !== 'text' && L.type !== 'label') return;
  const sizeMm = Math.max(0.2, (L.sizePt || 8) * PT_TO_MM);
  const fam = fontStack(L.family);
  const lh = L.type === 'label' ? 1.15 : (L.lh || 1.25);
  const lay = layoutRich(L.text, fam, effWeight(L), L.italic, lh);
  const pad = L.boxOn ? Math.max(0, L.boxPad ?? 1.1) : 0;
  L._w = Math.max(lay.w * sizeMm, sizeMm * 0.35) + pad * 2;
  L._h = Math.max(lay.h * sizeMm, sizeMm * 0.5) + pad * 2;
  L.w = L._w;
  L.h = L._h;
}

function fontString(L, sizeMm) {
  const fam = fontStack(L.family || 'Helvetica Neue');
  const style = L.italic ? 'italic' : 'normal';
  return `${style} ${effWeight(L)} ${sizeMm}px ${fam}`;
}

// ------------------------------------------------------------------ layer paint
function paintImage(ctx, L) {
  const a = getAsset(L);
  const { shape, cmds } = layerFrameCmds(L);
  const warped = isDeformed(L);
  // a deform defines the silhouette: no shape clip, and the outline follows the quad
  const clipped = !warped && shape !== 'rect';
  if (clipped) {
    ctx.save();
    tracePath(ctx, cmds);
    ctx.clip();
  }
  if (!a) {
    ctx.fillStyle = 'rgba(255,255,255,.06)';
    tracePath(ctx, cmds);
    ctx.fill();
  } else {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const vig = vignetteCanvas(L);
    const c = L.crop || { x: 0, y: 0, w: 1, h: 1 };
    const src = vig || a.img;
    const srcRect = vig
      ? { x: 0, y: 0, w: vig.width, h: vig.height }
      : {
        x: c.x * a.width, y: c.y * a.height,
        w: Math.max(1, c.w * a.width), h: Math.max(1, c.h * a.height),
      };
    if (warped) {
      paintMesh(ctx, L, layerRasterBox(L), c2 => drawMapped(c2, src, srcRect, layerMesh(L),
        { subdiv: 26, overlap: 2.6 / Math.max(0.2, scalePxPerMm()), shade: (has3d(L) || hasBend(L)), shadeAxis: bendAxis(L), light: layerLight(L) }));
    } else if (vig) {
      ctx.drawImage(vig, 0, 0, L.w, L.h);
    } else {
      ctx.drawImage(src, srcRect.x, srcRect.y, srcRect.w, srcRect.h, 0, 0, L.w, L.h);
    }
  }
  if (clipped) ctx.restore();
  if (L.border && L.border.on) {
    if (warped) {
      const q = quadToLocal(layerQuad(L), L.w, L.h);
      ctx.save();
      ctx.strokeStyle = L.border.color || '#111';
      ctx.lineWidth = Math.max(0.02, L.border.w ?? 0.3);
      ctx.lineJoin = 'miter';
      ctx.beginPath();
      q.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    } else {
      strokeFrame(ctx, L, cmds);
    }
  }
}

// The mapping every deformed layer is drawn through: bend (local mm) composed with the
// quad/tilt (normalised). Returns (u,v) -> local mm.
export function layerMesh(L) {
  const w = Math.max(1e-3, L.w), h = Math.max(1e-3, L.h);
  const threeD = has3d(L) || hasBend(L);
  const mq = squareToQuad(warpQuad(L));
  if (!threeD) {
    // flat sheet: the manual deform is a plain homography of the box
    return (u, v) => { const q = mapPoint(mq, u, v); return { x: q.x * w, y: q.y * h, z: 0 }; };
  }
  // The sheet is built in 3D — deform, then bend, then the tilt rotation — and projected once.
  const ax = (Number(L.rotX) || 0) * Math.PI / 180;
  const ay = (Number(L.rotY) || 0) * Math.PI / 180;
  const cx = Math.cos(ax), sx = Math.sin(ax);
  const cy = Math.cos(ay), sy = Math.sin(ay);
  // one camera per layer: the bend needs a close one, a plain tilt keeps the long lens it always had
  const D = hasBend(L) ? bendCamera(L) : 2.6 * Math.max(w, h);
  const bent = hasBend(L);
  return (u, v) => {
    const b = bent ? bendPoint(L, u, v) : { x: u * w, y: v * h, z: 0 };
    const q = mapPoint(mq, b.x / w, b.y / h);
    const x0 = q.x * w - w / 2;
    const y0 = q.y * h - h / 2;
    const z0 = b.z;
    const y1 = y0 * cx - z0 * sx;                    // tilt about X
    const z1 = y0 * sx + z0 * cx;
    const x2 = x0 * cy + z1 * sy;                    // then about Y
    const z2 = -x0 * sy + z1 * cy;
    const f = D / Math.max(1e-6, D - z2);
    return { x: x2 * f + w / 2, y: y1 * f + h / 2, z: z2 };
  };
}

// The light lives on the page, not on the layer: rotating an object must not drag the light with it.
// The mesh works in the layer's own (already rotated) frame, so the direction is rotated back.
export function layerLight(L) {
  const base = [-0.42, -0.55, 0.72];
  const a = -(Number(L.rot) || 0) * Math.PI / 180;
  const cos = Math.cos(a), sin = Math.sin(a);
  return [base[0] * cos - base[1] * sin, base[0] * sin + base[1] * cos, base[2]];
}

function paintShape(ctx, L) {
  ctx.lineJoin = 'round';
  const dash = dashArray(L);
  // a dot is a zero-length dash: only a round cap turns it into a disc
  ctx.lineCap = dash.length && dash[0] <= 0.1 ? 'round' : 'butt';
  // a cut shape is one path: outline plus holes, filled even-odd so the holes are empty
  if (Array.isArray(L.cuts) && L.cuts.length) {
    // Holes are erased, not XOR-ed: two holes that overlap are one opening, the way a cutter
    // behaves. A fill rule cannot do that (even-odd cancels the overlap, nonzero fills it back),
    // so the shape is built on its own canvas and composited once, with the alpha and blend of
    // the layer.
    const pad = Math.max(0, L.strokeW || 0) / 2 + 0.6;
    paintMesh(ctx, L, { x: -pad, y: -pad, w: L.w + pad * 2, h: L.h + pad * 2 }, c2 => {
      if (L.fillOn) {
        c2.beginPath(); tracePath(c2, baseCmds(L));
        c2.fillStyle = L.fill; c2.fill();
      }
      // punch every hole; overlapping holes simply erase twice
      c2.globalCompositeOperation = 'destination-out';
      for (const hole of L.cuts) {
        c2.beginPath(); tracePath(c2, holeCmds(hole)); c2.fillStyle = '#000'; c2.fill();
      }
      c2.globalCompositeOperation = 'source-over';
      if (L.strokeOn && L.strokeW > 0) {
        c2.setLineDash(dash); c2.lineWidth = L.strokeW; c2.strokeStyle = L.stroke; c2.lineJoin = 'round';
        c2.beginPath(); tracePath(c2, baseCmds(L)); c2.stroke();
        // the edge of a hole is only stroked where it is really an edge of the shape: a hole that
        // reaches past the outline must not leave its own arc hanging outside
        c2.save();
        c2.beginPath(); tracePath(c2, baseCmds(L)); c2.clip();
        for (const hole of L.cuts) { c2.beginPath(); tracePath(c2, holeCmds(hole)); c2.stroke(); }
        c2.restore();
        c2.setLineDash([]);
      }
    });
    return;
  }
  if (L.type === 'rect') {
    const r = Math.max(0, Math.min(L.radius || 0, Math.min(L.w, L.h) / 2));
    const perCorner = Array.isArray(L.corners) && L.corners.length === 4 && hasPerCorner(L);
    ctx.beginPath();
    if (perCorner) tracePath(ctx, shapeCmds(L));
    else if (r > 0 && ctx.roundRect) ctx.roundRect(0, 0, L.w, L.h, r);
    else ctx.rect(0, 0, L.w, L.h);
    if (L.fillOn) { ctx.fillStyle = L.fill; ctx.fill(); }
    if (L.strokeOn && L.strokeW > 0) {
      ctx.setLineDash(dash); ctx.lineWidth = L.strokeW; ctx.strokeStyle = L.stroke; ctx.stroke();
      ctx.setLineDash([]);
    }
  } else if (L.type === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse(L.w / 2, L.h / 2, Math.max(0.01, L.w / 2), Math.max(0.01, L.h / 2), 0, 0, Math.PI * 2);
    if (L.fillOn) { ctx.fillStyle = L.fill; ctx.fill(); }
    if (L.strokeOn && L.strokeW > 0) {
      ctx.setLineDash(dash); ctx.lineWidth = L.strokeW; ctx.strokeStyle = L.stroke; ctx.stroke();
      ctx.setLineDash([]);
    }
  }
}

function paintTextBox(ctx, L) {
  const shape = L.boxShape || 'round';
  const w = Math.max(0.01, L.w), h = Math.max(0.01, L.h);
  const pillR = Math.min(w, h) / 2;
  const roundR = Math.min(Math.max(0, L.boxRadius ?? 1.2), Math.min(w, h) / 2);
  ctx.beginPath();
  if (shape === 'ellipse') ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  else if (shape === 'pill') { if (ctx.roundRect) ctx.roundRect(0, 0, w, h, pillR); else ctx.rect(0, 0, w, h); }
  else if (shape === 'round') { if (ctx.roundRect) ctx.roundRect(0, 0, w, h, roundR); else ctx.rect(0, 0, w, h); }
  else ctx.rect(0, 0, w, h);
  if (L.boxFillOn !== false) { ctx.fillStyle = L.boxFill || '#ffffff'; ctx.fill(); }
  if (L.boxStrokeOn && (L.boxStrokeW || 0) > 0) {
    ctx.lineWidth = L.boxStrokeW;
    ctx.strokeStyle = L.boxStroke || '#111318';
    ctx.stroke();
  }
}

function paintText(ctx, L) {
  const sizeMm = Math.max(0.2, (L.sizePt || 8) * PT_TO_MM);
  syncTextMetrics(L);
  const pad = L.boxOn ? Math.max(0, L.boxPad ?? 1.1) : 0;
  if (L.boxOn) paintTextBox(ctx, L);
  ctx.save();
  ctx.translate(pad, pad);
  const fam = fontStack(L.family);
  drawRich(ctx, L.text, sizeMm, fam, effWeight(L), L.italic, L.color || '#111', L.lh || 1.25,
    L.outlineOn ? { stroke: { color: L.outline || '#ffffff', w: Math.max(0.02, L.outlineW || 0.2) } } : null);
  ctx.restore();
}

function paintCallout(ctx, L) {
  ctx.beginPath();
  if (L.shape === 'square') ctx.rect(0, 0, L.w, L.h);
  else ctx.ellipse(L.w / 2, L.h / 2, Math.max(0.01, L.w / 2), Math.max(0.01, L.h / 2), 0, 0, Math.PI * 2);
  if (L.fillOn !== false) { ctx.fillStyle = L.fill || '#fff'; ctx.fill(); }
  if (L.strokeOn && L.strokeW > 0) {
    ctx.lineWidth = L.strokeW; ctx.strokeStyle = L.stroke || '#111'; ctx.stroke();
  }
  const s = Math.min(L.w, L.h) * 0.60;
  ctx.font = `${L.bold ? '700' : '400'} ${s}px Helvetica, "Helvetica Neue", Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = L.color || '#111';
  ctx.fillText(String(L.n ?? ''), L.w / 2, L.h / 2 + s * 0.02);
}

function paintSvg(ctx, L) {
  const a = getAsset(L);
  if (!a || !a.img) {
    ctx.fillStyle = 'rgba(255,255,255,.06)';
    ctx.fillRect(0, 0, L.w, L.h);
    return;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(a.img, 0, 0, L.w, L.h);
  if (L.border && L.border.on) {
    strokeFrame(ctx, L, frameCmds(frameShape(L), L.w, L.h, frameRadius(L)));
  }
}

function paintLabel(ctx, L) {
  const sizeMm = Math.max(0.2, (L.sizePt || 12) * PT_TO_MM);
  syncTextMetrics(L);
  ctx.font = `${L.italic ? 'italic ' : 'normal '}${effWeight(L)} ${sizeMm}px ${fontStack(L.family || 'Helvetica Neue')}`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  if (L.boxed) {
    const pad = sizeMm * 0.22;
    ctx.fillStyle = L.boxColor || '#ffffff';
    ctx.fillRect(-pad, -pad, L._w + pad * 2, L._h + pad * 1.25);
  }
  ctx.fillStyle = L.color || '#111';
  ctx.fillText(String(L.text ?? 'a'), 0, 0);
}

function paintScaleBar(ctx, L) {
  ctx.fillStyle = L.color || '#111';
  const h = Math.max(0.1, L.h);
  ctx.fillRect(0, 0, L.w, h);
  if (L.ticks) {
    const tw = Math.min(0.7, L.w * 0.08);
    ctx.fillRect(0, -h * 0.8, tw, h * 2.6);
    ctx.fillRect(L.w - tw, -h * 0.8, tw, h * 2.6);
  }
  if (L.label) {
    const s = Math.max(0.2, (L.labelSizePt || 7) * PT_TO_MM);
    ctx.font = `400 ${s}px Helvetica, "Helvetica Neue", Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = L.color || '#111';
    ctx.fillText(L.label, L.w / 2, h + s * 0.45);
  }
}

// Arrow heads. `ang` is the direction the head points (outward at that end of the path), `s` its
// length in mm. Proportions are chosen so the head still reads as an arrow when the shaft is thick.
export function headGeometry(style, p, ang, s) {
  const ux = Math.cos(ang), uy = Math.sin(ang);
  const nx = -uy, ny = ux;
  const back = (d, w = 0) => ({ x: p.x - ux * d + nx * w, y: p.y - uy * d + ny * w });
  switch (style) {
    case 'open': return { kind: 'polyline', pts: [back(s, s * 0.55), p, back(s, -s * 0.55)] };
    case 'tee': return { kind: 'line', pts: [back(0, s * 0.62), back(0, -s * 0.62)] };
    case 'dot': return { kind: 'circle', center: back(s * 0.3), r: s * 0.34 };
    case 'stealth': return { kind: 'poly', pts: [p, back(s, s * 0.55), back(s * 0.62, 0), back(s, -s * 0.55)] };
    default: return { kind: 'poly', pts: [p, back(s, s * 0.55), back(s, -s * 0.55)] };
  }
}

// Effective head length: a head narrower than the shaft it sits on looks flat, so it always
// grows to at least ~3 shaft widths.
export function headSize(L) {
  const s = Math.max(0.4, Number(L.head) || 2.2);
  const w = Math.max(0.02, Number(L.strokeW) || 0.35);
  return Math.max(s, w * 3.2);
}

// How much shaft is hidden under a solid head — otherwise the stroke's cap sticks out past the
// tip and the arrow looks blunt.
export function headTrim(L) {
  const style = L.headStyle || 'triangle';
  if (style !== 'triangle' && style !== 'stealth') return 0;
  return headSize(L) * 0.85;
}

// Shaft path shortened at the ends that carry a solid head.
export function trimSegments(segs, startTrim, endTrim) {
  const out = segs.map(s => ({ ...s, p0: { ...s.p0 }, p1: { ...s.p1 }, c: s.c ? { ...s.c } : null }));
  if (!out.length) return out;
  // never eat more than 40% from either end, however thick the shaft is
  const len = out.reduce((n, s) => n + Math.hypot(s.p1.x - s.p0.x, s.p1.y - s.p0.y), 0);
  const maxTrim = len * 0.4;
  startTrim = Math.min(startTrim, maxTrim);
  endTrim = Math.min(endTrim, maxTrim);
  if (startTrim > 0) {
    const s0 = out[0];
    const to = s0.c || s0.p1;
    const ang = Math.atan2(to.y - s0.p0.y, to.x - s0.p0.x);
    const dx = Math.cos(ang) * startTrim, dy = Math.sin(ang) * startTrim;
    s0.p0 = { x: s0.p0.x + dx, y: s0.p0.y + dy };
    if (s0.c) s0.c = { x: s0.c.x + dx * 0.6, y: s0.c.y + dy * 0.6 };
  }
  if (endTrim > 0) {
    const sl = out[out.length - 1];
    const from = sl.c || sl.p0;
    const ang = Math.atan2(sl.p1.y - from.y, sl.p1.x - from.x);
    sl.p1 = { x: sl.p1.x - Math.cos(ang) * endTrim, y: sl.p1.y - Math.sin(ang) * endTrim };
    if (sl.c) {
      sl.c = { x: sl.c.x - Math.cos(ang) * endTrim * 0.35, y: sl.c.y - Math.sin(ang) * endTrim * 0.35 };
    }
  }
  return out;
}

// Same trimming for a sampled polyline (wavy paths).
export function trimPolyline(pts, startTrim, endTrim) {
  let a = pts.map(p => ({ ...p }));
  let total = 0;
  for (let i = 1; i < a.length; i++) total += Math.hypot(a[i].x - a[i - 1].x, a[i].y - a[i - 1].y);
  const maxTrim = total * 0.4;
  startTrim = Math.min(startTrim, maxTrim);
  endTrim = Math.min(endTrim, maxTrim);
  const cut = (arr, dist, fromStart) => {
    let acc = 0;
    for (let i = 1; i < arr.length; i++) {
      const p = fromStart ? arr[i] : arr[arr.length - 1 - i];
      const q = fromStart ? arr[i - 1] : arr[arr.length - i];
      const d = Math.hypot(p.x - q.x, p.y - q.y);
      if (acc + d >= dist) {
        const t = (dist - acc) / (d || 1);
        const np = { x: q.x + (p.x - q.x) * t, y: q.y + (p.y - q.y) * t };
        return fromStart ? [np, ...arr.slice(i)] : [...arr.slice(0, arr.length - i), np];
      }
      acc += d;
    }
    return arr;
  };
  if (startTrim > 0) a = cut(a, startTrim, true);
  if (endTrim > 0) a = cut(a, endTrim, false);
  return a;
}

function paintHead(ctx, L, p, ang) {
  const g = headGeometry(L.headStyle || 'triangle', p, ang, headSize(L));
  ctx.save();
  ctx.fillStyle = L.stroke;
  ctx.strokeStyle = L.stroke;
  ctx.lineWidth = Math.max(0.05, L.strokeW);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'miter';
  if (g.kind === 'poly') {
    ctx.beginPath();
    g.pts.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.closePath();
    ctx.fill();
  } else if (g.kind === 'polyline') {
    ctx.beginPath();
    g.pts.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.stroke();
  } else if (g.kind === 'line') {
    ctx.beginPath();
    ctx.moveTo(g.pts[0].x, g.pts[0].y);
    ctx.lineTo(g.pts[1].x, g.pts[1].y);
    ctx.stroke();
  } else if (g.kind === 'circle') {
    ctx.beginPath();
    ctx.arc(g.center.x, g.center.y, g.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export function segTangent(seg, which) {
  const from = which === 'start' ? seg.p0 : (seg.c || seg.p0);
  const to = which === 'start' ? (seg.c || seg.p1) : seg.p1;
  return Math.atan2(to.y - from.y, to.x - from.x);
}

function paintLine(ctx, L) {
  const wavy = Math.abs(L.wave || 0) > 0.01;
  const hasEnd = L.arrow === 'end' || L.arrow === 'both';
  const hasStart = L.arrow === 'start' || L.arrow === 'both';
  const trim = headTrim(L);
  ctx.save();
  ctx.strokeStyle = L.stroke;
  ctx.lineWidth = L.strokeW;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash(dashArray(L));
  if (wavy) {
    const g = arrowEndGeometry(L);
    const pts = trimPolyline(g.pts, hasStart ? trim : 0, hasEnd ? trim : 0);
    const straight = tipStraight(L);
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
    ctx.restore();
    if (hasEnd) paintHead(ctx, L, g.last.p, straight ? g.last.chord : g.last.ang);
    if (hasStart) paintHead(ctx, L, g.first.p, straight ? g.first.chord : g.first.ang);
    return;
  }
  const full = arrowSegments(L);
  const segs = trimSegments(full, hasStart ? trim : 0, hasEnd ? trim : 0);
  ctx.beginPath();
  ctx.moveTo(segs[0].p0.x, segs[0].p0.y);
  for (const s of segs) {
    if (s.type === 'Q') ctx.quadraticCurveTo(s.c.x, s.c.y, s.p1.x, s.p1.y);
    else ctx.lineTo(s.p1.x, s.p1.y);
  }
  ctx.stroke();
  ctx.restore();
  const first = full[0], last = full[full.length - 1];
  const chord = Math.atan2(last.p1.y - first.p0.y, last.p1.x - first.p0.x);
  const straight = tipStraight(L);
  // the head at the start points away from the path, the one at the end points along it
  if (hasEnd) paintHead(ctx, L, last.p1, straight ? chord : segTangent(last, 'end'));
  if (hasStart) paintHead(ctx, L, first.p0, straight ? chord + Math.PI : segTangent(first, 'start') + Math.PI);
}

// Anything drawn through the mesh is first rendered into its own canvas and then composited once.
// Without that, overlapping mesh cells double up as soon as the layer has less than full opacity
// (the mesh becomes visible) and the shading darkens the transparent parts of an image as well.
function paintMesh(ctx, L, box, drawFn) {
  const alpha = Math.max(0, Math.min(1, L.opacity ?? 1));
  const blend = L.blend && L.blend !== 'normal' ? L.blend : 'source-over';
  const ppm = Math.max(1.2, scalePxPerMm() * (window.devicePixelRatio || 1));
  const W = Math.max(1, Math.round(Math.max(0.5, box.w) * ppm));
  const H = Math.max(1, Math.round(Math.max(0.5, box.h) * ppm));
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const c2 = cv.getContext('2d');
  c2.scale(ppm, ppm);
  c2.translate(-box.x, -box.y);
  drawFn(c2);
  const pa = ctx.globalAlpha, po = ctx.globalCompositeOperation;
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = blend;
  ctx.drawImage(cv, box.x, box.y, box.w, box.h);
  ctx.globalAlpha = pa;
  ctx.globalCompositeOperation = po;
}

export function paintLayer(ctx, L) {
  if (!L.visible) return;
  ctx.save();
  // a mesh-drawn layer applies its own alpha once, after the mesh is composited
  const meshDrawn = L.type === 'image'
    ? isDeformed(L)
    : (L.type !== 'line' && L.type !== 'arrow' && (has3d(L) || hasBend(L)));
  ctx.globalAlpha = meshDrawn ? 1 : Math.max(0, Math.min(1, L.opacity ?? 1));
  ctx.globalCompositeOperation = (!meshDrawn && L.blend && L.blend !== 'normal') ? L.blend : 'source-over';
  if (L.type === 'line' || L.type === 'arrow') {
    paintLine(ctx, L);
    ctx.restore();
    return;
  }
  const c = layerCenter(L), sz = layerSize(L);
  ctx.translate(c.x, c.y);
  if (L.rot) ctx.rotate(L.rot * Math.PI / 180);
  ctx.translate(-sz.w / 2, -sz.h / 2);
  if ((has3d(L) || hasBend(L)) && L.type !== 'image') {
    // a tilted or bent shape is a quad: rasterise the flat layer, then draw it through the projection
    const flat = rasterLayerToCanvas(L, 260);
    paintMesh(ctx, L, layerRasterBox(L), c2 => drawMapped(c2, flat,
      { x: 0, y: 0, w: flat.width, h: flat.height }, layerMesh(L),
      { subdiv: 28, overlap: 2.6 / Math.max(0.2, scalePxPerMm()), shade: (has3d(L) || hasBend(L)), shadeAxis: bendAxis(L), light: layerLight(L) }));
    ctx.restore();
    return;
  }
  switch (L.type) {
    case 'image': paintImage(ctx, L); break;
    case 'rect': case 'ellipse': paintShape(ctx, L); break;
    case 'text': paintText(ctx, L); break;
    case 'label': paintLabel(ctx, L); break;
    case 'scalebar': paintScaleBar(ctx, L); break;
    case 'callout': paintCallout(ctx, L); break;
    case 'svg': paintSvg(ctx, L); break;
    default: break;
  }
  ctx.restore();
}

// ------------------------------------------------------------------ main draw
// ------------------------------------------------------------------ grid
// Millimetre grid on the page. Minor lines every `step`, stronger every fifth, and only the
// strong ones when the minor spacing would be under 6 px on screen.
export function drawGrid(ctx, px, py, pw, ph, S) {
  const g = gridCfg();
  if (!g.on || !(g.step > 0)) return;
  const doc = state.doc;
  const minorPx = g.step * S;
  const fine = minorPx >= 6;
  const every = fine ? 1 : 5;
  const step = g.step * every;
  ctx.save();
  ctx.beginPath();
  ctx.rect(px, py, pw, ph);
  ctx.clip();
  ctx.lineWidth = 1;
  for (let mm = 0; mm <= doc.widthMm + 1e-6; mm += step) {
    const x = Math.round(px + mm * S) + 0.5;
    const major = Math.abs(mm / (g.step * 5) - Math.round(mm / (g.step * 5))) < 1e-6;
    ctx.strokeStyle = major ? 'rgba(24,32,44,.20)' : 'rgba(24,32,44,.09)';
    ctx.beginPath(); ctx.moveTo(x, py); ctx.lineTo(x, py + ph); ctx.stroke();
  }
  for (let mm = 0; mm <= doc.heightMm + 1e-6; mm += step) {
    const y = Math.round(py + mm * S) + 0.5;
    const major = Math.abs(mm / (g.step * 5) - Math.round(mm / (g.step * 5))) < 1e-6;
    ctx.strokeStyle = major ? 'rgba(24,32,44,.20)' : 'rgba(24,32,44,.09)';
    ctx.beginPath(); ctx.moveTo(px, y); ctx.lineTo(px + pw, y); ctx.stroke();
  }
  ctx.restore();
}

export function drawMarquee(ctx) {
  const m = state.marquee;
  if (!m) return;
  const a = docToScreen({ x: m.x, y: m.y });
  const b = docToScreen({ x: m.x + m.w, y: m.y + m.h });
  ctx.save();
  ctx.fillStyle = 'rgba(76,154,255,.12)';
  ctx.strokeStyle = 'rgba(76,154,255,.9)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
  ctx.strokeRect(Math.round(a.x) + .5, Math.round(a.y) + .5, Math.round(b.x - a.x), Math.round(b.y - a.y));
  ctx.restore();
}

// While the cut tool waits for its cutter, show the base and the shape under the cursor.
function drawCutOverlay(ctx) {
  if (!state.cutBase) return;
  const base = state.doc.layers.find(l => l.id === state.cutBase);
  const hover = state.hoverCut ? state.doc.layers.find(l => l.id === state.hoverCut) : null;
  const box = L => {
    const S = scalePxPerMm();
    const c = layerCenter(L);
    ctx.save();
    ctx.translate(docToScreen({ x: c.x, y: c.y }).x, docToScreen({ x: c.x, y: c.y }).y);
    ctx.rotate((L.rot || 0) * Math.PI / 180);
    ctx.strokeStyle = 'rgba(224,64,58,.95)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash(L === base ? [6, 4] : []);
    if (L.type === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(0, 0, (L.w / 2) * S, (L.h / 2) * S, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      ctx.strokeRect((-L.w / 2) * S, (-L.h / 2) * S, L.w * S, L.h * S);
    }
    if (L === hover) {
      ctx.setLineDash([]);
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(224,64,58,1)';
      if (L.type === 'ellipse') { ctx.beginPath(); ctx.ellipse(0, 0, (L.w / 2) * S + 1.5, (L.h / 2) * S + 1.5, 0, 0, Math.PI * 2); ctx.stroke(); }
      else ctx.strokeRect((-L.w / 2) * S - 1.5, (-L.h / 2) * S - 1.5, L.w * S + 3, L.h * S + 3);
    }
    ctx.restore();
  };
  if (base) box(base);
  if (hover) box(hover);
}

export function draw() {
  const { cv, ctx } = canvasState;
  if (!cv || !ctx) return;
  fitCanvas();
  const dpr = canvasState.dpr;
  const W = canvasState.w, H = canvasState.h;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#101216';
  ctx.fillRect(0, 0, W, H);

  const doc = state.doc;
  const S = scalePxPerMm();
  const pw = doc.widthMm * S, ph = doc.heightMm * S;
  const px = state.view.panX, py = state.view.panY;

  // page shadow + paper
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,.55)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 6;
  ctx.fillStyle = doc.background || '#fff';
  ctx.fillRect(px, py, pw, ph);
  ctx.restore();

  drawGrid(ctx, px, py, pw, ph, S);

  ctx.save();
  ctx.translate(px, py);
  ctx.scale(S, S);
  for (const L of doc.layers) {
    if (!L.visible) continue;
    if (L.type === 'text' || L.type === 'label') syncTextMetrics(L);
    paintLayer(ctx, L);
  }
  ctx.restore();

  // page frame
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,.22)';
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(px) + .5, Math.round(py) + .5, Math.round(pw), Math.round(ph));
  ctx.restore();

  drawRulers(ctx, W, H);
  drawGuides(ctx);
  // chrome follows the selected layer only: a mode left over from another layer must not
  // replace the selection box with nothing
  const cropOn = state.cropEdit && state.cropEdit.id === state.sel;
  const warpOn = state.warpEdit && state.warpEdit.id === state.sel;
  if (cropOn) drawCropOverlay(ctx);
  else if (warpOn) drawWarpOverlay(ctx);
  else drawSelection(ctx);
  drawMarquee(ctx);
  drawCutOverlay(ctx);
}

// ------------------------------------------------------------------ rulers
export function drawRulers(ctx, W, H) {
  const S = scalePxPerMm();
  const band = 18;
  const doc = state.doc;
  ctx.save();
  ctx.fillStyle = 'rgba(16,18,22,.92)';
  ctx.fillRect(0, 0, W, band);
  ctx.fillRect(0, 0, band, H);
  ctx.strokeStyle = '#2c313a';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, band + .5); ctx.lineTo(W, band + .5);
  ctx.moveTo(band + .5, 0); ctx.lineTo(band + .5, H); ctx.stroke();

  const steps = [0.5, 1, 2, 5, 10, 20, 50, 100];
  let step = steps.find(s => s * S >= 46) || 100;
  const minor = step / 5;
  ctx.font = '9px -apple-system, "Helvetica Neue", Arial, sans-serif';
  ctx.fillStyle = '#7b8492';
  ctx.strokeStyle = '#3a404b';

  const x0 = state.view.panX, y0 = state.view.panY;
  // horizontal
  const startX = Math.floor((-x0 / S) / minor) * minor;
  for (let mm = startX; ; mm += minor) {
    const sx = x0 + mm * S;
    if (sx > W) break;
    if (sx < band) continue;
    const isMajor = Math.abs(mm / step - Math.round(mm / step)) < 1e-6;
    ctx.beginPath();
    ctx.moveTo(sx + .5, band);
    ctx.lineTo(sx + .5, band - (isMajor ? 7 : 3.5));
    ctx.stroke();
    if (isMajor) {
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText(fmtTick(mm), sx + 2, 3);
    }
  }
  // vertical
  const startY = Math.floor((-y0 / S) / minor) * minor;
  for (let mm = startY; ; mm += minor) {
    const sy = y0 + mm * S;
    if (sy > H) break;
    if (sy < band) continue;
    const isMajor = Math.abs(mm / step - Math.round(mm / step)) < 1e-6;
    ctx.beginPath();
    ctx.moveTo(band, sy + .5);
    ctx.lineTo(band - (isMajor ? 7 : 3.5), sy + .5);
    ctx.stroke();
    if (isMajor) {
      ctx.save();
      ctx.translate(3, sy - 2);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText(fmtTick(mm), 0, 0);
      ctx.restore();
    }
  }
  // page extent marker
  ctx.strokeStyle = 'rgba(76,154,255,.5)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x0, band - 2); ctx.lineTo(x0 + doc.widthMm * S, band - 2);
  ctx.moveTo(band - 2, y0); ctx.lineTo(band - 2, y0 + doc.heightMm * S);
  ctx.stroke();
  ctx.restore();
}
function fmtTick(mm) {
  const v = Math.round(mm * 10) / 10;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function drawGuides(ctx) {
  if (!state.guides || !state.guides.length) return;
  const S = scalePxPerMm();
  ctx.save();
  ctx.strokeStyle = 'rgba(255,80,200,.85)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  for (const g of state.guides) {
    ctx.beginPath();
    if (g.axis === 'x') {
      const x = Math.round(state.view.panX + g.pos * S) + .5;
      ctx.moveTo(x, 0); ctx.lineTo(x, canvasState.h);
    } else {
      const y = Math.round(state.view.panY + g.pos * S) + .5;
      ctx.moveTo(0, y); ctx.lineTo(canvasState.w, y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

// ------------------------------------------------------------------ chrome
export const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export function handleDocPositions(L) {
  if (L.type === 'line' || L.type === 'arrow') {
    const pts = arrowPoints(L);
    const out = pts.map((p, i) => ({ id: 'n' + i, x: p.x, y: p.y }));
    if (pts.length === 2) {
      const mid = curvePointAt(L, 0.5);
      out.splice(1, 0, { id: 'pm', x: mid.x, y: mid.y });
    }
    // "+" handles at the middle of every segment: click to insert a node there
    for (let i = 0; i < pts.length - 1; i++) {
      out.push({ id: 'mid' + i, x: (pts[i].x + pts[i + 1].x) / 2, y: (pts[i].y + pts[i + 1].y) / 2 });
    }
    return out;
  }
  const c = layerCenter(L), sz = layerSize(L);
  const hw = sz.w / 2, hh = sz.h / 2;
  const local = {
    nw: [-hw, -hh], n: [0, -hh], ne: [hw, -hh], e: [hw, 0],
    se: [hw, hh], s: [0, hh], sw: [-hw, hh], w: [-hw, 0],
  };
  return HANDLES.map(id => {
    const [dx, dy] = local[id];
    const p = rotPt({ x: c.x + dx, y: c.y + dy }, c, L.rot);
    return { id, x: p.x, y: p.y };
  });
}

export function rotateHandleDoc(L) {
  const c = layerCenter(L), sz = layerSize(L);
  const off = screenToMm(24);
  const p = rotPt({ x: c.x, y: c.y - sz.h / 2 - off }, c, L.rot);
  return p;
}
// The 3D grip sits to the right of the rotate grip and turns the layer out of the page plane.
export function tiltHandleDoc(L) {
  const c = layerCenter(L), sz = layerSize(L);
  const off = screenToMm(24);        // same reach above the box as the rotate grip
  const gap = screenToMm(36);        // one grip to the right
  return rotPt({ x: c.x + gap, y: c.y - sz.h / 2 - off }, c, L.rot);
}

// Screen position of the rotate grip and of the point it hangs from (top-edge midpoint).
export function rotateChrome(L) {
  const pts = layerCorners(L).map(p => docToScreen(p));
  const anchor = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
  return { anchor, grip: docToScreen(rotateHandleDoc(L)) };
}

function paintRotateHandle(ctx, L, rotating) {
  const { anchor, grip } = rotateChrome(L);
  const R = 7;
  ctx.save();
  // stem
  ctx.strokeStyle = rotating ? '#7fb2ff' : 'rgba(76,154,255,.8)';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(anchor.x, anchor.y);
  ctx.lineTo(grip.x, grip.y + R);
  ctx.stroke();
  // grip
  ctx.beginPath();
  ctx.arc(grip.x, grip.y, R, 0, Math.PI * 2);
  ctx.fillStyle = rotating ? '#2f7ef5' : '#ffffff';
  ctx.fill();
  ctx.strokeStyle = rotating ? '#7fb2ff' : '#2f7ef5';
  ctx.stroke();
  // circular-arrow glyph
  ctx.strokeStyle = rotating ? '#ffffff' : '#2f7ef5';
  ctx.lineWidth = 1.4;
  ctx.lineCap = 'round';
  const r = R * 0.52;
  ctx.beginPath();
  ctx.arc(grip.x, grip.y, r, -Math.PI * 0.15, Math.PI * 1.35);
  ctx.stroke();
  const a = -Math.PI * 0.15;
  const tx = grip.x + Math.cos(a) * r, ty = grip.y + Math.sin(a) * r;
  ctx.beginPath();
  ctx.moveTo(tx - 2.4, ty - 1.6);
  ctx.lineTo(tx + 0.6, ty + 0.9);
  ctx.lineTo(tx - 2.9, ty + 2.2);
  ctx.closePath();
  ctx.fillStyle = rotating ? '#ffffff' : '#2f7ef5';
  ctx.fill();
  ctx.restore();
}

// A small tilted plane icon: the 3D grip.
function paintTiltHandle(ctx, L, active) {
  const g = docToScreen(tiltHandleDoc(L));
  const a = docToScreen(rotPt({ x: layerCenter(L).x + screenToMm(20), y: layerCenter(L).y - layerSize(L).h / 2 - screenToMm(24) }, layerCenter(L), L.rot));
  const R = 8;
  ctx.save();
  ctx.strokeStyle = 'rgba(76,154,255,.55)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(g.x, g.y);
  ctx.stroke();
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(g.x - R, g.y - R, R * 2, R * 2, 4) : ctx.rect(g.x - R, g.y - R, R * 2, R * 2);
  ctx.fillStyle = active ? '#2f7ef5' : '#ffffff';
  ctx.fill();
  ctx.strokeStyle = active ? '#7fb2ff' : '#2f7ef5';
  ctx.lineWidth = 1.25;
  ctx.stroke();
  // a parallelogram: the plane, seen at an angle
  const w = R * 0.55, h = R * 0.42;
  ctx.beginPath();
  ctx.moveTo(g.x - w, g.y + h * 0.55);
  ctx.lineTo(g.x - w * 0.2, g.y - h);
  ctx.lineTo(g.x + w, g.y - h * 0.55);
  ctx.lineTo(g.x + w * 0.2, g.y + h);
  ctx.closePath();
  ctx.strokeStyle = active ? '#ffffff' : '#2f7ef5';
  ctx.lineWidth = 1.3;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
}

// A pseudo layer standing for the whole selection, so the grips can reuse one code path.
export function selectionBox() {
  const layers = selLayers();
  if (!layers.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const L of layers) {
    const b = layerBBox(L);
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
  }
  return { x: x0, y: y0, w: Math.max(1e-3, x1 - x0), h: Math.max(1e-3, y1 - y0), rot: 0, type: 'selection' };
}

export function drawSelection(ctx) {
  const many = selLayers();
  if (many.length > 1) {
    // several objects: outline each, and one box around the lot (no resize grips — the
    // inspector moves and aligns the selection)
    ctx.save();
    ctx.strokeStyle = 'rgba(76,154,255,.55)';
    ctx.lineWidth = 1;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const L2 of many) {
      const b = layerBBox(L2);
      x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
      const p0 = docToScreen({ x: b.x, y: b.y });
      const p1 = docToScreen({ x: b.x + b.w, y: b.y + b.h });
      ctx.strokeRect(Math.round(p0.x) + .5, Math.round(p0.y) + .5, Math.round(p1.x - p0.x), Math.round(p1.y - p0.y));
    }
    const a = docToScreen({ x: x0, y: y0 });
    const b = docToScreen({ x: x1, y: y1 });
    ctx.strokeStyle = '#4c9aff';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
    ctx.setLineDash([]);
    // count chip
    const label = `${many.length} objects`;
    ctx.font = '600 11px -apple-system, Helvetica, Arial, sans-serif';
    const w = ctx.measureText(label).width + 12;
    ctx.fillStyle = 'rgba(20,26,34,.92)';
    ctx.strokeStyle = 'rgba(76,154,255,.6)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(a.x, a.y - 22, w, 18, 5) : ctx.rect(a.x, a.y - 22, w, 18);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#cfe2ff';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, a.x + 6, a.y - 12.5);
    ctx.restore();

    // the whole selection behaves as one object: same handles and grips as a single layer
    const box = selectionBox();
    if (box) {
      const active = state.dragging === 'resize' ? null : null;
      for (const h of handleDocPositions(box)) {
        const p = docToScreen(h);
        const s2 = h.id.length === 2 ? 4.5 : 4;
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#2f7ef5';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.rect(p.x - s2, p.y - s2, s2 * 2, s2 * 2);
        ctx.fill(); ctx.stroke();
      }
      paintRotateHandle(ctx, box, state.dragging === 'rotate-many');
      paintTiltHandle(ctx, box, state.dragging === 'tilt-many');
    }
    return;
  }
  const L = selLayer();
  if (!L) return;
  const pts = layerCorners(L).map(p => docToScreen(p));
  ctx.save();
  ctx.strokeStyle = '#4c9aff';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.stroke();

  if (canRotate(L)) paintRotateHandle(ctx, L, state.dragging === 'rotate');
  if (canTilt(L)) paintTiltHandle(ctx, L, state.dragging === 'tilt');

  const hs = 3.5;
  for (const h of handleDocPositions(L)) {
    const p = docToScreen(h);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#2f7ef5';
    ctx.lineWidth = 1.25;
    if (L.type === 'line' || L.type === 'arrow') {
      if (h.id === 'pm') {
        // diamond = drag sideways to bend the line
        ctx.beginPath();
        ctx.moveTo(p.x, p.y - 5.5); ctx.lineTo(p.x + 5.5, p.y);
        ctx.lineTo(p.x, p.y + 5.5); ctx.lineTo(p.x - 5.5, p.y);
        ctx.closePath(); ctx.fill(); ctx.stroke();
      } else if (h.id.startsWith('mid')) {
        // hollow plus = click to add a node on this segment
        ctx.beginPath(); ctx.arc(p.x, p.y, 3.4, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(p.x - 2, p.y); ctx.lineTo(p.x + 2, p.y);
        ctx.moveTo(p.x, p.y - 2); ctx.lineTo(p.x, p.y + 2);
        ctx.stroke();
      } else {
        ctx.beginPath(); ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
    } else {
      ctx.fillRect(p.x - hs, p.y - hs, hs * 2, hs * 2);
      ctx.strokeRect(p.x - hs + .5, p.y - hs + .5, hs * 2 - 1, hs * 2 - 1);
    }
  }
  // size chip (+ live angle while the layer is rotated)
  const b = layerBBox(L);
  const label = `${fmt1(b.w)} × ${fmt1(b.h)} mm` + (L.rot ? ` · ${fmt1(L.rot)}°` : '');
  ctx.font = '10px -apple-system, "Helvetica Neue", Arial, sans-serif';
  const tw = ctx.measureText(label).width;
  const anchor = pts.reduce((acc, p) => ({ x: Math.max(acc.x, p.x), y: Math.max(acc.y, p.y) }), { x: -1e9, y: -1e9 });
  const cx = Math.min(anchor.x, canvasState.w - tw - 14), cy = Math.min(anchor.y + 8, canvasState.h - 20);
  ctx.fillStyle = 'rgba(35,50,74,.92)';
  ctx.fillRect(cx, cy, tw + 10, 15);
  ctx.fillStyle = '#cfe2ff';
  ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(label, cx + 5, cy + 3);
  ctx.restore();
}

function fmt1(v) { return Math.round(v * 10) / 10; }

// ------------------------------------------------------------------ warp editor
function warpToScreen(L, p) {
  const c = layerCenter(L);
  return docToScreen(rotPt({ x: L.x + p.x, y: L.y + p.y }, c, L.rot));
}

export function warpHandleScreens() {
  const L = selLayer();
  const we = state.warpEdit;
  if (!L || !we || we.id !== L.id) return [];
  return quadToLocal(we.quad, L.w, L.h).map((p, i) => ({ id: String(i), ...warpToScreen(L, p) }));
}

function drawWarpOverlay(ctx) {
  const L = selLayer();
  const we = state.warpEdit;
  if (!L || !we || we.id !== L.id) return;
  const box = [{ x: 0, y: 0 }, { x: L.w, y: 0 }, { x: L.w, y: L.h }, { x: 0, y: L.h }]
    .map(p => warpToScreen(L, p));
  const quad = quadToLocal(we.quad, L.w, L.h).map(p => warpToScreen(L, p));
  ctx.save();
  // the undeformed box, so the amount of deformation is visible
  ctx.strokeStyle = 'rgba(255,255,255,.35)';
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  box.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);
  // the quad being edited
  ctx.strokeStyle = '#48d18d';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  quad.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.stroke();
  for (const p of quad) {
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#24a06a';
    ctx.lineWidth = 1.25;
    ctx.fillRect(p.x - 4.5, p.y - 4.5, 9, 9);
    ctx.strokeRect(p.x - 4, p.y - 4, 8, 8);
  }
  ctx.fillStyle = 'rgba(35,50,74,.92)';
  const msg = 'Deform · drag the corners · Enter applies · Esc cancels';
  ctx.font = '10px -apple-system, "Helvetica Neue", Arial, sans-serif';
  const tw = ctx.measureText(msg).width;
  ctx.fillRect(Math.min(box[0].x, canvasState.w - tw - 16), Math.max(6, box[0].y - 24), tw + 10, 15);
  ctx.fillStyle = '#cfe2ff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(msg, Math.min(box[0].x, canvasState.w - tw - 16) + 5, Math.max(6, box[0].y - 24) + 3);
  ctx.restore();
}

function drawCropOverlay(ctx) {
  const L = selLayer();
  const ce = state.cropEdit;
  if (!L || !ce || ce.id !== L.id) return;
  const c = layerCenter(L), sz = layerSize(L);
  const localRect = {
    x: L.x + ce.rect.x * L.w, y: L.y + ce.rect.y * L.h,
    w: ce.rect.w * L.w, h: ce.rect.h * L.h,
  };
  const toScreen = (lx, ly) => docToScreen(rotPt({ x: lx, y: ly }, c, L.rot));
  const quad = [
    toScreen(L.x, L.y), toScreen(L.x + L.w, L.y),
    toScreen(L.x + L.w, L.y + L.h), toScreen(L.x, L.y + L.h),
  ];
  const inner = [
    toScreen(localRect.x, localRect.y),
    toScreen(localRect.x + localRect.w, localRect.y),
    toScreen(localRect.x + localRect.w, localRect.y + localRect.h),
    toScreen(localRect.x, localRect.y + localRect.h),
  ];
  ctx.save();
  ctx.beginPath();
  quad.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  inner.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.fillStyle = 'rgba(10,12,16,.55)';
  ctx.fill('evenodd');

  // thirds guides
  ctx.strokeStyle = 'rgba(255,255,255,.18)';
  ctx.lineWidth = 1;
  for (let i = 1; i < 3; i++) {
    const p1 = toScreen(localRect.x + localRect.w * i / 3, localRect.y);
    const p2 = toScreen(localRect.x + localRect.w * i / 3, localRect.y + localRect.h);
    const p3 = toScreen(localRect.x, localRect.y + localRect.h * i / 3);
    const p4 = toScreen(localRect.x + localRect.w, localRect.y + localRect.h * i / 3);
    ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(p3.x, p3.y); ctx.lineTo(p4.x, p4.y); ctx.stroke();
  }

  ctx.strokeStyle = '#48d18d';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  inner.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.stroke();
  const ids = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const hp = {
    nw: inner[0], n: mid(inner[0], inner[1]), ne: inner[1], e: mid(inner[1], inner[2]),
    se: inner[2], s: mid(inner[2], inner[3]), sw: inner[3], w: mid(inner[3], inner[0]),
  };
  for (const id of ids) {
    const p = hp[id];
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#24a06a'; ctx.lineWidth = 1.25;
    ctx.fillRect(p.x - 4, p.y - 4, 8, 8);
    ctx.strokeRect(p.x - 3.5, p.y - 3.5, 7, 7);
  }
  ctx.restore();
}

// Crop handle screen positions for hit testing.
export function cropHandleScreens() {
  const L = selLayer();
  const ce = state.cropEdit;
  if (!L || !ce) return [];
  const c = layerCenter(L);
  const localRect = { x: L.x + ce.rect.x * L.w, y: L.y + ce.rect.y * L.h, w: ce.rect.w * L.w, h: ce.rect.h * L.h };
  const toScreen = (lx, ly) => docToScreen(rotPt({ x: lx, y: ly }, c, L.rot));
  const q = [
    toScreen(localRect.x, localRect.y), toScreen(localRect.x + localRect.w, localRect.y),
    toScreen(localRect.x + localRect.w, localRect.y + localRect.h), toScreen(localRect.x, localRect.y + localRect.h),
  ];
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  return [
    { id: 'nw', ...q[0] }, { id: 'n', ...mid(q[0], q[1]) }, { id: 'ne', ...q[1] }, { id: 'e', ...mid(q[1], q[2]) },
    { id: 'se', ...q[2] }, { id: 's', ...mid(q[2], q[3]) }, { id: 'sw', ...q[3] }, { id: 'w', ...mid(q[3], q[0]) },
  ];
}

// ------------------------------------------------------------------ export render
export function renderToCanvas(dpi, opts = {}) {
  const doc = state.doc;
  const ppm = dpi / 25.4;
  const W = Math.max(1, Math.round(doc.widthMm * ppm));
  const H = Math.max(1, Math.round(doc.heightMm * ppm));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  if (!opts.transparent) {
    ctx.fillStyle = opts.background || doc.background || '#ffffff';
    ctx.fillRect(0, 0, W, H);
  }
  ctx.save();
  ctx.scale(ppm, ppm);
  ctx.beginPath();
  ctx.rect(0, 0, doc.widthMm, doc.heightMm);
  ctx.clip();
  for (const L of doc.layers) {
    if (!L.visible) continue;
    if (L.type === 'text' || L.type === 'label') syncTextMetrics(L);
    paintLayer(ctx, L);
  }
  ctx.restore();
  return c;
}

// Rasterise one layer at `dpi` into its own w x h box (any layer type). `box` overrides the
// local-mm frame of the raster, which a warp needs because it can overhang the layer box.
export function rasterLayerToCanvas(L, dpi = 300, box = null) {
  const ppm = dpi / 25.4;
  const sz = box || layerSize(L);
  const W = Math.max(1, Math.round(sz.w * ppm)), H = Math.max(1, Math.round(sz.h * ppm));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.save();
  ctx.scale(ppm, ppm);
  if (box) ctx.translate(-box.x, -box.y);
  else if (L.type === 'line' || L.type === 'arrow') ctx.translate(-layerBBox(L).x, -layerBBox(L).y);
  paintLayer(ctx, { ...L, x: L.type === 'line' || L.type === 'arrow' ? L.x : 0,
    y: L.type === 'line' || L.type === 'arrow' ? L.y : 0, rot: 0, rotX: 0, rotY: 0, quad: undefined,
    bend: undefined,   // the flat copy must not bend again: that recursed forever and the layer vanished
    opacity: 1, blend: 'normal' });
  ctx.restore();
  return c;
}

// Local-mm box that actually holds the painted layer. A four-corner warp can push the image
// outside its own w x h box, and a raster cropped to that box would cut the overhang off.
export function layerRasterBox(L) {
  if (!isDeformed(L) && !hasBend(L)) return { x: 0, y: 0, w: L.w, h: L.h };
  // sample the mesh so a bend (or a quad) is never clipped
  const at = layerMesh(L);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const N = hasBend(L) ? 16 : 1;
  for (let i = 0; i <= N; i++) {
    for (let j = 0; j <= N; j++) {
      if (N === 1 && !(i === 0 || i === 1) ) continue;
      const p = at(i / N, j / N);
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
    }
  }
  const pad = Math.max(0.2, (L.border && L.border.on ? (L.border.w || 0.3) : 0) * 0.75);
  x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
  return { x: x0, y: y0, w: Math.max(1e-3, x1 - x0), h: Math.max(1e-3, y1 - y0) };
}

// Bake a deformed layer (3D tilt and/or manual warp, any layer type) into one raster that sits in
// its own local box. The exporters embed this, so a projected quad reaches SVG and PDF unchanged.
export function renderDeformedRaster(L, dpi = 150) {
  const box = layerRasterBox(L);
  const ppm = dpi / 25.4;
  const W = Math.max(1, Math.round(box.w * ppm)), H = Math.max(1, Math.round(box.h * ppm));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.save();
  ctx.scale(ppm, ppm);
  ctx.translate(-box.x, -box.y);
  const flat = rasterLayerToCanvas(L, dpi);      // the layer itself, undeformed
  drawMapped(ctx, flat, { x: 0, y: 0, w: flat.width, h: flat.height }, layerMesh(L),
    { subdiv: 28, overlap: 2.6 / ppm, shade: (has3d(L) || hasBend(L)), shadeAxis: bendAxis(L), light: layerLight(L) });
  ctx.restore();
  return { canvas: c, box };
}

// Rasterise a single image layer (used by SVG export when crop/vignette/warp apply).
export function renderLayerRaster(L, dpi) {
  const ppm = dpi / 25.4;
  const box = layerRasterBox(L);
  const W = Math.max(1, Math.round(box.w * ppm)), H = Math.max(1, Math.round(box.h * ppm));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.save();
  ctx.scale(ppm, ppm);
  ctx.translate(-box.x, -box.y);
  paintImage(ctx, L);   // draws in the layer's own box, (0,0)-(w,h)
  ctx.restore();
  return c;
}
