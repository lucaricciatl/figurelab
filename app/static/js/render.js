// Canvas renderer: page, layers, vignette compositing, rulers, selection chrome.
import {
  state, PX_PER_MM, PT_TO_MM, layerCenter, layerSize, layerCorners, layerBBox,
  hitLayer, selLayer, rotPt, curveCtrl, curvePointAt, arrowPoints, arrowSegments, effWeight,
} from './model.js';
import { fontStack } from './fonts.js';
import { getAsset, vignetteCanvas } from './assets.js';
import { drawRich, layoutRich } from './richtext.js';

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
  if (!a) {
    ctx.fillStyle = 'rgba(255,255,255,.06)';
    ctx.fillRect(0, 0, L.w, L.h);
    return;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const vig = vignetteCanvas(L);
  if (vig) {
    ctx.drawImage(vig, 0, 0, L.w, L.h);
  } else {
    const c = L.crop || { x: 0, y: 0, w: 1, h: 1 };
    ctx.drawImage(a.img,
      c.x * a.width, c.y * a.height, Math.max(1, c.w * a.width), Math.max(1, c.h * a.height),
      0, 0, L.w, L.h);
  }
  if (L.border && L.border.on) {
    ctx.save();
    ctx.strokeStyle = L.border.color || '#111';
    ctx.lineWidth = Math.max(0.02, L.border.w ?? 0.3);
    ctx.lineJoin = 'miter';
    ctx.strokeRect(0, 0, L.w, L.h);
    ctx.restore();
  }
}

function paintShape(ctx, L) {
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  const dash = L.dash > 0 ? [L.dash, L.dash * 0.8] : [];
  if (L.type === 'rect') {
    const r = Math.max(0, Math.min(L.radius || 0, Math.min(L.w, L.h) / 2));
    ctx.beginPath();
    if (r > 0 && ctx.roundRect) ctx.roundRect(0, 0, L.w, L.h, r);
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
    ctx.save();
    ctx.strokeStyle = L.border.color || '#111';
    ctx.lineWidth = Math.max(0.02, L.border.w ?? 0.3);
    ctx.strokeRect(0, 0, L.w, L.h);
    ctx.restore();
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

// Arrow-head shapes in document coordinates, shared by the canvas and the SVG writer.
// `ang` is the direction of travel (radians) at the tip `p`.
export function headGeometry(style, p, ang, s) {
  const ux = Math.cos(ang), uy = Math.sin(ang);
  const nx = -uy, ny = ux;
  const back = (d, w = 0) => ({ x: p.x - ux * d + nx * w, y: p.y - uy * d + ny * w });
  switch (style) {
    case 'open': return { kind: 'polyline', pts: [back(s, s * 0.5), p, back(s, -s * 0.5)] };
    case 'tee': return { kind: 'line', pts: [back(0, s * 0.6), back(0, -s * 0.6)] };
    case 'dot': return { kind: 'circle', center: back(s * 0.3), r: s * 0.32 };
    case 'stealth': return { kind: 'poly', pts: [p, back(s, s * 0.48), back(s * 0.62, 0), back(s, -s * 0.48)] };
    default: return { kind: 'poly', pts: [p, back(s, s * 0.45), back(s, -s * 0.45)] };
  }
}

function paintHead(ctx, L, p, ang) {
  const g = headGeometry(L.headStyle || 'triangle', p, ang, Math.max(0.4, L.head || 2.2));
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
  const segs = arrowSegments(L);
  ctx.save();
  ctx.strokeStyle = L.stroke;
  ctx.lineWidth = L.strokeW;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash(L.dash > 0 ? [L.dash, L.dash * 0.8] : []);
  ctx.beginPath();
  ctx.moveTo(segs[0].p0.x, segs[0].p0.y);
  for (const s of segs) {
    if (s.type === 'Q') ctx.quadraticCurveTo(s.c.x, s.c.y, s.p1.x, s.p1.y);
    else ctx.lineTo(s.p1.x, s.p1.y);
  }
  ctx.stroke();
  ctx.restore();
  const first = segs[0], last = segs[segs.length - 1];
  if (L.arrow === 'end' || L.arrow === 'both') paintHead(ctx, L, last.p1, segTangent(last, 'end'));
  if (L.arrow === 'start' || L.arrow === 'both') paintHead(ctx, L, first.p0, segTangent(first, 'start'));
}

export function paintLayer(ctx, L) {
  if (!L.visible) return;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, L.opacity ?? 1));
  ctx.globalCompositeOperation = L.blend && L.blend !== 'normal' ? L.blend : 'source-over';
  if (L.type === 'line' || L.type === 'arrow') {
    paintLine(ctx, L);
    ctx.restore();
    return;
  }
  const c = layerCenter(L), sz = layerSize(L);
  ctx.translate(c.x, c.y);
  if (L.rot) ctx.rotate(L.rot * Math.PI / 180);
  ctx.translate(-sz.w / 2, -sz.h / 2);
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

  const empty = document.getElementById('emptyState');
  if (empty) empty.style.display = state.doc.layers.length ? 'none' : 'grid';

  drawRulers(ctx, W, H);
  drawGuides(ctx);
  if (state.cropEdit) drawCropOverlay(ctx);
  else drawSelection(ctx);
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

export function drawSelection(ctx) {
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
  // size chip
  const b = layerBBox(L);
  const label = `${fmt1(b.w)} × ${fmt1(b.h)} mm`;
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

// Rasterise one layer at `dpi` into its own w x h box (any layer type).
export function rasterLayerToCanvas(L, dpi = 300) {
  const ppm = dpi / 25.4;
  const sz = layerSize(L);
  const W = Math.max(1, Math.round(sz.w * ppm)), H = Math.max(1, Math.round(sz.h * ppm));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.save();
  ctx.scale(ppm, ppm);
  if (L.type === 'line' || L.type === 'arrow') {
    ctx.translate(-layerBBox(L).x, -layerBBox(L).y);
  }
  paintLayer(ctx, { ...L, x: L.type === 'line' || L.type === 'arrow' ? L.x : 0,
    y: L.type === 'line' || L.type === 'arrow' ? L.y : 0, rot: 0, opacity: 1, blend: 'normal' });
  ctx.restore();
  return c;
}

// Rasterise a single image layer (used by SVG export when crop/vignette apply).
export function renderLayerRaster(L, dpi) {
  const ppm = dpi / 25.4;
  const sz = layerSize(L);
  const W = Math.max(1, Math.round(sz.w * ppm)), H = Math.max(1, Math.round(sz.h * ppm));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.save();
  ctx.scale(ppm, ppm);
  paintImage(ctx, L);   // draws in the layer's own box, (0,0)-(w,h)
  ctx.restore();
  return c;
}
