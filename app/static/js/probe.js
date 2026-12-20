// Verification harness — loaded on demand from the console (not part of the app UI).
// Runs real pointer gestures against the canvas and asserts geometry + pixels.
import { state, newDoc, layerCenter, undo, redo, curvePointAt, hitLayer, layerBBox } from './model.js';
import { draw, docToScreen, renderToCanvas, scalePxPerMm, syncTextMetrics, headGeometry } from './render.js';
import { fitPage, enterCrop, applyCrop, setTool } from './interact.js';
import { buildSVG } from './export.js';

const results = [];
const cv = () => document.querySelector('#cv');
const rect = () => cv().getBoundingClientRect();
const S2D = (x, y) => docToScreen({ x, y });
const abs = p => { const r = rect(); return { x: r.left + p.x, y: r.top + p.y }; };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail });
  return !!cond;
}

function pointer(type, p, opts = {}) {
  const a = abs(p);
  const ev = new PointerEvent(type, {
    clientX: a.x, clientY: a.y, pointerId: 1, bubbles: true, cancelable: true,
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
      { centre: pixel(vs2, cx, cy)[3], corner: pixel(vs2, IMG.x * ppm + 3, IMG.y * ppm + 3)[3] });
    IMG.vignette = { on: false, mode: 'mask', shape: 'ellipse', cx: 0.5, cy: 0.5, r: 0.62, feather: 0.45, invert: false, amount: 0.65 };
    IMG.crop = { x: 0, y: 0, w: 1, h: 1 };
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

  // ---------------------------------------------------------------- L. arrows & bends
  setTool('arrow');
  drag(S2D(20, 10), S2D(60, 10));
  let A1 = state.doc.layers[state.doc.layers.length - 1];
  check('L1 arrow defaults', A1.type === 'arrow' && A1.arrow === 'end' && A1.headStyle === 'triangle' && (A1.curve || 0) === 0,
    { type: A1.type, arrow: A1.arrow, style: A1.headStyle, curve: A1.curve });
  check('L2 straight arrow has a flat bbox', Math.abs(A1.h) < 0.02, { h: +A1.h.toFixed(3) });

  setTool('arrowcurve');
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

  return { results, passed: results.filter(r => r.pass).length, total: results.length };
}
