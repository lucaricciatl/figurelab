// Boot, toolbar wiring, keyboard, drag & drop.
import {
  state, newDoc, uid, on, emit, pushUndo, undo, redo, canUndo, canRedo,
  removeLayer, duplicateLayer, select, selLayer, serializeDoc, findLayer, changed, toast,
} from './model.js';
import { registerAsset, assetFromFile, placementSize, thumbUrl } from './assets.js';
import { draw, canvasState, scalePxPerMm, docToScreen, renderToCanvas } from './render.js';
import * as R from './render.js';
import {
  attachCanvas, fitPage, setZoom, zoomBy, setTool, enterCrop, applyCrop, cancelCrop,
  nudge, alignSelection, placeImageAsset, setSpace, updateCursor,
} from './interact.js';
import { renderInspector, renderLayers, wireLayerPanel, refreshLive } from './inspector.js';
import { buildSVG, exportFigure, exportDimensions } from './export.js';
import { openSymbols, openIcons, wireSymbols, importSvgFromFile } from './symbols.js';
import { loadFonts, wireFontPicker, fonts as fontLib } from './fonts.js';
import * as io from './io.js';

const BUILD = '0.1.0';
const $ = s => document.querySelector(s);

const ui = {
  fmt: 'png', dpi: 300, bg: 'white',
  platform: 'unknown', macDialogs: false,
};

// ------------------------------------------------------------------ boot
async function boot() {
  state.build = BUILD;
  state.doc = newDoc();
  window.__FL_BUILD = BUILD;

  await loadFonts();
  attachCanvas($('#cv'));
  wireFontPicker();
  wireTopbar();
  wireTools();
  wireLayerPanel();
  wireModals();
  wireSymbols();
  wireEvents();

  const hp = await io.health();
  ui.platform = hp.platform || 'unknown';
  ui.macDialogs = !!hp.mac_dialogs;
  $('#buildTag').textContent = `v${BUILD}` + (hp.build && hp.build !== BUILD ? ` · backend ${hp.build}` : '');

  await restoreSession();

  new ResizeObserver(() => { draw(); }).observe($('#stage'));
  window.addEventListener('resize', () => draw());
  fitPage();
  renderLayers();
  renderInspector();
  updateZoomLabel();

  // expose for verification / console use
  window.__FL = {
    state, ui, draw, fitPage, setZoom, setTool, enterCrop, applyCrop, cancelCrop,
    renderToCanvas, buildSVG, exportFigure, serializeDoc, renderInspector, renderLayers,
    placeImageAsset, openImagePaths, loadBlob, saveProject, scalePxPerMm, docToScreen,
    registerAsset, select, findLayer, updateZoomLabel, fonts: fontLib,
  };
  document.body.dataset.ready = '1';
}

async function restoreSession() {
  const auto = await io.readAutosave();
  if (auto && auto.ok && auto.doc && auto.doc.app === 'FigureLab' && auto.doc.doc) {
    try {
      await loadBlob(auto.doc, { silent: true });
      state.doc.layers.forEach(L => { if (L.type === 'text' || L.type === 'label') R.syncTextMetrics(L); });
      toast('Restored last session');
      return;
    } catch (err) { console.warn('autosave restore failed', err); }
  }
  state.doc = newDoc();
}

async function loadBlob(blob, opts = {}) {
  const assets = blob.assets || {};
  for (const [id, a] of Object.entries(assets)) {
    try { await registerAsset(id, a); } catch (err) { console.warn('asset failed', id, err); }
  }
  const doc = blob.doc || blob;
  state.doc = Object.assign(newDoc(), doc);
  if (!Array.isArray(state.doc.layers)) state.doc.layers = [];
  state.doc.layers = state.doc.layers.filter(l => l && typeof l === 'object' && l.type);
  state.path = blob.path || null;
  state.sel = null;
  state.cropEdit = null;
  state.guides = [];
  $('#pageW').value = state.doc.widthMm;
  $('#pageH').value = state.doc.heightMm;
  if (!opts.silent) { fitPage(); }
  renderLayers(); renderInspector(); draw();
  updateZoomLabel();
  if (!opts.silent) toast(blob.path ? 'Project opened' : 'Project loaded');
}

// ------------------------------------------------------------------ toolbar
function wireTopbar() {
  $('#btnOpenImages').addEventListener('click', openImagesDialog);
  $('#btnAddImage').addEventListener('click', openImagesDialog);
  $('#btnOpenProject').addEventListener('click', async () => {
    const j = await io.openProjectDialog();
    if (j.ok && j.doc) { await loadBlob(j.doc); state.path = j.path || null; }
    else if (j.error) toast('Open failed: ' + j.error);
  });
  $('#btnSaveProject').addEventListener('click', saveProject);
  $('#btnUndo').addEventListener('click', () => { undo(); afterHistory(); });
  $('#btnRedo').addEventListener('click', () => { redo(); afterHistory(); });
  $('#btnZoomIn').addEventListener('click', () => { zoomBy(1.25); updateZoomLabel(); });
  $('#btnZoomOut').addEventListener('click', () => { zoomBy(1 / 1.25); updateZoomLabel(); });
  $('#btnZoomFit').addEventListener('click', () => { fitPage(); updateZoomLabel(); });
  $('#btnExport').addEventListener('click', openExportModal);
  $('#btnHelp').addEventListener('click', () => showModal('helpModal'));
  $('#btnSymbols').addEventListener('click', openSymbols);
  $('#btnIcons').addEventListener('click', openIcons);

  $('#pageW').addEventListener('change', e => {
    state.doc.widthMm = clamp(parseFloat(e.target.value) || 180, 10, 500);
    e.target.value = state.doc.widthMm; changed(); draw();
  });
  $('#pageH').addEventListener('change', e => {
    state.doc.heightMm = clamp(parseFloat(e.target.value) || 120, 10, 500);
    e.target.value = state.doc.heightMm; changed(); draw();
  });
  $('#pagePreset').addEventListener('change', e => {
    const v = e.target.value;
    if (!v) return;
    const [w, h] = v.split('x').map(Number);
    state.doc.widthMm = w; state.doc.heightMm = h;
    $('#pageW').value = w; $('#pageH').value = h;
    changed(); fitPage(); updateZoomLabel(); draw();
    e.target.value = '';
  });
}

function afterHistory() { renderLayers(); renderInspector(); draw(); updateZoomLabel(); }

function wireTools() {
  document.querySelectorAll('#tools .tool[data-tool]').forEach(b => {
    b.addEventListener('click', () => {
      const t = b.dataset.tool;
      if (t === 'crop') { enterCrop(); return; }
      setTool(t);
      document.querySelectorAll('#tools .tool').forEach(x => x.classList.toggle('active', x === b));
      renderInspector();
    });
  });
}

function markTool(t) {
  document.querySelectorAll('#tools .tool[data-tool]').forEach(x => x.classList.toggle('active', x.dataset.tool === t));
}

function wireEvents() {
  on('selection', () => { renderInspector(); if (state.sel) markTool(state.cropEdit ? 'crop' : state.tool); });
  on('layers', () => { renderLayers(); });
  on('props-live', () => refreshLive());
  on('tool', () => markTool(state.cropEdit ? 'crop' : state.tool));
  on('zoom', () => updateZoomLabel());
  on('hover', p => {
    const el = $('#statPos');
    if (!el) return;
    el.textContent = p ? `x ${p.x.toFixed(2)} · y ${p.y.toFixed(2)} mm` : '—';
  });
  on('toast', m => { const e = $('#statMsg'); if (e) e.textContent = m || ''; });
  on('change', () => updateSelStatus());
  on('selection', () => updateSelStatus());
  on('doc', () => { renderLayers(); renderInspector(); updateSelStatus(); });
  on('page', () => { $('#pageW').value = state.doc.widthMm; $('#pageH').value = state.doc.heightMm; });

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', e => { if (e.code === 'Space') { setSpace(false); e.preventDefault(); } });

  // drag & drop images and projects
  const stage = $('#stage');
  ['dragenter', 'dragover'].forEach(ev => stage.addEventListener(ev, e => {
    if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) {
      e.preventDefault(); stage.classList.add('dragover');
    }
  }));
  ['dragleave', 'drop'].forEach(ev => stage.addEventListener(ev, e => {
    if (ev === 'dragleave' && e.target !== stage) return;
    stage.classList.remove('dragover');
  }));
  stage.addEventListener('drop', async e => {
    e.preventDefault();
    stage.classList.remove('dragover');
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    const svgFile = files.find(f => /\.svg$/i.test(f.name) || f.type === 'image/svg+xml');
    if (svgFile) {
      for (const f of files.filter(x => /\.svg$/i.test(x.name) || x.type === 'image/svg+xml')) {
        try { await importSvgFromFile(f); } catch (err) { toast('Could not read ' + f.name); }
      }
      renderLayers(); renderInspector(); draw();
      return;
    }
    const proj = files.find(f => /\.figurelab$/i.test(f.name));
    if (proj) {
      const text = await proj.text();
      try { await loadBlob(JSON.parse(text)); } catch (err) { toast('Bad project file'); }
      return;
    }
    const rect = canvasState.cv.getBoundingClientRect();
    const p = R.screenToDoc(e.clientX - rect.left, e.clientY - rect.top);
    let offset = 0;
    for (const f of files) {
      if (!/^image\//.test(f.type) && !/\.(png|jpe?g|tiff?|bmp|gif|webp)$/i.test(f.name)) continue;
      try {
        const a = await assetFromFile(f);
        const L = await placeImageAsset(a, { x: p.x + offset, y: p.y + offset });
        offset += 4;
        renderLayers();
      } catch (err) { toast('Could not load ' + f.name); }
    }
    renderInspector(); draw();
  });

  window.addEventListener('paste', async e => {
    const items = [...(e.clipboardData?.items || [])];
    const img = items.find(i => i.type.startsWith('image/'));
    if (!img) return;
    const f = img.getAsFile();
    if (!f) return;
    const a = await assetFromFile(f);
    await placeImageAsset(a);
    renderLayers(); renderInspector(); draw();
    toast('Pasted image');
  });
}

function onKeyDown(e) {
  const tag = (e.target.tagName || '').toLowerCase();
  const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
  if (e.code === 'Space' && !typing) { setSpace(true); e.preventDefault(); }
  if (typing) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) redo(); else undo();
    afterHistory(); return;
  }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject(); return; }
  if (mod && e.key.toLowerCase() === 'd') {
    e.preventDefault();
    if (state.sel) { duplicateLayer(state.sel); renderLayers(); renderInspector(); draw(); }
    return;
  }
  if (mod) return;
  const k = e.key.toLowerCase();
  const toolMap = { v: 'select', h: 'hand', r: 'rect', e: 'ellipse', l: 'line', a: 'arrow', b: 'arrowcurve', t: 'text', p: 'label', s: 'scalebar' };
  if (toolMap[k]) { setTool(toolMap[k]); markTool(toolMap[k]); renderInspector(); return; }
  if (k === 'c') { enterCrop(); return; }
  if (k === '0') { fitPage(); updateZoomLabel(); return; }
  if (k === '+' || k === '=') { zoomBy(1.25); updateZoomLabel(); return; }
  if (k === '-') { zoomBy(1 / 1.25); updateZoomLabel(); return; }
  if (k === '?' || (k === '/' && e.shiftKey)) { showModal('helpModal'); return; }
  if (k === 'escape') {
    if (state.cropEdit) { cancelCrop(); renderInspector(); }
    else { select(null); renderLayers(); renderInspector(); draw(); }
    return;
  }
  if (e.key === 'Enter' && state.cropEdit) { applyCrop(); renderInspector(); return; }
  if ((e.key === 'Backspace' || e.key === 'Delete') && state.sel) {
    e.preventDefault();
    removeLayer(state.sel); renderLayers(); renderInspector(); draw(); return;
  }
  if (e.key === ']' && state.sel) {
    const i = state.doc.layers.findIndex(l => l.id === state.sel);
    if (i < state.doc.layers.length - 1) { const L = state.doc.layers.splice(i, 1)[0]; state.doc.layers.splice(i + 1, 0, L); pushUndo(); renderLayers(); changed(); draw(); }
    return;
  }
  if (e.key === '[' && state.sel) {
    const i = state.doc.layers.findIndex(l => l.id === state.sel);
    if (i > 0) { const L = state.doc.layers.splice(i, 1)[0]; state.doc.layers.splice(i - 1, 0, L); pushUndo(); renderLayers(); changed(); draw(); }
    return;
  }
  const step = e.shiftKey ? 1 : 0.1;
  if (e.key === 'ArrowLeft') { nudge(-step, 0); e.preventDefault(); refreshLive(); }
  if (e.key === 'ArrowRight') { nudge(step, 0); e.preventDefault(); refreshLive(); }
  if (e.key === 'ArrowUp') { nudge(0, -step); e.preventDefault(); refreshLive(); }
  if (e.key === 'ArrowDown') { nudge(0, step); e.preventDefault(); refreshLive(); }
}

function updateZoomLabel() {
  const el = $('#zoomLabel');
  if (el) el.textContent = Math.round(state.view.zoom * 100) + '%';
}

function updateSelStatus() {
  const el = $('#statSel');
  if (!el) return;
  const L = selLayer();
  if (!L) { el.textContent = 'no selection'; return; }
  const b = L.type === 'line' || L.type === 'arrow'
    ? { w: Math.abs(L.x2 - L.x1), h: Math.abs(L.y2 - L.y1) }
    : { w: L.w, h: L.h };
  el.textContent = `${L.name} · ${b.w.toFixed(1)} × ${b.h.toFixed(1)} mm · ${Math.round((L.opacity ?? 1) * 100)}%`;
}

// ------------------------------------------------------------------ files
async function openImagesDialog() {
  if (ui.macDialogs) {
    const paths = await io.pickImagePaths();
    if (paths.length) await openImagePaths(paths);
  } else {
    $('#filePicker').click();
  }
}

async function openImagePaths(paths) {
  let offset = 0;
  for (const p of paths) {
    const meta = await io.loadImagePath(p);
    if (!meta.ok) { toast('Could not open ' + p); continue; }
    const id = uid('a');
    try {
      const a = await registerAsset(id, meta);
      a.path = p;
      const L = await placeImageAsset(a, { x: state.doc.widthMm / 2 + offset, y: state.doc.heightMm / 2 + offset });
      L.name = meta.name || 'Image';
      L.path = p;
      offset += 5;
    } catch (err) { toast('Decode failed for ' + p); }
  }
  renderLayers(); renderInspector(); draw(); changed();
  toast(paths.length > 1 ? `${paths.length} images placed` : 'Image placed');
}

$('#filePicker')?.addEventListener('change', async e => {
  const files = [...e.target.files];
  for (const f of files) {
    const a = await assetFromFile(f);
    await placeImageAsset(a);
  }
  e.target.value = '';
  renderLayers(); renderInspector(); draw();
});

async function saveProject() {
  const blob = serializeDoc();
  const res = await io.saveProjectBlob(blob, 'figure.figurelab', state.path || undefined);
  if (res.ok) { state.path = res.path; toast('Saved ' + res.path.split('/').pop()); }
  else if (res.canceled) toast('Save canceled');
  else toast('Save failed: ' + (res.error || 'unknown'));
}

// ------------------------------------------------------------------ modals
function showModal(id) {
  $('#modalBack').classList.remove('hidden');
  document.querySelectorAll('.modal').forEach(m => m.classList.add('hidden'));
  $('#' + id).classList.remove('hidden');
  if (id === 'exportModal') updateExportNote();
}
function hideModal() {
  $('#modalBack').classList.add('hidden');
}

function wireModals() {
  $('#modalBack').addEventListener('click', e => { if (e.target.id === 'modalBack') hideModal(); });
  $('#btnHelpClose').addEventListener('click', hideModal);
  $('#btnExportCancel').addEventListener('click', hideModal);

  $('#fmtSeg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    ui.fmt = b.dataset.fmt;
    [...$('#fmtSeg').children].forEach(x => x.classList.toggle('on', x === b));
    $('#dpiRow').style.display = (ui.fmt === 'svg' || ui.fmt === 'pdf') ? 'none' : 'flex';
    updateExportNote();
  });
  $('#dpiSeg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    ui.dpi = parseInt(b.dataset.dpi, 10);
    [...$('#dpiSeg').children].forEach(x => x.classList.toggle('on', x === b));
    updateExportNote();
  });
  $('#bgSeg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    ui.bg = b.dataset.bg;
    [...$('#bgSeg').children].forEach(x => x.classList.toggle('on', x === b));
  });
  $('#btnExportSave').addEventListener('click', () => runExport('save'));
  $('#btnExportDownload').addEventListener('click', () => runExport('download'));
}

function openExportModal() {
  $('#exportName').value = 'figure.' + ({ svg: 'svg', pdf: 'pdf', tiff8: 'tif', tiff16: 'tif' }[ui.fmt] || 'png');
  $('#dpiRow').style.display = (ui.fmt === 'svg' || ui.fmt === 'pdf') ? 'none' : 'flex';
  showModal('exportModal');
}

function updateExportNote() {
  const note = $('#exportNote');
  if (!note) return;
  const extra = ui.fmt === 'svg'
    ? ' · text, shapes and imported icons stay vector; cropped/vignetted images are embedded at ' + ui.dpi + ' dpi'
    : ui.fmt === 'pdf'
      ? ' · single page, real vector text (Latin + Greek); a layer whose glyphs fall outside the standard fonts is embedded as an image'
      : ui.fmt === 'tiff16' ? ' · 16-bit container, greyscale (the canvas itself is 8-bit)' : '';
  note.textContent = `${exportDimensions(ui.dpi, ui.fmt)} · ${state.doc.layers.length} layers${extra}`;
  $('#exportName').value = 'figure.' + ({ svg: 'svg', pdf: 'pdf', tiff8: 'tif', tiff16: 'tif' }[ui.fmt] || 'png');
}

async function runExport(mode) {
  const name = $('#exportName').value.trim() || 'figure';
  const btn = mode === 'save' ? $('#btnExportSave') : $('#btnExportDownload');
  const old = btn.textContent;
  btn.textContent = 'Exporting…'; btn.disabled = true;
  try {
    const res = await exportFigure({
      format: ui.fmt, dpi: ui.dpi, transparent: ui.bg === 'transparent', filename: name, mode,
    });
    if (res.ok) {
      hideModal();
      toast(mode === 'save' ? 'Saved ' + (res.path ? res.path.split('/').pop() : name) : 'Downloaded ' + name);
    } else if (res.canceled) {
      toast('Export canceled');
    } else {
      toast('Export failed: ' + (res.error || 'unknown'));
    }
  } catch (err) {
    toast('Export failed: ' + err.message);
  } finally {
    btn.textContent = old; btn.disabled = false;
  }
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

boot().catch(err => {
  console.error(err);
  document.body.insertAdjacentHTML('beforeend',
    `<div style="position:fixed;bottom:0;left:0;right:0;background:#7a1f1f;color:#fff;padding:10px;font:12px monospace;z-index:99">Boot error: ${String(err)}</div>`);
});
