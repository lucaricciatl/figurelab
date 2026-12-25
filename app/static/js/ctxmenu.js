// The context-menu builders and the wiring live here; imported by main.js at boot.
import { state, selLayers, selectionIds, selectMany, withGroups, topLayerAt, layerDefaults as makeLayer,
  addLayer, pushUndo, changed, emit, removeSelection, duplicateLayer,
  groupSelection, ungroupSelection, select, cutSelection, isCuttable } from './model.js';
import { openMenu } from './menu.js';
import { resetWarp, has3d } from './warp.js';
import { hasBend, resetBend, canBend } from './bend.js';
import { screenToDoc, screenToMm, syncTextMetrics, draw } from './render.js';
import { enterCrop, enterWarp, alignSelection, setTool } from './interact.js';
import { renderLayers, renderInspector, refreshLive } from './inspector.js';

const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? '\u2318' : 'Ctrl+';

function afterEdit() {
  renderLayers();
  renderInspector();
  draw();
}

export function duplicateSelection() {
  const ids = selectionIds();
  if (ids.length === 1) duplicateLayer(ids[0]);
  else if (ids.length > 1) {
    pushUndo();
    const copies = ids.map(id => duplicateLayer(id, { noUndo: true })).filter(Boolean);
    if (copies.length) selectMany(copies.map(c => c.id), copies[copies.length - 1].id);
  }
  afterEdit();
}

export function deleteSelection() {
  removeSelection();
  afterEdit();
}

export function moveSelectionZ(mode) {
  const ids = new Set(selectionIds());
  if (!ids.size) return;
  pushUndo();
  const arr = state.doc.layers.slice();
  if (mode === 'top') {
    state.doc.layers = [...arr.filter(l => !ids.has(l.id)), ...arr.filter(l => ids.has(l.id))];
  } else if (mode === 'bottom') {
    state.doc.layers = [...arr.filter(l => ids.has(l.id)), ...arr.filter(l => !ids.has(l.id))];
  } else if (mode === 'up') {
    for (let i = arr.length - 2; i >= 0; i--) {
      if (ids.has(arr[i].id) && !ids.has(arr[i + 1].id)) [arr[i], arr[i + 1]] = [arr[i + 1], arr[i]];
    }
    state.doc.layers = arr;
  } else {
    for (let i = 1; i < arr.length; i++) {
      if (ids.has(arr[i].id) && !ids.has(arr[i - 1].id)) [arr[i], arr[i - 1]] = [arr[i - 1], arr[i]];
    }
    state.doc.layers = arr;
  }
  changed(); emit('layers'); emit('selection'); draw();
}

function lockSelection(lock) {
  const layers = selLayers();
  if (!layers.length) return;
  pushUndo();
  for (const L of layers) L.locked = lock;
  afterEdit();
}

export function selectAllLayers() {
  const ids = state.doc.layers.filter(l => l.visible && !l.locked).map(l => l.id);
  if (ids.length) selectMany(ids, ids[ids.length - 1]);
  else select(null);
  afterEdit();
}

// a default-sized object at the point that was right-clicked
export function addLayerAt(type, at) {
  let L;
  if (type === 'text' || type === 'label') {
    const used = state.doc.layers.filter(l => l.type === 'label').map(l => String(l.text));
    let i = 0;
    while (used.includes(String.fromCharCode(97 + (i % 26)))) i++;
    L = type === 'label'
      ? makeLayer('label', { text: String.fromCharCode(97 + (i % 26)), x: at.x, y: at.y })
      : makeLayer('text', { text: 'Text', x: at.x, y: at.y });
    syncTextMetrics(L);
  } else if (type === 'line') {
    L = makeLayer('line', { x1: at.x, y1: at.y, x2: at.x + 24, y2: at.y, arrow: 'end' });
  } else {
    const w = type === 'ellipse' ? 30 : 34;
    const h = type === 'ellipse' ? 22 : 24;
    L = makeLayer(type, { x: at.x - w / 2, y: at.y - h / 2, w, h });
  }
  addLayer(L);
  afterEdit();
}

function alignMenu() {
  return [
    ['left', 'Left'], ['hcenter', 'Centre'], ['right', 'Right'],
    ['top', 'Top'], ['vcenter', 'Middle'], ['bottom', 'Bottom'],
  ].map(([how, label]) => ({
    label,
    action: () => { alignSelection(how); refreshLive(); draw(); },
  }));
}

function objectMenuItems(ctx) {
  const layers = selLayers();
  const n = layers.length;
  const one = n === 1 ? layers[0] : null;
  const gids = new Set(layers.map(l => l.gid).filter(Boolean));
  const tilted = layers.some(l => has3d(l));
  const deformed = layers.some(l => Array.isArray(l.quad));
  const allLocked = layers.length > 0 && layers.every(l => l.locked);
  const items = [
    { label: n > 1 ? `Duplicate ${n} objects` : 'Duplicate', shortcut: MOD + 'D', action: duplicateSelection },
    { label: n > 1 ? `Delete ${n} objects` : 'Delete', shortcut: '\u232b', action: deleteSelection },
    { sep: true },
    { label: 'Group', shortcut: MOD + 'G', disabled: n < 2, action: () => { groupSelection(); afterEdit(); } },
    { label: 'Ungroup', shortcut: MOD + '\u21e7G', disabled: !gids.size, action: () => { ungroupSelection(); afterEdit(); } },
    { sep: true },
    { label: 'Bring forward', shortcut: ']', action: () => moveSelectionZ('up') },
    { label: 'Send backward', shortcut: '[', action: () => moveSelectionZ('down') },
    { label: 'Bring to front', action: () => moveSelectionZ('top') },
    { label: 'Send to back', action: () => moveSelectionZ('bottom') },
    { sep: true },
    { label: 'Align to page', sub: alignMenu },
    { sep: true },
    {
      label: n > 1 ? `Merge ${n} objects into one` : 'Merge into one object',
      title: 'Bake the selection into a single image object',
      action: async () => {
        const { mergeSelection } = await import('./merge.js');
        const merged = await mergeSelection();
        if (merged) emit('toast', 'Merged into one object');
        afterEdit();
      },
    },
    { sep: true },
  ];
  const cuttable = layers.filter(isCuttable).length;
  items.push({
    label: 'Cut\u2026 choose the two shapes',
    title: 'Pick which shape is cut out of which, by name',
    action: async () => {
      const { openCutDialog } = await import('./cutdialog.js');
      openCutDialog();
    },
  });
  items.push({ sep: true });
  if (cuttable >= 2) {
    items.push({ label: 'Cut out the front shape', title: 'The top-most selected shape is removed from the others', action: () => { const n = cutSelection(); if (n) emit('toast', 'Cut out'); afterEdit(); } });
    items.push({ sep: true });
  } else if (one && isCuttable(one)) {
    items.push({
      label: 'Cut with shape\u2026',
      title: 'Then click the shape that should be cut out of this one',
      action: () => {
        state.cutBase = one.id;
        setTool('select');
        const cv = document.querySelector('#cv');
        if (cv) cv.style.cursor = 'crosshair';
        emit('toast', 'Click the shape to cut with');
        draw();
      },
    });
    items.push({ sep: true });
  }
  const rects = layers.filter(l => l.type === 'rect');
  if (rects.length) {
    // the corner radius lives far down the inspector; make it reachable from the canvas too
    const quick = [[0, 'Sharp corners'], [2, '2 mm'], [4, '4 mm'], [8, '8 mm'], [12, '12 mm']];
    items.push({
      label: 'Round corners',
      title: 'Corner radius in mm for every selected rectangle',
      sub: () => {
        const list = [[0, 'Sharp (0 mm)'], [2, '2 mm'], [4, '4 mm'], [8, '8 mm'], [12, '12 mm']]
          .map(([v, label]) => ({
            label,
            action: () => {
              pushUndo();
              for (const l of rects) { l.radius = v; l.corners = undefined; }
              changed(); emit('selection'); renderInspector(); draw();
              emit('toast', v === 0 ? 'Corners squared' : `Corners rounded ${v} mm`);
            },
          }));
        list.push({ sep: true });
        list.push({
          label: 'One corner at a time\u2026',
          title: 'Opens Fill & stroke, where each corner can be set on its own',
          action: () => {
            renderInspector();
            const rows = [...document.querySelectorAll('#inspectorBody .row')];
            const cb = rows.find(r => (r.querySelector('label')?.textContent || '') === 'Per corner')?.querySelector('input');
            if (cb && !cb.checked) cb.click();
            const el = rows.find(r => (r.querySelector('label')?.textContent || '') === 'Corner');
            if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
          },
        });
        return list;
      },
    });
  }
  if (one && one.type === 'image') {
    items.push({ label: 'Crop image\u2026', shortcut: 'C', action: () => { enterCrop(); renderInspector(); draw(); } });
    items.push({ label: 'Deform image\u2026', action: () => { enterWarp(); renderInspector(); draw(); } });
  }
  if (one && (one.type === 'text' || one.type === 'label')) {
    items.push({
      label: 'Edit text',
      action: () => {
        renderInspector();
        const box = document.querySelector('#inspectorBody textarea, #inspectorBody input.text');
        if (box) { box.focus(); if (box.select) box.select(); }
      },
    });
  }
  if (deformed) {
    items.push({
      label: 'Reset deform',
      action: () => { pushUndo(); for (const L of layers) resetWarp(L); changed(); emit('selection'); draw(); },
    });
  }
  if (layers.some(l => hasBend(l))) {
    items.push({
      label: 'Remove bend',
      action: () => { pushUndo(); for (const L of layers) resetBend(L); changed(); emit('selection'); draw(); },
    });
  }
  if (tilted) {
    items.push({
      label: 'Flatten 3D',
      action: () => {
        pushUndo();
        for (const L of layers) { L.rotX = 0; L.rotY = 0; }
        changed(); emit('selection'); draw();
      },
    });
  }
  items.push({ sep: true });
  items.push({ label: allLocked ? 'Unlock' : 'Lock', action: () => lockSelection(!allLocked) });
  return items;
}

function canvasMenuItems(at, hooks) {
  return [
    { label: 'Add image\u2026', action: () => hooks.openImages() },
    { label: 'Add text', shortcut: 'T', action: () => addLayerAt('text', at) },
    { label: 'Add panel label', shortcut: 'P', action: () => addLayerAt('label', at) },
    { sep: true },
    { label: 'Rectangle here', shortcut: 'R', action: () => addLayerAt('rect', at) },
    { label: 'Ellipse here', shortcut: 'E', action: () => addLayerAt('ellipse', at) },
    { label: 'Line here', shortcut: 'L', action: () => addLayerAt('line', at) },
    { sep: true },
    { label: 'Select all', shortcut: MOD + 'A', action: selectAllLayers },
    { sep: true },
    { label: 'Grid', shortcut: '\u21e7G', checked: hooks.gridOn(), action: () => hooks.toggleGrid() },
    { label: 'Snapping', shortcut: 'G', checked: state.snap, action: () => hooks.toggleSnap() },
    { sep: true },
    { label: 'Fit page', shortcut: '0', action: () => hooks.fitPage() },
    { label: 'Zoom 100%', action: () => hooks.zoom100() },
    { label: 'Shortcuts\u2026', shortcut: '?', action: () => hooks.help() },
  ];
}

// hooks: { openImages, gridOn, toggleGrid, toggleSnap, fitPage, zoom100, help }
export function wireContextMenu(cv, hooks) {
  cv.addEventListener('contextmenu', e => {
    e.preventDefault();
    e.stopPropagation();
    const r = cv.getBoundingClientRect();
    const p = screenToDoc(e.clientX - r.left, e.clientY - r.top);
    const hit = topLayerAt(state.doc, p, screenToMm(4));
    if (hit) {
      if (!selectionIds().includes(hit.id)) {
        selectMany(withGroups([hit.id]), hit.id);
        renderLayers(); renderInspector(); draw();
      }
      openMenu(e.clientX, e.clientY, objectMenuItems());
    } else {
      openMenu(e.clientX, e.clientY, canvasMenuItems(p, hooks));
    }
  });

  // the same object menu on a layers-panel row
  const list = document.querySelector('#layerList');
  if (list) {
    list.addEventListener('contextmenu', e => {
      const row = e.target.closest('.layer');
      if (!row || !row.dataset.id) return;
      e.preventDefault();
      e.stopPropagation();
      const id = row.dataset.id;
      if (!selectionIds().includes(id)) {
        selectMany(withGroups([id]), id);
        renderLayers(); renderInspector(); draw();
      }
      openMenu(e.clientX, e.clientY, objectMenuItems());
    });
  }
}
