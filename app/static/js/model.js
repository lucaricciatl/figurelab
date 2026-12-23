// Document model, units, layer factories, undo.
// All geometry lives in millimetres on the page; the screen transform is view-only.

export const PX_PER_MM = 96 / 25.4;      // CSS px per mm at zoom 1
export const PT_TO_MM = 25.4 / 72;       // 1 pt in mm
export const MM_TO_PT = 72 / 25.4;

export const FONTS = [
  { id: 'Helvetica Neue', label: 'Helvetica Neue' },
  { id: 'Georgia', label: 'Georgia' },
  { id: 'Times New Roman', label: 'Times' },
  { id: 'Menlo', label: 'Menlo' },
  { id: 'Montserrat', label: 'Montserrat' },
];

// effective numeric weight of a text/label layer (legacy layers only have `bold`)
export function effWeight(L) {
  if (typeof L.weight === 'number' && L.weight > 0) return L.weight;
  return L.bold ? 700 : 400;
}

export const BLENDS = [
  'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
  'color-dodge', 'color-burn', 'hard-light', 'soft-light',
  'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity',
];
export const HEAD_STYLES = [
  { id: 'triangle', label: '▸ Solid' },
  { id: 'stealth', label: '⤞ Stealth' },
  { id: 'open', label: '⌄ Open' },
  { id: 'tee', label: '⫞ Tee' },
  { id: 'dot', label: '● Dot' },
];

export const state = {
  doc: null,
  assets: new Map(),        // id -> {dataUrl, img, width, height, name, path, dpi}
  sel: null,                // selected layer id
  tool: 'select',
  view: { zoom: 1, panX: 0, panY: 0 },
  cropEdit: null,           // {id, rect:{x,y,w,h}} normalised inside the current crop
  guides: [],               // active snap guides [{axis:'x'|'y', pos}] in mm
  hover: null,
  snap: true,               // snap drags to page edges, centres and other layers
  linePreset: 'plain',      // how the line tool starts: plain | arrow | both | curve | wave
  dragging: null,           // active pointer gesture mode ('rotate', 'move', …) for chrome
  msg: '',
  build: '—',
  path: null,               // current project path
  docId: null,              // library id (null until the figure is saved)
  title: 'Untitled figure',
  dirty: false,
  savedAt: 0,
  listening: new Set(),
};

export function uid(prefix = 'l') {
  return prefix + Math.random().toString(36).slice(2, 9);
}

export const DASH_STYLES = [
  { id: 'solid', label: 'Solid' },
  { id: 'dotted', label: 'Dotted' },
  { id: 'dashed', label: 'Dashed' },
  { id: 'dashdot', label: 'Dash-dot' },
];

// Dash pattern in mm for a stroke. `dashStyle` picks the rhythm and `dash` is the unit length
// (0 = automatic, scaled to the stroke width). Documents from before dash styles have only
// `dash`, which reads as a dashed line.
export function dashArray(L) {
  const style = L.dashStyle || ((Number(L.dash) || 0) > 0 ? 'dashed' : 'solid');
  if (style === 'solid') return [];
  const w = Math.max(0.05, Number(L.strokeW) || 0.35);
  const d = Number(L.dash) > 0 ? Number(L.dash) : Math.max(0.8, w * 3);
  switch (style) {
    // a dot is a zero-length dash: with round caps it is a disc of the stroke width, so the
    // spacing can stay tight (about two dot diameters) instead of one dash length
    case 'dotted': return [w * 0.02, Number(L.dash) > 0 ? d : Math.max(0.5, w * 1.7)];
    case 'dashdot': return [d, d * 0.7, d * 0.02, d * 0.7];
    default: return [d, d * 0.75];
  }
}

export function newDoc(w = 180, h = 120) {
  return {
    version: 1, widthMm: w, heightMm: h, background: '#ffffff', layers: [],
    grid: { on: true, snap: true, step: 5 },
    lineW: 0.35,
  };
}

// Figure-level defaults, created on demand for documents saved before they existed.
// Returns the line size in mm.
export function figureCfg(d = state.doc) {
  const w = Number(d && d.lineW);
  if (d) d.lineW = Number.isFinite(w) && w > 0 ? w : 0.35;
  return d ? d.lineW : 0.35;
}

// Stroke width for new shapes: the figure's line size.
export function figureLineW() {
  return figureCfg();
}

// Set the figure line size on every layer that has a stroke.
export function applyFigureLineWidth(mm) {
  let n = 0;
  for (const L of state.doc.layers) {
    if (typeof L.strokeW === 'number') { L.strokeW = mm; n++; }
  }
  return n;
}

// Grid settings, created on demand so documents saved before the grid existed still work.
export function gridCfg(d = state.doc) {
  if (!d.grid) d.grid = { on: true, snap: true, step: 5 };
  if (typeof d.grid.on !== 'boolean') d.grid.on = true;
  if (typeof d.grid.snap !== 'boolean') d.grid.snap = true;
  const s = Number(d.grid.step);
  d.grid.step = Number.isFinite(s) && s >= 0.5 ? s : 5;
  return d.grid;
}

export function layerDefaults(type, extra = {}) {
  const base = {
    id: uid(), type, name: type, x: 0, y: 0, w: 40, h: 30, rot: 0,
    opacity: 1, blend: 'normal', visible: true, locked: false,
  };
  // every new stroke starts at the figure's line size
  const lw = state.doc ? figureLineW() : 0.35;
  const map = {
    image: {
      name: 'Image', assetId: null, crop: { x: 0, y: 0, w: 1, h: 1 },
      vignette: { on: false, mode: 'mask', shape: 'ellipse', cx: 0.5, cy: 0.5, r: 0.9, feather: 0.35, invert: false, amount: 0.65 },
      border: { on: false, color: '#111318', w: 0.3, shape: 'rect', radius: 2, dash: 0, dashStyle: 'solid' },
    },
    rect: { name: 'Rectangle', fill: '#ffffff', fillOn: true, stroke: '#111318', strokeOn: true, strokeW: lw, dash: 0, dashStyle: 'solid', radius: 0 },
    ellipse: { name: 'Ellipse', fill: '#ffffff', fillOn: true, stroke: '#111318', strokeOn: true, strokeW: lw, dash: 0, dashStyle: 'solid' },
    line: { name: 'Line', x1: 10, y1: 10, x2: 40, y2: 10, stroke: '#111318', strokeW: lw, dash: 0, dashStyle: 'solid', arrow: 'none', head: 2.2, headStyle: 'triangle', curve: 0, wave: 0, waveLen: 8 },
    arrow: { name: 'Arrow', x1: 10, y1: 10, x2: 40, y2: 10, stroke: '#111318', strokeW: lw, dash: 0, dashStyle: 'solid', arrow: 'end', head: 2.2, headStyle: 'triangle', curve: 0, wave: 0, waveLen: 8 },
    text: {
      name: 'Text', text: 'Text', sizePt: 8, family: 'Helvetica Neue', bold: false, italic: false,
      weight: 400, color: '#111318', align: 'left', lh: 1.25,
      // glyph outline
      outlineOn: false, outline: '#ffffff', outlineW: 0.25,
      // text box behind the glyphs
      boxOn: false, boxShape: 'round', boxFill: '#ffffff', boxFillOn: true,
      boxStroke: '#111318', boxStrokeOn: false, boxStrokeW: 0.3, boxPad: 1.1, boxRadius: 1.2,
    },
    label: { name: 'Label', text: 'a', sizePt: 12, family: 'Helvetica Neue', weight: 700, color: '#111318', bold: true, boxed: false, boxColor: '#ffffff' },
    scalebar: { name: 'Scale bar', w: 10, h: 1.1, color: '#111318', label: '5 µm', labelSizePt: 7, ticks: true },
    callout: {
      name: 'Callout', n: 1, shape: 'circle', w: 6, h: 6, fill: '#ffffff', fillOn: true,
      stroke: '#111318', strokeOn: true, strokeW: lw, color: '#111318', bold: true,
    },
    svg: { name: 'Icon', assetId: null, svg: '', color: '', w: 12, h: 12 },
  };
  const l = Object.assign(base, map[type] || {}, extra);
  if (type === 'line' || type === 'arrow') {
    l.x = Math.min(l.x1, l.x2); l.y = Math.min(l.y1, l.y2);
    l.w = Math.abs(l.x2 - l.x1); l.h = Math.abs(l.y2 - l.y1);
  }
  return l;
}

// ------------------------------------------------------------------ geometry
export function layerCenter(L) {
  if (L.type === 'line' || L.type === 'arrow') {
    return { x: (L.x1 + L.x2) / 2, y: (L.y1 + L.y2) / 2 };
  }
  return { x: L.x + L.w / 2, y: L.y + L.h / 2 };
}
export function layerSize(L) {
  if (L.type === 'line' || L.type === 'arrow') {
    const b = layerBBox(L);
    return { w: b.w, h: b.h };
  }
  return { w: L.w, h: L.h };
}

// ---- arrow node lists -------------------------------------------------------
// A line/arrow is a list of points. Two points behave as before (a straight chord that can bow
// via `curve`); three or more points are a polyline whose corners get `curve` mm of rounding.
export function arrowPoints(L) {
  if (Array.isArray(L.pts) && L.pts.length >= 2) return L.pts.map(p => ({ x: p.x, y: p.y }));
  return [{ x: L.x1, y: L.y1 }, { x: L.x2, y: L.y2 }];
}
export function syncLineBounds(L) {
  const pts = arrowPoints(L);
  L.x1 = Math.round(pts[0].x * 100) / 100;
  L.y1 = Math.round(pts[0].y * 100) / 100;
  L.x2 = Math.round(pts[pts.length - 1].x * 100) / 100;
  L.y2 = Math.round(pts[pts.length - 1].y * 100) / 100;
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  L.x = Math.min(...xs); L.y = Math.min(...ys);
  L.w = Math.max(...xs) - L.x; L.h = Math.max(...ys) - L.y;
}
export function setArrowPoints(L, pts) {
  L.pts = pts.map(p => ({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 }));
  syncLineBounds(L);
}

// Path description: a list of segments (L = straight, Q = quadratic with control c).
export function arrowSegments(L) {
  const pts = arrowPoints(L);
  const segs = [];
  if (pts.length === 2) {
    if (L.curve) {
      const c = curveCtrl(L);
      segs.push({ type: 'Q', p0: pts[0], c, p1: pts[1] });
    } else {
      segs.push({ type: 'L', p0: pts[0], p1: pts[1] });
    }
    return segs;
  }
  const r = Math.max(0, L.curve || 0);
  let cur = pts[0];
  const unit = (a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
    return { x: dx / len, y: dy / len, len };
  };
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1], v = pts[i], next = pts[i + 1];
    const a = unit(prev, v), b = unit(v, next);
    const rIn = Math.min(r, a.len / 2), rOut = Math.min(r, b.len / 2);
    const entry = { x: v.x - a.x * rIn, y: v.y - a.y * rIn };
    const exit = { x: v.x + b.x * rOut, y: v.y + b.y * rOut };
    if (r <= 0.001) {
      segs.push({ type: 'L', p0: cur, p1: v });
      cur = v;
    } else {
      segs.push({ type: 'L', p0: cur, p1: entry });
      segs.push({ type: 'Q', p0: entry, c: v, p1: exit });
      cur = exit;
    }
  }
  segs.push({ type: 'L', p0: cur, p1: pts[pts.length - 1] });
  return segs;
}

export function arrowPolyline(L, perSeg = 14) {
  const segs = arrowSegments(L);
  const out = [];
  for (const s of segs) {
    if (s.type === 'L') {
      out.push({ x: s.p0.x, y: s.p0.y });
    } else {
      for (let i = 0; i <= perSeg; i++) {
        const t = i / perSeg, u = 1 - t;
        out.push({
          x: u * u * s.p0.x + 2 * u * t * s.c.x + t * t * s.p1.x,
          y: u * u * s.p0.y + 2 * u * t * s.c.y + t * t * s.p1.y,
        });
      }
    }
  }
  out.push({ x: segs[segs.length - 1].p1.x, y: segs[segs.length - 1].p1.y });
  return out;
}

// ---- wavy lines: a sine offset riding on the straight/curved/bent path.
// `wave` is the amplitude in mm, `waveLen` the length of one full cycle. The number of cycles
// is rounded to a whole number so the wave starts and ends exactly on the path.
export function wavyPolyline(L) {
  const base = arrowPolyline(L, 24);
  const amp = Math.abs(L.wave || 0);
  if (amp < 0.01 || base.length < 2) return base;
  // densify the base path to ~0.4 mm steps so the offset follows bends smoothly
  const fine = [];
  for (let i = 0; i < base.length - 1; i++) {
    const a = base[i], b = base[i + 1];
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.ceil(d / 0.4));
    for (let k = 0; k < n; k++) fine.push({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n });
  }
  fine.push({ ...base[base.length - 1] });
  const cum = [0];
  for (let i = 1; i < fine.length; i++) {
    cum[i] = cum[i - 1] + Math.hypot(fine[i].x - fine[i - 1].x, fine[i].y - fine[i - 1].y);
  }
  const total = cum[cum.length - 1] || 0.001;
  const cycles = Math.max(1, Math.round(total / Math.max(0.5, L.waveLen || 8)));
  const wl = total / cycles;
  // Fade the wave into both ends (smoothstep, so the slope goes to zero too): the path then
  // leaves and arrives along the chord, and an arrow head sits straight on the tip.
  const taper = Math.min(0.15 * total, 0.6 * wl);
  const env = (t) => {
    const u = Math.min(1, Math.max(0, Math.min(t, 1 - t) * total / Math.max(1e-6, taper)));
    return u * u * (3 - 2 * u);
  };
  return fine.map((p, i) => {
    const a = fine[Math.max(0, i - 1)], b = fine[Math.min(fine.length - 1, i + 1)];
    let nx = -(b.y - a.y), ny = b.x - a.x;
    const d = Math.hypot(nx, ny) || 1;
    const s = amp * env(cum[i] / total) * Math.sin((2 * Math.PI * cum[i]) / wl);
    return { x: p.x + (nx / d) * s, y: p.y + (ny / d) * s };
  });
}

// The points a line/arrow is stroked through (wave-aware).
export function arrowDrawPoints(L) {
  return (Math.abs(L.wave || 0) > 0.01) ? wavyPolyline(L) : arrowPolyline(L);
}

// Whether a head is drawn along the overall direction (chord) instead of the local tangent.
// Wavy arrows default to a straight tip: a sine arrives at its steepest slope, and a head that
// follows it looks like it is falling off the line.
export function tipStraight(L) {
  if (typeof L.tipStraight === 'boolean') return L.tipStraight;
  // pure wavy arrows: chord. Wavy + bent (or bent only): follow the path, which is smooth there.
  return Math.abs(L.wave || 0) > 0.01 && Math.abs(L.curve || 0) < 0.01;
}

// End points plus the angle each head points (outward), both along the path and along the chord.
export function arrowEndGeometry(L) {
  const pts = arrowDrawPoints(L);
  const n = pts.length;
  const a = pts[0], b = pts[n - 1];
  const chord = Math.atan2(b.y - a.y, b.x - a.x);
  return {
    pts,
    first: {
      p: a,
      ang: Math.atan2(a.y - pts[1].y, a.x - pts[1].x),
      chord: chord + Math.PI,
    },
    last: {
      p: b,
      ang: Math.atan2(b.y - pts[n - 2].y, b.x - pts[n - 2].x),
      chord,
    },
  };
}

// Insert a point on the segment closest to `pt`, keeping the shape.
export function insertArrowPoint(L, pt) {
  const pts = arrowPoints(L);
  const segs = arrowSegments(L);
  // find the nearest sampled position along the *point list*, not the rounded path
  let best = { i: 0, d: Infinity, p: null };
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const vx = b.x - a.x, vy = b.y - a.y;
    const len2 = vx * vx + vy * vy || 1;
    let t = ((pt.x - a.x) * vx + (pt.y - a.y) * vy) / len2;
    t = Math.max(0.08, Math.min(0.92, t));
    const p = { x: a.x + t * vx, y: a.y + t * vy };
    const d = Math.hypot(pt.x - p.x, pt.y - p.y);
    if (d < best.d) best = { i, d, p };
  }
  const next = pts.slice();
  next.splice(best.i + 1, 0, best.p);
  setArrowPoints(L, next);
  return best.i + 1;
}

// ---- curved lines: a quadratic bezier whose control point sits `curve` mm off the chord
export function curveCtrl(L) {
  const ax = L.x1, ay = L.y1, bx = L.x2, by = L.y2;
  const dx = bx - ax, dy = by - ay;
  const len = Math.hypot(dx, dy) || 1;
  return {
    x: (ax + bx) / 2 + (-dy / len) * (L.curve || 0),
    y: (ay + by) / 2 + (dx / len) * (L.curve || 0),
  };
}
export function curvePointAt(L, t) {
  const c = curveCtrl(L), u = 1 - t;
  return {
    x: u * u * L.x1 + 2 * u * t * c.x + t * t * L.x2,
    y: u * u * L.y1 + 2 * u * t * c.y + t * t * L.y2,
  };
}
export function curvePolyline(L, n = 32) {
  const out = [];
  for (let i = 0; i <= n; i++) out.push(curvePointAt(L, i / n));
  return out;
}
export function rotPt(p, c, deg) {
  const a = (deg || 0) * Math.PI / 180, s = Math.sin(a), co = Math.cos(a);
  const dx = p.x - c.x, dy = p.y - c.y;
  return { x: c.x + dx * co - dy * s, y: c.y + dx * s + dy * co };
}
export function invRotPt(p, c, deg) {
  return rotPt(p, c, -(deg || 0));
}
export function layerCorners(L) {
  if (L.type === 'line' || L.type === 'arrow') {
    const b = layerBBox(L);
    return [
      { x: b.x, y: b.y }, { x: b.x + b.w, y: b.y },
      { x: b.x + b.w, y: b.y + b.h }, { x: b.x, y: b.y + b.h },
    ];
  }
  const c = layerCenter(L), sz = layerSize(L);
  const hw = sz.w / 2, hh = sz.h / 2;
  const pts = [
    { x: c.x - hw, y: c.y - hh }, { x: c.x + hw, y: c.y - hh },
    { x: c.x + hw, y: c.y + hh }, { x: c.x - hw, y: c.y + hh },
  ];
  return pts.map(p => rotPt(p, c, L.rot));
}
// Only box layers rotate; a line/arrow is defined by its nodes.
export function canRotate(L) {
  return !!L && L.type !== 'line' && L.type !== 'arrow';
}

export function layerBBox(L) {
  if (L.type === 'line' || L.type === 'arrow') {
    const pts = Math.abs(L.wave || 0) > 0.01
      ? wavyPolyline(L)
      : (L.curve || (L.pts && L.pts.length > 2)) ? arrowPolyline(L) : arrowPoints(L);
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    const y0 = Math.min(...ys), y1 = Math.max(...ys);
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  return { x: L.x, y: L.y, w: L.w, h: L.h };
}

// does a doc-space point hit the layer?  tol in mm
export function hitLayer(L, pt, tol = 1.2) {
  if (!L.visible || L.locked) return false;
  if (L.type === 'line' || L.type === 'arrow') {
    const pts = arrowDrawPoints(L);
    let d = Infinity;
    for (let i = 0; i < pts.length - 1; i++) d = Math.min(d, distToSeg(pt, pts[i], pts[i + 1]));
    return d <= Math.max(tol, L.strokeW * 1.4);
  }
  const c = layerCenter(L);
  const p = invRotPt(pt, c, L.rot);
  const left = L.x, top = L.y, right = L.x + L.w, bottom = L.y + L.h;
  const inside = p.x >= left && p.x <= right && p.y >= top && p.y <= bottom;
  if (!inside) return false;
  if (L.type === 'ellipse' || (L.type === 'callout' && L.shape !== 'square')) {
    const rx = Math.max(L.w / 2, 1e-3), ry = Math.max(L.h / 2, 1e-3);
    const ex = (p.x - (L.x + rx)) / rx, ey = (p.y - (L.y + ry)) / ry;
    const d = ex * ex + ey * ey;
    if (L.fillOn !== false) return d <= 1.02;
    return Math.abs(Math.sqrt(d) - 1) * Math.min(rx, ry) <= Math.max(tol, L.strokeW * 2);
  }
  if (L.type === 'rect' && !L.fillOn) {
    const m = Math.max(tol, L.strokeW * 2);
    const nearEdge = Math.min(Math.abs(p.x - left), Math.abs(p.x - right), Math.abs(p.y - top), Math.abs(p.y - bottom)) <= m;
    return nearEdge;
  }
  return true;
}

export function distToSeg(p, a, b) {
  const vx = b.x - a.x, vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  if (len2 < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

export function topLayerAt(doc, pt, tol = 1.2) {
  for (let i = doc.layers.length - 1; i >= 0; i--) {
    if (hitLayer(doc.layers[i], pt, tol)) return doc.layers[i];
  }
  return null;
}

export function findLayer(id) {
  return state.doc.layers.find(l => l.id === id) || null;
}
export function selLayer() {
  return state.sel ? findLayer(state.sel) : null;
}

// ------------------------------------------------------------------ mutations
export function addLayer(L, opts = {}) {
  if (!opts.noUndo) pushUndo();
  state.doc.layers.push(L);
  state.sel = L.id;
  emit('layers');
  emit('selection');
  changed();
  return L;
}

export function removeLayer(id) {
  const i = state.doc.layers.findIndex(l => l.id === id);
  if (i < 0) return;
  pushUndo();
  state.doc.layers.splice(i, 1);
  if (state.sel === id) state.sel = state.doc.layers.length ? state.doc.layers[Math.min(i, state.doc.layers.length - 1)].id : null;
  emit('layers'); emit('selection'); changed();
}

export function duplicateLayer(id) {
  const L = findLayer(id);
  if (!L) return;
  pushUndo();
  const copy = JSON.parse(JSON.stringify(L));
  copy.id = uid();
  copy.x += 3; copy.y += 3;
  if (copy.x1 !== undefined) { copy.x1 += 3; copy.x2 += 3; copy.y1 += 3; copy.y2 += 3; }
  copy.name = L.name + ' copy';
  const i = state.doc.layers.findIndex(l => l.id === id);
  state.doc.layers.splice(i + 1, 0, copy);
  state.sel = copy.id;
  emit('layers'); emit('selection'); changed();
}

export function moveLayer(id, delta) {
  const i = state.doc.layers.findIndex(l => l.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= state.doc.layers.length) return;
  pushUndo();
  const [l] = state.doc.layers.splice(i, 1);
  state.doc.layers.splice(j, 0, l);
  emit('layers'); changed();
}

export function setLayerOrder(ids) {
  pushUndo();
  const map = new Map(state.doc.layers.map(l => [l.id, l]));
  const next = ids.map(id => map.get(id)).filter(Boolean);
  if (next.length !== state.doc.layers.length) return;
  state.doc.layers = next;
  emit('layers'); changed();
}

export function reorderLayer(id, toIndex) {
  const i = state.doc.layers.findIndex(l => l.id === id);
  if (i < 0) return;
  pushUndo();
  const [l] = state.doc.layers.splice(i, 1);
  const t = Math.max(0, Math.min(state.doc.layers.length, toIndex));
  state.doc.layers.splice(t, 0, l);
  emit('layers'); changed();
}

export function select(id) {
  if (state.sel === id) return;
  state.sel = id;
  state.cropEdit = null;
  state.warpEdit = null;
  emit('selection');
}

// ------------------------------------------------------------------ undo
const undoStack = [];
const redoStack = [];
let gestureSnap = null;

export function docJSON() {
  return JSON.stringify(state.doc);
}
function restore(json) {
  state.doc = JSON.parse(json);
  if (state.sel && !findLayer(state.sel)) state.sel = null;
  state.cropEdit = null;
  state.warpEdit = null;
  emit('doc'); emit('layers'); emit('selection'); changed();
}
export function pushUndo() {
  undoStack.push(docJSON());
  if (undoStack.length > 120) undoStack.shift();
  redoStack.length = 0;
  emit('history');
}
// Begin/end a continuous gesture (drag) — only one undo entry per gesture.
export function beginGesture() { gestureSnap = docJSON(); }
export function endGesture(changedFlag = true) {
  if (!gestureSnap) return;
  if (changedFlag && gestureSnap !== docJSON()) {
    undoStack.push(gestureSnap);
    if (undoStack.length > 120) undoStack.shift();
    redoStack.length = 0;
    emit('history');
  }
  gestureSnap = null;
}
export function undo() {
  if (!undoStack.length) return;
  redoStack.push(docJSON());
  restore(undoStack.pop());
  emit('history');
  toast('Undo');
}
export function redo() {
  if (!redoStack.length) return;
  undoStack.push(docJSON());
  restore(redoStack.pop());
  emit('history');
  toast('Redo');
}
export function canUndo() { return undoStack.length > 0; }
export function canRedo() { return redoStack.length > 0; }

// ------------------------------------------------------------------ events
export function on(evt, fn) {
  (state._handlers ||= {})[evt] ||= [];
  state._handlers[evt].push(fn);
}
export function emit(evt, data) {
  const hs = state._handlers?.[evt];
  if (hs) for (const fn of hs) fn(data);
}
export function changed() {
  state.dirty = true;
  emit('change');
  scheduleAutosave();
}

export function toast(msg, ms = 2200) {
  state.msg = msg;
  emit('toast', msg);
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { state.msg = ''; emit('toast', ''); }, ms);
}

// ---------------------------------------------------------------- autosave
// A silent crash draft on a fixed 30 s cadence. `changed()` only raises a flag; the timer
// writes it when it fires, so a burst of edits costs one write. Nothing is announced: no
// toast, no "saved" state — the library save stays the only visible event.
export const AUTOSAVE_MS = 30000;
let autosavePending = false;
let autosaveTimer = null;

export function scheduleAutosave() { autosavePending = true; }

// True when edits have accumulated since the last draft write (used by the unload flush).
export function hasPendingAutosave() { return autosavePending; }

export function startAutosave() {
  if (autosaveTimer) return;
  autosaveTimer = setInterval(() => { if (autosavePending) flushAutosave(); }, AUTOSAVE_MS);
}

// autosave to disk (backend keeps it out of localStorage's 5 MB)
export async function autosaveNow() {
  try {
    const r = await fetch('/api/autosave', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ doc: serializeDoc() }),
    });
    const j = await r.json();
    if (j && j.ok) autosavePending = false;
    return j;
  } catch (_) { return { ok: false }; }  // offline is fine, the session stays in memory
}

// Write the draft right now (left the editor, saved, closing the tab). Silent as well.
export async function flushAutosave() {
  if (!state.doc) return { ok: false };
  return autosaveNow();
}

// Serialise with the assets actually used, so the file is self-contained.
export function serializeDoc() {
  const assets = {};
  for (const L of state.doc.layers) {
    if (L.type === 'image' && L.assetId && state.assets.has(L.assetId) && !assets[L.assetId]) {
      const a = state.assets.get(L.assetId);
      assets[L.assetId] = { dataUrl: a.dataUrl, width: a.width, height: a.height, name: a.name, path: a.path, dpi: a.dpi };
    }
  }
  return {
    app: 'FigureLab', version: 1, build: state.build, doc: state.doc, assets,
    path: state.path, docId: state.docId, title: state.title, savedAt: Date.now() / 1000,
  };
}
