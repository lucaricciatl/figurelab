// "Cut a shape out of another": pick the two shapes by name instead of guessing from the selection.
// Front-most object cuts by default, but any cuttable layer can be chosen on either side.
import {
  state, selLayers, findLayer, pushUndo, changed, emit,
  selectMany, cutWith, isCuttable,
} from './model.js';
import { showModal, hideModal } from './modal.js';
import { draw } from './render.js';
import { renderLayers, renderInspector } from './inspector.js';

const $ = s => document.querySelector(s);
let wired = false;

const label = L => {
  const kind = L.type === 'ellipse' ? 'ellipse' : 'rect';
  return `${L.name || kind} — ${kind} ${fmt(L.w)}×${fmt(L.h)} mm`;
};
const fmt = v => (Math.round(v * 10) / 10).toString();

function cuttableLayers() {
  // bottom → top, the way they sit on the page
  return state.doc.layers.filter(l => isCuttable(l) && l.visible);
}

function fillSelect(sel, layers, value) {
  sel.textContent = '';
  for (const L of layers) {
    const o = document.createElement('option');
    o.value = L.id;
    o.textContent = label(L);
    sel.append(o);
  }
  if (value && layers.some(l => l.id === value)) sel.value = value;
}

function refreshNote() {
  const base = findLayer($('#cutBaseSel').value);
  const cutter = findLayer($('#cutCutterSel').value);
  const ok = !!base && !!cutter && base.id !== cutter.id;
  $('#btnCutOk').disabled = !ok;
  $('#cutNote').textContent = !ok
    ? 'Pick two different shapes.'
    : `“${cutter.name}” is cut out of “${base.name}” where they overlap.`;
}

function wire() {
  if (wired) return;
  wired = true;
  $('#btnCutCancel').addEventListener('click', hideModal);
  $('#cutBaseSel').addEventListener('change', refreshNote);
  $('#cutCutterSel').addEventListener('change', refreshNote);
  $('#btnCutOk').addEventListener('click', () => {
    const base = findLayer($('#cutBaseSel').value);
    const cutter = findLayer($('#cutCutterSel').value);
    if (!base || !cutter || base.id === cutter.id) return;
    const keep = $('#cutKeep').checked;
    pushUndo();
    const res = cutWith(base, cutter);
    if (res) {
      if (!keep && res !== 'swallowed') {
        state.doc.layers = state.doc.layers.filter(l => l.id !== cutter.id);
      }
      const gone = res === 'swallowed' || !state.doc.layers.some(l => l.id === base.id);
      if (!gone) selectMany([base.id], base.id);
      else { state.sel = null; state.selIds = []; }
      changed();
      emit('toast', res === 'swallowed'
        ? 'The cutting shape covers it completely — nothing left to keep'
        : `Cut “${cutter.name}” out of “${base.name}”`);
      renderLayers();
      renderInspector();
      emit('layers');
      emit('selection');
      draw();
    } else {
      emit('toast', 'Those two shapes do not overlap');
    }
    hideModal();
  });
}

export function openCutDialog(presetBaseId) {
  wire();
  const layers = cuttableLayers();
  if (layers.length < 2) {
    emit('toast', 'Cutting needs two rectangles or ellipses');
    return;
  }
  const picked = selLayers().filter(l => isCuttable(l));
  const order = state.doc.layers.map(l => l.id);
  const byPage = list => [...list].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));

  let base = presetBaseId && findLayer(presetBaseId);
  let cutter = null;
  if (!base && picked.length) base = byPage(picked)[0];           // the lowest selected shape
  if (picked.length > 1) {
    const sorted = byPage(picked);
    cutter = sorted[sorted.length - 1];                            // the top-most selected shape
  }
  if (!base) base = layers[0];
  if (!cutter || cutter.id === base?.id) {
    const idx = layers.findIndex(l => l.id === (base && base.id));
    cutter = layers[idx + 1] || layers.find(l => l.id !== base?.id) || null;
  }

  fillSelect($('#cutBaseSel'), layers, base && base.id);
  fillSelect($('#cutCutterSel'), layers, cutter && cutter.id);
  $('#cutKeep').checked = false;
  refreshNote();
  showModal('cutModal');
}
