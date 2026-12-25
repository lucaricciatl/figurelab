// Boot, routing (gallery <-> editor), toolbar wiring, keyboard, drag & drop.
import {
  state, newDoc, uid, on, emit, pushUndo, undo, redo, serializeDoc, selLayer,
  removeLayer, removeSelection, duplicateLayer, select, selectMany, selectionIds, selLayers,
  groupSelection, ungroupSelection, changed, toast, flushAutosave, startAutosave, hasPendingAutosave,
  gridCfg,
} from './model.js';
import { registerAsset, assetFromFile, placementSize, thumbUrl } from './assets.js';
import { draw, canvasState, scalePxPerMm, docToScreen, renderToCanvas } from './render.js';
import * as R from './render.js';
import {
  attachCanvas, fitPage, setZoom, zoomBy, setTool, enterCrop, applyCrop, cancelCrop,
  enterWarp, applyWarp, cancelWarp, setLineTool,
  nudge, alignSelection, placeImageAsset, setSpace, updateCursor,
} from './interact.js';
import { renderInspector, renderLayers, wireLayerPanel, refreshLive, syncLayerButtons } from './inspector.js';
import { buildSVG, exportFigure, exportDimensions } from './export.js';
import { openSymbols, openIcons, wireSymbols, importSvgFromFile } from './symbols.js';
import { wireContextMenu, selectAllLayers, duplicateSelection, deleteSelection } from './ctxmenu.js';
import { loadFonts, wireFontPicker, fonts as fontLib } from './fonts.js';
import { showModal, hideModal, modalOpen, askTitle, askConfirm } from './modal.js';
import { gallery, wireGallery, showGallery, refresh as refreshGallery, setGalleryNav } from './gallery.js';
import * as io from './io.js';

const BUILD = '0.6.18';
const $ = s => document.querySelector(s);

const ui = {
  fmt: 'png', dpi: 300, bg: 'white',
  platform: 'unknown', macDialogs: false, saving: false,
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
  wireGallery();
  wireEvents();
  syncGridButton();

  setGalleryNav({
    newProject: () => go('#/new'),
    openProject: id => go('#/edit/' + id),
  });

  const hp = await io.health();
  ui.platform = hp.platform || 'unknown';
  ui.macDialogs = !!hp.mac_dialogs;
  const tag = `v${BUILD}` + (hp.build && hp.build !== BUILD ? ` · server ${hp.build}` : '');
  $('#buildTag').textContent = tag;
  $('#galBuild').textContent = tag;
  ui.library = hp.library || '';

  new ResizeObserver(() => { draw(); }).observe($('#stage'));
  window.addEventListener('resize', () => draw());
  window.addEventListener('hashchange', () => { route(); });

  // closing or reloading the tab mid-interval must not lose the last edits. A normal fetch on
  // `hidden` covers tab switches and most closes (beacons are capped at 64 KB, so a figure with
  // embedded images is too big for one).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && hasPendingAutosave()) flushAutosave();
  });
  window.addEventListener('pagehide', () => {
    if (!state.doc || !hasPendingAutosave()) return;
    try {
      const body = JSON.stringify({ doc: serializeDoc() });
      if (navigator.sendBeacon && navigator.sendBeacon('/api/autosave', new Blob([body], { type: 'application/json' }))) return;
    } catch (_) { /* nothing to save */ }
  });
  document.addEventListener('keydown', onKeyDown, true);

  await route();

  // silent crash-draft every 30 s; never announced in the UI
  startAutosave();

  // expose for verification / console use
  window.__FL = {
    state, ui, draw, fitPage, setZoom, setTool, enterCrop, applyCrop, cancelCrop,
    enterWarp, applyWarp, cancelWarp,
    renderToCanvas, buildSVG, exportFigure, serializeDoc, renderInspector, renderLayers,
    placeImageAsset, openImagePaths, loadBlob, saveProject, saveAs, route, gallery,
    refreshGallery, showGallery, makeThumb, scalePxPerMm, docToScreen, select,
    registerAsset, updateZoomLabel, setSaveState, fonts: fontLib, io,
    checkBuild: () => (window.__checkBuild ? window.__checkBuild() : Promise.resolve(false)),
  };
  document.body.dataset.ready = '1';
}

function go(hash) {
  setSide(false);
  if (location.hash === hash) route();
  else location.hash = hash;
}

// ------------------------------------------------------------------ routing
async function route() {
  const hash = location.hash || '#/';
  const m = /^#\/edit\/([A-Za-z0-9_-]+)$/.exec(hash);
  if (m || hash === '#/new') {
    document.body.dataset.view = 'editor';
    setEditorInert(false);
    if (m) {
      if (m[1] !== state.docId || !state.loadedId) await openLibraryProject(m[1]);
    } else {
      startBlank();
    }
    $('#docTitle').value = state.title;
    setSaveState(state.dirty ? 'unsaved' : 'saved');
    fitPage(); updateZoomLabel();
    renderLayers(); renderInspector(); draw();
    return;
  }
  document.body.dataset.view = 'gallery';
  setEditorInert(true);
  await showGallery();
}

// the editor stays mounted under the gallery overlay; keep it out of the tab order
function setEditorInert(on) {
  for (const el of [document.getElementById('topbar'), document.querySelector('main'), document.getElementById('statusbar')]) {
    if (el) el.inert = !!on;
  }
}

async function startBlank() {
  state.doc = newDoc();
  state.docId = null;
  state.path = null;
  state.title = 'Untitled figure';
  state.dirty = true;
  state.sel = null;
  state.cropEdit = null;
  state.warpEdit = null;
  state.guides = [];
  state.loadedId = null;
  $('#pageW').value = state.doc.widthMm;
  $('#pageH').value = state.doc.heightMm;
  renderLayers(); renderInspector(); draw();
}

async function openLibraryProject(id) {
  const res = await io.libraryItem(id);
  if (!res.ok) {
    toast('Could not open the figure: ' + (res.error || 'unknown'));
    await startBlank();
    return;
  }
  await loadBlob(res.blob, { silent: true });
  state.docId = id;
  state.loadedId = id;
  state.title = res.meta.title || 'Untitled figure';
  state.savedAt = res.meta.updatedAt || 0;
  state.dirty = false;
  $('#docTitle').value = state.title;

  // an autosaved draft from a crashed/closed session beats the saved file
  const auto = await io.readAutosave();
  const a = auto && auto.ok && auto.doc && auto.doc.app === 'FigureLab' ? auto.doc : null;
  if (a && a.docId === id && (a.savedAt || 0) > (state.savedAt || 0) + 1) {
    await loadBlob(a, { silent: true });
    state.docId = id;
    state.loadedId = id;
    state.title = a.title || state.title;
    state.dirty = true;
    $('#docTitle').value = state.title;
    toast('Restored unsaved changes from the last session');
  }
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
  state.warpEdit = null;
  state.guides = [];
  $('#pageW').value = state.doc.widthMm;
  $('#pageH').value = state.doc.heightMm;
  state.doc.layers.forEach(L => { if (L.type === 'text' || L.type === 'label') { try { R.syncTextMetrics(L); } catch (_) {} } });
  renderLayers(); renderInspector(); draw();
  updateZoomLabel();
  if (!opts.silent) toast(blob.path ? 'Project opened' : 'Project loaded');
}

// ------------------------------------------------------------------ save state
function setSaveState(kind) {
  const el = $('#saveState');
  if (!el) return;
  el.classList.toggle('dirty', kind === 'unsaved' || kind === 'saving');
  el.textContent = kind === 'saving' ? 'saving…' : kind === 'unsaved' ? '● unsaved' : 'saved';
}

// ------------------------------------------------------------------ toolbar
function wireTopbar() {
  $('#btnBackGallery').addEventListener('click', backToGallery);
  $('#btnOpenImages').addEventListener('click', openImagesDialog);
  $('#btnAddImage').addEventListener('click', openImagesDialog);
  $('#btnSaveProject').addEventListener('click', () => saveProject());
  $('#btnSaveAs').addEventListener('click', () => saveAs());
  $('#btnUndo').addEventListener('click', () => { undo(); afterHistory(); });
  $('#btnRedo').addEventListener('click', () => { redo(); afterHistory(); });
  $('#btnZoomIn').addEventListener('click', () => { zoomBy(1.25); updateZoomLabel(); });
  $('#btnZoomOut').addEventListener('click', () => { zoomBy(1 / 1.25); updateZoomLabel(); });
  $('#btnZoomFit').addEventListener('click', () => { fitPage(); updateZoomLabel(); });
  $('#btnSnap').addEventListener('click', () => toggleSnap());
  $('#btnGrid').addEventListener('click', () => toggleGrid());
  wireSideDrawer();
  wireContextMenu($('#cv'), {
    openImages: () => openImagesDialog(),
    gridOn: () => gridCfg().on,
    toggleGrid: () => toggleGrid(),
    toggleSnap: () => toggleSnap(),
    fitPage: () => { fitPage(); updateZoomLabel(); },
    zoom100: () => { setZoom(1); updateZoomLabel(); },
    help: () => showModal('helpModal'),
  });
  watchBuild();
  $('#btnExport').addEventListener('click', openExportModal);
  $('#btnHelp').addEventListener('click', () => showModal('helpModal'));
  $('#btnSymbols').addEventListener('click', openSymbols);
  $('#btnIcons').addEventListener('click', openIcons);

  const title = $('#docTitle');
  const commitTitle = async () => {
    const next = title.value.trim();
    if (!next) { title.value = state.title; return; }
    if (next === state.title) return;
    state.title = next;
    if (state.docId) {
      const res = await io.libraryRename(state.docId, next);
      if (res.ok) { state.savedAt = res.meta.updatedAt; toast('Renamed to “' + next + '”'); }
      else toast('Rename failed: ' + (res.error || 'unknown'));
    } else {
      changed();
      toast('Name set — it is used when you save');
    }
  };
  title.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); title.blur(); }
    if (e.key === 'Escape') { title.value = state.title; title.blur(); }
    e.stopPropagation();
  });
  title.addEventListener('blur', commitTitle);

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

function toggleSnap() {
  state.snap = !state.snap;
  const b = $('#btnSnap');
  if (b) {
    b.classList.toggle('on', state.snap);
    b.setAttribute('aria-pressed', String(state.snap));
  }
  toast(state.snap ? 'Snapping on' : 'Snapping off');
  return state.snap;
}

function syncGridButton() {
  const b = $('#btnGrid');
  if (!b) return;
  const on = gridCfg().on;
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', String(on));
}

function toggleGrid() {
  const g = gridCfg();
  g.on = !g.on;
  syncGridButton();
  emit('page');
  draw();
  toast(g.on ? 'Grid on' : 'Grid off');
  return g.on;
}

// ------------------------------------------------------------------ phone drawer
// On narrow screens the layer/properties panel slides in over the canvas; on a desktop these
// classes are harmless (the drawer CSS only exists inside the media query).
function setSide(open) {
  const side = $('#side');
  if (!side) return;
  side.classList.toggle('open', !!open);
  const back = $('#sideBack');
  if (back) back.classList.toggle('show', !!open);
}

function sideOpen() {
  const side = $('#side');
  return !!(side && side.classList.contains('open'));
}

function wireSideDrawer() {
  const fab = $('#btnSide');
  if (fab) fab.addEventListener('click', () => setSide(!sideOpen()));
  const close = $('#btnSideClose');
  if (close) close.addEventListener('click', () => setSide(false));
  const back = $('#sideBack');
  if (back) back.addEventListener('click', () => setSide(false));
}

// ------------------------------------------------------------------ version watchdog
// A tab left open keeps its own build; when the server has a newer one, offer a reload instead of
// letting the user work against stale JS (the cause of more than one "it does not work" report).
function watchBuild() {
  const bar = $('#updateBar');
  const reload = $('#btnReloadNow');
  if (reload) reload.addEventListener('click', () => location.reload());
  const check = async () => {
    const hp = await io.health();
    const stale = !!(hp && hp.build && hp.build !== BUILD);
    if (bar) bar.classList.toggle('hidden', !stale);
    return stale;
  };
  window.__checkBuild = check;
  setInterval(check, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
}

function wireTools() {
  document.querySelectorAll('#tools .tool[data-tool]').forEach(b => {
    b.addEventListener('click', () => {
      const t = b.dataset.tool;
      if (t === 'crop') { enterCrop(); return; }
      if (t === 'line') {
        setLineTool('plain');
        document.querySelectorAll('#tools .tool').forEach(x => x.classList.toggle('active', x === b));
        renderInspector();
        return;
      }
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
  on('selection', () => {
    renderInspector();
    syncLayerButtons();
    if (state.sel) markTool(state.cropEdit ? 'crop' : state.tool);
    const sel = state.doc.layers.find(l => l.id === state.sel);
    const fab = $('#fabSel');
    if (fab) fab.textContent = sel ? (sel.name || '') : '';
  });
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
  on('change', () => { updateSelStatus(); if (state.dirty) setSaveState('unsaved'); });
  on('selection', () => updateSelStatus());
  on('doc', () => { renderLayers(); renderInspector(); updateSelStatus(); syncGridButton(); });
  on('page', () => { $('#pageW').value = state.doc.widthMm; $('#pageH').value = state.doc.heightMm; });

  window.addEventListener('keyup', e => { if (e.code === 'Space') { setSpace(false); e.preventDefault(); } });

  // drag & drop images and projects onto the canvas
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
      try {
        const blob = JSON.parse(text);
        await loadBlob(blob);
        state.docId = blob.docId || null;
        state.title = blob.title || proj.name.replace(/\.figurelab$/i, '');
        $('#docTitle').value = state.title;
        history.replaceState(null, '', state.docId ? '#/edit/' + state.docId : '#/new');
        toast('Project opened — Save writes it back to the library');
      } catch (err) { toast('Bad project file'); }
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

// ------------------------------------------------------------------ keys
function onKeyDown(e) {
  const tag = (e.target.tagName || '').toLowerCase();
  const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
  const mod = e.metaKey || e.ctrlKey;
  const inGallery = document.body.dataset.view === 'gallery';

  // an open cut / crop / deform mode is the first thing Escape should leave
  if (e.key === 'Escape' && state.cutBase) {
    state.cutBase = null;
    state.hoverCut = null;
    emit('toast', 'Cut finished');
    draw();
    return;
  }
  if (e.key === 'Escape' && modalOpen()) { e.preventDefault(); hideModal(); return; }
  if (e.key === 'Escape' && sideOpen()) { setSide(false); return; }

  if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); go('#/new'); return; }
  if (mod && e.key.toLowerCase() === 's') {
    e.preventDefault();
    if (inGallery) return;
    if (e.shiftKey) saveAs(); else saveProject();
    return;
  }
  if (mod && e.key === 'ArrowUp') { e.preventDefault(); backToGallery(); return; }

  if (inGallery) {
    if (typing) return;
    if (e.key === '/') { e.preventDefault(); $('#galSearch').focus(); return; }
    if (e.key === 'Escape') { $('#galSearch').value = ''; gallery.filter = ''; refreshGallery(); return; }
    return;
  }

  if (e.code === 'Space' && !typing) { setSpace(true); e.preventDefault(); }
  if (typing) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  if (mod && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) redo(); else undo();
    afterHistory(); return;
  }
  if (mod && e.key.toLowerCase() === 'd') {
    e.preventDefault();
    const ids = selectionIds();
    if (ids.length === 1) duplicateLayer(ids[0]);
    else if (ids.length > 1) {
      pushUndo();
      const copies = ids.map(id => duplicateLayer(id, { noUndo: true })).filter(Boolean);
      if (copies.length) selectMany(copies.map(c => c.id), copies[copies.length - 1].id);
    }
    renderLayers(); renderInspector(); draw();
    return;
  }
  if (mod && e.key.toLowerCase() === 'a') {
    e.preventDefault();
    selectAllLayers();
    return;
  }
  if (mod && e.key.toLowerCase() === 'g') {
    e.preventDefault();
    if (e.shiftKey) {
      const n = ungroupSelection();
      toast(n ? 'Ungrouped' : 'Nothing to ungroup');
    } else {
      const g = groupSelection();
      toast(g ? `Grouped ${selectionIds().length} objects` : 'Select two or more objects to group');
    }
    renderLayers(); renderInspector(); draw();
    return;
  }
  if (mod) return;
  const k = e.key.toLowerCase();
  const toolMap = { v: 'select', h: 'hand', r: 'rect', e: 'ellipse', t: 'text', p: 'label', s: 'scalebar' };
  if (toolMap[k]) { setTool(toolMap[k]); markTool(toolMap[k]); renderInspector(); return; }
  // one line tool; L/A/B/W pick the look it starts with
  const linePresets = { l: 'plain', a: 'arrow', b: 'curve', w: 'wave' };
  if (linePresets[k]) { setLineTool(linePresets[k]); markTool('line'); renderInspector(); return; }
  if (k === 'c') { enterCrop(); return; }
  if (k === 'g') { if (e.shiftKey) toggleGrid(); else toggleSnap(); return; }
  if (k === '0') { fitPage(); updateZoomLabel(); return; }
  if (k === '+' || k === '=') { zoomBy(1.25); updateZoomLabel(); return; }
  if (k === '-') { zoomBy(1 / 1.25); updateZoomLabel(); return; }
  if (k === '?' || (k === '/' && e.shiftKey)) { showModal('helpModal'); return; }
  if (k === 'escape') {
    if (state.warpEdit) { cancelWarp(); renderInspector(); }
    else if (state.cropEdit) { cancelCrop(); renderInspector(); }
    else { select(null); renderLayers(); renderInspector(); draw(); }
    return;
  }
  if (e.key === 'Enter' && state.warpEdit) { applyWarp(); renderInspector(); return; }
  if (e.key === 'Enter' && state.cropEdit) { applyCrop(); renderInspector(); return; }
  if ((e.key === 'Backspace' || e.key === 'Delete') && state.sel) {
    e.preventDefault();
    removeSelection(); renderLayers(); renderInspector(); draw(); return;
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

// ------------------------------------------------------------------ saving
async function makeThumb() {
  const d = state.doc;
  const dpi = Math.max(24, Math.min(300, 640 / Math.max(0.4, d.widthMm / 25.4)));
  const cv = renderToCanvas(dpi, { transparent: false, background: '#ffffff' });
  return cv.toDataURL('image/png');
}

async function saveProject(opts = {}) {
  if (ui.saving) return { ok: false, error: 'saving' };
  const asNew = !!opts.asNew;
  let id = asNew ? null : state.docId;

  if (!id) {
    const suggested = asNew ? `${state.title || 'Untitled figure'} copy` : (state.title || 'Untitled figure');
    const name = await askTitle({
      title: asNew ? 'Save as a new figure' : 'Save figure',
      value: suggested === 'Untitled figure' ? defaultTitle() : suggested,
      ok: 'Save',
      note: 'Saved to <code>~/Documents/FigureLab</code> — it appears in the gallery straight away.',
    });
    if (!name) { toast('Save canceled'); return { ok: false, canceled: true }; }
    state.title = name;
  }

  ui.saving = true;
  setSaveState('saving');
  try {
    const thumb = await makeThumb();
    const res = await io.librarySave({ id, title: state.title, doc: serializeDoc(), thumb });
    if (!res.ok) {
      toast('Save failed: ' + (res.error || 'unknown'));
      setSaveState('unsaved');
      return res;
    }
    state.docId = res.id;
    state.loadedId = res.id;
    state.title = res.meta.title;
    state.savedAt = res.meta.updatedAt;
    state.dirty = false;
    $('#docTitle').value = state.title;
    history.replaceState(null, '', '#/edit/' + res.id);
    setSaveState('saved');
    toast(res.created ? `Saved “${state.title}”` : 'Saved');
    flushAutosave();
    return res;
  } catch (err) {
    toast('Save failed: ' + err.message);
    setSaveState('unsaved');
    return { ok: false, error: String(err) };
  } finally {
    ui.saving = false;
  }
}

function saveAs() { return saveProject({ asNew: true }); }

function defaultTitle() {
  const d = new Date();
  const mon = d.toLocaleString(undefined, { month: 'short' });
  return `Figure ${d.getDate()} ${mon} ${String(d.getFullYear()).slice(2)}`;
}

async function backToGallery() {
  await flushAutosave();
  if (location.hash === '#/' || location.hash === '') route();
  else location.hash = '#/';
}

// ------------------------------------------------------------------ modals
function wireModals() {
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
  $('#btnExportDownload').addEventListener('click', () => runExport());
}

function openExportModal() {
  $('#exportName').value = 'figure.' + ext(ui.fmt);
  $('#dpiRow').style.display = (ui.fmt === 'svg' || ui.fmt === 'pdf') ? 'none' : 'flex';
  updateExportNote();
  showModal('exportModal');
}

function ext(fmt) {
  return { svg: 'svg', pdf: 'pdf', tiff8: 'tif', tiff16: 'tif' }[fmt] || 'png';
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
  $('#exportName').value = 'figure.' + ext(ui.fmt);
}

async function runExport() {
  const name = $('#exportName').value.trim() || 'figure';
  const btn = $('#btnExportDownload');
  const old = btn.textContent;
  btn.textContent = 'Exporting…'; btn.disabled = true;
  try {
    const res = await exportFigure({
      format: ui.fmt, dpi: ui.dpi, transparent: ui.bg === 'transparent', filename: name, mode: 'download',
    });
    if (res.ok) {
      hideModal();
      toast('Downloaded ' + (res.name || name));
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
