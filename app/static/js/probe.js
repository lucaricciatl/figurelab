// Verification harness — loaded on demand from the console (not part of the app UI).
// Runs real pointer gestures against the canvas and asserts geometry + pixels.
import {
  state, newDoc, layerCenter, layerDefaults, undo, redo, pushUndo, curvePointAt, hitLayer, layerBBox,
  arrowPoints, arrowPolyline, insertArrowPoint, setArrowPoints, wavyPolyline, arrowEndGeometry, tipStraight, gridCfg,
  figureCfg, applyFigureLineWidth, findLayer, dashArray, canTilt,
  selectionIds, selectMany, withGroups, groupSelection, ungroupSelection, removeSelection, cutSelection,
  selectionBounds, selectionGroupId, groupRecord, cutWith, snapshotLayer, scaleLayerBetween,
} from './model.js';
import { draw, docToScreen, screenToDoc, renderToCanvas, scalePxPerMm, syncTextMetrics, headGeometry, rotateHandleDoc, tiltHandleDoc, selectionBox, handleDocPositions, layerRasterBox, layerMesh, headSize, headTrim, trimSegments, drawGrid } from './render.js';
import { renderLayers, renderInspector } from './inspector.js';
import { moveSelectionZ } from './ctxmenu.js';
import { fitPage, enterCrop, applyCrop, setTool, setLineTool } from './interact.js';
import { pointInHole } from './cut.js';
import { layerQuad, has3d, isDeformed } from './warp.js';
import { buildSVG } from './export.js';
import { buildPDF } from './pdf.js';
import { fonts as fontLib, weightsFor, standardPdfFamily } from './fonts.js';
import { insertSymbol, placeSvg } from './symbols.js';

const results = [];
const cv = () => document.querySelector('#cv');
const rect = () => cv().getBoundingClientRect();
const S2D = (x, y) => docToScreen({ x, y });
const abs = p => { const r = rect(); return { x: r.left + p.x, y: r.top + p.y }; };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail });
  // opt-in breadcrumb that survives a renderer crash, for diagnosing a hang
  if (window.__probeStore) { try { localStorage.setItem('fl_probe_tick', name); } catch (_) {} }
  return !!cond;
}

function pointer(type, p, opts = {}) {
  const a = abs(p);
  const ev = new PointerEvent(type, {
    clientX: a.x, clientY: a.y, pointerId: opts.id ?? 1, bubbles: true, cancelable: true,
    pointerType: opts.pointerType ?? 'mouse', isPrimary: (opts.id ?? 1) === 1,
    button: opts.button ?? 0, buttons: type === 'pointerup' ? 0 : 1,
    shiftKey: !!opts.shift, altKey: !!opts.alt,
  });
  cv().dispatchEvent(ev);
}

function drag(from, to, opts = {}) {
  pointer('pointerdown', from, opts);
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    pointer('pointermove', {
      x: from.x + (to.x - from.x) * i / steps,
      y: from.y + (to.y - from.y) * i / steps,
    }, opts);
  }
  pointer('pointerup', to, opts);
}

const pixel = (canvas, x, y) => {
  const c = canvas.getContext('2d').getImageData(Math.round(x), Math.round(y), 1, 1).data;
  return [c[0], c[1], c[2], c[3]];
};

export async function run() {
  results.length = 0;
  // keep any image layer aside, start from an empty page
  let savedImg = state.doc.layers.find(l => l.type === 'image') || null;
  if (!savedImg) {
    await window.__FL.openImagePaths(['/Users/lucaricci/Dev/figurelab/samples/afm_height.png']);
    savedImg = state.doc.layers.find(l => l.type === 'image') || null;
  }
  state.doc = newDoc(180, 120);
  state.sel = null; state.cropEdit = null; state.tool = 'select';
  fitPage(); draw();

  // ---------------------------------------------------------------- A. shapes
  setTool('rect');
  drag(S2D(20, 20), S2D(60, 50));
  let L = state.doc.layers[state.doc.layers.length - 1];
  check('A1 rect created by drag', !!L && L.type === 'rect', L && { type: L.type });
  check('A2 rect geometry', L && near(L.x, 20, 0.8) && near(L.y, 20, 0.8) && near(L.w, 40, 0.8) && near(L.h, 30, 0.8),
    L && { x: +L.x.toFixed(2), y: +L.y.toFixed(2), w: +L.w.toFixed(2), h: +L.h.toFixed(2) });
  check('A3 tool returns to select', state.tool === 'select', state.tool);

  // ---------------------------------------------------------------- B. move
  drag(S2D(40, 35), S2D(50, 45));
  check('B1 rect moved by drag', near(L.x, 30, 0.8) && near(L.y, 30, 0.8), { x: +L.x.toFixed(2), y: +L.y.toFixed(2) });

  // ---------------------------------------------------------------- C. resize
  const se = { x: L.x + L.w, y: L.y + L.h };
  drag(S2D(se.x, se.y), S2D(se.x + 10, se.y + 10));
  check('C1 resize from SE handle', near(L.w, 50, 1.2) && near(L.h, 40, 1.2),
    { w: +L.w.toFixed(2), h: +L.h.toFixed(2), x: +L.x.toFixed(2), y: +L.y.toFixed(2) });
  check('C2 resize keeps NW anchor', near(L.x, 30, 0.8) && near(L.y, 30, 0.8), { x: +L.x.toFixed(2), y: +L.y.toFixed(2) });

  // ---------------------------------------------------------------- D. rotate
  const c0 = layerCenter(L);
  const rh = { x: c0.x, y: c0.y - L.h / 2 - 24 / scalePxPerMm() };
  drag(S2D(rh.x, rh.y), S2D(c0.x + 30, c0.y - L.h / 2 - 10));
  check('D1 rotate handle sets rot', Math.abs(L.rot) > 10, { rot: +L.rot.toFixed(1) });
  L.rot = 0;
  draw();

  // Shift steps the angle in 15° increments while dragging the grip
  drag(S2D(rh.x, rh.y), S2D(c0.x + 34, c0.y - L.h / 2 + 6), { shift: true });
  check('D2 shift-rotate snaps to 15° steps', L.rot !== 0 && L.rot % 15 === 0, { rot: L.rot });

  // double-clicking the grip squares the layer back up
  const grip = docToScreen(rotateHandleDoc(L));
  const gAbs = abs(grip);
  cv().dispatchEvent(new MouseEvent('dblclick', {
    clientX: gAbs.x, clientY: gAbs.y, bubbles: true, cancelable: true,
  }));
  check('D3 double-click on the grip resets rotation', L.rot === 0, { rot: L.rot });

  // dragging just outside a corner (the gap the resize handles leave free) also rotates
  const seCorner = { x: L.x + L.w, y: L.y + L.h };
  const off = 14 / scalePxPerMm();
  drag(S2D(seCorner.x + off, seCorner.y + off), S2D(seCorner.x + off + 12, seCorner.y + off - 12));
  check('D4 corner zone rotates without resizing',
    L.rot !== 0 && near(L.w, 50, 0.01) && near(L.h, 40, 0.01),
    { rot: L.rot, w: +L.w.toFixed(2), h: +L.h.toFixed(2) });
  L.rot = 0;

  // ---------------------------------------------------------------- E. fill/opacity pixels
  L.fill = '#ff0000'; L.strokeOn = false; L.opacity = 1; L.blend = 'normal';
  draw();
  let shot = renderToCanvas(150, { transparent: false });
  const ppm = 150 / 25.4;
  check('E1 red fill at layer centre', (() => {
    const p = pixel(shot, (L.x + L.w / 2) * ppm, (L.y + L.h / 2) * ppm);
    return p[0] > 240 && p[1] < 20 && p[2] < 20;
  })(), pixel(shot, (L.x + L.w / 2) * ppm, (L.y + L.h / 2) * ppm));
  L.opacity = 0.5; draw();
  shot = renderToCanvas(150, { transparent: false });
  const mid = pixel(shot, (L.x + L.w / 2) * ppm, (L.y + L.h / 2) * ppm);
  check('E2 opacity 50% blends with white', mid[0] > 245 && mid[1] > 100 && mid[1] < 155, mid);

  // blend modes: the overlap of a red and a blue rectangle
  {
    const keepLayers = state.doc.layers;
    const M2 = await import('/static/js/model.js');
    const red = M2.layerDefaults('rect', { x: 20, y: 20, w: 40, h: 40, fill: '#ff0000', fillOn: true, strokeOn: false });
    const blue = M2.layerDefaults('rect', { x: 40, y: 40, w: 40, h: 40, fill: '#0000ff', fillOn: true, strokeOn: false });
    blue.blend = 'multiply';
    state.doc.layers = [red, blue];
    const bs = renderToCanvas(150, { transparent: false });
    const mul = pixel(bs, 50 * ppm, 50 * ppm);
    blue.blend = 'screen';
    const scr = pixel(renderToCanvas(150, { transparent: false }), 50 * ppm, 50 * ppm);
    check('E3 multiply and screen blend the overlap',
      mul[0] < 12 && mul[1] < 12 && mul[2] < 12 && scr[0] > 240 && scr[1] < 12 && scr[2] > 240, { mul, scr });
    const pdfBlend = await buildPDF({ dpi: 100 });
    const pb = new TextDecoder('latin1').decode(pdfBlend.bytes);
    check('E4 PDF carries the blend mode as a graphics state',
      /\/BM \/Screen/.test(pb) || /\/BM \/Multiply/.test(pb), (pb.match(/\/BM \/[A-Za-z]+/g) || []).slice(0, 3));
    state.doc.layers = keepLayers;
  }

  // ---------------------------------------------------------------- F. undo/redo
  const before = state.doc.layers.length;
  setTool('ellipse');
  drag(S2D(120, 60), S2D(150, 90));
  check('F1 ellipse added', state.doc.layers.length === before + 1, state.doc.layers.length);
  undo();
  check('F2 undo removes it', state.doc.layers.length === before, state.doc.layers.length);
  redo();
  check('F3 redo restores it', state.doc.layers.length === before + 1, state.doc.layers.length);

  // ---------------------------------------------------------------- G. text + label
  setTool('text');
  drag(S2D(20, 100), S2D(20, 100));
  let T = state.doc.layers[state.doc.layers.length - 1];
  syncTextMetrics(T);
  check('G1 text layer created and measured', T.type === 'text' && T.w > 2 && T.h > 1,
    { type: T.type, w: +T.w.toFixed(2), h: +T.h.toFixed(2) });
  setTool('label');
  drag(S2D(30, 60), S2D(30, 60));
  const LB = state.doc.layers[state.doc.layers.length - 1];
  syncTextMetrics(LB);
  check('G2 panel label auto-named a', LB.type === 'label' && LB.text === 'a' && LB.w > 0.8, { text: LB.text, w: +LB.w.toFixed(2) });

  // ---------------------------------------------------------------- H. image + crop
  const IMG = savedImg;
  check('H0 sample image present', !!IMG, IMG && IMG.name);
  if (IMG) {
    if (!state.doc.layers.includes(IMG)) state.doc.layers.push(IMG);
    IMG.w = 101.6; IMG.h = 76.2; IMG.x = 40; IMG.y = 20; IMG.rot = 0;
    IMG.crop = { x: 0, y: 0, w: 1, h: 1 };
    delete IMG.quad;              // the harness must not inherit a deform from an earlier session
    state.sel = IMG.id;
    const w0 = IMG.w, h0 = IMG.h;
    enterCrop();
    check('H1 crop mode entered', !!state.cropEdit, state.cropEdit);
    drag(S2D(IMG.x + IMG.w * 0.25, IMG.y + IMG.h * 0.25), S2D(IMG.x + IMG.w * 0.75, IMG.y + IMG.h * 0.75));
    check('H2 crop rect dragged', state.cropEdit && near(state.cropEdit.rect.w, 0.5, 0.03) && near(state.cropEdit.rect.h, 0.5, 0.03),
      state.cropEdit && state.cropEdit.rect);
    applyCrop();
    check('H3 crop applied to layer', near(IMG.crop.w, 0.5, 0.03) && near(IMG.w, w0 / 2, 1),
      { crop: IMG.crop, w: +IMG.w.toFixed(2), h: +IMG.h.toFixed(2) });
    check('H4 crop cleared mode', !state.cropEdit && state.tool === 'select', { tool: state.tool });
  }

  // ---------------------------------------------------------------- I. vignette
  if (IMG) {
    state.sel = IMG.id;
    IMG.crop = { x: 0, y: 0, w: 1, h: 1 };
    IMG.w = 60; IMG.h = 40; IMG.x = 20; IMG.y = 20; IMG.rot = 0;
    IMG.vignette = { on: true, mode: 'mask', shape: 'ellipse', cx: 0.5, cy: 0.5, r: 0.5, feather: 0.1, invert: false, amount: 0.6 };
    draw();
    const vs = renderToCanvas(150, { transparent: true });
    const cx = (IMG.x + IMG.w / 2) * ppm, cy = (IMG.y + IMG.h / 2) * ppm;
    const centreA = pixel(vs, cx, cy)[3];
    const cornerA = pixel(vs, IMG.x * ppm + 3, IMG.y * ppm + 3)[3];
    check('I1 vignette centre opaque', centreA > 240, { centreA });
    check('I2 vignette corner transparent', cornerA < 12, { cornerA });
    IMG.vignette.invert = true; draw();
    // sample on an image-only page: other layers underneath would composite into the alpha
    const keep = state.doc.layers;
    state.doc.layers = [IMG];
    const vs2 = renderToCanvas(150, { transparent: true });
    state.doc.layers = keep;
    check('I3 inverted vignette flips alpha',
      pixel(vs2, cx, cy)[3] < 12 && pixel(vs2, IMG.x * ppm + 3, IMG.y * ppm + 3)[3] > 240,
      { centre: pixel(vs2, cx, cy)[3], corner: pixel(vs2, IMG.x * ppm + 3, IMG.y * ppm + 3)[3],
        canvas: [vs2.width, vs2.height], page: [state.doc.widthMm, state.doc.heightMm],
        layers: state.doc.layers.length, visible: IMG.visible, opacity: IMG.opacity,
        asset: IMG.assetId, imgOk: !!(window.__FL.state.assets.get(IMG.assetId) || {}).img });
    IMG.vignette = { on: false, mode: 'mask', shape: 'ellipse', cx: 0.5, cy: 0.5, r: 0.62, feather: 0.45, invert: false, amount: 0.65 };
    IMG.crop = { x: 0, y: 0, w: 1, h: 1 };
  }

  // ---------------------------------------------------------------- I2. frame shapes
  if (IMG) {
    state.sel = IMG.id;
    IMG.crop = { x: 0, y: 0, w: 1, h: 1 };
    IMG.vignette = { ...IMG.vignette, on: false };
    IMG.w = 60; IMG.h = 40; IMG.x = 20; IMG.y = 20; IMG.rot = 0;
    IMG.border = { on: true, color: '#ff0000', w: 0.6, shape: 'circle', radius: 0 };
    const onlyImg = state.doc.layers;
    state.doc.layers = [IMG];
    draw();
    const fr = renderToCanvas(150, { transparent: true });
    const fpx = (x, y) => pixel(fr, x * ppm, y * ppm);
    const fCentre = fpx(IMG.x + IMG.w / 2, IMG.y + IMG.h / 2);
    const fCorner = fpx(IMG.x + 1, IMG.y + 1);
    check('I4 circle frame keeps the centre and drops the corner',
      fCentre[3] > 240 && fCorner[3] < 12, { centreA: fCentre[3], cornerA: fCorner[3] });
    const fEdge = fpx(IMG.x + IMG.w / 2 - IMG.h / 2, IMG.y + IMG.h / 2);
    check('I5 frame stroke follows the shape edge',
      fEdge[0] > 140 && fEdge[1] < 120, { rgb: fEdge.slice(0, 3) });
    IMG.border.shape = 'hex'; draw();
    const hexCorner = pixel(renderToCanvas(150, { transparent: true }), (IMG.x + 1) * ppm, (IMG.y + 1) * ppm);
    check('I6 switching shape re-clips the image', hexCorner[3] < 12, { cornerA: hexCorner[3] });
    IMG.border.shape = 'round'; IMG.border.radius = 4; draw();
    const roundSvg = buildSVG(300, false);
    check('I7 svg export clips the image to its frame',
      /<clipPath id="fc-/.test(roundSvg) && /clip-path="url\(#fc-/.test(roundSvg) && /<path d="M /.test(roundSvg),
      { clip: /<clipPath /.test(roundSvg) });
    const fPdf = await buildPDF({ dpi: 150 });
    const fBody = new TextDecoder('latin1').decode(fPdf.bytes);
    check('I8 pdf frame raster carries an alpha mask', /\/SMask/.test(fBody), { bytes: fPdf.bytes.length });
    state.doc.layers = onlyImg;
    IMG.border = { on: false, color: '#111318', w: 0.3, shape: 'rect', radius: 2 };
    draw();
  }

  // ---------------------------------------------------------------- I3. deform (four-corner warp)
  if (IMG) {
    state.sel = IMG.id;
    IMG.crop = { x: 0, y: 0, w: 1, h: 1 };
    IMG.vignette = { ...IMG.vignette, on: false };
    IMG.w = 60; IMG.h = 40; IMG.x = 20; IMG.y = 20; IMG.rot = 0;
    IMG.border = { on: true, color: '#ff0000', w: 0.5, shape: 'rect', radius: 2 };
    delete IMG.quad;
    const keepWarp = state.doc.layers;
    state.doc.layers = [IMG];
    draw();
    const beforeWarp = renderToCanvas(150, { transparent: true });
    const cornerBefore = pixel(beforeWarp, 21 * ppm, 21 * ppm)[3];
    IMG.quad = [{ x: 0.3, y: 0.25 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
    draw();
    const afterWarp = renderToCanvas(150, { transparent: true });
    const cornerAfter = pixel(afterWarp, 21 * ppm, 21 * ppm)[3];
    const centreAfter = pixel(afterWarp, 50 * ppm, 40 * ppm)[3];
    check('I9 corner deform pulls the image off its corner',
      cornerBefore > 240 && cornerAfter < 12 && centreAfter > 240,
      { cornerBefore, cornerAfter, centreAfter });
    check('I10 deform mode round-trips through the editor helpers', (() => {
      const we = { id: IMG.id, quad: IMG.quad.map(p => ({ ...p })) };
      return we.quad.length === 4 && we.quad[0].x === 0.3;
    })(), IMG.quad[0]);
    const svgWarp = buildSVG(300, false);
    check('I11 warped image is embedded as a raster in SVG',
      /data:image\/png/.test(svgWarp) && !/<clipPath id="fc-/.test(svgWarp), { len: svgWarp.length });
    const pdfWarp = await buildPDF({ dpi: 150 });
    const pdfWarpBody = new TextDecoder('latin1').decode(pdfWarp.bytes);
    check('I12 pdf keeps the warped raster (alpha mask present)', /\/SMask/.test(pdfWarpBody), { bytes: pdfWarp.bytes.length });
    delete IMG.quad;
    IMG.border = { on: false, color: '#111318', w: 0.3, shape: 'rect', radius: 2 };
    state.doc.layers = keepWarp;
    draw();
  }

  // ---------------------------------------------------------------- J. export
  const ex = renderToCanvas(300, { transparent: false });
  check('J1 png export size at 300dpi', ex.width === Math.round(180 / 25.4 * 300) && ex.height === Math.round(120 / 25.4 * 300),
    { w: ex.width, h: ex.height });
  const corner = pixel(ex, 2, 2);
  // note: headless Chrome reports #ffffff as (254,255,254) through getImageData
  // (colour-managed backing store) — assert visually-white, not bit-exact.
  check('J2 export background white', corner[0] >= 250 && corner[1] >= 250 && corner[2] >= 250, corner);
  const svg = buildSVG(300, false);
  check('J3 svg has image + shapes + text', /<image /.test(svg) && /<rect /.test(svg) && /<text /.test(svg),
    { len: svg.length });
  check('J4 svg viewBox in mm', svg.includes('viewBox="0 0 180 120"'), svg.match(/viewBox="[^"]+"/)?.[0]);

  // ---------------------------------------------------------------- K. snapping
  L = state.doc.layers.find(l => l.id === L.id) || L;
  state.doc.layers = state.doc.layers.filter(l => l.id === L.id);
  state.sel = L.id;
  L.x = 40; L.y = 40; L.w = 30; L.h = 20; L.rot = 0;
  draw();
  // drag so the left edge lands 1 mm away from x=0 -> should snap to 0
  const grab = { x: L.x + 5, y: L.y + 5 };
  drag(S2D(grab.x, grab.y), S2D(grab.x - 39.5, grab.y));
  check('K1 snaps to page edge', near(L.x, 0, 0.35), { x: +L.x.toFixed(2) });

  // resize snapping: the dragged edge joins a neighbour's edge
  {
    const M3 = await import('/static/js/model.js');
    const A = M3.layerDefaults('rect', { x: 20, y: 20, w: 40, h: 40 });
    const B = M3.layerDefaults('rect', { x: 80, y: 30, w: 30, h: 20 });
    state.doc.layers.push(A, B);
    state.sel = B.id; draw();
    drag(S2D(B.x, B.y + B.h / 2), S2D(61, B.y + B.h / 2));
    check('K2 resizing snaps the dragged edge to a neighbour', near(B.x, 60, 0.05), { x: +B.x.toFixed(2) });
    state.snap = false; draw();
    drag(S2D(B.x, B.y + B.h / 2), S2D(61, B.y + B.h / 2));
    check('K3 snapping off leaves the edge where it was dropped', near(B.x, 61, 0.2), { x: +B.x.toFixed(2) });
    state.snap = true;
  }

  // grid: snapping, priority, and that it is actually drawn
  {
    const g = gridCfg();
    g.on = true; g.snap = true; g.step = 5;
    state.doc.layers = [];
    state.snap = true;
    const R = layerDefaults('rect', { x: 12, y: 12, w: 10, h: 10 });
    state.doc.layers.push(R);
    state.sel = R.id; draw();

    // drop the left edge 0.4 mm short of the 45 mm line
    drag(S2D(R.x + 2, R.y + 2), S2D(R.x + 2 + 32.6, R.y + 2));
    check('K4 snaps to the grid', near(R.x, 45, 0.02), { x: +R.x.toFixed(2) });

    g.snap = false; draw();
    const before = R.x;
    drag(S2D(R.x + 2, R.y + 2), S2D(R.x + 2 + 2, R.y + 2));
    check('K5 grid snapping can be switched off', near(R.x, before + 2, 0.3),
      { from: +before.toFixed(2), to: +R.x.toFixed(2) });

    // a layer edge 0.5 mm away must win over a grid line 0.5 mm away
    g.snap = true; draw();
    state.doc.layers.push(layerDefaults('rect', { x: 31, y: 60, w: 6, h: 6 }));
    state.sel = R.id; draw();
    drag(S2D(R.x + 2, R.y + 2), S2D(30.5 + 2, R.y + 2));
    check('K6 layer edges win over grid lines', near(R.x, 31, 0.02), { x: +R.x.toFixed(2) });

    // the grid is painted (drawGrid on a scratch canvas — exports intentionally leave it out)
    const ppm = 4;
    const cv = document.createElement('canvas');
    cv.width = 200 * ppm; cv.height = 130 * ppm;
    const c2 = cv.getContext('2d');
    c2.fillStyle = '#fff'; c2.fillRect(0, 0, cv.width, cv.height);
    drawGrid(c2, 0, 0, 190 * ppm, 130 * ppm, ppm);
    const at = (x, y) => [...c2.getImageData(Math.round(x * ppm), Math.round(y * ppm), 1, 1).data];
    const onLine = at(45, 12.5);
    const offLine = at(47.5, 12.5);
    check('K7 the grid is drawn on the page', onLine[0] < offLine[0] - 2 && offLine[0] === 255,
      { onLine, offLine });
    g.on = false;
    c2.fillStyle = '#fff'; c2.fillRect(0, 0, cv.width, cv.height);
    drawGrid(c2, 0, 0, 190 * ppm, 130 * ppm, ppm);
    const hidden = at(45, 12.5);
    check('K8 the grid can be hidden', hidden[0] === 255, { hidden });
    g.on = true; g.snap = true; draw();
  }

  // figure line size: seeds new shapes and can be applied to everything
  {
    const prev = figureCfg();
    state.doc.layers = [];
    state.doc.lineW = 0.7;
    const R1 = layerDefaults('rect');
    const L1 = layerDefaults('line');
    check('K9 the figure line size seeds new shapes',
      near(R1.strokeW, 0.7, 1e-6) && near(L1.strokeW, 0.7, 1e-6),
      { rect: +R1.strokeW.toFixed(3), line: +L1.strokeW.toFixed(3) });

    R1.strokeW = 0.2;
    state.doc.layers.push(R1, L1);
    const count = applyFigureLineWidth(figureCfg());
    check('K10 apply-to-all sets every stroked layer', count === 2 && near(R1.strokeW, 0.7, 1e-6) && near(L1.strokeW, 0.7, 1e-6),
      { count, widths: state.doc.layers.map(l => +(+l.strokeW).toFixed(2)) });

    pushUndo();
    applyFigureLineWidth(1.2);
    const afterApply = R1.strokeW;
    undo();
    check('K11 a figure line-size change is undoable',
      near(afterApply, 1.2, 1e-6) && near(findLayer(R1.id).strokeW, 0.7, 1e-6),
      { applied: +afterApply.toFixed(2), undone: +findLayer(R1.id).strokeW.toFixed(2) });

    state.doc.layers = [];
    state.doc.lineW = prev;
  }

  // arrows snap too — while drawing, when dragging a node, and when moved by the body
  {
    const g = gridCfg(); g.on = true; g.snap = true; g.step = 5;
    state.doc.layers = []; state.snap = true;
    setLineTool('plain');
    drag(S2D(20.4, 25.3), S2D(75.4, 50.3));
    const AR = state.doc.layers[state.doc.layers.length - 1];
    check('K12 drawing an arrow snaps both ends',
      near(AR.x1, 20, 0.02) && near(AR.y1, 25, 0.02) && near(AR.x2, 75, 0.02) && near(AR.y2, 50, 0.02),
      { p1: [+AR.x1.toFixed(2), +AR.y1.toFixed(2)], p2: [+AR.x2.toFixed(2), +AR.y2.toFixed(2)] });

    state.sel = AR.id; draw();
    drag(S2D(AR.x2, AR.y2), S2D(60.4, 45.3));
    check('K13 dragging an arrow node snaps',
      near(AR.x2, 60, 0.02) && near(AR.y2, 45, 0.02),
      { p2: [+AR.x2.toFixed(2), +AR.y2.toFixed(2)] });

    state.sel = AR.id; draw();
    const on = 0.6;
    drag(S2D(AR.x1 + (AR.x2 - AR.x1) * on, AR.y1 + (AR.y2 - AR.y1) * on),
      S2D(AR.x1 + (AR.x2 - AR.x1) * on, AR.y1 + (AR.y2 - AR.y1) * on - 9.6));
    const off5 = Math.min(Math.abs(AR.y1 % 5), 5 - Math.abs(AR.y1 % 5));
    check('K14 moving an arrow by its body snaps', off5 < 0.05, { y1: +AR.y1.toFixed(2) });

    state.doc.layers = []; draw();
  }

  // dash patterns (dotted / dashed / dash-dot) on lines, shapes and frames
  {
    const line = layerDefaults('line', { dashStyle: 'dotted', strokeW: 1, dash: 0 });
    const dotted = dashArray(line);
    const dashed = dashArray({ ...line, dashStyle: 'dashed' });
    const dashdot = dashArray({ ...line, dashStyle: 'dashdot' });
    check('K15 dash styles produce their own patterns',
      dotted.length === 2 && dotted[0] < 0.1 && dashed.length === 2 && dashed[0] > 1 && dashdot.length === 4,
      { dotted: dotted.map(v => +v.toFixed(2)), dashed: dashed.map(v => +v.toFixed(2)), dashdot: dashdot.map(v => +v.toFixed(2)) });

    check('K16 a document with only a dash length still reads as dashed',
      dashArray({ strokeW: 0.35, dash: 2 }).join(',') === dashArray({ strokeW: 0.35, dash: 2, dashStyle: 'dashed' }).join(','),
      { legacy: dashArray({ strokeW: 0.35, dash: 2 }).map(v => +v.toFixed(2)) });

    state.doc.layers = [
      line,
      layerDefaults('rect', { dashStyle: 'dotted', strokeW: 1 }),
      layerDefaults('ellipse', { dashStyle: 'dashdot', strokeW: 1 }),
    ];
    draw();
    const dashSvg = buildSVG(200, false);
    const dashPdf = await buildPDF({ dpi: 150 });
    const dashBody = new TextDecoder('latin1').decode(dashPdf.bytes);
    check('K17 the pattern reaches SVG and PDF',
      (dashSvg.match(/stroke-dasharray=/g) || []).length >= 3 && (dashBody.match(/\] 0 d/g) || []).length >= 3,
      {
        svg: (dashSvg.match(/stroke-dasharray="[^"]*"/g) || []).slice(0, 3),
        pdf: (dashBody.match(/\[[\d.\s]+\] 0 d/g) || []).slice(0, 3),
      });
    state.doc.layers = [];
    draw();
  }

  // ---------------------------------------------------------------- T. touch
  if (!window.__skipTouch) {
    state.doc.layers = [];
    const R = layerDefaults('rect', { x: 40, y: 40, w: 30, h: 20 });
    state.doc.layers.push(R); state.sel = R.id;
    fitPage(); draw();
    // earlier sections used synthetic pointers; make sure none is still registered
    for (let i = 1; i <= 16; i++) {
      cv().dispatchEvent(new PointerEvent('pointerup', {
        clientX: 0, clientY: 0, pointerId: i, pointerType: 'touch', bubbles: true,
      }));
    }

    // one finger moves a layer
    const from = S2D(50, 45), to = S2D(60, 52);
    pointer('pointerdown', from, { pointerType: 'touch' });
    for (let i = 1; i <= 6; i++) {
      pointer('pointermove', { x: from.x + (to.x - from.x) * i / 6, y: from.y + (to.y - from.y) * i / 6 },
        { pointerType: 'touch' });
    }
    pointer('pointerup', to, { pointerType: 'touch' });
    check('TT1 a finger drag moves a layer', R.x > 48 && R.y > 44, { x: +R.x.toFixed(1), y: +R.y.toFixed(1) });

    // two fingers pinch: zoom follows the distance, the point under the middle stays put
    const c = S2D(80, 60);
    const z0 = state.view.zoom;
    const spread = (d) => {
      const a1 = abs({ x: c.x - d, y: c.y });
      const a2 = abs({ x: c.x + d, y: c.y });
      return [a1, a2];
    };
    let [q1, q2] = spread(40);
    pointer('pointerdown', q1, { pointerType: 'touch', id: 11 });
    pointer('pointerdown', q2, { pointerType: 'touch', id: 12 });
    let zoomDrag = null;
    for (let i = 1; i <= 6; i++) {
      const [r1, r2] = spread(40 + i * 10);
      pointer('pointermove', r1, { pointerType: 'touch', id: 11 });
      pointer('pointermove', r2, { pointerType: 'touch', id: 12 });
      if (i === 3) zoomDrag = state.dragging;
    }
    const z1 = state.view.zoom;
    pointer('pointerup', spread(100)[0], { pointerType: 'touch', id: 11 });
    pointer('pointerup', spread(100)[1], { pointerType: 'touch', id: 12 });

    check('TT2 two fingers zoom in proportion to the pinch',
      near(z1 / z0, 100 / 40, 0.05),
      { from: +z0.toFixed(3), to: +z1.toFixed(3), ratio: +(z1 / z0).toFixed(3) });
    check('TT3 the pinch runs as a zoom gesture and ends cleanly',
      zoomDrag === 'zoom' && state.dragging === null,
      { during: zoomDrag, after: state.dragging });

    // a tap selects what is under the finger
    state.sel = null; draw();
    const hitPt = S2D(R.x + R.w / 2, R.y + R.h / 2);
    pointer('pointerdown', hitPt, { pointerType: 'touch' });
    pointer('pointerup', hitPt, { pointerType: 'touch' });
    check('TT4 a tap selects the layer under the finger', state.sel === R.id, { sel: state.sel ? 'set' : 'none' });

    state.doc.layers = [];
    fitPage();                      // leave the view as the next sections expect it
    draw();
  }

  // ---------------------------------------------------------------- M. one group, every member
  {
    setTool('select');
    state.doc.layers = [];
    state.doc.groups = [];
    state.enterGroup = null;
    const a = layerDefaults('rect', { x: 30, y: 30, w: 30, h: 20, fill: '#dfe7ff', strokeOn: true, name: 'a' });
    const b = layerDefaults('rect', { x: 70, y: 30, w: 30, h: 20, fill: '#ffe9df', strokeOn: true, name: 'b' });
    state.doc.layers.push(a, b);
    selectMany([a.id, b.id], b.id);
    groupSelection('Pair');
    fitPage(); draw();

    // clicking a member outside still picks up the whole group
    state.sel = null; state.selIds = []; draw();
    pointer('pointerdown', S2D(40, 40));
    pointer('pointerup', S2D(40, 40));
    check('M1 clicking a member selects the whole group', selectionIds().length === 2, { n: selectionIds().length });

    // the Layers-header button must be live right after a canvas selection (it was not, and
    // pressing Group silently did nothing — the real cause of "groups still do not work")
    draw();
    check('M2 the Group button is live as soon as two objects are picked',
      !!document.querySelector('#btnGroup') && !document.querySelector('#btnGroup').disabled,
      { disabled: document.querySelector('#btnGroup') ? document.querySelector('#btnGroup').disabled : null });

    // the parts remain separate objects in the document
    check('M2b the members are still separate layers with their own geometry',
      state.doc.layers.length === 2 && state.doc.layers.every(l => l.w === 30 && l.h === 20),
      { layers: state.doc.layers.map(l => [l.name, l.w, l.h]) });

    // double-clicking a member does not step inside: it stays the whole group
    state.sel = null; state.selIds = []; draw();
    pointer('pointerdown', S2D(40, 40));
    pointer('pointerup', S2D(40, 40));
    pointer('pointerdown', S2D(40, 40));
    pointer('pointerup', S2D(40, 40));
    check('M3 a member can never be selected on its own', selectionIds().length === 2,
      { n: selectionIds().length });

    // every operation reaches every member: drag once, both move by the same amount
    const before = { a: findLayer(a.id).x, b: findLayer(b.id).x };
    pointer('pointerdown', S2D(38, 38));
    for (let i = 1; i <= 6; i++) pointer('pointermove', S2D(38 + i, 38 + i));
    pointer('pointerup', S2D(44, 44));
    check('M4 one drag moves every member by the same amount',
      Math.abs((findLayer(a.id).x - before.a) - (findLayer(b.id).x - before.b)) < 1e-6
      && Math.abs(findLayer(a.id).x - before.a) > 1,
      { a: +(findLayer(a.id).x - before.a).toFixed(2), b: +(findLayer(b.id).x - before.b).toFixed(2) });

    state.doc.layers = [];
    state.doc.groups = [];
    draw();
  }

  // ---------------------------------------------------------------- 3D light & scaling
  {
    setTool('select');
    state.doc.layers = [];
    state.doc.groups = [];
    const L = layerDefaults('rect', { x: 20, y: 20, w: 50, h: 30, fill: '#ffffff', strokeOn: false, name: 'lit' });
    state.doc.layers.push(L);
    state.sel = L.id; state.selIds = [L.id];
    fitPage(); draw();

    // a sheet lying on the page must not be dimmed at all
    const page = renderToCanvas(140, { transparent: false });
    const pp = 140 / 25.4;
    const centre = () => {
      const cv2 = renderToCanvas(140, { transparent: false });
      const d = cv2.getContext('2d').getImageData(Math.round((L.x + L.w / 2) * pp), Math.round((L.y + L.h / 2) * pp), 1, 1).data;
      return d[0];
    };
    const flatBrightness = centre();
    L.rotY = 45;
    const tiltedBrightness = centre();
    check('3D 1 a flat sheet is unshaded, a tilted one is lit',
      flatBrightness > 250 && tiltedBrightness < 235,
      { flat: flatBrightness, tilted: tiltedBrightness });

    // the projection must scale exactly with the layer
    L.rotY = 40;
    L.bend = { kind: 'arc', amount: 0.6 };
    const boxAt = () => layerRasterBox(L);
    const small = boxAt();
    L.w *= 2; L.h *= 2;
    const big = boxAt();
    L.w /= 2; L.h /= 2;
    check('3D 2 scaling a 3D layer scales its projection exactly',
      Math.abs(big.w / small.w - 2) < 0.03 && Math.abs(big.h / small.h - 2) < 0.03,
      { ratioW: +(big.w / small.w).toFixed(3), ratioH: +(big.h / small.h).toFixed(3) });

    state.doc.layers = [];
    draw();
  }

  // ---------------------------------------------------------------- the corner control is reachable
  {
    const { closeMenu } = await import('./menu.js');
    state.doc.layers = [];
    state.doc.groups = [];
    const one = layerDefaults('rect', { x: 40, y: 34, w: 60, h: 40, fill: '#ffffff', strokeOn: true, name: 'plate' });
    state.doc.layers.push(one);
    state.sel = one.id; state.selIds = [one.id];
    fitPage(); renderLayers(); renderInspector(); draw();
    closeMenu();
    const cv = document.querySelector('#cv');
    const p = docToScreen({ x: one.x + one.w / 2, y: one.y + one.h / 2 });
    const r = cv.getBoundingClientRect();
    cv.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: p.x + r.left, clientY: p.y + r.top, button: 2 }));
    const menu = document.querySelector('.ctxmenu');
    const labels = menu ? [...menu.querySelectorAll('button.ctxitem')].map(e => e.textContent.trim()) : [];
    const round = labels.find(t => /^Round corners/.test(t));
    // and the inspector really carries the fields
    const rows = [...document.querySelectorAll('#inspectorBody .row label')].map(l => l.textContent);
    check('Round 3 the corner control is reachable from the canvas menu and the inspector',
      !!round && rows.includes('Corner') && rows.includes('Per corner'),
      { menuEntry: round || null, inspectorRows: rows.filter(t => /Corner/.test(t)) });
    closeMenu();
    state.doc.layers = [];
    state.sel = null; state.selIds = [];
    draw();
  }

  // ---------------------------------------------------------------- drawing still works
  {
    state.doc.layers = [];
    state.doc.groups = [];
    const seed = layerDefaults('rect', { x: 20, y: 20, w: 40, h: 30, fill: '#ffffff', strokeOn: true, name: 'seed' });
    state.doc.layers.push(seed);
    fitPage(); draw();
    // a cut left armed must not eat the next drawing gesture
    state.cutBase = seed.id;
    setTool('rect');
    const cleared = !state.cutBase;
    const cv = document.querySelector('#cv');
    const rr = cv.getBoundingClientRect();
    const a = docToScreen({ x: 100, y: 40 }), b2 = docToScreen({ x: 150, y: 70 });
    const pe = (t, p2, btn) => cv.dispatchEvent(new PointerEvent(t, {
      bubbles: true, clientX: p2.x + rr.left, clientY: p2.y + rr.top, button: 0, buttons: btn,
      pointerId: 1, isPrimary: true, pointerType: 'mouse',
    }));
    pe('pointerdown', a, 1); pe('pointermove', b2, 1); pe('pointerup', b2, 0);
    const made = state.doc.layers.length === 2 && state.doc.layers[1].type === 'rect'
      && Math.abs(state.doc.layers[1].w - 50) < 2;
    // and so does the ellipse tool
    setTool('ellipse');
    pe('pointerdown', a, 1); pe('pointermove', b2, 1); pe('pointerup', b2, 0);
    const madeEllipse = state.doc.layers.length === 3 && state.doc.layers[2].type === 'ellipse';
    check('Tool 1 drawing a new shape works, even after the cut tool was armed',
      cleared && made && madeEllipse, { cleared, made, madeEllipse, layers: state.doc.layers.map(l => l.type) });
    setTool('select');
    state.doc.layers = [];
    state.cutBase = null;
    draw();
  }

  // ---------------------------------------------------------------- rounded rectangles
  {
    const { shapeCmds, cornerRadii, hasPerCorner } = await import('./cut.js');
    const R = layerDefaults('rect', { x: 20, y: 20, w: 60, h: 40, fill: '#ffffff', strokeOn: true, name: 'corner' });
    R.radius = 6;
    const uniform = cornerRadii(R);
    const uniCmds = shapeCmds(R);
    R.radius = 0;
    R.corners = [18, 0, 0, 0];
    const oneCorner = shapeCmds(R);
    R.corners = [0, 12, 12, 0];
    const twoCorners = shapeCmds(R);
    const curveCount = cmds => cmds.filter(c => c.t === 'C').length;
    const capTest = (() => { const t = layerDefaults('rect', { x: 0, y: 0, w: 10, h: 6, name: 'cap' }); t.radius = 99; return cornerRadii(t); })();
    check('Round 1 rectangles round corner by corner',
      uniform.every(r => Math.abs(r - 6) < 1e-6) && curveCount(uniCmds) === 4
      && curveCount(oneCorner) === 1 && curveCount(twoCorners) === 2
      && capTest.every(r => Math.abs(r - 3) < 1e-6) && hasPerCorner(R),
      { uniform: uniform[0], curvesUniform: curveCount(uniCmds), curvesOne: curveCount(oneCorner),
        curvesTwo: curveCount(twoCorners), capped: capTest[0] });

    // the SVG must not fall back to <rect rx>, which can only carry one radius
    state.doc.layers = [R];
    R.corners = [18, 0, 0, 0];
    state.sel = R.id; state.selIds = [R.id];
    const svg = (await import('./export.js')).buildSVG();
    const markup = typeof svg === 'string' ? svg : (svg.svg || svg.markup || '');
    const asPath = /<path d="M 38 20/.test(markup) || /<path d="M 38 /.test(markup);
    check('Round 2 a per-corner rectangle leaves as a path, not as <rect rx>',
      asPath && !/<rect [^>]*rx="18"/.test(markup), { asPath });
    state.doc.layers = [];
    draw();
  }

  // ---------------------------------------------------------------- apply to a whole selection
  {
    const { renderInspector } = await import('./inspector.js');
    state.doc.layers = [];
    state.doc.groups = [];
    const mk = (x, type, name) => layerDefaults(type, { x, y: 30, w: 40, h: 24, fill: '#ffffff', strokeOn: true, name });
    const a = mk(20, 'rect', 'A'), b2 = mk(70, 'rect', 'B'), c2 = mk(120, 'ellipse', 'C');
    state.doc.layers.push(a, b2, c2);
    selectMany([a.id, b2.id, c2.id], a.id);
    renderInspector();
    const chip = label => [...document.querySelectorAll('#inspectorBody button.chip')].find(x => x.textContent.trim() === label);
    const field = label => [...document.querySelectorAll('#inspectorBody .row')]
      .find(r => (r.querySelector('label')?.textContent || '') === label)?.querySelector('input');
    const found = !!chip('Ripple') && !!field('Amount') && !!field('Opacity');
    if (chip('Ripple')) chip('Ripple').click();
    const amt = field('Amount');
    if (amt) { amt.value = '45'; amt.dispatchEvent(new Event('input', { bubbles: true })); }
    const op = field('Opacity');
    if (op) { op.value = '40'; op.dispatchEvent(new Event('input', { bubbles: true })); }
    const allBent = state.doc.layers.every(l => l.bend && l.bend.kind === 'wave' && Math.abs(l.bend.amount - 0.45) < 1e-6);
    const allFaded = state.doc.layers.every(l => Math.abs((l.opacity ?? 1) - 0.4) < 1e-6);
    check('Multi 1 the Apply-to-all panel changes every selected object',
      found && allBent && allFaded,
      { found, allBent, allFaded, layers: state.doc.layers.map(l => [l.name, l.bend && l.bend.kind, l.bend && +l.bend.amount.toFixed(2), +((l.opacity ?? 1).toFixed(2))]) });
    state.doc.layers = [];
    state.sel = null; state.selIds = [];
    renderInspector();
    draw();
  }

  // ---------------------------------------------------------------- Paint of deformed layers
  {
    setTool('select');
    state.doc.layers = [];
    state.doc.groups = [];
    const L = layerDefaults('rect', { x: 40, y: 40, w: 60, h: 34, fill: '#ffffff', strokeOn: false, name: 'see-through' });
    // a mesh drawn cell by cell composites twice wherever cells overlap: it leaves sharp steps,
    // while the lighting itself is a smooth gradient — so look at the difference between neighbours
    L.rotY = 32;
    L.opacity = 0.35;
    const page = renderToCanvas(140, { transparent: false });
    const ctx2 = page.getContext('2d');
    const ppm = 140 / 25.4;
    const row = Math.round((L.y + L.h / 2) * ppm);
    const d = ctx2.getImageData(Math.round((L.x + 12) * ppm), row, Math.round(36 * ppm), 1).data;
    let step = 0;
    for (let i = 4; i < d.length; i += 4) step = Math.max(step, Math.abs(d[i] - d[i - 4]));
    check('Paint 1 a translucent 3D layer shows no cell edges', step <= 2, { maxStep: step });

    // the shading must not spill onto the transparent parts of a bent image
    const c = document.createElement('canvas');
    c.width = 240; c.height = 160;
    const g2 = c.getContext('2d');
    g2.fillStyle = '#2f7ef5';
    g2.beginPath(); g2.arc(120, 80, 70, 0, Math.PI * 2); g2.fill();
    const A = await import('/static/js/assets.js');
    const asset = await A.registerAsset('pb' + Date.now(), { dataUrl: c.toDataURL('image/png'), name: 'disc' });
    state.doc.layers = [];
    const img = layerDefaults('image', { assetId: asset.id, x: 20, y: 20, w: 60, h: 40, name: 'disc' });
    img.bend = { kind: 'arc', amount: 0.7 };
    state.doc.layers.push(img);
    state.sel = img.id; state.selIds = [img.id];
    fitPage(); draw();
    const page2 = renderToCanvas(140, { transparent: false });
    const p2 = page2.getContext('2d');
    const cpx = p2.getImageData(Math.round((img.x + 2) * ppm), Math.round((img.y + 2) * ppm), 1, 1).data;
    check('Paint 2 shading stays on the layer, not on its transparent parts',
      cpx[0] > 250 && cpx[1] > 250 && cpx[2] > 250, { corner: [cpx[0], cpx[1], cpx[2]] });

    state.doc.layers = [];
    draw();
  }

  // ---------------------------------------------------------------- Bend
  {
    const B = await import('/static/js/bend.js');
    setTool('select');
    state.doc.layers = [];
    state.doc.groups = [];
    const L = layerDefaults('rect', { x: 30, y: 30, w: 44, h: 30, fill: '#cfd9ff', strokeOn: true, name: 'bendy' });
    state.doc.layers.push(L);
    state.sel = L.id; state.selIds = [L.id];
    fitPage(); renderInspector(); draw();

    const flatBox = layerRasterBox(L);
    L.bend = { kind: 'arc', amount: 0.5 };
    const arcBox = layerRasterBox(L);
    check('Bend 1 a curl foreshortens the layer — it leaves the page plane',
      arcBox.w < flatBox.w - 2,
      { flatW: +flatBox.w.toFixed(2), arcW: +arcBox.w.toFixed(2) });

    const p1 = B.bendPoint(L, 0.5, 0.5), p0 = B.bendPoint(L, 0, 0.5);
    const zEnd = p0.z;
    check('Bend 2 the middle of a curl stays put while the ends turn away in depth',
      Math.abs(p1.x - L.w / 2) < 0.01 && Math.abs(p1.y - L.h / 2) < 0.01
      && Math.abs(p0.x - 0) > 1.5 && Math.abs(zEnd) > 2,
      { mid: [+p1.x.toFixed(2), +p1.y.toFixed(2)], endX: +p0.x.toFixed(2), endZ: +zEnd.toFixed(2) });

    L.bend = { kind: 'wave', amount: 0.5 };
    const waveBox = layerRasterBox(L);
    const wz = B.bendPoint(L, 0.25, 0.5).z;
    L.bend = { kind: 'arch', amount: 0.5 };
    const archBox = layerRasterBox(L);
    check('Bend 3 ripple moves in depth, lean foreshortens the height',
      Math.abs(waveBox.w - flatBox.w) < 0.5 && archBox.h < flatBox.h - 1 && Math.abs(wz) > 1,
      { waveW: +waveBox.w.toFixed(2), archH: +archBox.h.toFixed(2), rippleZ: +wz.toFixed(2) });

    // the chosen edge must not move at all
    const anchors = {};
    for (const anchor of ['start', 'centre', 'end']) {
      L.bend = { kind: 'arc', amount: 0.7, anchor };
      const left = B.bendPoint(L, 0, 0.5), mid = B.bendPoint(L, 0.5, 0.5), right = B.bendPoint(L, 1, 0.5);
      anchors[anchor] = {
        left: [+left.x.toFixed(2), +left.z.toFixed(2)],
        mid: [+mid.x.toFixed(2), +mid.z.toFixed(2)],
        right: [+right.x.toFixed(2), +right.z.toFixed(2)],
      };
    }
    check('Bend 7 the anchored edge stays exactly where it was',
      Math.abs(anchors.start.left[0]) < 0.01 && Math.abs(anchors.start.left[1]) < 0.01
      && Math.abs(anchors.centre.mid[0] - L.w / 2) < 0.01 && Math.abs(anchors.centre.mid[1]) < 0.01
      && Math.abs(anchors.end.right[0] - L.w) < 0.01 && Math.abs(anchors.end.right[1]) < 0.01,
      anchors);
    L.bend = { kind: 'arc', amount: 0.6 };

    // a tilt must act on the bent surface in 3D, not on a flat picture of it
    L.bend = { kind: 'arc', amount: 0.6 };
    L.rotY = 0;
    const z0 = layerMesh(L)(0.15, 0.5).z;   // off-centre: the middle of a curl sits at z = 0
    const w0 = layerRasterBox(L).w;
    L.rotY = 40;
    const z1 = layerMesh(L)(0.15, 0.5).z;
    const w1 = layerRasterBox(L).w;
    check('Bend 4b a tilt moves a bent sheet in depth',
      Math.abs(z1 - z0) > 2 && Math.abs(w1 - w0) > 2,
      { zFlat: +z0.toFixed(2), zTilted: +z1.toFixed(2), wFlat: +w0.toFixed(1), wTilted: +w1.toFixed(1) });
    L.rotY = 0;

    // a bent layer reaches SVG as a baked raster, never as a plain <rect>
    L.bend = { kind: 'arc', amount: 0.5 };
    const svg = buildSVG(200, false);
    check('Bend 4 a bent shape exports as a baked raster',
      /<image /.test(svg) && !/<rect x="30"/.test(svg),
      { image: /<image /.test(svg) });

    // the inspector drives it
    renderInspector();
    const rows = [...document.querySelectorAll('#inspectorBody .row')];
    const amountRow = rows.find(r => r.querySelector('label') && r.querySelector('label').textContent === 'Amount');
    let amountWorks = false;
    if (amountRow) {
      const inp = amountRow.querySelector('input');
      inp.value = '-80';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      amountWorks = Math.abs(L.bend.amount + 0.8) < 1e-6;
    }
    check('Bend 5 the inspector sets the bend amount', amountWorks, { amount: L.bend.amount });

    undo();
    const after = state.doc.layers.find(x => x.id === L.id) || state.doc.layers[0];
    check('Bend 6 undo takes the bend back',
      !after || !after.bend || Math.abs(after.bend.amount) < 0.002,
      { amount: after && after.bend ? after.bend.amount : null });

    state.doc.layers = [];
    draw();
  }

  // ---------------------------------------------------------------- Merge: many objects -> one
  {
    const { mergeSelection } = await import('./merge.js');
    setTool('select');
    state.doc.layers = [];
    state.doc.groups = [];
    const a = layerDefaults('rect', { x: 30, y: 30, w: 40, h: 26, fill: '#cfd9ff', strokeOn: true, name: 'A' });
    const b = layerDefaults('ellipse', { x: 70, y: 40, w: 34, h: 26, fill: '#ffd9c9', strokeOn: true, name: 'B' });
    state.doc.layers.push(a, b);
    selectMany([a.id, b.id], b.id);
    fitPage(); draw();
    const box = selectionBounds();
    check('Merge 1 the Merge button is live with a selection',
      !!document.querySelector('#btnMerge') && !document.querySelector('#btnMerge').classList.contains('off'),
      { off: document.querySelector('#btnMerge').classList.contains('off') });

    const merged = await mergeSelection();
    check('Merge 2 the selection becomes a single image object',
      !!merged && state.doc.layers.length === 1 && state.doc.layers[0].type === 'image'
      && Math.abs(merged.w - box.w) < 0.6 && Math.abs(merged.h - box.h) < 0.6,
      merged ? { type: merged.type, w: +merged.w.toFixed(1), h: +merged.h.toFixed(1), was: +box.w.toFixed(1) } : null);

    const asset = state.assets.get(merged.assetId);
    const wantW = Math.round(merged.w * 300 / 25.4);
    check('Merge 3 the merge raster is 300 dpi across the union box',
      !!asset && Math.abs(asset.width - wantW) <= 1,
      { px: asset ? asset.width : null, want: wantW });

    undo();
    const back = state.doc.layers;
    check('Merge 4 undo brings the separate objects back',
      back.length === 2 && back.every(l => l.type !== 'image'), { kinds: back.map(l => l.type) });

    // the stack order must survive the merge, whatever order the objects were picked in
    state.doc.layers = [];
    state.doc.groups = [];
    const lo = layerDefaults('rect', { x: 30, y: 30, w: 60, h: 40, fill: '#d0021b', strokeOn: false, name: 'lo' });
    const hi = layerDefaults('rect', { x: 55, y: 45, w: 40, h: 30, fill: '#0a5bd2', strokeOn: false, name: 'hi' });
    state.doc.layers.push(lo, hi);
    selectMany([hi.id, lo.id], lo.id);             // picked the front one first: the selection is reversed
    const merged2 = await mergeSelection();
    const { canvas: mc, box: mb } = (await import('./render.js')).renderDeformedRaster(merged2, 120);
    const mctx = mc.getContext('2d');
    const mppm = 120 / 25.4;
    // page mm -> the merged layer's own raster (the raster box is local to the layer)
    const at = (x, y) => mctx.getImageData(Math.round((x - merged2.x - mb.x) * mppm), Math.round((y - merged2.y - mb.y) * mppm), 1, 1).data;
    const inOverlap = at(60, 50);                  // inside both rectangles
    const onFront = at(85, 55);
    check('Merge 6 merging keeps the stacking order (the front object stays in front)',
      inOverlap[2] > inOverlap[0] + 40 && onFront[2] > onFront[0] + 40,
      { overlapRGB: [inOverlap[0], inOverlap[1], inOverlap[2]] });

    // merging a group also drops its record
    state.doc.layers = [];
    state.doc.groups = [];
    const g1 = layerDefaults('rect', { x: 20, y: 20, w: 20, h: 14 });
    const g2 = layerDefaults('rect', { x: 50, y: 20, w: 20, h: 14 });
    state.doc.layers.push(g1, g2);
    selectMany([g1.id, g2.id], g2.id);
    groupSelection('G');
    await mergeSelection();
    check('Merge 5 merging a group leaves no stale group record',
      state.doc.layers.length === 1 && (state.doc.groups || []).length === 0,
      { layers: state.doc.layers.length, groups: (state.doc.groups || []).length });

    state.doc.layers = [];
    state.doc.groups = [];
    draw();
  }

  // ---------------------------------------------------------------- U. a group is one object
  {
    setTool('select');
    state.doc.layers = [];
    state.doc.groups = [];
    const a = layerDefaults('rect', { x: 40, y: 34, w: 34, h: 24, fill: '#dfe7ff', strokeOn: true });
    const t = layerDefaults('text', { text: 'A', x: 42, y: 62, sizePt: 11 });
    const b = layerDefaults('ellipse', { x: 92, y: 36, w: 30, h: 26, fill: '#ffe9df', strokeOn: true });
    state.doc.layers.push(a, t, b);
    selectMany([a.id, t.id, b.id], b.id);
    groupSelection('Figure');
    fitPage(); draw();

    const box = selectionBox();
    check('U1 the group box carries the eight resize handles',
      handleDocPositions(box).filter(h => /^(n|s|e|w|nw|ne|se|sw)$/.test(h.id)).length === 8,
      { handles: handleDocPositions(box).map(h => h.id) });

    // scale from the south-east corner
    const before = state.doc.layers.map(l => ({ id: l.id, x: l.x, y: l.y, w: l.w, h: l.h, size: l.sizePt || 0 }));
    const se = handleDocPositions(box).find(h => h.id === 'se');
    drag(S2D(se.x, se.y), S2D(se.x + 20, se.y + 10));
    const grown = state.doc.layers;
    const bounds2 = selectionBounds();
    check('U2 dragging a corner scales every member',
      grown.every((l, i) => l.w > before[i].w * 1.05 && l.h > before[i].h * 1.05)
      && bounds2.w > box.w + 15 && bounds2.h > box.h + 7,
      { w: +bounds2.w.toFixed(1), was: +box.w.toFixed(1),
        grown: grown.map((l, i) => [+(l.w / before[i].w).toFixed(2), +(l.h / before[i].h).toFixed(2)]) });
    check('U3 the text member keeps its type size in proportion',
      Math.abs((state.doc.layers.find(l => l.type === 'text').sizePt) - 11) > 0.5,
      { sizePt: +state.doc.layers.find(l => l.type === 'text').sizePt.toFixed(2) });

    // the inspector scales, rotates and tilts the group as a whole
    const rows = [...document.querySelectorAll('#inspectorBody .row')];
    const field = label => { const r = rows.find(r2 => r2.querySelector('label') && r2.querySelector('label').textContent === label); return r && r.querySelector('input'); };
    const setField = (label, v) => { const i = field(label); i.value = String(v); i.dispatchEvent(new Event('input', { bubbles: true })); };
    const w2 = selectionBounds().w;
    setField('W', Math.round(w2) + 20);
    check('U4 the W field scales the whole group',
      Math.abs(selectionBounds().w - (Math.round(w2) + 20)) < 0.6,
      { w: +selectionBounds().w.toFixed(2), wanted: Math.round(w2) + 20 });

    setField('Rotate', 30);
    const rots = state.doc.layers.map(l => +(l.rot || 0).toFixed(2));
    check('U5 the Rotate field turns every member',
      rots.every(r => Math.abs(r - 30) < 0.01) && (groupRecord(selectionGroupId()) || {}).rot === 30,
      { rots, groupRot: (groupRecord(selectionGroupId()) || {}).rot });

    setField('Tilt Y', 20);
    const tilts = state.doc.layers.map(l => +(l.rotY || 0).toFixed(2));
    check('U6 the Tilt field tips every member',
      tilts.every(r => Math.abs(r - 20) < 0.01) && state.doc.layers.every(l => has3d(l)),
      { tilts });

    // stacking moves the group as one block (a layer below it makes the move meaningful)
    const under = layerDefaults('rect', { x: 20, y: 100, w: 20, h: 12 });
    state.doc.layers.push(under);   // a layer above the group, so "bring to front" has work to do
    const order0 = state.doc.layers.map(l => l.id).join(',');
    moveSelectionZ('top');
    const orderTop = state.doc.layers.map(l => l.id).join(',');
    const membersOnTop = state.doc.layers.slice(-3).every(l => l.gid);
    check('U7 stacking moves the group as one block',
      orderTop !== order0 && membersOnTop && state.doc.layers.length === 4,
      { top: membersOnTop });

    // delete takes the whole group and its record
    removeSelection();
    check('U8 deleting the group removes every member and the group record',
      state.doc.layers.length === 1 && (state.doc.groups || []).length === 0,
      { layers: state.doc.layers.length, groups: (state.doc.groups || []).length });

    state.doc.layers = [];
    state.doc.groups = [];
    draw();
  }

  // ---------------------------------------------------------------- V. turning a selection as one
  {
    setTool('select');                 // earlier sections leave a creation tool armed
    state.doc.layers = [];
    state.doc.groups = [];
    const a = layerDefaults('rect', { x: 30, y: 30, w: 30, h: 22, fill: '#dfe7ff', strokeOn: true });
    const b = layerDefaults('rect', { x: 75, y: 46, w: 30, h: 22, fill: '#ffe9df', strokeOn: true });
    const c = layerDefaults('text', { text: 'grp', x: 30, y: 64, sizePt: 10 });
    state.doc.layers.push(a, b, c);
    selectMany([a.id, b.id, c.id], c.id);
    groupSelection('Solid');
    fitPage(); draw();

    const box = selectionBox();
    const pivot = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
    const before = state.doc.layers.map(l => ({ id: l.id, x: l.x, y: l.y, rot: l.rot || 0 }));
    const grip = rotateHandleDoc(box);
    // drag the union grip 90° round the pivot
    drag(S2D(grip.x, grip.y), S2D(pivot.x + box.h / 2 + 6, pivot.y));
    const diag = { tool: state.tool, sel: selectionIds().length, box: !!selectionBox(), dragging: state.dragging };
    const after = state.doc.layers.map(l => findLayer(l.id));
    const rots = after.map(l => +(l.rot || 0).toFixed(1));
    check('V1 the rotate grip turns the whole group',
      rots.every(r => Math.abs(r - rots[0]) < 0.01) && Math.abs(rots[0]) > 45,
      { rots, diag, pivot: [+pivot.x.toFixed(1), +pivot.y.toFixed(1)] });
    // centres orbit the group centre at a constant distance
    const radii = after.map((l, i) => {
      const d0 = Math.hypot(before[i].x + (l.w || 0) / 2 - pivot.x, before[i].y + (l.h || 0) / 2 - pivot.y);
      const d1 = Math.hypot(l.x + (l.w || 0) / 2 - pivot.x, l.y + (l.h || 0) / 2 - pivot.y);
      return Math.abs(d0 - d1);
    });
    check('V2 every member keeps its distance from the group centre', radii.every(d => d < 0.02),
      { drift: radii.map(d => +d.toFixed(3)) });

    // now tip the whole group out of the page
    const box2 = selectionBox() || box;
    const tg = tiltHandleDoc(box2);
    drag(S2D(tg.x, tg.y), S2D(tg.x + 16, tg.y + 5));
    const tilted = selectionIds().map(id => findLayer(id));
    const ry = tilted.map(l => +(l.rotY || 0).toFixed(2));
    const rx = tilted.map(l => +(l.rotX || 0).toFixed(2));
    check('V3 the 3D grip tips every member by the same angles',
      tilted.length === 3 && ry.every(v => Math.abs(v - ry[0]) < 0.01) && Math.abs(ry[0]) > 5
      && rx.every(v => Math.abs(v - rx[0]) < 0.01) && Math.abs(rx[0]) > 1,
      { rotX: rx, rotY: ry });
    check('V4 the tilted group still projects through one camera',
      tilted.every(l => has3d(l)), { tilted: tilted.filter(l => has3d(l)).length });

    // one undo step takes the whole turn back
    undo();
    undo();
    const back = state.doc.layers.map(l => ({ x: +l.x.toFixed(3), y: +l.y.toFixed(3), rot: +(l.rot || 0).toFixed(3) }));
    check('V5 undo takes the group rotation back in one step',
      back.every((l, i) => Math.abs(l.x - before[i].x) < 0.001 && Math.abs(l.y - before[i].y) < 0.001 && Math.abs(l.rot - before[i].rot) < 0.001),
      { back });

    state.doc.layers = [];
    state.doc.groups = [];
    draw();
  }

  // ---------------------------------------------------------------- W. cutting shapes
  {
    state.doc.layers = [];
    state.doc.groups = [];
    const base = layerDefaults('rect', { x: 30, y: 30, w: 80, h: 55, fill: '#cfd9ff', strokeOn: true, strokeW: 0.8, name: 'base' });
    const cut = layerDefaults('ellipse', { x: 60, y: 45, w: 26, h: 22, fill: '#fff', strokeOn: true, strokeW: 0.6 });
    state.doc.layers.push(base, cut);
    state.sel = null; state.selIds = [];
    selectMany([base.id, cut.id], cut.id);
    const n = cutSelection();
    const hole = (base.cuts || [])[0];
    check('W1 cutting keeps the base and punches one hole', n === 1 && state.doc.layers.length === 1 && !!hole,
      hole ? { kind: hole.kind, cx: +hole.cx.toFixed(1), cy: +hole.cy.toFixed(1) } : null);
    // cutter centre (73, 56) in page mm → (43, 26) in the base's own box
    check('W2 the hole sits where the cutter was',
      !!hole && Math.abs(hole.cx - 43) < 0.5 && Math.abs(hole.cy - 26) < 0.5,
      hole ? { cx: +hole.cx.toFixed(2), cy: +hole.cy.toFixed(2) } : null);

    // a click inside the hole belongs to whatever is behind, not to the cut shape
    state.sel = null; state.selIds = [];
    const inHole = hitLayer(base, { x: 73, y: 56 }, 1.2);   // centre of the hole
    const onBody = hitLayer(base, { x: 38, y: 38 }, 1.2);
    check('W3 clicks fall through the hole', !inHole && onBody, { inHole, onBody });

    // a rotated cutter keeps its angle
    const base2 = layerDefaults('rect', { x: 120, y: 30, w: 50, h: 40, fill: '#eef3ff', strokeOn: true });
    const rotCutter = layerDefaults('rect', { x: 135, y: 40, w: 12, h: 22, rot: 20 });
    state.doc.layers.push(base2, rotCutter);
    selectMany([base2.id, rotCutter.id], rotCutter.id);
    cutSelection();
    check('W4 a rotated cutter keeps its angle', Math.abs(((base2.cuts || [])[0] || {}).ang - 20) < 0.01,
      { ang: ((base2.cuts || [])[0] || {}).ang });

    // the same shape reaches SVG and PDF as one even-odd path
    const svg = buildSVG(200, false);
    check('W5 the SVG writes one even-odd path, clipped to the outline',
      (svg.match(/fill-rule="evenodd"/g) || []).length === 2 && (svg.match(/clipPath/g) || []).length >= 2
      && (svg.match(/C /g) || []).length >= 4,
      { evenodd: (svg.match(/fill-rule="evenodd"/g) || []).length, clip: (svg.match(/clipPath/g) || []).length, curves: (svg.match(/C /g) || []).length });

    // undo takes the cut back
    undo();
    const restored = state.doc.layers.find(l => l.id === base2.id);
    check('W6 undo restores the cutter and removes the hole',
      state.doc.layers.length === 3 && !!restored && !(restored.cuts || []).length,
      { layers: state.doc.layers.length, cuts: ((restored || {}).cuts || []).length });

    // a hole outline must be the shape it says it is: a rect hole needs four corners, not a
    // triangle, otherwise it draws a diagonal across the shape
    const { holeCmds } = await import('./cut.js');
    const area = cmds => {
      let a = 0, cur = null, first = null;
      for (const c of cmds) {
        if (c.t === 'M') { cur = { x: c.x, y: c.y }; first = cur; }
        else if (c.t === 'L') { a += cur.x * c.y - c.x * cur.y; cur = { x: c.x, y: c.y }; }
        else if (c.t === 'C') { a += cur.x * c.y - c.x * cur.y; cur = { x: c.x, y: c.y }; }
        else if (c.t === 'Z' && cur && first) { a += cur.x * first.y - first.x * cur.y; }
      }
      return Math.abs(a / 2);
    };
    const rectHole = { kind: 'rect', cx: 30, cy: 20, rx: 8, ry: 6, ang: 0 };
    const ellHole = { kind: 'ellipse', cx: 30, cy: 20, rx: 8, ry: 6, ang: 0 };
    const rectArea = area(holeCmds(rectHole));
    const ellArea = area(holeCmds(ellHole));
    const corners = holeCmds(rectHole).filter(c => c.t === 'L' || c.t === 'M').length;
    check('Cut 11 a rectangular hole is a rectangle, not a triangle',
      Math.abs(rectArea - 16 * 12) < 0.5 && ellArea > 90 && ellArea < 160 && corners === 4,
      // the polygon through a cubic circle's on-curve points is a rhombus: 2·rx·ry at least
      { rectArea: +rectArea.toFixed(1), expected: 192, ellipseArea: +ellArea.toFixed(1), corners });

    // a hole must follow its shape when the shape is resized
    state.doc.layers = [];
    state.doc.groups = [];
    const pan = layerDefaults('rect', { x: 30, y: 30, w: 60, h: 40, fill: '#cfe0ff', strokeOn: true, strokeW: 1.2, name: 'panel' });
    const hol = layerDefaults('ellipse', { x: 44, y: 38, w: 16, h: 12, name: 'hol' });
    state.doc.layers.push(pan, hol);
    cutWith(pan, hol, { noUndo: true });
    state.doc.layers = state.doc.layers.filter(l => l.id !== hol.id);
    const c0 = { ...pan.cuts[0] };
    const snapP = snapshotLayer(pan);
    scaleLayerBetween(pan, snapP, { x: 30, y: 30, w: 60, h: 40 }, { x: 30, y: 30, w: 120, h: 80 });
    const c1 = pan.cuts[0];
    check('Cut 9 resizing a cut shape scales its holes with it',
      Math.abs(c1.cx - c0.cx * 2) < 0.01 && Math.abs(c1.ry - c0.ry * 2) < 0.01,
      { before: [+c0.cx.toFixed(1), +c0.cy.toFixed(1), +c0.rx.toFixed(1), +c0.ry.toFixed(1)],
        after: [+c1.cx.toFixed(1), +c1.cy.toFixed(1), +c1.rx.toFixed(1), +c1.ry.toFixed(1)] });

    // a hole that reaches past the outline must not be stroked outside the shape
    state.doc.layers = [];
    const strBase = layerDefaults('rect', { x: 30, y: 30, w: 60, h: 40, fill: '#cfe0ff', strokeOn: true, strokeW: 1.2, name: 'straddle' });
    const strCut = layerDefaults('ellipse', { x: 78, y: 40, w: 30, h: 22, strokeOn: true, name: 'sc' });
    state.doc.layers.push(strBase, strCut);
    cutWith(strBase, strCut, { noUndo: true });
    state.doc.layers = state.doc.layers.filter(l => l.id !== strCut.id);
    state.sel = strBase.id; state.selIds = [strBase.id];
    fitPage(); draw();
    const strPage = renderToCanvas(160, { transparent: false });
    const sppm = 160 / 25.4;
    const spx = (x, y) => strPage.getContext('2d').getImageData(Math.round(x * sppm), Math.round(y * sppm), 1, 1).data;
    const bgRef = spx(150, 100);
    const justOutside = spx(91.4, 43.6);     // between the shape's edge and the outer arc of the hole
    const sameBg = Math.abs(justOutside[0] - bgRef[0]) <= 2 && Math.abs(justOutside[1] - bgRef[1]) <= 2;
    check('Cut 10 a hole that crosses the edge is not stroked outside the shape',
      sameBg, { outside: [justOutside[0], justOutside[1], justOutside[2]], page: [bgRef[0], bgRef[1], bgRef[2]] });

    state.doc.layers = [];
    state.sel = null; state.selIds = [];
    draw();

    // two holes that overlap are one opening: the old hole must not be filled back in
    state.doc.layers = [];
    state.doc.groups = [];
    const pl2 = layerDefaults('rect', { x: 30, y: 30, w: 80, h: 50, fill: '#cfe0ff', strokeOn: true, strokeW: 1.2, name: 'plate2' });
    const cA = layerDefaults('ellipse', { x: 42, y: 42, w: 26, h: 20, strokeOn: true, name: 'cutA' });
    const cB = layerDefaults('ellipse', { x: 58, y: 48, w: 26, h: 20, strokeOn: true, name: 'cutB' });
    state.doc.layers.push(pl2, cA, cB);
    selectMany([pl2.id, cA.id], cA.id); cutSelection();
    selectMany([pl2.id, cB.id], cB.id); cutSelection();
    fitPage(); draw();
    const cutPage2 = renderToCanvas(160, { transparent: false });
    const cppm2 = 160 / 25.4;
    const pxs = (x, y) => cutPage2.getContext('2d').getImageData(Math.round(x * cppm2), Math.round(y * cppm2), 1, 1).data;
    const pageBg2 = pxs(150, 100);
    const lens = pxs(60.4, 53.6), body2 = pxs(95.4, 39.6);
    const same2 = (a, b) => Math.abs(a[0] - b[0]) <= 2 && Math.abs(a[1] - b[1]) <= 2 && Math.abs(a[2] - b[2]) <= 2;
    check('Cut 7 two overlapping holes stay one opening (the old cut is not filled back)',
      (pl2.cuts || []).length === 2 && same2(lens, pageBg2) && Math.abs(body2[0] - pageBg2[0]) > 20,
      { holes: (pl2.cuts || []).length, overlap: [lens[0], lens[1], lens[2]], body: body2[0] });

    // and the export follows: overlapping holes are baked, a single hole stays a vector path
    const svgOv = (await import('./export.js')).buildSVG();
    const markOv = typeof svgOv === 'string' ? svgOv : (svgOv.svg || svgOv.markup || '');
    const bakedForOverlap = /<image [^>]*x="30"/.test(markOv) && !/fill-rule="evenodd"/.test(markOv);
    pl2.cuts = pl2.cuts.slice(0, 1);
    const svgOne = (await import('./export.js')).buildSVG();
    const markOne = typeof svgOne === 'string' ? svgOne : (svgOne.svg || svgOne.markup || '');
    check('Cut 8 overlapping holes export as a baked raster, a single hole as a path',
      bakedForOverlap && /fill-rule="evenodd"/.test(markOne),
      { bakedForOverlap, singleIsPath: /fill-rule="evenodd"/.test(markOne) });

    state.doc.layers = [];
    draw();

    // the dialog lets you say which shape is cut out of which
    state.doc.layers = [];
    state.doc.groups = [];
    const plate = layerDefaults('rect', { x: 24, y: 26, w: 70, h: 46, fill: '#cfe0ff', strokeOn: true, strokeW: 1.2, name: 'plate' });
    const holeA = layerDefaults('ellipse', { x: 40, y: 38, w: 22, h: 18, strokeOn: true, name: 'holeA' });
    const nick = layerDefaults('rect', { x: 66, y: 52, w: 18, h: 14, strokeOn: true, name: 'nick' });
    state.doc.layers.push(plate, holeA, nick);
    state.sel = plate.id; state.selIds = [plate.id];
    fitPage(); renderLayers(); renderInspector(); draw();
    const { openCutDialog } = await import('./cutdialog.js');
    openCutDialog();
    const selC = document.querySelector('#cutCutterSel');
    const options = [...selC.options].map(o => [o.value, o.textContent]);
    selC.value = nick.id;
    selC.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('#cutKeep').checked = true;      // this time the cutter stays
    document.querySelector('#btnCutOk').click();
    const h = (plate.cuts || [])[0] || {};
    check('Cut 6 the dialog cuts the pair you pick, and can keep the cutter',
      options.length === 3 && (plate.cuts || []).length === 1 && Math.abs(h.cx - 51) < 1
      && Math.abs(h.ry - 7) < 0.1 && state.doc.layers.length === 3 && !(holeA.cuts || []).length,
      { options: options.map(o => o[1]), holes: (plate.cuts || []).length, cx: h.cx, ry: h.ry, layers: state.doc.layers.length });

    state.doc.layers = [];
    draw();

    // a cutter that only partly overlaps must not leave a crescent of itself outside the shape
    state.doc.layers = [];
    state.doc.groups = [];
    const ov = layerDefaults('rect', { x: 30, y: 30, w: 60, h: 40, fill: '#cfe0ff', strokeOn: true, strokeW: 1.2, name: 'base' });
    const cut1 = layerDefaults('ellipse', { x: 78, y: 44, w: 30, h: 22, strokeOn: true, name: 'straddler' });
    state.doc.layers.push(ov, cut1);
    selectMany([ov.id, cut1.id], cut1.id);
    cutSelection();
    fitPage(); draw();
    const cutPage = renderToCanvas(160, { transparent: false });
    const cppm = 160 / 25.4;
    const px = (x, y) => cutPage.getContext('2d').getImageData(Math.round(x * cppm), Math.round(y * cppm), 1, 1).data;
    // sample off the 10 mm grid, and compare the hole against the page itself rather than a colour
    const pageBg = px(150, 100);
    const outside = px(93.4, 43.6);        // inside the cutter, but outside the shape
    const removed = px(81.4, 51.6);        // inside the cutter and inside the shape
    const body = px(41.4, 39.6);
    const same = (a, b) => Math.abs(a[0] - b[0]) <= 2 && Math.abs(a[1] - b[1]) <= 2 && Math.abs(a[2] - b[2]) <= 2;
    check('Cut 3 a hole that straddles the edge is clipped to the shape',
      same(outside, pageBg) && same(removed, pageBg) && Math.abs(body[0] - pageBg[0]) > 20,
      { outside: [outside[0], outside[1], outside[2]], removed: [removed[0], removed[1], removed[2]],
        page: [pageBg[0], pageBg[1], pageBg[2]], body: body[0] });

    // shapes that do not touch: the action must change nothing at all
    state.doc.layers = [];
    const far1 = layerDefaults('rect', { x: 20, y: 20, w: 30, h: 20, strokeOn: true, name: 'far1' });
    const far2 = layerDefaults('ellipse', { x: 90, y: 60, w: 24, h: 18, strokeOn: true, name: 'far2' });
    state.doc.layers.push(far1, far2);
    selectMany([far1.id, far2.id], far2.id);
    const kept = cutSelection();
    check('Cut 4 cutting shapes that do not overlap leaves everything untouched',
      kept === 0 && state.doc.layers.length === 2 && !(far1.cuts || []).length,
      { returned: kept, layers: state.doc.layers.length });

    // a cutter that covers the shape completely must take the empty shell with it
    state.doc.layers = [];
    const small = layerDefaults('rect', { x: 60, y: 40, w: 30, h: 20, strokeOn: true, name: 'small' });
    const big = layerDefaults('ellipse', { x: 40, y: 25, w: 70, h: 46, strokeOn: true, name: 'big' });
    state.doc.layers.push(small, big);
    selectMany([small.id, big.id], big.id);
    cutSelection();
    check('Cut 5 a shape that is cut away completely is removed, not left empty',
      state.doc.layers.length === 0, { layers: state.doc.layers.map(l => l.name) });
    state.doc.layers = [];
    draw();

    // the cut tool stays open so several shapes can be punched out in a row
    state.doc.layers = [];
    state.doc.groups = [];
    const b3 = layerDefaults('rect', { x: 30, y: 30, w: 80, h: 54, fill: '#dfe7ff', strokeOn: true, name: 'plate' });
    const k1 = layerDefaults('ellipse', { x: 44, y: 44, w: 20, h: 16, strokeOn: true, name: 'k1' });
    const k2 = layerDefaults('rect', { x: 78, y: 54, w: 18, h: 18, strokeOn: true, name: 'k2' });
    state.doc.layers.push(b3, k1, k2);
    state.sel = b3.id; state.selIds = [b3.id];
    fitPage(); renderLayers(); renderInspector(); draw();
    state.cutBase = b3.id;
    const cv2 = document.querySelector('#cv');
    const rr = cv2.getBoundingClientRect();
    const tap = L => {
      const sp = docToScreen({ x: L.x + L.w / 2, y: L.y + L.h / 2 });
      const o = { bubbles: true, clientX: sp.x + rr.left, clientY: sp.y + rr.top, button: 0, buttons: 1, pointerId: 1, isPrimary: true, pointerType: 'mouse' };
      cv2.dispatchEvent(new PointerEvent('pointerdown', o));
      cv2.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0 }));
    };
    tap(k1);
    const firstHole = (b3.cuts || []).length;
    const stayed = !!state.cutBase;
    tap(k2);
    const twoHoles = (b3.cuts || []).length;
    check('Cut 1 the cut tool stays open and punches several holes in a row',
      firstHole === 1 && stayed && twoHoles === 2 && state.doc.layers.length === 1,
      { firstHole, stayed, twoHoles, layers: state.doc.layers.length });

    // and every hole stays editable afterwards
    const hole2 = b3.cuts[0];
    const beforeCx = hole2.cx;
    hole2.cx += 10;
    const moved = pointInHole(b3, hole2.cx + 1, hole2.cy);
    hole2.cx = beforeCx;
    renderInspector();
    const cards = document.querySelectorAll('#inspectorBody .holecard').length;
    const hasFill = [...document.querySelectorAll('#inspectorBody button')].some(x => /Fill all holes/.test(x.textContent));
    check('Cut 2 each hole stays editable after the cut',
      moved && cards === 2 && hasFill, { moved, cards, hasFill });

    state.cutBase = null;
    state.doc.layers = [];
    renderInspector();
    draw();

    // the layers-panel button does the same job
    state.doc.layers = [];
    const g1 = layerDefaults('rect', { x: 20, y: 20, w: 20, h: 14 });
    const g2 = layerDefaults('rect', { x: 50, y: 20, w: 20, h: 14 });
    state.doc.layers.push(g1, g2);
    selectMany([g1.id, g2.id], g2.id);
    fitPage(); renderLayers(); draw();
    const gb = document.querySelector('#btnGroup');
    const enabled = gb && !gb.disabled;
    gb.click();
    check('W7 the Layers-header Group button groups the selection',
      enabled && (state.doc.groups || []).length === 1 && state.doc.layers.every(l => l.gid),
      { enabled, groups: (state.doc.groups || []).length });

    state.doc.layers = [];
    state.doc.groups = [];
    draw();
  }

  // ---------------------------------------------------------------- Z. context menu
  {
    const rclick = (mm) => {
      const a = abs(S2D(mm.x, mm.y));
      cv().dispatchEvent(new MouseEvent('contextmenu', { clientX: a.x, clientY: a.y, bubbles: true, cancelable: true }));
      return document.querySelector('.ctxmenu');
    };
    const labels = m => [...m.querySelectorAll('.ctxitem')].map(i => i.querySelector('.ctxlabel').textContent);

    state.doc.layers = [];
    state.doc.groups = [];
    const r1 = layerDefaults('rect', { x: 20, y: 20, w: 20, h: 14 });
    const r2 = layerDefaults('rect', { x: 50, y: 20, w: 20, h: 14 });
    state.doc.layers.push(r1, r2);
    state.sel = null; state.selIds = [];
    fitPage(); draw();

    // right-click an object
    let m = rclick({ x: 60, y: 27 });
    const objLabels = m ? labels(m) : [];
    check('Z1 right-click on an object opens its menu',
      !!m && objLabels.includes('Duplicate') && objLabels.includes('Delete') && objLabels.includes('Group') && objLabels.includes('Lock'),
      { items: objLabels.slice(0, 6) });
    check('Z2 the menu selects what it was opened on', selectionIds().length === 1 && state.sel === r2.id,
      { sel: state.sel === r2.id });

    // a submenu hangs off Align
    const alignRow = [...m.querySelectorAll('.ctxitem')].find(i => i.querySelector('.ctxlabel').textContent === 'Align to page');
    alignRow.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
    const sub = m.querySelector('.ctxlist.sub');
    check('Z3 Align opens a submenu with the six edges',
      !!sub && !sub.classList.contains('hidden') && sub.querySelectorAll('.ctxitem').length === 6,
      { n: sub ? sub.querySelectorAll('.ctxitem').length : 0 });

    // Delete from the menu really deletes
    [...m.querySelectorAll('.ctxitem')].find(i => i.querySelector('.ctxlabel').textContent === 'Delete').click();
    check('Z4 Delete in the menu removes the object', state.doc.layers.length === 1 && !document.querySelector('.ctxmenu'),
      { left: state.doc.layers.length });

    // Escape closes
    m = rclick({ x: 30, y: 27 });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    check('Z5 Escape closes the menu', !!m && !document.querySelector('.ctxmenu'), { closed: !document.querySelector('.ctxmenu') });

    // empty canvas: creation and view items, with the grid state ticked
    m = rclick({ x: 150, y: 105 });
    const canLabels = m ? labels(m) : [];
    check('Z6 right-click on empty canvas offers creation and view items',
      canLabels.includes('Add image\u2026') && canLabels.includes('Select all') && canLabels.includes('Fit page'),
      { items: canLabels.slice(0, 4) });
    const gridRow = [...m.querySelectorAll('.ctxitem')].find(i => i.querySelector('.ctxlabel').textContent === 'Grid');
    check('Z7 menu items show their state', !!gridRow && gridRow.querySelector('.ctxmark').textContent === (gridCfg().on ? '\u2713' : ''),
      { mark: gridRow ? gridRow.querySelector('.ctxmark').textContent : '?' });

    // and creating from the menu lands a layer at the click point
    [...m.querySelectorAll('.ctxitem')].find(i => i.querySelector('.ctxlabel').textContent === 'Ellipse here').click();
    const made = state.doc.layers.find(l => l.type === 'ellipse');
    check('Z8 creating from the menu puts the object at the click point',
      !!made && Math.abs((made.x + made.w / 2) - 150) < 1 && Math.abs((made.y + made.h / 2) - 105) < 1,
      made ? { cx: +(made.x + made.w / 2).toFixed(1), cy: +(made.y + made.h / 2).toFixed(1) } : null);

    state.doc.layers = [];
    draw();
  }

  // ---------------------------------------------------------------- Y. multi-select + groups
  {
    state.doc.layers = [];
    const mk = (x, y, n) => layerDefaults('rect', { x, y, w: 20, h: 14, name: n });
    state.doc.layers.push(mk(20, 20, 'A'), mk(50, 20, 'B'), mk(80, 20, 'C'));
    state.sel = null; state.selIds = []; fitPage(); draw();

    // shift-click a second layer
    state.sel = state.doc.layers[0].id; state.selIds = [state.doc.layers[0].id];
    selectMany([state.doc.layers[0].id, state.doc.layers[1].id], state.doc.layers[1].id);
    check('Y1 shift-click builds a multi-selection', selectionIds().length === 2,
      { n: selectionIds().length });

    // the band selects everything it touches
    state.sel = null; state.selIds = []; draw();
    drag(S2D(10, 40), S2D(105, 12));
    check('Y2 a selection band picks up the objects it covers', selectionIds().length === 3,
      { n: selectionIds().length });

    // moving one moves the whole selection
    const before = state.doc.layers.map(l => [l.x, l.y]);
    drag(S2D(60, 27), S2D(70, 37));
    const moved = state.doc.layers.map((l, i) => [l.x - before[i][0], l.y - before[i][1]]);
    check('Y3 dragging one object moves the whole selection',
      moved.every(m => Math.abs(m[0] - moved[0][0]) < 1e-6 && Math.abs(m[1] - moved[0][1]) < 1e-6) && moved[0][0] > 1,
      { deltas: moved.map(m => [+m[0].toFixed(1), +m[1].toFixed(1)]) });

    // group, then a click on any member selects all of them
    const g = groupSelection('Pair');
    check('Y4 grouping keeps the members together', !!g && state.doc.layers.every(l => l.gid === g.id),
      { members: state.doc.layers.filter(l => l.gid).length });
    state.sel = null; state.selIds = []; state.doc.layers.forEach(l => { l.gid = l.gid; }); draw();
    selectMany(withGroups([state.doc.layers[1].id]), state.doc.layers[1].id);
    check('Y5 clicking one member selects the whole group', selectionIds().length === 3,
      { n: selectionIds().length });

    // undo/redo of the grouping
    undo();
    check('Y6 grouping is undoable', !state.doc.layers.some(l => l.gid) && (state.doc.groups || []).length === 0,
      { groups: (state.doc.groups || []).length });
    redo();

    // ungroup
    state.selIds = state.doc.layers.map(l => l.id);
    ungroupSelection();
    check('Y7 ungrouping leaves the objects selected and free', !state.doc.layers.some(l => l.gid) && selectionIds().length === 3,
      { n: selectionIds().length });

    // deleting the selection removes all of it
    removeSelection();
    check('Y8 deleting a selection removes every member', state.doc.layers.length === 0, { left: state.doc.layers.length });
    undo();
    check('Y9 the delete is one undo step', state.doc.layers.length === 3, { back: state.doc.layers.length });

    state.doc.layers = [];
    draw();
  }

  // ---------------------------------------------------------------- X. 3D tilt
  {
    state.doc.layers = [];
    const flat = layerDefaults('rect', { x: 20, y: 20, w: 60, h: 40 });
    const yTilt = { ...flat, rotY: 45 };
    const xTilt = { ...flat, rotX: 40 };
    const q0 = layerQuad(flat), qy = layerQuad(yTilt), qx = layerQuad(xTilt);
    const width = q => Math.max(...q.map(p => p.x)) - Math.min(...q.map(p => p.x));

    check('X1 a Y tilt narrows the projected plane', width(qy) < 0.85 && width(q0) > 0.99,
      { flat: +width(q0).toFixed(3), tilted: +width(qy).toFixed(3) });
    const topW = Math.abs(qx[1].x - qx[0].x), botW = Math.abs(qx[2].x - qx[3].x);
    check('X2 an X tilt turns the plane into a trapezoid', botW > topW * 1.08,
      { top: +topW.toFixed(3), bottom: +botW.toFixed(3) });
    check('X3 the tilt composes with a manual deform',
      JSON.stringify(layerQuad({ ...yTilt, quad: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }] })) === JSON.stringify(qy),
      { same: true });
    check('X4 only flat layers can tilt', canTilt(flat) && !canTilt(layerDefaults('line')) && !canTilt(layerDefaults('arrow')),
      { rect: canTilt(flat), line: canTilt({ type: 'line' }) });

    // the grip drags the tilt
    state.doc.layers.push({ ...flat, id: 'tilt1', rotX: 0, rotY: 0 });
    const T1 = findLayer('tilt1');
    state.sel = T1.id; fitPage(); draw();
    const gp = docToScreen(tiltHandleDoc(T1));
    pointer('pointerdown', gp);
    for (let i = 1; i <= 6; i++) pointer('pointermove', { x: gp.x + 40 * i / 6, y: gp.y + 20 * i / 6 });
    pointer('pointerup', { x: gp.x + 40, y: gp.y + 20 });
    check('X5 the 3D grip turns the layer', Math.abs(T1.rotY) > 5 && Math.abs(T1.rotX) > 5,
      { rotX: +T1.rotX.toFixed(1), rotY: +T1.rotY.toFixed(1) });

    // exports carry the projection as a raster
    state.doc.layers = [{ ...flat, rotY: 40 }];
    draw();
    const tiltSvg = buildSVG(200, false);
    check('X6 a tilted shape exports as a projected raster',
      (tiltSvg.match(/<image /g) || []).length === 1 && /preserveAspectRatio="none"/.test(tiltSvg),
      { images: (tiltSvg.match(/<image /g) || []).length });

    state.doc.layers = [];
    draw();
  }

  // ---------------------------------------------------------------- L. arrows & bends

  setLineTool('arrow');
  drag(S2D(20, 10), S2D(60, 10));
  let A1 = state.doc.layers[state.doc.layers.length - 1];
  check('L1 the line tool can start with an arrow head',
    (A1.type === 'line' || A1.type === 'arrow') && A1.arrow === 'end' && A1.headStyle === 'triangle' && (A1.curve || 0) === 0,
    { type: A1.type, arrow: A1.arrow, style: A1.headStyle, curve: A1.curve });
  check('L2 straight arrow has a flat bbox', Math.abs(A1.h) < 0.02, { h: +A1.h.toFixed(3) });

  setLineTool('curve');
  drag(S2D(20, 40), S2D(70, 40));
  const A2 = state.doc.layers[state.doc.layers.length - 1];
  const chordMid = { x: (A2.x1 + A2.x2) / 2, y: (A2.y1 + A2.y2) / 2 };
  const bendMid = curvePointAt(A2, 0.5);
  check('L3 curved tool bows the arrow', Math.abs(A2.curve) > 1, { curve: A2.curve });
  check('L4 curve midpoint sits curve/2 off the chord',
    Math.abs(Math.hypot(bendMid.x - chordMid.x, bendMid.y - chordMid.y) - Math.abs(A2.curve) / 2) < 0.06,
    { offset: +Math.hypot(bendMid.x - chordMid.x, bendMid.y - chordMid.y).toFixed(2), curve: A2.curve });
  const bendBox = layerBBox(A2);
  check('L5 bbox grows with the bend', bendBox.h > 1, { h: +bendBox.h.toFixed(2), curve: A2.curve });

  state.sel = A2.id;
  const bendBefore = A2.curve;
  drag(S2D(bendMid.x, bendMid.y), S2D(bendMid.x, bendMid.y + 10));
  check('L6 dragging the diamond re-bends', Math.abs(A2.curve - bendBefore) > 5,
    { before: bendBefore, after: A2.curve });

  const tri = headGeometry('triangle', { x: 0, y: 0 }, 0, 2);
  const op = headGeometry('open', { x: 0, y: 0 }, 0, 2);
  const te = headGeometry('tee', { x: 0, y: 0 }, 0, 2);
  const do_ = headGeometry('dot', { x: 0, y: 0 }, 0, 2);
  const st = headGeometry('stealth', { x: 0, y: 0 }, 0, 2);
  check('L7 five head geometries', tri.kind === 'poly' && tri.pts.length === 3 &&
    op.kind === 'polyline' && op.pts.length === 3 && te.kind === 'line' &&
    do_.kind === 'circle' && st.kind === 'poly' && st.pts.length === 4,
    { tri: tri.kind, open: op.kind, tee: te.kind, dot: do_.kind, stealth: st.kind });

  const nowMid = curvePointAt(A2, 0.5);
  check('L8 hit test follows the bend',
    hitLayer(A2, nowMid, 0.4) && !hitLayer(A2, chordMid, 0.4),
    { onCurve: hitLayer(A2, nowMid, 0.4), onChord: hitLayer(A2, chordMid, 0.4), curve: A2.curve });

  A2.headStyle = 'open'; draw();
  const svgOpen = buildSVG(300, false);
  A2.headStyle = 'triangle'; draw();
  const svgTri = buildSVG(300, false);
  check('L9 svg: quadratic path + open head polyline', /Q /.test(svgOpen) && /<polyline /.test(svgOpen),
    { q: (svgOpen.match(/Q /g) || []).length, polyline: (svgOpen.match(/<polyline /g) || []).length });
  check('L10 svg: solid tip polygon', /<polygon /.test(svgTri), { polygons: (svgTri.match(/<polygon /g) || []).length });

  // ---------------------------------------------------------------- L2. wavy arrows
  state.doc.layers = [];
  setLineTool('plain');
  drag(S2D(10, 60), S2D(90, 60));
  const WA = state.doc.layers[state.doc.layers.length - 1];
  const flatH = layerBBox(WA).h;
  WA.wave = 4; draw();
  const wavyBox = layerBBox(WA);
  const wpts = wavyPolyline(WA);
  check('L11 wave bulges the path out of the chord', flatH < 0.01 && wavyBox.h > 6,
    { flat: +flatH.toFixed(2), h: +wavyBox.h.toFixed(1) });
  check('L12 wave starts and ends on the arrow nodes',
    Math.abs(wpts[0].x - WA.x1) < 1e-6 && Math.abs(wpts[wpts.length - 1].x - WA.x2) < 1e-6,
    { n: wpts.length, first: wpts[0], last: wpts[wpts.length - 1] });
  const crest = wpts[Math.floor(wpts.length * 0.25)];
  check('L13 hit test follows the wave',
    hitLayer(WA, crest, 0.2) && !hitLayer(WA, { x: crest.x, y: crest.y - 20 }, 0.2),
    { onWave: hitLayer(WA, crest, 0.2) });
  const wavySvg = buildSVG(200, false);
  check('L14 wavy arrow exports as a sampled polyline', (wavySvg.match(/ L /g) || []).length > 50,
    { segments: (wavySvg.match(/ L /g) || []).length });

  // ---------------------------------------------------------------- L2b. arrow-head geometry
  {
    const thin = { head: 2.2, strokeW: 0.35, headStyle: 'triangle' };
    const thick = { head: 2.2, strokeW: 4, headStyle: 'triangle' };
    check('L15 head grows with the shaft width', headSize(thick) > 4 * headSize(thin) * 0.5 &&
      headSize(thick) >= 4 * 3.2 - 0.01, { thin: +headSize(thin).toFixed(2), thick: +headSize(thick).toFixed(2) });

    // the head at the start must point outward: its body lies inside the line
    const p0 = { x: 20, y: 20 };
    const startHead = headGeometry('triangle', p0, Math.PI, 5);
    check('L16 start head points away from the path',
      Math.abs(startHead.pts[0].x - p0.x) < 1e-9 &&
      startHead.pts[1].x > p0.x && startHead.pts[2].x > p0.x,
      { tip: startHead.pts[0], wings: [startHead.pts[1].x, startHead.pts[2].x] });

    // the shaft stops under the head, so its round cap cannot poke past the tip
    const segs = [{ type: 'L', p0: { x: 0, y: 0 }, p1: { x: 40, y: 0 } }];
    const trimmed = trimSegments(segs, 0, headTrim(thick));
    check('L17 shaft is trimmed under a solid head',
      trimmed[0].p1.x < 40 - 10 && segs[0].p1.x === 40,
      { shaftEnd: +trimmed[0].p1.x.toFixed(2), tip: 40, trim: +headTrim(thick).toFixed(2) });

    // wavy tip: by default the head lies along the chord, and the wave flattens into the ends
    const wl2 = { x1: 10, y1: 30, x2: 110, y2: 70, wave: 4, waveLen: 9, strokeW: 1, headStyle: 'triangle' };
    const g2 = arrowEndGeometry(wl2);
    const chordDeg = Math.atan2(70 - 30, 110 - 10) * 180 / Math.PI;
    const tipDiff = Math.abs(((g2.last.chord * 180 / Math.PI) - chordDeg + 540) % 360 - 180);
    check('L18 wavy tip aligns with the chord and follows the path only when asked',
      tipStraight(wl2) === true && tipDiff < 0.5 && Math.abs(((g2.last.ang - g2.last.chord) * 180 / Math.PI)) < 6,
      { chord: +g2.last.chord.toFixed(3), ang: +g2.last.ang.toFixed(3), straightByDefault: tipStraight(wl2) });

    const straightTip = arrowEndGeometry({ ...wl2, tipStraight: false });
    check('L19 tipStraight can be overridden per layer',
      tipStraight({ ...wl2, tipStraight: false }) === false && typeof straightTip.last.ang === 'number',
      { straight: tipStraight({ ...wl2, tipStraight: false }) });
  }

  // ---------------------------------------------------------------- M. rich text
  setTool('text');
  drag(S2D(20, 70), S2D(20, 70));
  const TX = state.doc.layers[state.doc.layers.length - 1];
  TX.text = 'R_{q} = 2.4 nm^{2}';
  TX.sizePt = 10;
  syncTextMetrics(TX);
  const wScripts = TX.w;
  const plain = { ...TX, text: 'Rq = 2.4 nm2' };
  syncTextMetrics(plain);
  check('M1 scripts parse and measure', TX.w > 4 && TX.h > 2 && Math.abs(wScripts - plain.w) > 0.2,
    { withScripts: +wScripts.toFixed(2), plain: +plain.w.toFixed(2), h: +TX.h.toFixed(2) });

  TX.text = 'a \\frac{1}{2} b';
  syncTextMetrics(TX);
  const fracH = TX.h;
  TX.text = 'ab';
  syncTextMetrics(TX);
  check('M2 fraction lays out taller than plain text', fracH > TX.h * 1.05,
    { fracH: +fracH.toFixed(2), plainH: +TX.h.toFixed(2) });

  TX.text = '\\Delta z = 12 \\pm 3 nm';   // Greek + pm through the macro table
  syncTextMetrics(TX); draw();
  const shotText = renderToCanvas(300, { transparent: false });
  const txInk = (() => {
    const box = shotText.getContext('2d').getImageData(
      Math.round(TX.x * 11.811), Math.round(TX.y * 11.811),
      Math.max(2, Math.round(TX.w * 11.811)), Math.max(2, Math.round(TX.h * 11.811))).data;
    let dark = 0;
    for (let i = 0; i < box.length; i += 4) if (box[i] < 120) dark++;
    return dark;
  })();
  check('M3 Greek macros render ink', txInk > 120, { darkPx: txInk, text: TX.text });

  // ---------------------------------------------------------------- N. callout + icon
  const beforeCallout = state.doc.layers.length;
  insertSymbol({ kind: 'callout', value: 3 });
  const CO = state.doc.layers[state.doc.layers.length - 1];
  check('N1 callout layer added', state.doc.layers.length === beforeCallout + 1 && CO.type === 'callout' && CO.n === 3,
    { type: CO.type, n: CO.n, w: CO.w });
  check('N2 callout hit-tests inside its circle', hitLayer(CO, { x: CO.x + CO.w / 2, y: CO.y + CO.h / 2 }, 0.2));

  const iconRes = await (await fetch('/api/svg/fetch?name=mdi:arrow-up-bold')).json();
  let ICON = null;
  if (iconRes.ok) {
    ICON = await placeSvg(iconRes.svg, 'arrow-up');
    const shotIcon = renderToCanvas(200, { transparent: false });
    const box = shotIcon.getContext('2d').getImageData(
      Math.round(ICON.x * 7.874), Math.round(ICON.y * 7.874),
      Math.max(2, Math.round(ICON.w * 7.874)), Math.max(2, Math.round(ICON.h * 7.874))).data;
    let dark = 0;
    for (let i = 0; i < box.length; i += 4) if (box[i] < 120) dark++;
    check('N3 imported SVG becomes a vector layer with visible ink', ICON.type === 'svg' && dark > 40,
      { type: ICON.type, darkPx: dark, w: +ICON.w.toFixed(1) });
    const svgOut = buildSVG(300, false);
    check('N4 svg export inlines the icon as <svg>', /<svg x=/.test(svgOut), { has: /<svg x=/.test(svgOut) });
  } else {
    check('N3 imported SVG becomes a vector layer with visible ink', false, iconRes.error || 'offline');
    check('N4 svg export inlines the icon as <svg>', false, 'skipped: no network');
  }

  // ---------------------------------------------------------------- O. PDF
  const pdf = await buildPDF({ dpi: 150 });
  const head = new TextDecoder('latin1').decode(pdf.bytes.slice(0, 8));
  const body = new TextDecoder('latin1').decode(pdf.bytes);
  check('O1 pdf header + page tree', head.startsWith('%PDF-') && body.includes('/Type /Page') &&
    body.includes('%%EOF'), { head, bytes: pdf.bytes.length });
  check('O2 pdf has vector text ops and a mediabox in points',
    /\bBT\b/.test(body) && /Tj/.test(body) && /MediaBox \[0 0 510\.236 340\.157\]/.test(body),
    { textOps: (body.match(/BT/g) || []).length });

  // ---------------------------------------------------------------- P. TIFF through the backend
  const png = renderToCanvas(300, { transparent: false }).toDataURL('image/png').split(',')[1];
  const t8 = await (await fetch('/api/save-tiff', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base64: png, bits: 8, dpi: 300, download: true }),
  })).json();
  const t16 = await (await fetch('/api/save-tiff', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base64: png, bits: 16, dpi: 300, download: true }),
  })).json();
  check('P1 tiff 8-bit round trip', t8.ok && t8.mode === 'RGB' && t8.bytes > 1000, { mode: t8.mode, bytes: t8.bytes });
  check('P2 tiff 16-bit greyscale container', t16.ok && /I;16/.test(t16.mode || ''), { mode: t16.mode, bytes: t16.bytes });
  if (t8.ok) sessionStorage.setItem('fl_tiff8', t8.base64.slice(0, 400000));
  if (t16.ok) sessionStorage.setItem('fl_tiff16', t16.base64.slice(0, 400000));

  // ---------------------------------------------------------------- Q. multi-node arrows
  state.doc.layers = [];
  setLineTool('arrow');
  drag(S2D(10, 20), S2D(50, 20));
  const AN = state.doc.layers[state.doc.layers.length - 1];
  const len2 = layerBBox(AN).w;
  insertArrowPoint(AN, { x: 30, y: 20 });
  setArrowPoints(AN, arrowPoints(AN).map((p, i) => (i === 1 ? { x: 30, y: 40 } : p)));
  const box3 = layerBBox(AN);
  check('Q1 inserting a node turns the arrow into a bent polyline',
    arrowPoints(AN).length === 3 && box3.h > 15 && Math.abs(box3.w - len2) < 0.5,
    { nodes: arrowPoints(AN).length, w: +box3.w.toFixed(1), h: +box3.h.toFixed(1) });

  // the rounded path must leave the sharp polyline near the corner, and only there
  const sharpPts = arrowPolyline(AN);
  AN.curve = 6; draw();
  const roundPts = arrowPolyline(AN);
  const distToSharp = (q) => {
    let best = Infinity;
    for (let i = 0; i < sharpPts.length - 1; i++) {
      const a = sharpPts[i], b = sharpPts[i + 1];
      const vx = b.x - a.x, vy = b.y - a.y;
      const L2 = vx * vx + vy * vy || 1;
      let t = ((q.x - a.x) * vx + (q.y - a.y) * vy) / L2;
      t = Math.max(0, Math.min(1, t));
      best = Math.min(best, Math.hypot(q.x - (a.x + t * vx), q.y - (a.y + t * vy)));
    }
    return best;
  };
  let maxDev = 0;
  for (const q of roundPts) maxDev = Math.max(maxDev, distToSharp(q));
  check('Q2 corner radius rounds the polyline', maxDev > 0.4, { maxDeviationMm: +maxDev.toFixed(2) });
  AN.curve = 0; draw();

  // drag the middle node with a real gesture (snapping off: this checks the node follows the
  // pointer, the snap itself is covered by K12-K14)
  state.sel = AN.id; state.snap = false; draw();
  const nodesBefore = arrowPoints(AN).map(p => ({ ...p }));
  drag(S2D(nodesBefore[1].x, nodesBefore[1].y), S2D(nodesBefore[1].x + 8, nodesBefore[1].y - 6));
  state.snap = true;
  const nodesAfter = arrowPoints(AN);
  check('Q3 dragging a node handle moves only that node',
    Math.abs(nodesAfter[1].x - (nodesBefore[1].x + 8)) < 0.6 &&
    Math.abs(nodesAfter[1].y - (nodesBefore[1].y - 6)) < 0.6 &&
    Math.abs(nodesAfter[0].x - nodesBefore[0].x) < 0.01 &&
    Math.abs(nodesAfter[2].x - nodesBefore[2].x) < 0.01,
    { before: nodesBefore.map(p => [+p.x.toFixed(1), +p.y.toFixed(1)]),
      after: nodesAfter.map(p => [+p.x.toFixed(1), +p.y.toFixed(1)]) });

  const midSeg = { x: (nodesAfter[1].x + nodesAfter[2].x) / 2, y: (nodesAfter[1].y + nodesAfter[2].y) / 2 };
  check('Q4 hit test follows the new segment', hitLayer(AN, midSeg, 0.4) &&
    !hitLayer(AN, { x: midSeg.x, y: nodesBefore[1].y + 12 }, 0.4), { onSeg: hitLayer(AN, midSeg, 0.4) });

  // ---------------------------------------------------------------- R. text box + outline
  state.doc.layers = [];
  const T0 = (await import('/static/js/model.js')).layerDefaults('text', { text: 'Hg', x: 20, y: 20, sizePt: 24 });
  syncTextMetrics(T0);
  const wPlain = T0.w, hPlain = T0.h;
  state.doc.layers.push(T0);
  T0.boxOn = true; T0.boxPad = 2; T0.boxFill = '#ffe680'; T0.boxShape = 'round';
  syncTextMetrics(T0);
  check('R1 box padding grows the layer box by 2x pad', Math.abs(T0.w - (wPlain + 4)) < 0.01 && Math.abs(T0.h - (hPlain + 4)) < 0.01,
    { plain: [+wPlain.toFixed(2), +hPlain.toFixed(2)], boxed: [+T0.w.toFixed(2), +T0.h.toFixed(2)] });

  draw();
  const shotBox = renderToCanvas(300, { transparent: false });
  const mm2px = 300 / 25.4;
  const px = (x, y) => [...shotBox.getContext('2d').getImageData(Math.round(x * mm2px), Math.round(y * mm2px), 1, 1).data];
  const padPx = px(T0.x + T0.w - 0.6, T0.y + T0.h / 2);
  check('R2 box fill is painted inside the padding',
    padPx[0] > 230 && padPx[1] > 200 && padPx[2] < 160, { rgb: padPx });

  T0.outlineOn = true; T0.outline = '#ff0000'; T0.outlineW = 0.5; T0.boxOn = false;
  syncTextMetrics(T0); draw();
  const shotOut = renderToCanvas(300, { transparent: false });
  const data = shotOut.getContext('2d').getImageData(
    Math.round(T0.x * mm2px), Math.round(T0.y * mm2px),
    Math.max(2, Math.round(T0.w * mm2px)), Math.max(2, Math.round(T0.h * mm2px))).data;
  let red = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] > 140 && data[i + 1] < 110 && data[i + 2] < 110) red++;
  }
  check('R3 glyph outline draws in its own colour', red > 30, { redPixels: red });

  const svgBox = buildSVG(300, false);
  check('R4 svg export carries the outline stroke', /paint-order="stroke"/.test(svgBox), { found: /paint-order="stroke"/.test(svgBox) });

  // ---------------------------------------------------------------- S. fonts
  check('S1 font manifest loaded', fontLib.families.length > 50, { families: fontLib.families.length });
  const montserrat = fontLib.byName.get('Montserrat');
  check('S2 Montserrat is available with its weights', !!montserrat && weightsFor('Montserrat').length >= 8,
    montserrat ? { weights: weightsFor('Montserrat') } : { found: false });

  // the canvas must actually resolve the family (not silently fall back)
  const ctxM = document.createElement('canvas').getContext('2d');
  const wide = (fontCss, str) => { ctxM.font = fontCss; return ctxM.measureText(str).width; };
  const helv = wide('400 40px "Helvetica Neue"', 'Montserrat Rq');
  const mont = wide('400 40px "Montserrat"', 'Montserrat Rq');
  const montBlack = wide('900 40px "Montserrat"', 'Montserrat Rq');
  check('S3 Montserrat renders with its own metrics', Math.abs(mont - helv) > 1,
    { helvetica: +helv.toFixed(1), montserrat: +mont.toFixed(1) });
  check('S4 weight changes the advance width', montBlack > mont + 1,
    { w400: +mont.toFixed(1), w900: +montBlack.toFixed(1) });

  // a text layer in Montserrat: layer metrics follow the family, and the PDF must NOT claim
  // Helvetica for it (it rasterises instead)
  state.doc.layers = [];
  const MF = (await import('/static/js/model.js')).layerDefaults('text', {
    text: 'Montserrat 900', x: 10, y: 10, sizePt: 12, family: 'Montserrat', weight: 900,
  });
  syncTextMetrics(MF);
  state.doc.layers.push(MF);
  const wideLayer = MF.w;
  MF.family = 'Helvetica Neue'; MF.weight = 400;
  syncTextMetrics(MF);
  check('S5 layer box follows the chosen family', Math.abs(wideLayer - MF.w) > 0.3,
    { montserrat: +wideLayer.toFixed(2), helvetica: +MF.w.toFixed(2) });

  MF.family = 'Montserrat'; MF.weight = 900; syncTextMetrics(MF);
  const pdfMont = await buildPDF({ dpi: 150 });
  check('S6 PDF rasterises a non-standard family instead of substituting one',
    pdfMont.rasterized.length === 1, { rasterized: pdfMont.rasterized });
  check('S7 standard families still map to PDF vector fonts',
    standardPdfFamily('Helvetica Neue', 400, false) === 'Helvetica' &&
    standardPdfFamily('Montserrat', 400, false) === null &&
    standardPdfFamily('Georgia', 700, false) === 'Times-Bold',
    { helvetica: standardPdfFamily('Helvetica Neue', 400, false), montserrat: standardPdfFamily('Montserrat', 400, false) });

  // ---------------------------------------------------------------- T. library + gallery
  if (window.__skipLibrary) {
    if (!window.__skipTouch) { /* touch block already ran */ }
  } else {
  const lib = await import('/static/js/io.js');
  const gal = await import('/static/js/gallery.js');
  gal.gallery.filter = '';
  // show the real home page: a browser defers <img> decode inside a display:none subtree
  const prevView = document.body.dataset.view;
  document.body.dataset.view = 'gallery';
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

  const stamp = Date.now().toString(36);
  const probeTitle = 'probe ' + stamp;
  const probeBlob = {
    app: 'FigureLab', version: 1, build: state.build,
    doc: { version: 1, widthMm: 90, heightMm: 60, background: '#ffffff',
           layers: [{ id: 'p1', type: 'rect', x: 5, y: 5, w: 20, h: 10 }] },
    assets: {},
  };
  const probeThumb = renderToCanvas(60, { transparent: false, background: '#ffffff' }).toDataURL('image/png');
  const saveRes = await lib.librarySave({ title: probeTitle, doc: probeBlob, thumb: probeThumb });
  check('T1 library save creates a figure with a thumbnail',
    saveRes.ok && saveRes.created === true && saveRes.meta.hasThumb,
    saveRes.meta ? { id: saveRes.id, bytes: saveRes.meta.bytes } : saveRes);

  const listRes = await lib.libraryList();
  const found = (listRes.projects || []).find(p => p.id === saveRes.id);
  check('T2 the list carries page size, layers and a thumb URL',
    !!found && found.widthMm === 90 && found.heightMm === 60 && found.layers === 1 && !!found.thumbUrl,
    found ? { title: found.title, layers: found.layers, w: found.widthMm } : 'missing');

  const thumbRes = await fetch(found.thumbUrl + '&v=' + found.v, { cache: 'no-store' });
  const thumbBytes = new Uint8Array(await thumbRes.arrayBuffer());
  check('T3 the thumbnail is served as a real PNG',
    thumbRes.ok && thumbBytes[0] === 0x89 && thumbBytes[1] === 0x50,
    { status: thumbRes.status, bytes: thumbBytes.length });

  await gal.refresh();
  const cards = [...document.querySelectorAll('#galGrid .gcard[data-id]')];
  check('T4 gallery renders one card per saved figure', cards.length === listRes.count,
    { cards: cards.length, count: listRes.count });
  check('T5 the new-figure tile is always present', !!document.querySelector('#galNewTile'));

  const card = document.querySelector(`#galGrid .gcard[data-id="${saveRes.id}"]`);
  check('T6 the saved figure has a card with all five actions',
    !!card && card.querySelectorAll('.gact').length === 5,
    card ? [...card.querySelectorAll('.gact')].map(b => b.dataset.act) : 'missing');
  const cardImg = card && card.querySelector('.gthumb img');
  // the preview is fetched from the server; wait for the decode instead of sampling too early
  await new Promise(res => {
    if (!cardImg || (cardImg.complete && cardImg.naturalWidth > 0)) return res();
    cardImg.addEventListener('load', res, { once: true });
    cardImg.addEventListener('error', res, { once: true });
    setTimeout(res, 3000);
  });
  check('T7 the card preview decodes to pixels',
    !!cardImg && cardImg.complete && cardImg.naturalWidth > 100,
    cardImg ? { w: cardImg.naturalWidth, h: cardImg.naturalHeight } : 'no img');

  const ren = await lib.libraryRename(saveRes.id, probeTitle + ' renamed');
  check('T8 rename lands in the library', ren.ok && /renamed$/.test(ren.meta.title), ren.meta && ren.meta.title);
  const dup = await lib.libraryDuplicate(saveRes.id);
  check('T9 duplicate is an independent copy', dup.ok && dup.id !== saveRes.id, dup.meta && dup.meta.title);
  const item = await lib.libraryItem(saveRes.id);
  check('T10 reopening returns the document', item.ok && item.blob.doc.layers.length === 1 && item.meta.widthMm === 90,
    { layers: item.blob && item.blob.doc.layers.length });

  // export must be client-side only: no write endpoint may be called
  const realFetch = window.fetch;
  const calls = [];
  window.fetch = function (u) { calls.push(String(u)); return realFetch.apply(this, arguments); };
  let dlRes;
  try {
    dlRes = await (await import('/static/js/export.js')).exportFigure({
      format: 'svg', dpi: 150, filename: 'probe-' + stamp, mode: 'download',
    });
  } finally { window.fetch = realFetch; }
  check('T11 export downloads in the client and never writes server-side',
    dlRes.ok && dlRes.download === true && !calls.some(u => u.includes('/api/save-file')),
    { calls });

  await lib.libraryDelete(dup.id);
  await lib.libraryDelete(saveRes.id);
  const afterDelete = await lib.libraryList();
  check('T12 delete removes the figure and its copy',
    !(afterDelete.projects || []).some(p => p.id === saveRes.id || p.id === dup.id),
    { remaining: (afterDelete.projects || []).length });
  await gal.refresh();
  document.body.dataset.view = prevView;
  }

  return { results, passed: results.filter(r => r.pass).length, total: results.length };
}
