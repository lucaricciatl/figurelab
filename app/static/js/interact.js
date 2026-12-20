// Pointer / keyboard interaction: select, move, resize, rotate, crop, pan, zoom.
import {
  state, PX_PER_MM, layerCenter, layerSize, layerBBox, layerDefaults, addLayer,
  findLayer, selLayer, select, topLayerAt, hitLayer, rotPt, invRotPt,
  beginGesture, endGesture, pushUndo, emit, changed, uid,
  arrowPoints, setArrowPoints, syncLineBounds, insertArrowPoint,
} from './model.js';
import {
  draw, docToScreen, screenToDoc, screenToMm, scalePxPerMm, handleDocPositions,
  rotateHandleDoc, canvasState, cropHandleScreens, syncTextMetrics,
} from './render.js';
import { placementSize } from './assets.js';

const HANDLE_CURSOR = {
  nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
  n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
};

export const drag = {
  mode: null, pointerId: null, start: null, startDoc: null,
  layerId: null, handle: null, snapGuides: [],
  panStart: null, moved: 0, shift: false, alt: false,
};

let spaceDown = false;

export function setSpace(v) { spaceDown = v; updateCursor(); }

// ------------------------------------------------------------------ helpers
function eventPos(e) {
  const r = canvasState.cv.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

export function setZoom(z, anchor) {
  const cv = canvasState.cv;
  const a = anchor || { x: cv.clientWidth / 2, y: cv.clientHeight / 2 };
  const before = screenToDoc(a.x, a.y);
  state.view.zoom = Math.max(0.04, Math.min(48, z));
  const S = scalePxPerMm();
  state.view.panX = a.x - before.x * S;
  state.view.panY = a.y - before.y * S;
  emit('zoom');
  draw();
}

export function zoomBy(f) { setZoom(state.view.zoom * f); }

export function fitPage() {
  const cv = canvasState.cv;
  const w = cv.clientWidth, h = cv.clientHeight;
  const padX = 64, padTop = 56, padBottom = 56;
  const S = Math.min((w - padX * 2) / state.doc.widthMm, (h - padTop - padBottom) / state.doc.heightMm);
  state.view.zoom = Math.max(0.04, S / PX_PER_MM);
  const sm = scalePxPerMm();
  state.view.panX = (w - state.doc.widthMm * sm) / 2;
  state.view.panY = (h - state.doc.heightMm * sm) / 2;
  emit('zoom');
  draw();
}

// ------------------------------------------------------------------ pointer
export function attachCanvas(cv) {
  canvasState.cv = cv;
  canvasState.ctx = cv.getContext('2d', { alpha: false, desynchronized: true });
  cv.addEventListener('pointerdown', onDown);
  cv.addEventListener('pointermove', onMove);
  cv.addEventListener('pointerup', onUp);
  cv.addEventListener('pointercancel', onUp);
  cv.addEventListener('pointerleave', () => { state.hover = null; emit('hover', null); });
  cv.addEventListener('dblclick', onDblClick);
  cv.addEventListener('wheel', onWheel, { passive: false });
  cv.addEventListener('contextmenu', e => e.preventDefault());
}

function onWheel(e) {
  e.preventDefault();
  const p = eventPos(e);
  if (e.ctrlKey || e.metaKey) {
    const f = Math.exp(-e.deltaY * 0.0022);
    setZoom(state.view.zoom * f, p);
  } else {
    state.view.panX -= e.deltaX;
    state.view.panY -= e.deltaY;
    draw();
  }
}

function beginPan(e, pos) {
  drag.mode = 'pan';
  drag.panStart = { x: state.view.panX, y: state.view.panY };
  drag.start = pos;
  try { canvasState.cv.setPointerCapture(e.pointerId); } catch (_) {}
}

function onDown(e) {
  const pos = eventPos(e);
  const p = screenToDoc(pos.x, pos.y);
  drag.shift = e.shiftKey; drag.alt = e.altKey; drag.moved = 0;
  drag.pointerId = e.pointerId;

  if (e.button === 1 || spaceDown || state.tool === 'hand') { beginPan(e, pos); updateCursor(); return; }
  if (e.button !== 0) return;

  // --- crop mode
  if (state.cropEdit) {
    const L = selLayer();
    if (L) {
      const hs = cropHandleScreens();
      const h = hs.find(h => Math.hypot(h.x - pos.x, h.y - pos.y) <= 7);
      if (h) {
        drag.mode = 'crop-handle'; drag.handle = h.id; drag.layerId = L.id;
        drag.startRect = { ...state.cropEdit.rect };
        beginGesture();
        try { canvasState.cv.setPointerCapture(e.pointerId); } catch (_) {}
        return;
      }
      // start a fresh crop rectangle inside the image
      const inv = invRotPt(p, layerCenter(L), L.rot);
      const inBox = inv.x >= L.x && inv.x <= L.x + L.w && inv.y >= L.y && inv.y <= L.y + L.h;
      if (inBox) {
        drag.mode = 'crop-new'; drag.layerId = L.id;
        drag.startRect = { ...state.cropEdit.rect };
        drag.startLocal = {
          x: (inv.x - L.x) / L.w, y: (inv.y - L.y) / L.h,
        };
        beginGesture();
        try { canvasState.cv.setPointerCapture(e.pointerId); } catch (_) {}
        return;
      }
    }
    state.cropEdit = null; emit('selection'); draw();
  }

  // --- select tool: chrome first
  if (state.tool === 'select') {
    const L = selLayer();
    if (L) {
      const rh = docToScreen(rotateHandleDoc(L));
      if (Math.hypot(rh.x - pos.x, rh.y - pos.y) <= 8) {
        drag.mode = 'rotate'; drag.layerId = L.id;
        drag.startRot = L.rot;
        drag.center = layerCenter(L);
        drag.startAngle = Math.atan2(p.y - drag.center.y, p.x - drag.center.x);
        beginGesture();
        try { canvasState.cv.setPointerCapture(e.pointerId); } catch (_) {}
        return;
      }
      for (const h of handleDocPositions(L)) {
        const sp = docToScreen(h);
        if (Math.hypot(sp.x - pos.x, sp.y - pos.y) <= 7) {
          beginGesture();
          let handle = h.id;
          if (handle.startsWith('mid')) {
            // a "+" on a segment: insert the node first, then drag it
            const idx = insertArrowPoint(L, { x: h.x, y: h.y });
            handle = 'n' + idx;
            emit('layers'); emit('selection');
          }
          drag.mode = 'resize'; drag.handle = handle; drag.layerId = L.id;
          drag.startLayer = JSON.parse(JSON.stringify(L));
          drag.startCenter = layerCenter(L);
          try { canvasState.cv.setPointerCapture(e.pointerId); } catch (_) {}
          updateCursor(pos);
          draw();
          return;
        }
      }
    }
    const hit = topLayerAt(state.doc, p, screenToMm(4));
    if (hit) {
      select(hit.id);
      emit('selection');
      drag.mode = 'move'; drag.layerId = hit.id;
      drag.startDoc = p;
      drag.startLayer = JSON.parse(JSON.stringify(hit));
      beginGesture();
      try { canvasState.cv.setPointerCapture(e.pointerId); } catch (_) {}
      updateCursor();
      return;
    }
    select(null); emit('selection'); drag.mode = null;
    draw();
    return;
  }

  // --- creation tools
  if (state.tool === 'text' || state.tool === 'label') {
    createClickLayer(state.tool, p);
    return;
  }
  if (state.tool === 'crop') {
    enterCrop();
    return;
  }
  if (['rect', 'ellipse', 'line', 'arrow', 'arrowcurve', 'scalebar'].includes(state.tool)) {
    beginGesture();               // snapshot BEFORE the layer exists
    const L = makeNew(state.tool, p);
    drag.mode = 'create'; drag.layerId = L.id; drag.startDoc = p;
    drag.startLayer = JSON.parse(JSON.stringify(L));
    try { canvasState.cv.setPointerCapture(e.pointerId); } catch (_) {}
    return;
  }
}

function onMove(e) {
  const pos = eventPos(e);
  const p = screenToDoc(pos.x, pos.y);
  state.hover = p;
  emit('hover', p);

  if (!drag.mode) { updateCursor(pos); return; }
  if (drag.pointerId !== null && e.pointerId !== drag.pointerId) return;
  drag.shift = e.shiftKey; drag.alt = e.altKey;
  drag.moved += Math.abs(e.movementX || 0) + Math.abs(e.movementY || 0);

  if (drag.mode === 'pan') {
    state.view.panX = drag.panStart.x + (pos.x - drag.start.x);
    state.view.panY = drag.panStart.y + (pos.y - drag.start.y);
    draw();
    return;
  }

  const L = findLayer(drag.layerId);
  if (!L) return;

  if (drag.mode === 'move') {
    let dx = p.x - drag.startDoc.x, dy = p.y - drag.startDoc.y;
    if (drag.shift) {
      if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0;
    }
    let snapX = null, snapY = null;
    if (!drag.alt) {
      // snap against the gesture's START box: L has already moved during earlier moves
      const s = computeSnap(drag.startLayer, dx, dy);
      dx = s.dx; dy = s.dy; snapX = s.snapX; snapY = s.snapY;
    }
    state.guides = [];
    if (snapX !== null) state.guides.push({ axis: 'x', pos: snapX });
    if (snapY !== null) state.guides.push({ axis: 'y', pos: snapY });
    applyDelta(L, drag.startLayer, dx, dy);
  } else if (drag.mode === 'resize') {
    resizeTo(L, drag.startLayer, drag.handle, p, drag.shift, drag.startCenter);
  } else if (drag.mode === 'rotate') {
    const ang = Math.atan2(p.y - drag.center.y, p.x - drag.center.x);
    let deg = drag.startRot + (ang - drag.startAngle) * 180 / Math.PI;
    if (drag.shift) deg = Math.round(deg / 15) * 15;
    L.rot = Math.round(deg * 10) / 10;
  } else if (drag.mode === 'create') {
    updateCreate(L, drag.startDoc, p, drag.shift);
  } else if (drag.mode === 'crop-new' || drag.mode === 'crop-handle') {
    updateCropRect(L, pos, p);
  }
  draw();
  if (drag.mode === 'move' || drag.mode === 'resize') emit('props-live');
}

function onUp(e) {
  if (!drag.mode) return;
  const wasMode = drag.mode;
  if (wasMode === 'create') {
    const L = findLayer(drag.layerId);
    if (L) {
      const b = layerBBox(L);
      if (b.w < 0.4 && b.h < 0.4) {
        // a click with a shape tool: give it a usable default
        const d = layerDefaults(L.type);
        if (L.type === 'line' || L.type === 'arrow') { L.x2 = L.x1 + 20; L.y2 = L.y1; }
        else { L.w = d.w; L.h = d.h; }
      } else if (L.type !== 'line' && L.type !== 'arrow') {
        // keep the drag rectangle, but respect the tool's minimum
        if (b.w < 0.4) L.w = 6;
        if (b.h < 0.4) L.h = 6;
      }
      normalizeLine(L);
      delete L._autoBend;
    }
    setTool('select');
  }
  if (wasMode === 'crop-new') {
    const r = state.cropEdit?.rect;
    if (r && (r.w < 0.02 || r.h < 0.02)) state.cropEdit = null;
  }
  endGesture(true);
  drag.mode = null; drag.layerId = null; drag.handle = null; state.guides = [];
  try { canvasState.cv.releasePointerCapture(e.pointerId); } catch (_) {}
  emit('selection');
  updateCursor();
  draw();
}

function onDblClick(e) {
  const pos = eventPos(e);
  const p = screenToDoc(pos.x, pos.y);
  const hit = topLayerAt(state.doc, p, screenToMm(4));
  if (!hit) return;
  select(hit.id); emit('selection');
  if (hit.type === 'text' || hit.type === 'label') emit('focusText');
  if (hit.type === 'image') enterCrop();
  if (hit.type === 'line' || hit.type === 'arrow') {
    pushUndo();
    insertArrowPoint(hit, p);
    emit('layers'); emit('selection');
    changed();
  }
  draw();
}

// ------------------------------------------------------------------ create
function makeNew(type, p) {
  const L = layerDefaults(type === 'arrowcurve' ? 'arrow' : type);
  if (type === 'arrowcurve') {
    L.headStyle = 'triangle';
    L._autoBend = true;        // bows the arrow out while it is being dragged
  }
  if (L.type === 'line' || L.type === 'arrow') {
    setArrowPoints(L, [{ x: p.x, y: p.y }, { x: p.x + 0.01, y: p.y }]);
  } else if (type === 'scalebar') {
    L.x = p.x; L.y = p.y; L.w = 0.01; L.h = 1.1;
  } else {
    L.x = p.x; L.y = p.y; L.w = 0.01; L.h = 0.01;
  }
  addLayer(L, { noUndo: true });
  emit('layers');
  return L;
}

function updateCreate(L, a, b, shift) {
  if (L.type === 'line' || L.type === 'arrow') {
    let bx = b.x, by = b.y;
    if (shift) {
      const ang = Math.atan2(by - a.y, bx - a.x);
      const step = Math.PI / 12;
      const snapped = Math.round(ang / step) * step;
      const len = Math.hypot(bx - a.x, by - a.y);
      bx = a.x + Math.cos(snapped) * len;
      by = a.y + Math.sin(snapped) * len;
    }
    setArrowPoints(L, [{ x: a.x, y: a.y }, { x: bx, y: by }]);
    if (L._autoBend) {
      const len = Math.hypot(bx - a.x, by - a.y);
      L.curve = Math.round(len * 0.24 * 10) / 10;
    }
    normalizeLine(L);
    return;
  }
  if (L.type === 'scalebar') {
    L.x = Math.min(a.x, b.x);
    L.y = a.y;
    L.w = Math.max(0.2, Math.abs(b.x - a.x));
    return;
  }
  let w = b.x - a.x, h = b.y - a.y;
  if (shift) {
    const m = Math.max(Math.abs(w), Math.abs(h));
    w = Math.sign(w || 1) * m; h = Math.sign(h || 1) * m;
  }
  L.x = Math.min(a.x, a.x + w);
  L.y = Math.min(a.y, a.y + h);
  L.w = Math.max(0.05, Math.abs(w));
  L.h = Math.max(0.05, Math.abs(h));
}

function normalizeLine(L) {
  if (L.type !== 'line' && L.type !== 'arrow') return;
  syncLineBounds(L);
}

function applyDelta(L, start, dx, dy) {
  if (L.type === 'line' || L.type === 'arrow') {
    setArrowPoints(L, arrowPoints(start).map(p => ({ x: p.x + dx, y: p.y + dy })));
  } else {
    L.x = start.x + dx;
    L.y = start.y + dy;
  }
}

function resizeTo(L, start, handle, p, shift, c0) {
  if (L.type === 'line' || L.type === 'arrow') {
    if (handle === 'pm') {
      // bend: the curve's midpoint follows the pointer, so curve = 2 x perpendicular offset
      const ax = start.x1, ay = start.y1, bx = start.x2, by = start.y2;
      const mx = (ax + bx) / 2, my = (ay + by) / 2;
      const dx = bx - ax, dy = by - ay;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len, ny = dx / len;
      const off = (p.x - mx) * nx + (p.y - my) * ny;
      L.curve = Math.round(off * 2 * 10) / 10;
      L._autoBend = false;
      return;
    }
    if (/^n\d+$/.test(handle)) {
      const pts = arrowPoints(L);
      const idx = parseInt(handle.slice(1), 10);
      if (!pts[idx]) return;
      let target = { x: p.x, y: p.y };
      if (shift && pts.length > 1) {
        // Shift: constrain the move to 0/45/90 degrees from the neighbouring node
        const ref = pts[idx === 0 ? 1 : idx - 1];
        const ang = Math.atan2(target.y - ref.y, target.x - ref.x);
        const snapped = Math.round(ang / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.hypot(target.x - ref.x, target.y - ref.y);
        target = { x: ref.x + Math.cos(snapped) * len, y: ref.y + Math.sin(snapped) * len };
      }
      pts[idx] = target;
      setArrowPoints(L, pts);
      return;
    }
    return;
  }
  const pl = invRotPt(p, c0, start.rot);
  let left = start.x, top = start.y, right = start.x + start.w, bottom = start.y + start.h;
  if (handle.includes('w')) left = Math.min(pl.x, right - 0.3);
  if (handle.includes('e')) right = Math.max(pl.x, left + 0.3);
  if (handle.includes('n')) top = Math.min(pl.y, bottom - 0.3);
  if (handle.includes('s')) bottom = Math.max(pl.y, top + 0.3);
  let w = right - left, h = bottom - top;
  if (shift && start.w > 1e-6 && start.h > 1e-6) {
    const ratio = start.w / start.h;
    if (handle === 'n' || handle === 's') w = h * ratio;
    else if (handle === 'e' || handle === 'w') h = w / ratio;
    else {
      if (w / h > ratio) w = h * ratio; else h = w / ratio;
    }
    if (handle.includes('w')) left = right - w; else right = left + w;
    if (handle.includes('n')) top = bottom - h; else bottom = top + h;
  }
  const cw = rotPt({ x: (left + right) / 2, y: (top + bottom) / 2 }, c0, start.rot);
  L.w = Math.max(0.3, w);
  L.h = Math.max(0.3, h);
  L.x = cw.x - L.w / 2;
  L.y = cw.y - L.h / 2;
  if (L.type === 'text' || L.type === 'label') {
    // text boxes keep their font; resizing scales the size to fit the width
    const s = L.w / Math.max(0.2, start.w);
    L.sizePt = Math.max(0.5, (start.sizePt || 8) * s);
  }
}

// ------------------------------------------------------------------ snapping
function snapTargets(excludeId) {
  const d = state.doc;
  const xs = [0, d.widthMm / 2, d.widthMm];
  const ys = [0, d.heightMm / 2, d.heightMm];
  for (const L of d.layers) {
    if (L.id === excludeId || !L.visible) continue;
    const b = layerBBox(L);
    xs.push(b.x, b.x + b.w / 2, b.x + b.w);
    ys.push(b.y, b.y + b.h / 2, b.y + b.h);
  }
  return { xs, ys };
}

function computeSnap(L, dx, dy) {
  const thr = screenToMm(6);
  const b = layerBBox(L);
  const base = { x: b.x + dx, y: b.y + dy, w: b.w, h: b.h };
  const t = snapTargets(L.id);
  const probesX = [base.x, base.x + base.w / 2, base.x + base.w];
  const probesY = [base.y, base.y + base.h / 2, base.y + base.h];
  let bestX = null, bestY = null;
  for (const tgt of t.xs) for (const pr of probesX) {
    const d = tgt - pr;
    if (Math.abs(d) <= thr && (!bestX || Math.abs(d) < Math.abs(bestX.d))) bestX = { d, pos: tgt };
  }
  for (const tgt of t.ys) for (const pr of probesY) {
    const d = tgt - pr;
    if (Math.abs(d) <= thr && (!bestY || Math.abs(d) < Math.abs(bestY.d))) bestY = { d, pos: tgt };
  }
  return {
    dx: dx + (bestX ? bestX.d : 0),
    dy: dy + (bestY ? bestY.d : 0),
    snapX: bestX ? bestX.pos : null,
    snapY: bestY ? bestY.pos : null,
  };
}

// ------------------------------------------------------------------ tools
export function setTool(t) {
  state.tool = t;
  state.cropEdit = null;
  emit('tool');
  updateCursor();
  draw();
}

export function enterCrop() {
  const L = selLayer();
  if (!L || L.type !== 'image') { emit('toast', 'Select an image to crop'); return; }
  if (state.cropEdit) return;
  state.cropEdit = { id: L.id, rect: { x: 0, y: 0, w: 1, h: 1 } };
  state.tool = 'crop';
  emit('tool'); emit('selection'); draw();
}

export function applyCrop() {
  const L = selLayer();
  const ce = state.cropEdit;
  if (!L || !ce) return;
  const r = ce.rect;
  if (r.w > 0.998 && r.h > 0.998 && r.x < 0.002 && r.y < 0.002) { state.cropEdit = null; emit('selection'); draw(); return; }
  pushUndo();
  const start = JSON.parse(JSON.stringify(L));
  const c0 = layerCenter(start);
  const lw = Math.max(0.02, r.w * start.w), lh = Math.max(0.02, r.h * start.h);
  const cxLocal = start.x + (r.x + r.w / 2) * start.w;
  const cyLocal = start.y + (r.y + r.h / 2) * start.h;
  const cw = rotPt({ x: cxLocal, y: cyLocal }, c0, start.rot);
  L.crop = {
    x: start.crop.x + r.x * start.crop.w,
    y: start.crop.y + r.y * start.crop.h,
    w: Math.max(1e-3, r.w * start.crop.w),
    h: Math.max(1e-3, r.h * start.crop.h),
  };
  L.w = lw; L.h = lh;
  L.x = cw.x - lw / 2; L.y = cw.y - lh / 2;
  state.cropEdit = null;
  state.tool = 'select';
  changed(); emit('tool'); emit('selection'); emit('layers'); draw();
  emit('toast', 'Crop applied');
}

export function cancelCrop() {
  state.cropEdit = null;
  state.tool = 'select';
  emit('tool'); emit('selection'); draw();
}

function updateCropRect(L, screenPos, p) {
  const ce = state.cropEdit;
  if (!ce) return;
  const c = layerCenter(L);
  const lp = invRotPt(p, c, L.rot);
  const nx = (lp.x - L.x) / L.w;
  const ny = (lp.y - L.y) / L.h;
  if (drag.mode === 'crop-new') {
    const a = drag.startLocal;
    const x1 = Math.max(0, Math.min(1, a.x)), y1 = Math.max(0, Math.min(1, a.y));
    const x2 = Math.max(0, Math.min(1, nx)), y2 = Math.max(0, Math.min(1, ny));
    ce.rect = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  } else {
    const r = { ...drag.startRect };
    let left = r.x, top = r.y, right = r.x + r.w, bottom = r.y + r.h;
    const h = drag.handle;
    if (h.includes('w')) left = Math.min(nx, right - 0.02);
    if (h.includes('e')) right = Math.max(nx, left + 0.02);
    if (h.includes('n')) top = Math.min(ny, bottom - 0.02);
    if (h.includes('s')) bottom = Math.max(ny, top + 0.02);
    left = Math.max(0, left); top = Math.max(0, top);
    right = Math.min(1, right); bottom = Math.min(1, bottom);
    ce.rect = { x: left, y: top, w: Math.max(0.01, right - left), h: Math.max(0.01, bottom - top) };
  }
}

// ------------------------------------------------------------------ images
export async function placeImageAsset(asset, at) {
  const doc = state.doc;
  const size = placementSize(asset, doc);
  const center = at || { x: doc.widthMm / 2, y: doc.heightMm / 2 };
  const L = layerDefaults('image', {
    assetId: asset.id,
    name: asset.name || 'Image',
    w: size.w, h: size.h,
    x: center.x - size.w / 2, y: center.y - size.h / 2,
    path: asset.path,
  });
  addLayer(L);
  emit('layers');
  fitSelectionToPage(L);
  draw();
  changed();
  return L;
}

function fitSelectionToPage(L) {
  const d = state.doc;
  if (L.x < 0 || L.y < 0 || L.x + L.w > d.widthMm || L.y + L.h > d.heightMm) {
    L.x = Math.max(0, Math.min(d.widthMm - L.w, L.x));
    L.y = Math.max(0, Math.min(d.heightMm - L.h, L.y));
  }
}

// ------------------------------------------------------------------ cursor
export function updateCursor(pos) {
  const cv = canvasState.cv;
  if (!cv) return;
  if (drag.mode === 'pan') { cv.style.cursor = 'grabbing'; return; }
  if (spaceDown || state.tool === 'hand') { cv.style.cursor = 'grab'; return; }
  if (!pos) pos = null;
  if (state.cropEdit) { cv.style.cursor = 'crosshair'; return; }
  if (state.tool === 'select' && pos) {
    const L = selLayer();
    if (L) {
      const rh = docToScreen(rotateHandleDoc(L));
      if (Math.hypot(rh.x - pos.x, rh.y - pos.y) <= 8) { cv.style.cursor = 'grab'; return; }
      for (const h of handleDocPositions(L)) {
        const sp = docToScreen(h);
        if (Math.hypot(sp.x - pos.x, sp.y - pos.y) <= 7) {
          cv.style.cursor = HANDLE_CURSOR[h.id] || 'pointer';
          return;
        }
      }
      const p = screenToDoc(pos.x, pos.y);
      if (hitLayer(L, p, screenToMm(4))) { cv.style.cursor = 'move'; return; }
    }
    cv.style.cursor = 'default';
    return;
  }
  cv.style.cursor = state.tool === 'text' || state.tool === 'label' ? 'text' : 'crosshair';
}

// ------------------------------------------------------------------ text click
function createClickLayer(type, p) {
  let L;
  if (type === 'label') {
    const used = state.doc.layers.filter(l => l.type === 'label').map(l => String(l.text));
    let idx = 0;
    while (used.includes(String.fromCharCode(97 + (idx % 26)))) idx++;
    L = layerDefaults('label', { text: String.fromCharCode(97 + (idx % 26)), x: p.x, y: p.y });
  } else {
    L = layerDefaults('text', { text: 'Text', x: p.x, y: p.y });
  }
  syncTextMetrics(L);
  addLayer(L);
  emit('layers'); emit('selection');
  setTool('select');
  emit('focusText');
  draw();
}

// ------------------------------------------------------------------ alignment
export function alignSelection(how) {
  const L = selLayer();
  if (!L) return;
  pushUndo();
  const d = state.doc;
  const b = layerBBox(L);
  if (L.type === 'line' || L.type === 'arrow') {
    const dx = how === 'left' ? -b.x : how === 'hcenter' ? d.widthMm / 2 - (b.x + b.w / 2) : d.widthMm - (b.x + b.w);
    const dy = how === 'top' ? -b.y : how === 'vcenter' ? d.heightMm / 2 - (b.y + b.h / 2) : d.heightMm - (b.y + b.h);
    L.x1 += how === 'left' || how === 'hcenter' || how === 'right' ? dx : 0;
    L.x2 += how === 'left' || how === 'hcenter' || how === 'right' ? dx : 0;
    L.y1 += how === 'top' || how === 'vcenter' || how === 'bottom' ? dy : 0;
    L.y2 += how === 'top' || how === 'vcenter' || how === 'bottom' ? dy : 0;
    normalizeLine(L);
  } else {
    if (how === 'left') L.x = 0;
    if (how === 'hcenter') L.x = d.widthMm / 2 - L.w / 2;
    if (how === 'right') L.x = d.widthMm - L.w;
    if (how === 'top') L.y = 0;
    if (how === 'vcenter') L.y = d.heightMm / 2 - L.h / 2;
    if (how === 'bottom') L.y = d.heightMm - L.h;
  }
  changed(); emit('selection'); draw();
}

export function nudge(dx, dy) {
  const L = selLayer();
  if (!L) return;
  pushUndo();
  if (L.type === 'line' || L.type === 'arrow') {
    L.x1 += dx; L.x2 += dx; L.y1 += dy; L.y2 += dy; normalizeLine(L);
  } else { L.x += dx; L.y += dy; }
  changed(); emit('selection'); draw();
}
