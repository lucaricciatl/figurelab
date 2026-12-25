// Pointer / keyboard interaction: select, move, resize, rotate, crop, pan, zoom.
import {
  state, PX_PER_MM, layerCenter, layerSize, layerBBox, layerDefaults, addLayer,
  findLayer, selLayer, selLayers, selectionIds, select, selectMany, toggleSelected, withGroups, isSelected,
  cutWith, isCuttable, snapshotLayer, selectionCenter, selectionBounds, tiltDistance,
  rotateLayerAbout, tiltLayerAbout, scaleLayerBetween, resizedBounds, selectionGroupId, groupRecord,
  topLayerAt, hitLayer, rotPt, invRotPt, canRotate, canTilt,
  beginGesture, endGesture, pushUndo, emit, changed, uid,
  arrowPoints, setArrowPoints, syncLineBounds, insertArrowPoint, gridCfg,
} from './model.js';
import {
  draw, docToScreen, screenToDoc, screenToMm, scalePxPerMm, handleDocPositions,
  rotateHandleDoc, tiltHandleDoc, selectionBox, canvasState, cropHandleScreens, syncTextMetrics, warpHandleScreens,
} from './render.js';
import { placementSize } from './assets.js';
import { warpQuad, isWarped } from './warp.js';

const HANDLE_CURSOR = {
  nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize',
  n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
};

// A real rotate cursor, so the grip and the corner zones read as "turn this".
const ROTATE_CURSOR = 'url("data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28">' +
  '<path d="M22 14a8 8 0 1 1-2.35-5.65" fill="none" stroke="#ffffff" stroke-width="6.5" stroke-linecap="round"/>' +
  '<path d="M22 14a8 8 0 1 1-2.35-5.65" fill="none" stroke="#2f7ef5" stroke-width="2.6" stroke-linecap="round"/>' +
  '<path d="M21.2 3.2l.3 6.1-6.1-.3z" fill="#2f7ef5" stroke="#ffffff" stroke-width="1.2"/>' +
  '</svg>') + '") 14 14, grab';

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

// ------------------------------------------------------------------ touch
// Two fingers: distance drives the zoom, the midpoint drives the pan, so the point under the
// fingers stays put.
const touchPointers = new Map();
let pinch = null;

function pinchGeometry() {
  const pts = [...touchPointers.values()];
  if (pts.length < 2) return null;
  return {
    mid: { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 },
    dist: Math.max(1, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)),
  };
}

function startPinch() {
  const g = pinchGeometry();
  if (!g) return;
  const S = scalePxPerMm();
  pinch = {
    dist: g.dist,
    zoom: state.view.zoom,
    // the document point under the fingers when the pinch began
    doc: { x: (g.mid.x - state.view.panX) / S, y: (g.mid.y - state.view.panY) / S },
  };
  state.dragging = 'zoom';
  canvasState.cv.style.cursor = 'grabbing';
}

function updatePinch() {
  const g = pinchGeometry();
  if (!pinch || !g) return;
  const zoom = Math.max(0.02, Math.min(12, pinch.zoom * (g.dist / pinch.dist)));
  const S = zoom * PX_PER_MM;
  state.view.zoom = zoom;
  state.view.panX = g.mid.x - pinch.doc.x * S;
  state.view.panY = g.mid.y - pinch.doc.y * S;
  emit('zoom');
  draw();
}

function beginPan(e, pos) {
  drag.mode = 'pan';
  drag.panStart = { x: state.view.panX, y: state.view.panY };
  drag.start = pos;
  try { canvasState.cv.setPointerCapture(e.pointerId); } catch (_) {}
}

// Rotation starts from the grip above the selection, or from the open corner just outside
// any of the four handles (the gesture people try first).
function rotateZone(L, p) {
  const c = layerCenter(L);
  const lp = invRotPt(p, c, L.rot);
  const outX = lp.x < L.x ? -1 : lp.x > L.x + L.w ? 1 : 0;
  const outY = lp.y < L.y ? -1 : lp.y > L.y + L.h ? 1 : 0;
  if (!outX || !outY) return false;
  const cx = outX < 0 ? L.x : L.x + L.w;
  const cy = outY < 0 ? L.y : L.y + L.h;
  return Math.hypot(lp.x - cx, lp.y - cy) <= screenToMm(26);
}

function startRotate(e, pos, L) {
  drag.mode = 'rotate'; drag.layerId = L.id;
  drag.startRot = L.rot || 0;
  drag.center = layerCenter(L);
  drag.startAngle = Math.atan2(screenToDoc(pos.x, pos.y).y - drag.center.y,
    screenToDoc(pos.x, pos.y).x - drag.center.x);
  state.dragging = 'rotate';
  beginGesture();
  updateCursor(pos);
  try { canvasState.cv.setPointerCapture(e.pointerId); } catch (_) {}
  draw();
}

function onDown(e) {
  const pos = eventPos(e);
  const p = screenToDoc(pos.x, pos.y);
  drag.shift = e.shiftKey; drag.alt = e.altKey; drag.moved = 0;
  drag.pointerId = e.pointerId;
  state.dragging = null;
  drag.touch = e.pointerType === 'touch';
  const R = drag.touch ? 18 : 7;      // handle pick radius: a fingertip is wider than a cursor

  // two fingers: pinch-zoom and pan, unless a gesture is already running
  if (drag.touch) {
    touchPointers.set(e.pointerId, pos);
    if (touchPointers.size >= 2) {
      // a second finger means pinch — unless the first one is already dragging something
      if (!drag.mode || (drag.mode !== 'pan' && drag.moved < 8)) {
        if (drag.mode) { endGesture(false); drag.mode = null; drag.layerId = null; }
        startPinch();
      }
      return;
    }
  }

  if (e.button === 1 || spaceDown || state.tool === 'hand') { beginPan(e, pos); updateCursor(); return; }
  if (e.button !== 0) return;

  // a mode left over from a layer that no longer exists must not eat this click
  if (state.warpEdit && state.warpEdit.id !== state.sel) state.warpEdit = null;
  if (state.cropEdit && state.cropEdit.id !== state.sel) state.cropEdit = null;

  // --- deform mode (four-corner warp)
  if (state.warpEdit) {
    const L = selLayer();
    if (L) {
      const hs = warpHandleScreens();
      const h = hs.find(h => Math.hypot(h.x - pos.x, h.y - pos.y) <= (drag.touch ? 20 : 11));
      if (h) {
        drag.mode = 'warp'; drag.handle = h.id; drag.layerId = L.id;
        beginGesture();
        try { canvasState.cv.setPointerCapture(e.pointerId); } catch (_) {}
        return;
      }
    }
    return;                    // clicks elsewhere leave the warp alone
  }

  // --- crop mode
  if (state.cropEdit) {
    const L = selLayer();
    if (L) {
      const hs = cropHandleScreens();
      const h = hs.find(h => Math.hypot(h.x - pos.x, h.y - pos.y) <= (drag.touch ? 18 : 7));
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
      if (canTilt(L)) {
        const th = docToScreen(tiltHandleDoc(L));
        if (Math.hypot(th.x - pos.x, th.y - pos.y) <= (drag.touch ? 26 : 12)) {
          drag.mode = 'tilt';
          drag.layerId = L.id;
          drag.start = pos;
          drag.tiltStart = { rotX: Number(L.rotX) || 0, rotY: Number(L.rotY) || 0 };
          state.dragging = 'tilt';
          beginGesture();
          updateCursor(pos);
          try { canvasState.cv.setPointerCapture(e.pointerId); } catch (_) {}
          draw();
          return;
        }
      }
      if (canRotate(L) && Math.hypot(rh.x - pos.x, rh.y - pos.y) <= (drag.touch ? 26 : 12)) {
        startRotate(e, pos, L);
        return;
      }
      if (canRotate(L) && rotateZone(L, p)) {
        startRotate(e, pos, L);
        return;
      }
      // Grab handles only when the layer has room for them on screen: at low zoom, or on a
      // phone, an 18 px reach would swallow a small shape and every drag would resize it.
      // Near the middle of a small layer the drag moves it; the corners still resize.
      const S2 = scalePxPerMm();
      const spanPx = (L.type === 'line' || L.type === 'arrow')
        ? (() => {
          const pts = arrowPoints(L);
          let m = 0;
          for (let i = 1; i < pts.length; i++) m = Math.max(m, Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
          return m * S2;
        })()
        : Math.min(L.w * S2, L.h * S2);
      const cScreen = docToScreen(layerCenter(L));
      const nearMid = Math.hypot(pos.x - cScreen.x, pos.y - cScreen.y) < Math.min(R, spanPx * 0.35);
      const picks = (spanPx >= R * 3 || !nearMid) ? handleDocPositions(L) : [];
      for (const h of picks) {
        const sp = docToScreen(h);
        if (Math.hypot(sp.x - pos.x, sp.y - pos.y) <= R) {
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
    // armed by "Cut with shape…": the next shape clicked becomes the cutter
    if (state.cutBase && state.tool !== 'select') {
      // drawing a new shape must win over a cut that was left armed
      state.cutBase = null;
      state.hoverCut = null;
    }
    if (state.cutBase) {
      const base = findLayer(state.cutBase);
      const target = topLayerAt(state.doc, p, screenToMm(drag.touch ? 10 : 4));
      state.hoverCut = null;
      if (!base) { state.cutBase = null; draw(); return; }
      if (target && target.id === base.id) {
        // clicking the base itself means "enough": the holes are already punched
        state.cutBase = null;
        emit('toast', 'Cut finished');
        draw(); updateCursor(pos);
        return;
      }
      if (target && target.id !== base.id && isCuttable(target)) {
        // the mode stays open, so several shapes can be punched out one after another
        cutWith(base, target);
        const holes = Array.isArray(base.cuts) ? base.cuts.length : 0;
        if (!drag.alt) state.doc.layers = state.doc.layers.filter(l => l.id !== target.id);
        selectMany([base.id], base.id);
        emit('layers'); emit('selection');
        emit('toast', `Cut out — ${holes} hole${holes === 1 ? '' : 's'}, click another shape or Esc`);
        draw();
      } else {
        // empty canvas: finish rather than silently doing nothing
        state.cutBase = null;
        emit('toast', holesDone(base) ? 'Cut finished' : 'Cut cancelled');
        draw();
      }
      updateCursor(pos);
      return;
    }

    // a multi-selection (a group, or anything picked with shift/band) behaves as one object:
    // its own resize handles, rotate grip and 3D grip
    const picked = selectionIds();
    if (picked.length > 1) {
      const box = selectionBox();
      if (box) {
        const hs = handleDocPositions(box).map(h => ({ id: h.id, p: docToScreen(h) }));
        const h = hs.find(h2 => Math.hypot(h2.p.x - pos.x, h2.p.y - pos.y) <= (drag.touch ? 20 : 8));
        if (h && /^(n|s|e|w|nw|ne|se|sw)$/.test(h.id)) {
          drag.mode = 'resize-many';
          drag.handle = h.id;
          drag.from = { x: box.x, y: box.y, w: box.w, h: box.h };
          drag.many = picked.map(id => ({ id, snap: snapshotLayer(findLayer(id)) }));
          state.dragging = 'resize';
          beginGesture();
          try { canvasState.cv.setPointerCapture(e.pointerId); } catch (_) {}
          updateCursor(pos);
          draw();
          return;
        }
        const rh = docToScreen(rotateHandleDoc(box));
        const th = docToScreen(tiltHandleDoc(box));
        const reach = pos.x !== undefined ? 12 : 12;
        if (Math.hypot(rh.x - pos.x, rh.y - pos.y) <= reach) {
          startManyRotate(pos);
          return;
        }
        if (Math.hypot(th.x - pos.x, th.y - pos.y) <= reach) {
          startManyTilt(pos, box);
          return;
        }
      }
    }

    const hit = topLayerAt(state.doc, p, screenToMm(drag.touch ? 10 : 4));
    if (hit) {
      // shift adds or removes; a grouped layer picks up the whole group
      if (e.shiftKey) {
        const ids = withGroups([hit.id]);
        const cur = selectionIds();
        const allIn = ids.every(id => cur.includes(id));
        const next = allIn ? cur.filter(id => !ids.includes(id)) : [...cur, ...ids];
        if (next.length) selectMany(next, hit.id); else select(null);
        drag.mode = null;
        draw();
        return;
      }
      // pressing an object that is already part of the selection keeps the whole set, so a drag
      // moves everything that is selected; pressing a new one selects it (or its group) first
      // a grouped object is never picked on its own: the click always takes the whole group
      if (isSelected(hit.id)) selectMany(selectionIds(), hit.id);
      else selectMany(withGroups([hit.id]), hit.id);
      drag.mode = 'move'; drag.layerId = hit.id;
      drag.startDoc = p;
      drag.startLayer = JSON.parse(JSON.stringify(hit));
      drag.startMany = selectionIds().map(id => ({ id, layer: JSON.parse(JSON.stringify(findLayer(id))) }));
      beginGesture();
      try { canvasState.cv.setPointerCapture(e.pointerId); } catch (_) {}
      updateCursor();
      return;
    }
    // empty canvas: start a selection band (click in place still clears the selection)
    drag.mode = 'marquee';
    drag.startDoc = p;
    state.marquee = { x: p.x, y: p.y, w: 0, h: 0 };
    drag.startMany = null;
    try { canvasState.cv.setPointerCapture(e.pointerId); } catch (_) {}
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
  if (['rect', 'ellipse', 'line', 'arrow', 'arrowcurve', 'wavyarrow', 'scalebar'].includes(state.tool)) {
    beginGesture();               // snapshot BEFORE the layer exists
    // the press point snaps too, so both ends of a new arrow can land on the grid
    let sp = p;
    if (state.snap && !e.altKey) {
      const g = [];
      sp = snapPoint(p, null, g);
      state.guides = g;
    }
    const L = makeNew(state.tool, sp);
    drag.mode = 'create'; drag.layerId = L.id; drag.startDoc = sp;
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

  if (e.pointerType === 'touch' && touchPointers.has(e.pointerId)) {
    touchPointers.set(e.pointerId, pos);
    if (pinch) { updatePinch(); return; }
  }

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

  if (drag.mode === 'marquee') {
    const a = drag.startDoc;
    state.marquee = {
      x: Math.min(a.x, p.x), y: Math.min(a.y, p.y),
      w: Math.abs(p.x - a.x), h: Math.abs(p.y - a.y),
    };
    canvasState.cv.style.cursor = 'crosshair';
    draw();
    return;
  }

  // the whole selection scaled from one box to another
  if (drag.mode === 'resize-many') {
    const to = resizedBounds(drag.from, drag.handle, p, drag.shift);
    for (const e2 of drag.many) {
      const L2 = findLayer(e2.id);
      if (L2) scaleLayerBetween(L2, e2.snap, drag.from, to);
    }
    canvasState.cv.style.cursor = /^(n|s)$/.test(drag.handle) ? 'ns-resize'
      : /^(e|w)$/.test(drag.handle) ? 'ew-resize' : 'nwse-resize';
    emit('props-live');
    draw();
    return;
  }

  // the whole selection turning: no single layer to look up
  if (drag.mode === 'rotate-many') {
    const ps = drag.pivotScreen || docToScreen(drag.pivot);
    const ang = Math.atan2(pos.y - ps.y, pos.x - ps.x) * 180 / Math.PI;
    let delta = ang - drag.startAngle;
    if (drag.shift) delta = Math.round(delta / 15) * 15;
    for (const e2 of drag.many) {
      const L2 = findLayer(e2.id);
      if (L2) rotateLayerAbout(L2, e2.snap, drag.pivot, delta);
    }
    const gRot = groupRecord(selectionGroupId());
    if (gRot) gRot.rot = Math.round(((drag.g0 || 0) + delta) * 10) / 10;
    canvasState.cv.style.cursor = 'grabbing';
    emit('props-live');
    draw();
    return;
  }
  if (drag.mode === 'tilt-many') {
    const dx = pos.x - drag.start.x, dy = pos.y - drag.start.y;
    let ay = dx * 0.55, ax = -dy * 0.55;
    if (drag.shift) { ay = Math.round(ay / 15) * 15; ax = Math.round(ax / 15) * 15; }
    ax = Math.max(-89, Math.min(89, ax));
    ay = Math.max(-89, Math.min(89, ay));
    for (const e2 of drag.many) {
      const L2 = findLayer(e2.id);
      if (L2) tiltLayerAbout(L2, e2.snap, drag.pivot, ax, ay, drag.dist);
    }
    const gTilt = groupRecord(selectionGroupId());
    if (gTilt) { gTilt.rotX = ax; gTilt.rotY = ay; }
    canvasState.cv.style.cursor = 'grabbing';
    emit('props-live');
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
    if (state.snap && !drag.alt) {
      // snap against the gesture's START box: L has already moved during earlier moves
      const s = computeSnap(drag.startLayer, dx, dy);
      dx = s.dx; dy = s.dy; snapX = s.snapX; snapY = s.snapY;
    }
    state.guides = [];
    if (snapX !== null) state.guides.push({ axis: 'x', pos: snapX });
    if (snapY !== null) state.guides.push({ axis: 'y', pos: snapY });
    const many = drag.startMany && drag.startMany.length > 1 ? drag.startMany : null;
    if (many) {
      for (const e2 of many) {
        const l2 = findLayer(e2.id);
        if (l2) applyDelta(l2, e2.layer, dx, dy);
      }
    } else {
      applyDelta(L, drag.startLayer, dx, dy);
    }
  } else if (drag.mode === 'resize') {
    resizeTo(L, drag.startLayer, drag.handle, p, drag.shift, drag.startCenter);
  } else if (drag.mode === 'warp') {
    const c = layerCenter(L);
    const lp = invRotPt(p, c, L.rot);
    const cl = (v, a, b) => Math.max(a, Math.min(b, v));
    state.warpEdit.quad[Number(drag.handle)] = {
      x: cl((lp.x - L.x) / Math.max(0.01, L.w), -0.4, 1.4),
      y: cl((lp.y - L.y) / Math.max(0.01, L.h), -0.4, 1.4),
    };
  } else if (drag.mode === 'tilt') {
    // horizontal drag turns the layer about its vertical axis, vertical drag about the horizontal
    const dx = pos.x - drag.start.x, dy = pos.y - drag.start.y;
    const cl = v => Math.max(-89, Math.min(89, v));
    let ry = drag.tiltStart.rotY + dx * 0.55;
    let rx = drag.tiltStart.rotX - dy * 0.55;
    if (drag.shift) { ry = Math.round(ry / 15) * 15; rx = Math.round(rx / 15) * 15; }
    L.rotY = Math.round(cl(ry) * 10) / 10;
    L.rotX = Math.round(cl(rx) * 10) / 10;
    canvasState.cv.style.cursor = 'grabbing';
  } else if (drag.mode === 'rotate') {
    const ang = Math.atan2(p.y - drag.center.y, p.x - drag.center.x);
    let deg = drag.startRot + (ang - drag.startAngle) * 180 / Math.PI;
    // Shift steps in 15°, and keep the number tidy either way
    if (drag.shift) deg = Math.round(deg / 15) * 15;
    L.rot = Math.round(deg * 10) / 10;
    canvasState.cv.style.cursor = 'grabbing';
  } else if (drag.mode === 'create') {
    updateCreate(L, drag.startDoc, p, drag.shift);
  } else if (drag.mode === 'crop-new' || drag.mode === 'crop-handle') {
    updateCropRect(L, pos, p);
  }
  draw();
  if (drag.mode === 'move' || drag.mode === 'resize' || drag.mode === 'rotate' || drag.mode === 'tilt'
      || drag.mode === 'rotate-many' || drag.mode === 'tilt-many') emit('props-live');
}

function onUp(e) {
  if (e.pointerType === 'touch') {
    touchPointers.delete(e.pointerId);
    if (pinch && touchPointers.size < 2) {
      pinch = null;
      state.dragging = null;
      updateCursor(eventPos(e));
      draw();
      if (!drag.mode) return;
    }
  }
  if (!drag.mode) return;
  const wasMode = drag.mode;
  state.dragging = null;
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
      if (L.type === 'line' || L.type === 'arrow') {
        if (L._autoWave) {
          // size the wave to the line that was actually drawn
          const len = Math.hypot((L.x2 || 0) - (L.x1 || 0), (L.y2 || 0) - (L.y1 || 0)) || 20;
          L.wave = Math.max(1.5, Math.min(6, Math.round(len * 0.035 * 10) / 10));
          L.waveLen = Math.max(5, Math.min(24, Math.round(len / 11)));
          delete L._autoWave;
        }
        autoNameLine(L);
      }
    }
    setTool('select');
  }
  if (wasMode === 'marquee') {
    const m = state.marquee;
    state.marquee = null;
    if (m && (m.w > 0.3 || m.h > 0.3)) {
      const hits = state.doc.layers.filter(L => {
        if (!L.visible || L.locked) return false;
        const b = layerBBox(L);
        return b.x < m.x + m.w && b.x + b.w > m.x && b.y < m.y + m.h && b.y + b.h > m.y;
      });
      if (hits.length) selectMany(withGroups(hits.map(x => x.id)), hits[hits.length - 1].id);
      else select(null);
    } else {
      select(null);
    }
    state.marquee = null;
    draw();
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
  // double-clicking the rotate grip squares the layer back up
  const L = selLayer();
  if (L && canTilt(L)) {
    const th = docToScreen(tiltHandleDoc(L));
    if (Math.hypot(th.x - pos.x, th.y - pos.y) <= 12) {
      pushUndo();
      L.rotX = 0; L.rotY = 0;
      drag.mode = null;
      changed(); emit('selection'); draw();
      emit('toast', '3D tilt reset');
      return;
    }
  }
  if (L && canRotate(L)) {
    const rh = docToScreen(rotateHandleDoc(L));
    if (Math.hypot(rh.x - pos.x, rh.y - pos.y) <= 12) {
      pushUndo();
      L.rot = 0;
      drag.mode = null;
      changed(); emit('selection'); draw();
      emit('toast', 'Rotation reset');
      return;
    }
  }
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

// ------------------------------------------------------------------ lines
// A line is always created as a line: heads, bend and wave are properties of it, set while
// drawing (by the tool preset) or afterwards in the inspector.
const AUTO_LINE_NAMES = new Set(['Line', 'Arrow', 'Double arrow', 'Wavy arrow', 'Curved arrow']);

function autoNameLine(L) {
  if (L.name && !AUTO_LINE_NAMES.has(L.name)) return;      // keep a name the user typed
  L.name = Math.abs(L.wave || 0) > 0.01 ? 'Wavy arrow'
    : L.arrow === 'both' ? 'Double arrow'
      : (L.arrow && L.arrow !== 'none') ? (Math.abs(L.curve || 0) > 0.01 ? 'Curved arrow' : 'Arrow')
        : 'Line';
}

export function applyLinePreset(L, preset) {
  if (!L || (L.type !== 'line' && L.type !== 'arrow')) return L;
  const len = Math.hypot((L.x2 || 0) - (L.x1 || 0), (L.y2 || 0) - (L.y1 || 0)) || 30;
  if (preset === 'plain') {
    L.arrow = 'none'; L.curve = 0; L.wave = 0;
  } else if (preset === 'arrow') {
    L.arrow = 'end'; L.curve = 0; L.wave = 0;
  } else if (preset === 'both') {
    L.arrow = 'both'; L.curve = 0; L.wave = 0;
  } else if (preset === 'curve') {
    L.arrow = 'end'; L.wave = 0;
    L.curve = Math.max(4, Math.round(len * 0.14 * 10) / 10);
  } else if (preset === 'wave') {
    L.arrow = 'end'; L.curve = 0;
    L.wave = Math.max(2, Math.round(len * 0.04 * 10) / 10);
    L.waveLen = Math.max(5, Math.round(len / 9));
  }
  autoNameLine(L);
  return L;
}

// Pick the line tool with a starting look (L / A / B / W and the toolbar button).
export function setLineTool(preset = 'plain') {
  state.linePreset = preset;
  state.tool = 'line';
  state.cropEdit = null;
  state.warpEdit = null;
  emit('tool');
  updateCursor();
  draw();
  return preset;
}

// ------------------------------------------------------------------ create
function makeNew(type, p) {
  const t = (type === 'arrow' || type === 'arrowcurve' || type === 'wavyarrow') ? 'line' : type;
  const L = layerDefaults(t);
  if (t === 'line') {
    // create as a line first; heads/bend/wave come from the preset that started the gesture
    const preset = type === 'arrowcurve' ? 'curve' : type === 'wavyarrow' ? 'wave'
      : type === 'arrow' ? 'arrow' : (state.linePreset || 'plain');
    L.arrow = preset === 'plain' ? 'none' : preset === 'both' ? 'both' : 'end';
    if (preset === 'curve') L._autoBend = true;      // bows out while it is being dragged
    if (preset === 'wave') { L.wave = 2.5; L.waveLen = 7; L._autoWave = true; }
    autoNameLine(L);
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
      state.guides = [];
    } else if (state.snap && !drag.alt) {
      // the end point snaps while drawing, so arrows land exactly on the grid/edges
      const g = [];
      const s = snapPoint(b, L.id, g);
      bx = s.x; by = s.y;
      state.guides = g;
    } else {
      state.guides = [];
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
    state.guides = [];
  } else if (state.snap && !drag.alt) {
    // the dragged corner snaps like any other point
    const g = [];
    const s = snapPoint(b, L.id, g);
    w = s.x - a.x; h = s.y - a.y;
    state.guides = g;
  } else {
    state.guides = [];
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
      } else if (state.snap && !drag.alt) {
        // a dragged node snaps like any other point: grid, page edges, other layers
        const g = [];
        target = snapPoint(target, L.id, g);
        state.guides = g;
      } else {
        state.guides = [];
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

  // snap the edge being dragged to page edges/centres and to neighbouring layers
  const guides = [];
  if (state.snap && !drag.alt && !shift) {
    const thr = screenToMm(6);
    const t = snapTargets(L.id);
    const take = (v, axis) => {
      const s = snapEdge(v, t, thr, axis);
      if (s.pos !== null) guides.push({ axis, pos: s.pos });
      return s.v;
    };
    if (handle.includes('w')) left = take(left, 'x');
    if (handle.includes('e')) right = take(right, 'x');
    if (handle.includes('n')) top = take(top, 'y');
    if (handle.includes('s')) bottom = take(bottom, 'y');
  }
  state.guides = guides;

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
  // grid lines are a fallback: page edges and other layers win when both are in reach
  const gxs = [];
  const gys = [];
  const g = gridCfg(d);
  if (g.on && g.snap && g.step > 0) {
    for (let v = 0; v <= d.widthMm + 1e-9; v += g.step) gxs.push(+v.toFixed(6));
    for (let v = 0; v <= d.heightMm + 1e-9; v += g.step) gys.push(+v.toFixed(6));
  }
  return { xs, ys, gxs, gys };
}

// Nearest target within `thr` for any of the probes (a box edge or its centre).
function bestSnap(probes, targets, thr) {
  let best = null;
  for (const tgt of targets) {
    for (const pr of probes) {
      const d = tgt - pr;
      if (Math.abs(d) <= thr && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, pos: tgt };
    }
  }
  return best;
}

// Nearest snap target within `thr`, or the value unchanged (pos = null when nothing snapped).
function snapEdge(v, t, thr, axis) {
  const objs = axis === 'x' ? t.xs : t.ys;
  const grid = axis === 'x' ? t.gxs : t.gys;
  const best = bestSnap([v], objs, thr) || bestSnap([v], grid, thr);
  return best ? { v: best.pos, pos: best.pos } : { v, pos: null };
}

// Snap a single point (a line node, a drag corner) on both axes and record the guides.
function snapPoint(pt, excludeId, guides, thr = screenToMm(5)) {
  const t = snapTargets(excludeId);
  const sx = snapEdge(pt.x, t, thr, 'x');
  const sy = snapEdge(pt.y, t, thr, 'y');
  if (sx.pos !== null) guides.push({ axis: 'x', pos: sx.pos });
  if (sy.pos !== null) guides.push({ axis: 'y', pos: sy.pos });
  return { x: sx.v, y: sy.v };
}

function computeSnap(L, dx, dy) {
  const thr = screenToMm(6);
  const b = layerBBox(L);
  const base = { x: b.x + dx, y: b.y + dy, w: b.w, h: b.h };
  const t = snapTargets(L.id);
  const probesX = [base.x, base.x + base.w / 2, base.x + base.w];
  const probesY = [base.y, base.y + base.h / 2, base.y + base.h];
  const bestX = bestSnap(probesX, t.xs, thr) || bestSnap(probesX, t.gxs, thr);
  const bestY = bestSnap(probesY, t.ys, thr) || bestSnap(probesY, t.gys, thr);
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
  state.warpEdit = null;
  // a tool left waiting for its cutter would swallow the next click, so choosing a tool ends it
  state.cutBase = null;
  state.hoverCut = null;
  emit('tool');
  updateCursor();
  draw();
}

export function enterCrop() {
  const L = selLayer();
  if (!L || L.type !== 'image') { emit('toast', 'Select an image to crop'); return; }
  if (state.warpEdit) { state.warpEdit = null; emit('selection'); }
  if (state.cropEdit) return;
  state.cropEdit = { id: L.id, rect: { x: 0, y: 0, w: 1, h: 1 } };
  state.tool = 'crop';
  emit('tool'); emit('selection'); draw();
}

// ---- deform: a four-corner (projective) warp, edited with handles on the image
export function enterWarp() {
  const L = selLayer();
  if (!L || L.type !== 'image') { emit('toast', 'Select an image to deform'); return; }
  if (state.cropEdit) { state.cropEdit = null; state.tool = 'select'; emit('tool'); }
  if (state.warpEdit && state.warpEdit.id === L.id) return;
  state.warpEdit = { id: L.id, quad: warpQuad(L).map(p => ({ ...p })) };
  emit('selection'); draw();
}

export function applyWarp() {
  const L = selLayer();
  const we = state.warpEdit;
  if (!L || !we || we.id !== L.id) return;
  const q = we.quad.map(p => ({ x: Math.round(p.x * 1e4) / 1e4, y: Math.round(p.y * 1e4) / 1e4 }));
  const identity = q.every((p, i) =>
    Math.abs(p.x - [0, 1, 1, 0][i]) < 1e-3 && Math.abs(p.y - [0, 0, 1, 1][i]) < 1e-3);
  pushUndo();
  if (identity) delete L.quad; else L.quad = q;
  state.warpEdit = null;
  changed(); emit('selection'); emit('layers'); draw();
  emit('toast', identity ? 'Deform reset' : 'Deform applied');
}

export function cancelWarp() {
  state.warpEdit = null;
  emit('selection'); draw();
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
function holesDone(L) {
  return !!(L && Array.isArray(L.cuts) && L.cuts.length);
}

export function updateCursor(pos) {
  if (state.cutBase) {
    canvasState.cv.style.cursor = 'crosshair';
    // show which shape the next click would punch out
    const p = pos ? screenToDoc(pos.x, pos.y) : null;
    const hit = p ? topLayerAt(state.doc, p, screenToMm(4)) : null;
    const next = hit && hit.id !== state.cutBase && isCuttable(hit) ? hit.id : null;
    if (next !== state.hoverCut) { state.hoverCut = next; draw(); }
    return;
  }
  const cv = canvasState.cv;
  if (!cv) return;
  if (drag.mode === 'pan') { cv.style.cursor = 'grabbing'; return; }
  if (spaceDown || state.tool === 'hand') { cv.style.cursor = 'grab'; return; }
  if (!pos) pos = null;
  if (state.cropEdit) { cv.style.cursor = 'crosshair'; return; }
  if (state.warpEdit) {
    const hs = warpHandleScreens();
    const over = hs.some(h => Math.hypot(h.x - pos.x, h.y - pos.y) <= 11);
    cv.style.cursor = over ? 'move' : 'default';
    return;
  }
  if (state.tool === 'select' && pos) {
    const L = selectionIds().length === 1 ? selLayer() : null;
    if (L) {
      if (canTilt(L)) {
        const th = docToScreen(tiltHandleDoc(L));
        if (Math.hypot(th.x - pos.x, th.y - pos.y) <= 12) {
          cv.style.cursor = drag.mode === 'tilt' ? 'grabbing' : 'grab';
          return;
        }
      }
      const box = selectionBox();
      if (box && selectionIds().length > 1) {
        const mh = docToScreen(rotateHandleDoc(box));
        const mt = docToScreen(tiltHandleDoc(box));
        if (Math.hypot(mh.x - pos.x, mh.y - pos.y) <= 12 || Math.hypot(mt.x - pos.x, mt.y - pos.y) <= 12) {
          cv.style.cursor = 'grab';
          return;
        }
      }
      if (canRotate(L)) {
        const rh = docToScreen(rotateHandleDoc(L));
        if (Math.hypot(rh.x - pos.x, rh.y - pos.y) <= 12) {
          cv.style.cursor = drag.mode === 'rotate' ? 'grabbing' : ROTATE_CURSOR;
          return;
        }
        if (rotateZone(L, screenToDoc(pos.x, pos.y))) {
          cv.style.cursor = drag.mode === 'rotate' ? 'grabbing' : ROTATE_CURSOR;
          return;
        }
      }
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
  cv.style.cursor = state.tool === 'text' || state.tool === 'label' ? 'text'
    : state.tool === 'select' ? 'default' : 'crosshair';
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

// ------------------------------------------------------------------ rotating a selection as one
function startManyRotate(pos) {
  const pivot = selectionCenter();
  if (!pivot) return;
  drag.mode = 'rotate-many';
  drag.pivot = pivot;
  // angles are measured on screen (the pivot is in mm, the pointer in px)
  drag.pivotScreen = docToScreen(pivot);
  drag.startAngle = Math.atan2(pos.y - drag.pivotScreen.y, pos.x - drag.pivotScreen.x) * 180 / Math.PI;
  drag.many = selectionIds().map(id => ({ id, snap: snapshotLayer(findLayer(id)) }));
  drag.g0 = (groupRecord(selectionGroupId()) || {}).rot || 0;
  state.dragging = 'rotate-many';
  beginGesture();
  try { canvasState.cv.setPointerCapture(drag.pointerId); } catch (_) {}
  draw();
}

function startManyTilt(pos, box) {
  const pivot = selectionCenter();
  if (!pivot) return;
  drag.mode = 'tilt-many';
  drag.pivot = pivot;
  drag.start = pos;
  drag.dist = tiltDistance(selectionBounds());
  drag.many = selectionIds().map(id => ({ id, snap: snapshotLayer(findLayer(id)) }));
  drag.tiltStart = { rotX: 0, rotY: 0 };
  state.dragging = 'tilt-many';
  beginGesture();
  try { canvasState.cv.setPointerCapture(drag.pointerId); } catch (_) {}
  draw();
}

// ------------------------------------------------------------------ alignment
// Align every selected layer to the page (one undo entry).
export function alignSelection(how) {
  const layers = selLayers();
  if (!layers.length) return;
  pushUndo();
  const d = state.doc;
  for (const L of layers) {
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
  }
  changed(); emit('selection'); draw();
}

export function nudge(dx, dy) {
  const layers = selLayers();
  if (!layers.length) return;
  pushUndo();
  for (const L of layers) {
    if (L.type === 'line' || L.type === 'arrow') {
      L.x1 += dx; L.x2 += dx; L.y1 += dy; L.y2 += dy; normalizeLine(L);
    } else { L.x += dx; L.y += dy; }
  }
  changed(); emit('selection'); draw();
}
