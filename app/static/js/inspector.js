// Layers panel + property inspector.
import {
  state, selLayer, select, changed, pushUndo, emit, removeLayer,
  duplicateLayer, moveLayer, setLayerOrder, PT_TO_MM, MM_TO_PT, BLENDS, HEAD_STYLES,
  addLayer, layerDefaults, arrowPoints, setArrowPoints, effWeight, canRotate, canTilt, tipStraight, gridCfg,
  selectionIds, selLayers, isSelected, selectMany, withGroups, groupOf, groupMembers, groupSelection, ungroupSelection, removeSelection,
  selectionBounds, selectionCenter, selectionGroupId, groupRecord, snapshotLayer, rotateSelectionBy, tiltSelectionBy,
  moveSelectionBy, scaleLayerBetween, tiltDistance,
  figureCfg, applyFigureLineWidth, DASH_STYLES,
} from './model.js';
import { openFontPicker, weightsFor, splitFamily, fontStack, fonts as fontLib } from './fonts.js';
import { draw, syncTextMetrics } from './render.js';
import { enterCrop, applyCrop, cancelCrop, setTool, enterWarp, applyWarp, cancelWarp, applyLinePreset, alignSelection } from './interact.js';
import { BEND_KINDS, bendCfg, hasBend, canBend, bendAnchor } from './bend.js';
import { hasPerCorner } from './cut.js';
import { thumbUrl, getAsset, placementSize, retintSvgAsset } from './assets.js';
import { FRAME_SHAPES, frameRadius, frameMaxRadius, frameSeedRadius } from './frame.js';
import { isWarped } from './warp.js';

const $ = sel => document.querySelector(sel);
const h = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const live = [];

export function refreshLive() {
  for (const f of live) {
    if (document.activeElement === f.el) continue;
    const v = f.get();
    if (v === undefined || v === null) continue;
    if (typeof v === 'number') {
      const s = String(Math.round(v * 100) / 100);
      if (f.el.value !== s) f.el.value = s;
    } else if (f.el.value !== String(v)) {
      f.el.value = v;
    }
  }
}

// which groups are expanded in the layers panel
state.expandedGroups = state.expandedGroups || new Set();

// ------------------------------------------------------------------ controls
function numInput(opts) {
  const i = h('input', 'num');
  i.type = 'number';
  i.step = opts.step ?? 0.5;
  if (opts.min !== undefined) i.min = opts.min;
  if (opts.max !== undefined) i.max = opts.max;
  i.value = round2(opts.value);
  i.addEventListener('input', () => {
    const v = parseFloat(i.value);
    if (!Number.isFinite(v)) return;
    const clamped = Math.max(opts.min ?? -1e6, Math.min(opts.max ?? 1e6, v));
    opts.onInput(clamped);
    if (opts.after) opts.after();
    draw();
  });
  i.addEventListener('change', () => { emit('layers'); });
  if (opts.liveGet) live.push({ el: i, get: opts.liveGet });
  return i;
}

function slider(opts) {
  const wrap = h('div', 'pair');
  const r = h('input');
  r.type = 'range';
  r.min = opts.min ?? 0; r.max = opts.max ?? 100; r.step = opts.step ?? 1;
  r.value = opts.value;
  const val = h('span', 'val', fmtVal(opts.value, opts.fmt));
  r.addEventListener('input', () => {
    const v = parseFloat(r.value);
    val.textContent = fmtVal(v, opts.fmt);
    opts.onInput(v);
    draw();
  });
  r.addEventListener('change', () => emit('layers'));
  wrap.append(r, val);
  if (opts.liveGet) live.push({ el: r, get: opts.liveGet });
  return wrap;
}
function fmtVal(v, f) { return f ? f(v) : String(v); }

function colorInput(value, onInput) {
  const i = h('input');
  i.type = 'color';
  i.value = normalizeColor(value);
  i.addEventListener('input', () => { onInput(i.value); draw(); });
  i.addEventListener('change', () => emit('layers'));
  return i;
}
function normalizeColor(c) {
  if (!c) return '#000000';
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  if (/^#[0-9a-f]{3}$/i.test(c)) return '#' + c[1] + c[1] + c[2] + c[2] + c[3] + c[3];
  return '#000000';
}

function checkbox(label, value, onInput) {
  const l = h('label', 'check');
  const i = h('input');
  i.type = 'checkbox';
  i.checked = !!value;
  i.addEventListener('change', () => { onInput(i.checked); draw(); emit('layers'); });
  l.append(i, h('span', '', label));
  return l;
}

function textInput(value, onInput) {
  const i = h('input', 'text');
  i.value = value ?? '';
  i.addEventListener('input', () => { onInput(i.value); draw(); });
  return i;
}

function selectInput(options, value, onInput) {
  const s = h('select', 'sel selectall');
  for (const o of options) {
    const opt = h('option', '', o.label);
    opt.value = o.value;
    if (o.value === value) opt.selected = true;
    s.append(opt);
  }
  s.addEventListener('change', () => { onInput(s.value); draw(); emit('layers'); });
  return s;
}

function seg(options, value, onInput) {
  const wrap = h('div', 'chips');
  for (const o of options) {
    const b = h('button', 'chip' + (o.value === value ? ' on' : ''), o.label);
    b.addEventListener('click', () => {
      onInput(o.value); draw(); emit('layers');
      [...wrap.children].forEach(c => c.classList.remove('on'));
      b.classList.add('on');
    });
    wrap.append(b);
  }
  return wrap;
}

function row(label, ...nodes) {
  const r = h('div', 'row');
  r.append(h('label', '', label), ...nodes);
  return r;
}
function unitRow(label, input, unit) {
  const r = h('div', 'row');
  r.append(h('label', '', label), input, h('span', 'unit', unit));
  return r;
}
function group(title, build) {
  const g = h('div', 'igroup');
  const head = h('div', 'ghead', title);
  head.append(h('div', 'spacer'));
  const body = h('div', 'gbody');
  build(body, head);
  g.append(head, body);
  return g;
}
function pair(...inputs) {
  const p = h('div', 'pair');
  p.append(...inputs);
  return p;
}

// ------------------------------------------------------------------ inspector
export function renderInspector() {
  live.length = 0;
  const body = $('#inspectorBody');
  const L = selLayer();
  const title = $('#inspectorTitle');
  body.innerHTML = '';
  if (!L) {
    title.textContent = 'Properties';
    syncCropButtons(false);
    body.append(h('div', 'insp-empty',
      'Nothing selected. Click an image or shape, or pick a tool on the left and drag on the page.'));
    body.append(h('div', 'insp-empty',
      'Shift-click or drag a band to select several objects — then Group them (button in the Layers header, right-click or Ctrl/⌘+G), or Cut one shape out of another (✂).'));
    const page = group('Page', b => {
      b.append(
        unitRow('Width', numInput({ value: state.doc.widthMm, step: 1, min: 10, max: 500, onInput: v => { state.doc.widthMm = v; emit('page'); draw(); } }), 'mm'),
        unitRow('Height', numInput({ value: state.doc.heightMm, step: 1, min: 10, max: 500, onInput: v => { state.doc.heightMm = v; emit('page'); draw(); } }), 'mm'),
        row('Background', colorInput(state.doc.background, v => { state.doc.background = v; emit('page'); })),
      );
      const g = gridCfg();
      b.append(checkbox('Show grid', g.on, v => { g.on = v; emit('page'); draw(); }));
      b.append(checkbox('Snap to grid', g.snap, v => { g.snap = v; changed(); draw(); }));
      b.append(unitRow('Grid step', numInput({ value: g.step, step: 1, min: 1, max: 50,
        onInput: v => { g.step = v; changed(); draw(); } }), 'mm'));
      b.append(h('div', 'insp-empty', 'Layers snap to the grid, the page edges and other layers; Alt during a drag ignores snapping.'));

      // figure-wide line size: the default for new shapes, and a one-click uniform weight
      b.append(unitRow('Line size', numInput({ value: figureCfg() * MM_TO_PT, step: 0.25, min: 0.1, max: 40,
        onInput: v => { state.doc.lineW = v * PT_TO_MM; changed(); } }), 'pt'));
      b.append(btn('Apply to all shapes', () => {
        pushUndo();
        const n = applyFigureLineWidth(figureCfg());
        changed(); renderLayers(); draw();
        emit('toast', n ? `Line size applied to ${n} layer${n === 1 ? '' : 's'}` : 'No stroked layers');
      }));
      b.append(h('div', 'insp-empty', 'New lines and shapes start at this width; Apply sets it on every stroked layer.'));
    });
    body.append(page);
    return;
  }
  // ---- several objects (or exactly one group)
  const many = selLayers();
  if (many.length > 1) {
    const gid = many.every(l => l.gid && l.gid === many[0].gid) ? many[0].gid : null;
    const g = gid ? groupOf(many[0]) : null;
    title.textContent = g ? 'Group' : `${many.length} objects`;
    body.append(group(g ? 'Group' : 'Selection', b => {
      b.append(h('div', 'insp-empty', g
        ? `${g.name} — ${many.length} separate objects. Every move, resize, turn and tilt below is applied to all of them together.`
        : `${many.length} objects selected. Shift-click adds or removes, drag on empty canvas to band-select.`));
      if (g) {
        // the parts are listed for information only — picking one selects the whole group again
        const list = h('div', 'members');
        for (const m of [...many].reverse()) {
          const row = h('div', 'memberrow');
          row.append(h('span', 'mtype', TYPE_GLYPH[m.type] || '□'), h('span', 'mname', m.name || m.type));
          list.append(row);
        }
        b.append(list);
        b.append(h('div', 'insp-empty', 'A group is edited as a whole; Ungroup to touch one object on its own.'));
      }
      if (g) {
        b.append(btn('Ungroup', () => { ungroupSelection(); renderLayers(); renderInspector(); draw(); }));
      } else {
        b.append(btn('Group selection  ⌘G', () => {
          groupSelection();
          renderLayers(); renderInspector(); draw();
        }));
      }
      // the group is one object: position, size, rotation and tilt act on all of it
      const bounds = selectionBounds();
      const gid = selectionGroupId();
      const gRec = gid ? groupRecord(gid) : null;
      const snaps = () => { const o = {}; for (const l of selLayers()) o[l.id] = snapshotLayer(l); return o; };

      b.append(unitRow('X', numInput({ value: bounds.x, step: 1, min: -500, max: 1000, liveGet: () => selectionBounds().x,
        onInput: v => { const d = v - selectionBounds().x; moveSelectionBy(d, 0); changed(); } }), 'mm'));
      b.append(unitRow('Y', numInput({ value: bounds.y, step: 1, min: -500, max: 1000, liveGet: () => selectionBounds().y,
        onInput: v => { const d = v - selectionBounds().y; moveSelectionBy(0, d); changed(); } }), 'mm'));
      b.append(unitRow('W', numInput({ value: bounds.w, step: 1, min: 1, max: 1000,
        onInput: v => {
          const from = selectionBounds();
          const to = { x: from.x, y: from.y, w: Math.max(1, v), h: from.h };
          const sn = snaps();
          for (const l of selLayers()) scaleLayerBetween(l, sn[l.id], from, to);
          changed();
        } }), 'mm'));
      b.append(unitRow('H', numInput({ value: bounds.h, step: 1, min: 1, max: 1000,
        onInput: v => {
          const from = selectionBounds();
          const to = { x: from.x, y: from.y, w: from.w, h: Math.max(1, v) };
          const sn = snaps();
          for (const l of selLayers()) scaleLayerBetween(l, sn[l.id], from, to);
          changed();
        } }), 'mm'));
      if (gRec) {
        b.append(unitRow('Rotate', numInput({ value: Number(gRec.rot) || 0, step: 1, min: -360, max: 360,
          onInput: v => {
            const pivot = selectionCenter();
            const cur = Number(gRec.rot) || 0;
            rotateSelectionBy(v - cur, pivot, snaps());
            changed();
          } }), '°'));
        b.append(unitRow('Tilt X', numInput({ value: Number(gRec.rotX) || 0, step: 1, min: -89, max: 89,
          onInput: v => {
            const pivot = selectionCenter();
            const cur = Number(gRec.rotX) || 0;
            tiltSelectionBy(v - cur, 0, pivot, tiltDistance(selectionBounds()), snaps());
            changed();
          } }), '°'));
        b.append(unitRow('Tilt Y', numInput({ value: Number(gRec.rotY) || 0, step: 1, min: -89, max: 89,
          onInput: v => {
            const pivot = selectionCenter();
            const cur = Number(gRec.rotY) || 0;
            tiltSelectionBy(0, v - cur, pivot, tiltDistance(selectionBounds()), snaps());
            changed();
          } }), '°'));
      }

      // ---- the same change on every selected object
      const prim = many[0];
      const forEachSel = fn => { for (const l of many) fn(l); changed(); draw(); };
      b.append(group('Apply to all', b2 => {
        b2.append(row('Opacity', slider({ value: Math.round((prim.opacity ?? 1) * 100), min: 0, max: 100,
          onInput: x => forEachSel(l => { l.opacity = x / 100; }) })));
        if (many.some(l => l.fill !== undefined)) {
          b2.append(row('Fill', checkbox('', many.every(l => l.fillOn !== false), val => {
            pushUndo(); forEachSel(l => { if (l.fill !== undefined) l.fillOn = val; }); emit('selection');
          }), colorInput(prim.fill || '#ffffff', c => forEachSel(l => { if (l.fill !== undefined) { l.fill = c; l.fillOn = true; } }))));
        }
        if (many.some(l => l.stroke !== undefined)) {
          b2.append(row('Stroke', checkbox('', many.every(l => !!l.strokeOn), val => {
            pushUndo(); forEachSel(l => { if (l.stroke !== undefined) l.strokeOn = val; }); emit('selection');
          }), colorInput(prim.stroke || '#111318', c => forEachSel(l => { if (l.stroke !== undefined) { l.stroke = c; l.strokeOn = true; } }))));
          b2.append(unitRow('Width', numInput({ value: (prim.strokeW || 0) * MM_TO_PT, step: 0.25, min: 0, max: 40,
            onInput: v => forEachSel(l => { if (l.stroke !== undefined) l.strokeW = v * PT_TO_MM; }) }), 'pt'));
        }
        if (many.some(l => l.type === 'rect')) {
          b2.append(unitRow('Corner', numInput({ value: prim.radius || 0, step: 0.5, min: 0, max: 60,
            onInput: v => { pushUndo(); forEachSel(l => { if (l.type === 'rect') { l.radius = v; l.corners = undefined; } }); } }), 'mm'));
        }
        const bendable = many.filter(l => canBend(l));
        if (bendable.length) {
          const pb = prim.bend && prim.bend.kind ? prim.bend : { kind: 'arc', amount: 0 };
          const chips2 = h('div', 'chips');
          for (const k of [{ id: null, label: 'None' }, ...BEND_KINDS]) {
            const c = h('button', 'chip' + (pb.kind === k.id && (k.id || !bendable.some(l => hasBend(l))) ? ' on' : ''), k.label);
            c.addEventListener('click', () => {
              pushUndo();
              for (const l of bendable) {
                const bd = bendCfg(l);
                if (!k.id) { bd.amount = 0; }
                else { bd.kind = k.id; if (Math.abs(bd.amount) < 0.02) bd.amount = 0.4; }
              }
              changed(); emit('selection'); renderInspector(); draw();
            });
            chips2.append(c);
          }
          b2.append(row('Bend', chips2));
          b2.append(unitRow('Amount', numInput({ value: Math.round((pb.amount || 0) * 100), step: 5, min: -100, max: 100,
            onInput: v => { for (const l of bendable) { if (canBend(l)) bendCfg(l).amount = v / 100; } changed(); draw(); } }), '%'));
          const vertical = pb.kind === 'arch';
          const anchors2 = h('div', 'chips');
          for (const [id, label] of vertical
            ? [['start', 'Top'], ['centre', 'Middle'], ['end', 'Bottom']]
            : [['start', 'Left'], ['centre', 'Centre'], ['end', 'Right']]) {
            const c = h('button', 'chip' + (bendAnchor(prim) === id ? ' on' : ''), label);
            c.title = `Keep the ${label.toLowerCase()} edge fixed on every bent object`;
            c.addEventListener('click', () => {
              pushUndo();
              for (const l of bendable) bendCfg(l).anchor = id;
              changed(); emit('selection'); renderInspector(); draw();
            });
            anchors2.append(c);
          }
          b2.append(row('Anchor', anchors2));
        }
        const tiltable = many.filter(l => canTilt(l));
        if (tiltable.length) {
          b2.append(unitRow('Tilt X', numInput({ value: Number(prim.rotX) || 0, step: 1, min: -89, max: 89,
            onInput: v => forEachSel(l => { if (canTilt(l)) l.rotX = v; }) }), '°'));
          b2.append(unitRow('Tilt Y', numInput({ value: Number(prim.rotY) || 0, step: 1, min: -89, max: 89,
            onInput: v => forEachSel(l => { if (canTilt(l)) l.rotY = v; }) }), '°'));
        }
        const dashable = many.filter(l => l.stroke !== undefined);
        if (dashable.length) {
          const curDash = prim.dashStyle || ((prim.dash || 0) > 0 ? 'dashed' : 'solid');
          b2.append(row('Pattern', seg(DASH_STYLES.map(d => ({ value: d.id, label: d.label })), curDash,
            val => { pushUndo(); forEachSel(l => { if (l.stroke !== undefined) l.dashStyle = val; }); emit('selection'); })));
        }
      }));

      const cuttable = many.filter(l => l.type === 'rect' || l.type === 'ellipse').length;
      if (cuttable >= 1) {
        b.append(btn('Cut\u2026 choose the two shapes', async () => {
          const { openCutDialog } = await import('./cutdialog.js');
          openCutDialog();
        }));
      }
      if (cuttable >= 2) {
        b.append(btn('Cut out the front shape', async () => {
          const { cutSelection } = await import('./model.js');
          cutSelection();
          renderLayers(); renderInspector(); draw();
        }));
      }
      b.append(btn('Merge into one object', async () => {
        const { mergeSelection } = await import('./merge.js');
        const merged = await mergeSelection();
        if (merged) emit('toast', 'Merged into one object');
        renderLayers(); renderInspector(); draw();
      }));
      const align = h('div', 'chips');
      for (const [how, label, title2] of [
        ['left', 'Left', 'Align left'], ['hcenter', 'Centre', 'Centre horizontally'], ['right', 'Right', 'Align right'],
        ['top', 'Top', 'Align top'], ['vcenter', 'Middle', 'Centre vertically'], ['bottom', 'Bottom', 'Align bottom'],
      ]) {
        const c = h('button', 'chip', label);
        c.title = title2;
        c.addEventListener('click', () => { alignSelection(how); draw(); });
        align.append(c);
      }
      b.append(row('Align', align));
      b.append(btn('Delete selection', () => {
        removeSelection(); renderLayers(); renderInspector(); draw();
      }));
    }));
    return;
  }

  title.textContent = layerTitle(L);
  if (L.gid && groupMembers(L.gid).length > 1) {
    // a grouped layer is never edited alone: fall back to the whole group
    const ids = groupMembers(L.gid).map(m => m.id);
    selectMany(ids, ids[ids.length - 1]);
    renderLayers(); renderInspector(); draw();
    return;
  }
  syncCropButtons(!!state.cropEdit);

  if (state.cropEdit && state.cropEdit.id === L.id) {
    body.append(group('Crop', b => {
      b.append(h('div', 'insp-empty', 'Drag on the image or its green handles, then apply.'));
      const apply = h('button', 'btn accent grow', 'Apply crop');
      const cancel = h('button', 'btn ghost grow', 'Cancel');
      apply.addEventListener('click', () => { applyCrop(); renderInspector(); });
      cancel.addEventListener('click', () => { cancelCrop(); renderInspector(); });
      b.append(pair(apply, cancel));
    }));
  }

  if (state.warpEdit && state.warpEdit.id === L.id) {
    body.append(group('Deform', b => {
      b.append(h('div', 'insp-empty', 'Drag the four green corners, then apply. The image is remapped, not cropped.'));
      const apply = h('button', 'btn accent grow', 'Apply deform');
      const cancel = h('button', 'btn ghost grow', 'Cancel');
      apply.addEventListener('click', () => { applyWarp(); renderInspector(); });
      cancel.addEventListener('click', () => { cancelWarp(); renderInspector(); });
      b.append(pair(apply, cancel));
    }));
  }

  // ---- image
  if (L.type === 'image') {
    const a = getAsset(L);
    const gImage = group('Image', b => {
      const info = h('div', 'insp-empty');
      info.style.padding = '0';
      info.textContent = a
        ? `${a.name} · ${a.width} × ${a.height} px · ${Math.round(a.dpi)} dpi`
        : 'missing image data';
      b.append(info);
      b.append(pair(
        btn('Crop', () => enterCrop()),
        btn('Deform', () => enterWarp()),
      ));
      if (isWarped(L)) {
        b.append(btn('Reset deform', () => {
          pushUndo();
          delete L.quad;
          changed(); emit('selection'); draw();
        }));
      }
      b.append(pair(
        btn('Original size', () => {
          if (!a) return;
          pushUndo();
          const s = placementSize({ ...a, dpi: a.dpi }, state.doc);
          L.w = a.width / (a.dpi || 300) * 25.4;
          L.h = a.height / (a.dpi || 300) * 25.4;
          changed(); draw(); emit('selection');
        }),
      ));
      b.append(pair(
        btn('Fit page width', () => {
          pushUndo();
          const k = (state.doc.widthMm * 0.92) / L.w;
          L.w *= k; L.h *= k; L.x = (state.doc.widthMm - L.w) / 2;
          changed(); draw(); emit('selection');
        }),
        btn('Fit page', () => {
          pushUndo();
          const k = Math.min(state.doc.widthMm * 0.92 / L.w, state.doc.heightMm * 0.92 / L.h);
          L.w *= k; L.h *= k;
          L.x = (state.doc.widthMm - L.w) / 2; L.y = (state.doc.heightMm - L.h) / 2;
          changed(); draw(); emit('selection');
        }),
      ));
    });

    if (!L.border) L.border = { on: false, color: '#111318', w: 0.3, shape: 'rect', radius: 2 };
    if (!L.border.shape) L.border.shape = 'rect';
    const gFrame = group('Frame', b => {
      b.append(row('Outline',
        checkbox('', L.border.on, val => { L.border.on = val; changed(); emit('selection'); }),
        colorInput(L.border.color, c => { L.border.color = c; changed(); })));
      b.append(row('Shape', seg(FRAME_SHAPES.map(s => ({ value: s.id, label: s.label })), L.border.shape,
        val => {
          L.border.shape = val;
          // land on a radius that makes the picked shape look like itself
          if (val === 'round' || val === 'arch') L.border.radius = frameSeedRadius(val, L.w, L.h);
          changed(); emit('selection');
        })));
      b.append(unitRow('Width', numInput({ value: (L.border.w ?? 0.3) * MM_TO_PT, step: 0.25, min: 0.1, max: 20,
        onInput: v => { L.border.w = v * PT_TO_MM; changed(); } }), 'pt'));
      dashControls(b, L.border);
      if (L.border.shape === 'round' || L.border.shape === 'arch') {
        b.append(unitRow(L.border.shape === 'arch' ? 'Arch' : 'Corner', numInput({
          value: frameRadius(L), step: 0.5, min: 0, max: frameMaxRadius(L.border.shape, L.w, L.h),
          onInput: v => { L.border.radius = v; changed(); } }), 'mm'));
      }
    });

    const gCrop = group('Crop · % of image', b => {
      const c = L.crop || { x: 0, y: 0, w: 1, h: 1 };
      const set = (k, v, lim = 100) => {
        const val = Math.max(0, Math.min(lim, v)) / 100;
        if (k === 'w') c.w = Math.max(0.01, Math.min(1 - c.x, val));
        else if (k === 'h') c.h = Math.max(0.01, Math.min(1 - c.y, val));
        else if (k === 'x') c.x = Math.max(0, Math.min(1 - c.w, val));
        else c.y = Math.max(0, Math.min(1 - c.h, val));
        L.crop = c;
        changed();
      };
      b.append(row('Left %', numInput({ value: c.x * 100, step: 1, min: 0, max: 100, onInput: v => set('x', v) })));
      b.append(row('Top %', numInput({ value: c.y * 100, step: 1, min: 0, max: 100, onInput: v => set('y', v) })));
      b.append(row('Width %', numInput({ value: c.w * 100, step: 1, min: 1, max: 100, onInput: v => set('w', v) })));
      b.append(row('Height %', numInput({ value: c.h * 100, step: 1, min: 1, max: 100, onInput: v => set('h', v) })));
      b.append(pair(
        btn('Reset crop', () => {
          pushUndo();
          L.crop = { x: 0, y: 0, w: 1, h: 1 };
          changed(); emit('selection'); draw();
        }),
        btn('Crop tool', () => enterCrop()),
      ));
    });

    const v = L.vignette;
    const gVig = group('Vignette', b => {
      b.append(checkbox('Enable vignette', v.on, val => { v.on = val; changed(); emit('selection'); }));
      // the sliders first: they are what gets used, the mode/shape is set once
      b.append(row('Radius', slider({ value: Math.round(v.r * 100), min: 10, max: 140, onInput: x => { v.r = x / 100; changed(); } })));
      b.append(row('Feather', slider({ value: Math.round(v.feather * 100), min: 0, max: 100, onInput: x => { v.feather = x / 100; changed(); } })));
      b.append(row('Centre X', slider({ value: Math.round(v.cx * 100), min: 0, max: 100, onInput: x => { v.cx = x / 100; changed(); } })));
      b.append(row('Centre Y', slider({ value: Math.round(v.cy * 100), min: 0, max: 100, onInput: x => { v.cy = x / 100; changed(); } })));
      b.append(row('Mode', seg([{ value: 'mask', label: 'Feather' }, { value: 'shade', label: 'Shade' }], v.mode,
        val => { v.mode = val; changed(); emit('selection'); })));
      if (v.mode === 'mask') {
        b.append(row('Shape', seg([{ value: 'ellipse', label: 'Ellipse' }, { value: 'rect', label: 'Rect' }], v.shape,
          val => { v.shape = val; changed(); emit('selection'); })));
      }
      if (v.mode === 'shade') {
        b.append(row('Strength', slider({ value: Math.round(v.amount * 100), min: 0, max: 100, onInput: x => { v.amount = x / 100; changed(); } })));
      } else {
        b.append(checkbox('Keep outside (invert)', v.invert, val => { v.invert = val; changed(); emit('selection'); }));
      }
    });
    // vignette first: it is the control people reach for most on an image
    body.append(gImage, gVig, gCrop, gFrame);
  }

  // ---- holes punched out of a shape
  if ((L.type === 'rect' || L.type === 'ellipse') && Array.isArray(L.cuts) && L.cuts.length) {
    body.append(group(`Holes (${L.cuts.length})`, b => {
      L.cuts.forEach((hole, i) => {
        const box = h('div', 'holecard');
        const head = h('div', 'holerow');
        const kind = h('button', 'chip' + (hole.kind === 'ellipse' ? ' on' : ''), hole.kind === 'ellipse' ? 'Ellipse' : 'Rect');
        kind.title = 'Switch this hole between a rectangle and an ellipse';
        kind.addEventListener('click', () => {
          pushUndo();
          hole.kind = hole.kind === 'ellipse' ? 'rect' : 'ellipse';
          changed(); emit('selection'); renderInspector(); draw();
        });
        const del = h('button', 'chip danger', '✕');
        del.title = 'Fill this hole back in';
        del.addEventListener('click', () => {
          pushUndo();
          L.cuts.splice(i, 1);
          if (!L.cuts.length) L.cuts = [];
          changed(); emit('selection'); renderInspector(); draw();
        });
        head.append(kind, del);
        box.append(head);
        box.append(pair(
          numInput({ value: hole.cx, step: 0.5, min: -1e4, max: 1e4, onInput: v => { hole.cx = v; changed(); } }),
          numInput({ value: hole.cy, step: 0.5, min: -1e4, max: 1e4, onInput: v => { hole.cy = v; changed(); } }),
        ));
        box.append(pair(
          numInput({ value: hole.rx * 2, step: 0.5, min: 0.1, max: 1e4, onInput: v => { hole.rx = Math.max(0.05, v / 2); changed(); } }),
          numInput({ value: hole.ry * 2, step: 0.5, min: 0.1, max: 1e4, onInput: v => { hole.ry = Math.max(0.05, v / 2); changed(); } }),
        ));
        box.append(unitRow('Angle', numInput({ value: hole.ang || 0, step: 1, min: -360, max: 360,
          onInput: v => { hole.ang = v; changed(); } }), '°'));
        const hint = h('div', 'holenote', 'X, Y = centre of the hole · W, H in mm');
        box.append(hint);
        b.append(box);
      });
      b.append(btn('Fill all holes', () => {
        pushUndo();
        L.cuts = [];
        changed(); emit('selection'); renderInspector(); draw();
      }));
    }));
  }

  // ---- rect / ellipse
  if (L.type === 'rect' || L.type === 'ellipse') {
    body.append(group('Fill & stroke', b => {
      const fillOn = checkbox('', L.fillOn, val => { L.fillOn = val; changed(); emit('selection'); });
      b.append(row('Fill', fillOn, colorInput(L.fill, c => { L.fill = c; changed(); })));
      b.append(row('Stroke', checkbox('', L.strokeOn, val => { L.strokeOn = val; changed(); emit('selection'); }),
        colorInput(L.stroke, c => { L.stroke = c; changed(); })));
      b.append(unitRow('Width', numInput({ value: L.strokeW * MM_TO_PT, step: 0.25, min: 0, max: 40, onInput: v => { L.strokeW = v * PT_TO_MM; changed(); } }), 'pt'));
      dashControls(b, L);
      if (L.type === 'rect') {
        b.append(unitRow('Corner', numInput({ value: L.radius || 0, step: 0.5, min: 0, max: 60,
          onInput: v => { L.radius = v; changed(); } }), 'mm'));
        // rounding one corner at a time: a panel can stay flush on the side that meets the frame
        const perOn = Array.isArray(L.corners) && L.corners.length === 4 && hasPerCorner(L);
        b.append(row('Per corner', checkbox('', perOn, () => {
          pushUndo();
          if (perOn) { L.corners = undefined; }
          else {
            const r = Math.max(0, Math.min(L.radius || 0, Math.min(L.w, L.h) / 2));
            L.corners = [r, r, r, r];
            L.radius = 0;
          }
          changed(); emit('selection'); renderInspector(); draw();
        })));
        if (perOn) {
          const names = ['Top left', 'Top right', 'Bottom right', 'Bottom left'];
          L.corners.forEach((v, i) => {
            b.append(unitRow(names[i], numInput({ value: v, step: 0.5, min: 0, max: 60,
              onInput: x => { L.corners[i] = x; changed(); } }), 'mm'));
          });
        }
      }
    }));
  }

  // ---- line / arrow (straight, bent, any head on either end)
  if (L.type === 'line' || L.type === 'arrow') {
    if (L.headStyle === undefined) L.headStyle = 'triangle';
    if (L.curve === undefined) L.curve = 0;
    body.append(group('Line & arrow', b => {
      // one starting look: a line is always a line, these add heads / bend / wave to it
      const styles = h('div', 'chips');
      for (const [id, label, title] of [
        ['plain', 'Line', 'Plain line, no head'],
        ['arrow', 'Arrow', 'Head at the end'],
        ['both', 'Double', 'Heads at both ends'],
        ['curve', 'Curved', 'Bend the line'],
        ['wave', 'Wavy', 'Sine wave along the line'],
      ]) {
        const chip = h('button', 'chip', label);
        chip.title = title;
        chip.addEventListener('click', () => {
          pushUndo();
          applyLinePreset(L, id);
          changed(); emit('selection'); renderLayers(); draw();
        });
        styles.append(chip);
      }
      b.append(row('Style', styles));
      b.append(row('Stroke', colorInput(L.stroke, c => { L.stroke = c; changed(); })));
      b.append(unitRow('Width', numInput({ value: L.strokeW * MM_TO_PT, step: 0.25, min: 0, max: 40, onInput: v => { L.strokeW = v * PT_TO_MM; changed(); } }), 'pt'));
      dashControls(b, L);
      b.append(row('Heads', seg([{ value: 'none', label: 'None' }, { value: 'end', label: 'End' }, { value: 'both', label: 'Both' }], L.arrow,
        val => { L.arrow = val; changed(); emit('selection'); })));
      if (L.arrow && L.arrow !== 'none') {
        b.append(row('Tip', seg(HEAD_STYLES.map(s => ({ value: s.id, label: s.label })), L.headStyle,
          val => { L.headStyle = val; changed(); emit('selection'); })));
        b.append(unitRow('Tip size', numInput({ value: L.head || 2.2, step: 0.25, min: 0.4, max: 20, onInput: v => { L.head = v; changed(); } }), 'mm'));
        b.append(h('div', 'insp-empty', 'Minimum tip length — the head grows with the stroke width so it never looks flat.'));
        if (Math.abs(L.wave || 0) > 0.01 || Math.abs(L.curve || 0) > 0.01) {
          b.append(row('Tip align', seg([
            { value: 'chord', label: 'Straight' },
            { value: 'tangent', label: 'Follow path' },
          ], tipStraight(L) ? 'chord' : 'tangent',
            v => { L.tipStraight = v === 'chord'; changed(); emit('selection'); })));
        }
      }
      // bend: drag the diamond on the curve, or type a signed offset in mm
      const bendNum = numInput({ value: L.curve, step: 1, min: -200, max: 200, onInput: v => { L.curve = v; changed(); } });
      const bendSlider = h('input');
      bendSlider.type = 'range'; bendSlider.min = -60; bendSlider.max = 60; bendSlider.step = 1;
      bendSlider.value = Math.round(L.curve);
      bendSlider.addEventListener('input', () => {
        L.curve = parseFloat(bendSlider.value);
        bendNum.value = L.curve;
        changed(); draw();
      });
      b.append(row('Bend', bendSlider));
      const straight = h('button', 'minibtn', '⟲');
      straight.title = 'Straighten (bend = 0)';
      straight.addEventListener('click', () => {
        pushUndo(); L.curve = 0; bendSlider.value = 0; bendNum.value = 0;
        changed(); draw(); emit('selection');
      });
      const bendRow = h('div', 'row');
      bendRow.append(h('label', '', 'Bend mm'), bendNum, h('span', 'unit', 'mm'), straight);
      b.append(bendRow);

      // wave: a sine riding on the path — amplitude here, one cycle per `waveLen` mm
      b.append(unitRow('Wave', numInput({ value: L.wave || 0, step: 0.5, min: 0, max: 12,
        onInput: v => { L.wave = v; changed(); } }), 'mm'));
      b.append(unitRow('Period', numInput({ value: L.waveLen || 8, step: 0.5, min: 1, max: 80,
        onInput: v => { L.waveLen = v; changed(); } }), 'mm'));
      b.append(h('div', 'insp-empty', 'Wave > 0 draws a sine that fades into both ends; heads follow it only when Tip align is Follow path.'));
    }));
  }

  // ---- text
  if (L.type === 'text') {
    body.append(group('Text', b => {
      const ta = h('textarea', 'txt');
      ta.value = L.text ?? '';
      ta.addEventListener('input', () => { L.text = ta.value; syncTextMetrics(L); changed(); draw(); });
      b.append(ta);
      const hint = h('div', 'insp-empty');
      hint.style.padding = '2px 0 0';
      hint.style.fontSize = '10.5px';
      hint.textContent = 'x^{2} superscript · x_{1} subscript · \\alpha, \\Delta, \\pm, \\times, \\approx · \\frac{a}{b}';
      b.append(hint);
      const sup = h('button', 'btn ghost grow', 'x²');
      sup.addEventListener('click', () => { L.text = (L.text || '') + '^{2}'; syncTextMetrics(L); changed(); draw(); emit('selection'); });
      const sub = h('button', 'btn ghost grow', 'x₁');
      sub.addEventListener('click', () => { L.text = (L.text || '') + '_{1}'; syncTextMetrics(L); changed(); draw(); emit('selection'); });
      b.append(pair(sup, sub));
      b.append(unitRow('Size', numInput({ value: L.sizePt, step: 0.5, min: 3, max: 96, onInput: v => { L.sizePt = v; syncTextMetrics(L); changed(); } }), 'pt'));

      // font family: a picker over every installed family, previewed in its own face
      const famName = L.family ? splitFamily(L.family) : 'Choose…';
      const fontBtn = h('button', 'btn ghost grow fontbtn', famName);
      fontBtn.style.fontFamily = fontStack(L.family);
      fontBtn.style.textAlign = 'left';
      fontBtn.title = `Change font (${fontLib.families.length} installed families)`;
      fontBtn.addEventListener('click', () => {
        openFontPicker(fam => {
          L.family = fam;
          const ws = weightsFor(fam);
          if (!ws.includes(effWeight(L))) L.weight = ws.includes(400) ? 400 : ws[0];
          L.bold = effWeight(L) >= 600;
          syncTextMetrics(L);
          changed(); emit('selection'); renderInspector(); draw();
        });
      });
      b.append(row('Font', fontBtn));

      const ws = weightsFor(L.family);
      const wNames = { 100: 'Thin', 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium',
        600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black' };
      b.append(row('Weight', selectInput(ws.map(w => ({ value: String(w), label: `${wNames[w] || w} ${w}` })),
        String(effWeight(L)), v => {
          L.weight = parseInt(v, 10);
          L.bold = L.weight >= 600;
          syncTextMetrics(L); changed(); emit('selection');
        })));
      b.append(row('Style', seg([{ value: 'regular', label: 'Aa' }, { value: 'italic', label: 'Italic' }],
        L.italic ? 'italic' : 'regular',
        val => { L.italic = val === 'italic'; syncTextMetrics(L); changed(); emit('selection'); })));
      b.append(row('Colour', colorInput(L.color, c => { L.color = c; changed(); })));
      b.append(row('Align', seg([{ value: 'left', label: 'Left' }, { value: 'center', label: 'Center' }, { value: 'right', label: 'Right' }], L.align,
        val => { L.align = val; changed(); emit('selection'); })));
    }));
  }

  // ---- text box, glyph outline, one-click styles
  if (L.type === 'text') {
    const apply = (patchObj) => {
      pushUndo();
      Object.assign(L, patchObj);
      syncTextMetrics(L);
      changed(); emit('selection'); renderInspector(); draw();
    };
    body.append(group('Box & outline', b => {
      b.append(row('Box', checkbox('', !!L.boxOn, v => {
        L.boxOn = v; syncTextMetrics(L); changed(); emit('selection'); renderInspector(); draw();
      })));
      if (L.boxOn) {
        b.append(row('Shape', seg([
          { value: 'rect', label: 'Rect' }, { value: 'round', label: 'Round' },
          { value: 'pill', label: 'Pill' }, { value: 'ellipse', label: 'Ellipse' },
        ], L.boxShape || 'round', v => { L.boxShape = v; changed(); emit('selection'); })));
        b.append(row('Fill', checkbox('', L.boxFillOn !== false, v => { L.boxFillOn = v; changed(); emit('selection'); }),
          colorInput(L.boxFill || '#ffffff', c => { L.boxFill = c; changed(); })));
        b.append(row('Edge', checkbox('', !!L.boxStrokeOn, v => { L.boxStrokeOn = v; changed(); emit('selection'); }),
          colorInput(L.boxStroke || '#111318', c => { L.boxStroke = c; changed(); })));
        b.append(unitRow('Edge w', numInput({ value: (L.boxStrokeW || 0.3) * MM_TO_PT, step: 0.25, min: 0, max: 20,
          onInput: v => { L.boxStrokeW = v * PT_TO_MM; changed(); } }), 'pt'));
        b.append(unitRow('Padding', numInput({ value: L.boxPad ?? 1.1, step: 0.2, min: 0, max: 20,
          onInput: v => { L.boxPad = v; syncTextMetrics(L); changed(); } }), 'mm'));
        if (L.boxShape === 'round' || L.boxShape === 'rect') {
          b.append(unitRow('Corner', numInput({ value: L.boxRadius ?? 1.2, step: 0.2, min: 0, max: 30,
            onInput: v => { L.boxRadius = v; changed(); } }), 'mm'));
        }
      }
      b.append(row('Text edge', checkbox('', !!L.outlineOn, v => { L.outlineOn = v; changed(); emit('selection'); }),
        colorInput(L.outline || '#ffffff', c => { L.outline = c; changed(); })));
      if (L.outlineOn) {
        b.append(unitRow('Edge w', numInput({ value: (L.outlineW || 0.2) * MM_TO_PT, step: 0.25, min: 0.25, max: 20,
          onInput: v => { L.outlineW = v * PT_TO_MM; changed(); } }), 'pt'));
      }
    }));

    body.append(group('Styles', b => {
      const styles = [
        ['Plain', { boxOn: false, outlineOn: false }],
        ['Caption', { boxOn: true, boxShape: 'round', boxFill: '#ffffff', boxFillOn: true, boxStroke: '#9aa3ad', boxStrokeOn: true, boxStrokeW: 0.25, boxPad: 1.4, boxRadius: 1.2, outlineOn: false }],
        ['Chip', { boxOn: true, boxShape: 'pill', boxFill: '#111318', boxFillOn: true, boxStrokeOn: false, boxPad: 1.8, color: '#ffffff' }],
        ['Frame', { boxOn: true, boxShape: 'rect', boxFillOn: false, boxStroke: '#111318', boxStrokeOn: true, boxStrokeW: 0.5, boxPad: 1.2, outlineOn: false }],
        ['Mark', { boxOn: true, boxShape: 'rect', boxFill: '#ffe680', boxFillOn: true, boxStrokeOn: false, boxPad: 1.0, boxRadius: 0.4 }],
        ['Halo', { boxOn: false, outlineOn: true, outline: '#ffffff', outlineW: 0.45 }],
      ];
      const wrap = h('div', 'chips');
      for (const [name, patchObj] of styles) {
        const btn2 = h('button', 'chip', name);
        btn2.addEventListener('click', () => apply(patchObj));
        wrap.append(btn2);
      }
      b.append(wrap);
      const hint = h('div', 'insp-empty');
      hint.style.padding = '2px 0 0';
      hint.textContent = 'Chip/Mark recolour the text; Halo puts a white edge around the glyphs (works over photos).';
      b.append(hint);
    }));
  }

  // ---- panel label
  if (L.type === 'label') {
    body.append(group('Panel label', b => {
      b.append(row('Text', textInput(L.text, v => { L.text = v; syncTextMetrics(L); changed(); })));
      b.append(unitRow('Size', numInput({ value: L.sizePt, step: 1, min: 4, max: 72, onInput: v => { L.sizePt = v; syncTextMetrics(L); changed(); } }), 'pt'));
      b.append(row('Colour', colorInput(L.color, c => { L.color = c; changed(); })));
      b.append(checkbox('White box behind', L.boxed, val => { L.boxed = val; changed(); emit('selection'); }));
      if (L.boxed) b.append(row('Box', colorInput(L.boxColor, c => { L.boxColor = c; changed(); })));
    }));
  }

  // ---- scale bar
  if (L.type === 'scalebar') {
    body.append(group('Scale bar', b => {
      b.append(unitRow('Length', numInput({ value: L.w, step: 0.5, min: 0.5, max: 200, onInput: v => { L.w = v; changed(); } }), 'mm'));
      b.append(unitRow('Thickness', numInput({ value: L.h, step: 0.1, min: 0.1, max: 10, onInput: v => { L.h = v; changed(); } }), 'mm'));
      b.append(row('Label', textInput(L.label, v => { L.label = v; changed(); })));
      b.append(unitRow('Label size', numInput({ value: L.labelSizePt, step: 0.5, min: 3, max: 48, onInput: v => { L.labelSizePt = v; changed(); } }), 'pt'));
      b.append(row('Colour', colorInput(L.color, c => { L.color = c; changed(); })));
      b.append(checkbox('End ticks', L.ticks, val => { L.ticks = val; changed(); emit('selection'); }));
    }));
  }

  // ---- numbered callout
  if (L.type === 'callout') {
    body.append(group('Callout', b => {
      b.append(row('Number', textInput(String(L.n ?? ''), v => { L.n = v; changed(); })));
      b.append(row('Shape', seg([{ value: 'circle', label: 'Circle' }, { value: 'square', label: 'Square' }], L.shape,
        v => { L.shape = v; changed(); emit('selection'); })));
      b.append(unitRow('Size', numInput({ value: Math.min(L.w, L.h), step: 0.5, min: 2, max: 40,
        onInput: v => { L.w = v; L.h = v; changed(); } }), 'mm'));
      b.append(row('Fill', checkbox('', L.fillOn !== false, v => { L.fillOn = v; changed(); emit('selection'); }),
        colorInput(L.fill || '#ffffff', c => { L.fill = c; changed(); })));
      b.append(row('Stroke', checkbox('', L.strokeOn !== false, v => { L.strokeOn = v; changed(); emit('selection'); }),
        colorInput(L.stroke || '#111318', c => { L.stroke = c; changed(); })));
      b.append(unitRow('Width', numInput({ value: (L.strokeW || 0.4) * MM_TO_PT, step: 0.25, min: 0, max: 20,
        onInput: v => { L.strokeW = v * PT_TO_MM; changed(); } }), 'pt'));
      b.append(row('Text', colorInput(L.color || '#111318', c => { L.color = c; changed(); })));
    }));
  }

  // ---- imported svg icon
  if (L.type === 'svg') {
    const a = getAsset(L);
    body.append(group('Icon', b => {
      const info = h('div', 'insp-empty');
      info.style.padding = '0';
      info.textContent = a ? `SVG · ${Math.round(a.width)} × ${Math.round(a.height)} units` : 'missing SVG source';
      b.append(info);
      b.append(row('Tint', colorInput(L.color || '#111318', async c => {
        L.color = c;
        await retintSvgAsset(L.assetId, c);
        changed(); draw();
      })));
      b.append(unitRow('Width', numInput({ value: L.w, step: 0.5, min: 1, max: 200,
        onInput: v => {
          const ar = a && a.width ? a.height / a.width : L.h / Math.max(L.w, 1e-6);
          L.w = v; L.h = Math.max(1, v * ar); changed();
        } }), 'mm'));
      b.append(pair(
        btn('Square', () => { pushUndo(); const s = Math.min(L.w, L.h); L.w = s; L.h = s; changed(); draw(); emit('selection'); }),
        btn('Reset', () => {
          if (!a) return;
          pushUndo();
          const ar = a.width ? a.height / a.width : 1;
          L.w = 18; L.h = Math.max(4, 18 * ar);
          L.x = state.doc.widthMm / 2 - L.w / 2; L.y = state.doc.heightMm / 2 - L.h / 2;
          changed(); draw(); emit('selection');
        }),
      ));
      b.append(row('Frame', checkbox('', !!(L.border && L.border.on), v => {
        if (!L.border) L.border = { on: false, color: '#111318', w: 0.3 };
        L.border.on = v; changed(); emit('selection');
      }), colorInput((L.border && L.border.color) || '#111318', c => {
        if (!L.border) L.border = { on: true, color: c, w: 0.3 };
        L.border.color = c; changed();
      })));
    }));
  }

  // ---- geometry
  body.append(group('Position & size', b => {
    if (L.type === 'line' || L.type === 'arrow') {
      const pts = arrowPoints(L);
      pts.forEach((p, i) => {
        const xin = numInput({ value: p.x, step: 0.5, onInput: v => {
          const next = arrowPoints(L); next[i].x = v; setArrowPoints(L, next); changed();
        }, liveGet: () => arrowPoints(L)[i] && arrowPoints(L)[i].x });
        const yin = numInput({ value: p.y, step: 0.5, onInput: v => {
          const next = arrowPoints(L); next[i].y = v; setArrowPoints(L, next); changed();
        }, liveGet: () => arrowPoints(L)[i] && arrowPoints(L)[i].y });
        const del = h('button', 'minibtn danger', '✕');
        del.title = 'Delete this node';
        del.disabled = pts.length <= 2;
        del.style.opacity = pts.length <= 2 ? '.3' : '1';
        del.addEventListener('click', () => {
          if (pts.length <= 2) return;
          pushUndo();
          const next = arrowPoints(L).filter((_, k) => k !== i);
          setArrowPoints(L, next);
          changed(); emit('selection'); renderInspector(); draw();
        });
        const nodeRow = h('div', 'row');
        nodeRow.append(h('label', '', `#${i + 1}`), xin, yin, del);
        b.append(nodeRow);
      });
      const add = h('button', 'btn ghost grow', '+ Node');
      add.addEventListener('click', () => {
        pushUndo();
        const cur = arrowPoints(L);
        const a = cur[cur.length - 2], bpt = cur[cur.length - 1];
        const dx = bpt.x - a.x, dy = bpt.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        cur.push({ x: bpt.x + (dx / len) * 6, y: bpt.y + (dy / len) * 6 });
        setArrowPoints(L, cur);
        changed(); emit('selection'); renderInspector(); draw();
      });
      const mid = h('button', 'btn ghost grow', '+ Mid');
      mid.title = 'Insert a node halfway along the longest segment';
      mid.addEventListener('click', () => {
        pushUndo();
        const cur = arrowPoints(L);
        let best = 0, bestLen = -1;
        for (let k = 0; k < cur.length - 1; k++) {
          const d = Math.hypot(cur[k + 1].x - cur[k].x, cur[k + 1].y - cur[k].y);
          if (d > bestLen) { bestLen = d; best = k; }
        }
        const p = { x: (cur[best].x + cur[best + 1].x) / 2, y: (cur[best].y + cur[best + 1].y) / 2 };
        cur.splice(best + 1, 0, p);
        setArrowPoints(L, cur);
        changed(); emit('selection'); renderInspector(); draw();
      });
      b.append(pair(add, mid));
      const total = pts.reduce((sum, p, k) => k ? sum + Math.hypot(p.x - pts[k - 1].x, p.y - pts[k - 1].y) : 0, 0);
      b.append(h('div', 'insp-empty', `${pts.length} nodes · path ${total.toFixed(1)} mm · double-click the line or a + handle to add a node`));
    } else {
      b.append(unitRow('X', numInput({ value: L.x, step: 0.5, onInput: v => { L.x = v; changed(); }, liveGet: () => L.x }), 'mm'));
      b.append(unitRow('Y', numInput({ value: L.y, step: 0.5, onInput: v => { L.y = v; changed(); }, liveGet: () => L.y }), 'mm'));
      b.append(unitRow('W', numInput({ value: L.w, step: 0.5, min: 0.1, onInput: v => { L.w = v; changed(); }, liveGet: () => L.w }), 'mm'));
      b.append(unitRow('H', numInput({ value: L.h, step: 0.5, min: 0.1, onInput: v => { L.h = v; changed(); }, liveGet: () => L.h }), 'mm'));
      if (canRotate(L)) {
        const rotIn = numInput({ value: L.rot || 0, step: 1, min: -360, max: 360,
          onInput: v => { L.rot = v; changed(); }, liveGet: () => L.rot });
        const rotReset = h('button', 'minibtn', '⟲');
        rotReset.title = 'Reset rotation — or double-click the grip above the selection';
        rotReset.addEventListener('click', () => { pushUndo(); L.rot = 0; changed(); emit('selection'); draw(); });
        const rotRow = h('div', 'row');
        rotRow.append(h('label', '', 'Rotate'), rotIn, h('span', 'unit', '°'), rotReset);
        b.append(rotRow);
      }
      if (canBend(L)) {
        const bend = bendCfg(L);
        const chips = h('div', 'chips');
        for (const k of [{ id: null, label: 'None' }, ...BEND_KINDS]) {
          const c = h('button', 'chip' + (bend.kind === k.id && (k.id || !hasBend(L)) ? ' on' : ''), k.label);
          c.addEventListener('click', () => {
            pushUndo();
            if (!k.id) { bend.amount = 0; }
            else { bend.kind = k.id; if (Math.abs(bend.amount) < 0.02) bend.amount = 0.4; }
            changed(); emit('selection'); draw();
          });
          chips.append(c);
        }
        b.append(row('Bend', chips));
        b.append(unitRow('Amount', numInput({ value: Math.round(bend.amount * 100), step: 5, min: -100, max: 100,
          onInput: v => { bend.amount = v / 100; changed(); draw(); } }), '%'));
        // the edge that stays exactly where it is while the rest of the sheet bends or ripples
        const vertical = bend.kind === 'arch';
        const anchorNow = bendAnchor(L);
        const anchors = h('div', 'chips');
        for (const [id, label] of vertical
          ? [['start', 'Top'], ['centre', 'Middle'], ['end', 'Bottom']]
          : [['start', 'Left'], ['centre', 'Centre'], ['end', 'Right']]) {
          const c = h('button', 'chip' + (anchorNow === id ? ' on' : ''), label);
          c.title = `Keep the ${label.toLowerCase()} edge fixed`;
          c.addEventListener('click', () => {
            pushUndo();
            bend.anchor = id;
            changed(); emit('selection'); draw();
          });
          anchors.append(c);
        }
        b.append(row('Anchor', anchors));
        if (hasBend(L)) b.append(h('div', 'insp-empty', 'Bent layers are drawn and exported through the same projected raster.'));
      }

      if (canTilt(L)) {
        // out-of-plane rotation: the layer is a plane turned about its own axes
        const tiltIn = (axis, key) => numInput({
          value: Number(L[key]) || 0, step: 1, min: -89, max: 89,
          onInput: v => { L[key] = v; changed(); }, liveGet: () => Number(L[key]) || 0,
        });
        const reset3d = h('button', 'minibtn', '⟲');
        reset3d.title = 'Flat again — or double-click the 3D grip';
        reset3d.addEventListener('click', () => {
          pushUndo(); L.rotX = 0; L.rotY = 0; changed(); emit('selection'); draw();
        });
        const rowX = h('div', 'row');
        rowX.append(h('label', '', 'Tilt X'), tiltIn('x', 'rotX'), h('span', 'unit', '°'), reset3d);
        const rowY = h('div', 'row');
        rowY.append(h('label', '', 'Tilt Y'), tiltIn('y', 'rotY'), h('span', 'unit', '°'));
        b.append(rowX, rowY);
        if (Math.abs(Number(L.rotX) || 0) > 0.01 || Math.abs(Number(L.rotY) || 0) > 0.01) {
          b.append(h('div', 'insp-empty', 'Tilted layers are drawn (and exported) as a projected raster.'));
        }
      }
      if (L.type !== 'label') {
        b.append(pair(
          btn('Centre H', () => { pushUndo(); L.x = state.doc.widthMm / 2 - L.w / 2; changed(); draw(); }),
          btn('Centre V', () => { pushUndo(); L.y = state.doc.heightMm / 2 - L.h / 2; changed(); draw(); }),
        ));
      }
    }
  }));

  // ---- appearance
  body.append(group('Appearance', b => {
    b.append(row('Opacity', slider({ value: Math.round((L.opacity ?? 1) * 100), min: 0, max: 100, onInput: v => { L.opacity = v / 100; changed(); } })));
    b.append(row('Blend', selectInput(BLENDS.map(x => ({ value: x, label: x })), L.blend || 'normal', v => { L.blend = v; changed(); })));
    b.append(pair(
      checkbox('Visible', L.visible !== false, val => { L.visible = val; emit('layers'); changed(); }),
      checkbox('Locked', !!L.locked, val => { L.locked = val; emit('layers'); changed(); }),
    ));
  }));
}

function btn(label, fn) {
  const b = h('button', 'btn ghost grow', label);
  b.addEventListener('click', () => { fn(); refreshLive(); draw(); });
  return b;
}

// Stroke pattern (solid / dotted / dashed / dash-dot) shared by shapes, lines and image frames.
function dashControls(b, obj) {
  const cur = obj.dashStyle || ((obj.dash || 0) > 0 ? 'dashed' : 'solid');
  b.append(row('Pattern', seg(DASH_STYLES.map(d => ({ value: d.id, label: d.label })), cur, v => {
    obj.dashStyle = v;
    changed();
    emit('selection');
  })));
  if (cur !== 'solid') {
    const inp = numInput({ value: obj.dash || 0, step: 0.5, min: 0, max: 40, onInput: v => { obj.dash = v; changed(); } });
    inp.title = 'Length of one dash in mm — 0 sizes the pattern from the stroke width';
    b.append(unitRow('Dash', inp, 'mm'));
  }
}

function layerTitle(L) {
  if ((L.type === 'line' || L.type === 'arrow') && L.arrow && L.arrow !== 'none') return 'Arrow';
  const names = {
    image: 'Image', rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow',
    text: 'Text', label: 'Panel label', scalebar: 'Scale bar', callout: 'Callout', svg: 'Icon',
  };
  return names[L.type] || 'Layer';
}

function round2(v) { return Math.round(v * 100) / 100; }

function syncCropButtons(_on) { /* crop actions live in the Crop group */ }

// ------------------------------------------------------------------ layer list
const TYPE_GLYPH = {
  rect: '▭', ellipse: '◯', line: '╱', arrow: '↗', text: 'T', label: 'a', scalebar: '▬', image: '',
  callout: '①', svg: '◈',
};

export function renderLayers() {
  const list = $('#layerList');
  if (!list) return;
  list.innerHTML = '';
  $('#layerCount').textContent = state.doc.layers.length;

  const rowFor = (L, indent) => {
    const rowEl = h('div', 'layer' + (isSelected(L.id) ? ' sel' : ''));
    rowEl.dataset.id = L.id;
    rowEl.draggable = !L.gid;
    if (indent) rowEl.classList.add('child');

    const eye = h('button', 'eye' + (L.visible ? '' : ' off'), L.visible ? '◉' : '○');
    eye.title = 'Show / hide';
    eye.addEventListener('click', e => {
      e.stopPropagation();
      L.visible = !L.visible;
      emit('layers'); changed(); draw();
    });

    const thumb = h('div', 'thumb');
    if (L.type === 'image') {
      const url = thumbUrl(L);
      if (url) thumb.style.backgroundImage = `url(${url})`;
    } else if (L.type === 'line' || L.type === 'arrow') {
      thumb.textContent = L.arrow && L.arrow !== 'none' ? '↗' : '╱';
    } else {
      thumb.textContent = TYPE_GLYPH[L.type] || '□';
    }

    const name = h('div', 'lname');
    name.textContent = L.name || L.type;
    name.title = L.name || L.type;
    name.addEventListener('dblclick', e => {
      e.stopPropagation();
      if (L.locked) return;
      const inp = h('input');
      inp.value = L.name;
      name.textContent = '';
      name.append(inp);
      inp.focus(); inp.select();
      const commit = () => { L.name = inp.value.trim() || L.type; changed(); emit('layers'); };
      inp.addEventListener('blur', commit);
      inp.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') { ev.preventDefault(); inp.blur(); }
        if (ev.key === 'Escape') { inp.value = L.name; inp.blur(); }
      });
    });

    const lock = h('button', 'lock', L.locked ? '🔒' : '🔓');
    lock.title = 'Lock / unlock';
    lock.style.opacity = L.locked ? '1' : '.35';
    lock.addEventListener('click', e => {
      e.stopPropagation();
      L.locked = !L.locked;
      emit('layers'); changed(); draw();
    });

    rowEl.append(eye, thumb, name, lock);
    rowEl.addEventListener('pointerdown', ev => {
      ev.stopPropagation();
      const ids = withGroups([L.id]);
      if (ev.shiftKey) {
        const cur = selectionIds();
        const allIn = ids.every(id => cur.includes(id));
        if (allIn) selectMany(cur.filter(id => !ids.includes(id)));
        else selectMany([...cur, ...ids], L.id);
      } else {
        selectMany(ids, L.id);
      }
      renderLayers(); renderInspector(); draw();
    });
    if (!L.gid) {
      rowEl.addEventListener('dragstart', e => {
        e.dataTransfer.setData('text/plain', L.id);
        e.dataTransfer.effectAllowed = 'move';
        rowEl.classList.add('dragging');
      });
      rowEl.addEventListener('dragend', () => {
        rowEl.classList.remove('dragging');
        [...list.children].forEach(c => c.classList.remove('dropTarget'));
      });
      rowEl.addEventListener('dragover', e => { e.preventDefault(); rowEl.classList.add('dropTarget'); });
      rowEl.addEventListener('dragleave', () => rowEl.classList.remove('dropTarget'));
      rowEl.addEventListener('drop', e => {
        e.preventDefault();
        rowEl.classList.remove('dropTarget');
        const draggedId = e.dataTransfer.getData('text/plain');
        if (!draggedId || draggedId === L.id) return;
        const listIds = [...list.querySelectorAll('.layer[data-id]')].map(el => el.dataset.id);
        const from = listIds.indexOf(draggedId);
        if (from < 0) return;
        listIds.splice(from, 1);
        const to = listIds.indexOf(L.id);
        if (to < 0) return;
        const rect = rowEl.getBoundingClientRect();
        const after = (e.clientY - rect.top) > rect.height / 2;
        listIds.splice(to + (after ? 1 : 0), 0, draggedId);
        setLayerOrder(listIds.reverse());
        renderLayers(); renderInspector(); draw();
      });
    }
    return rowEl;
  };

  const groupRow = (g, members) => {
    const row = h('div', 'layer grouprow' + (members.every(m => isSelected(m.id)) ? ' sel' : ''));
    const open = state.expandedGroups.has(g.id);
    const chev = h('button', 'eye', open ? '▾' : '▸');
    chev.title = 'Expand / collapse the group';
    chev.addEventListener('click', e => {
      e.stopPropagation();
      if (open) state.expandedGroups.delete(g.id); else state.expandedGroups.add(g.id);
      renderLayers();
    });
    const thumb = h('div', 'thumb', '▣');
    const name = h('div', 'lname');
    name.textContent = `${g.name} · ${members.length}`;
    name.title = 'Group — click to select every member';
    const un = h('button', 'lock', '⤫');
    un.title = 'Ungroup';
    un.addEventListener('click', e => {
      e.stopPropagation();
      selectMany(members.map(m => m.id));
      ungroupSelection();
      renderLayers(); renderInspector(); draw();
    });
    row.append(chev, thumb, name, un);
    row.addEventListener('pointerdown', e => {
      e.stopPropagation();
      selectMany(members.map(m => m.id), members[members.length - 1].id);
      renderLayers(); renderInspector(); draw();
    });
    list.append(row);
    if (open) for (const m of [...members].reverse()) list.append(rowFor(m, true));
  };

  syncLayerButtons();

  const seen = new Set();
  for (const L of [...state.doc.layers].reverse()) {
    if (L.gid) {
      if (seen.has(L.gid)) continue;
      seen.add(L.gid);
      const g = groupOf(L);
      if (!g) { delete L.gid; list.append(rowFor(L)); continue; }
      groupRow(g, groupMembers(L.gid));
      continue;
    }
    list.append(rowFor(L));
  }
  const selEl = list.querySelector('.layer.sel');
  if (selEl && selEl.scrollIntoView) selEl.scrollIntoView({ block: 'nearest' });
}

// The Layers-header buttons follow the selection, so they stay correct even when the list itself
// is not rebuilt (a shift-click on the canvas only refreshes the inspector).
export function syncLayerButtons() {
  const layers = selLayers();
  const set = (id, ok) => {
    const b = $(id);
    if (!b) return;
    b.classList.toggle('off', !ok);
    b.setAttribute('aria-disabled', ok ? 'false' : 'true');
  };
  set('#btnGroup', layers.length >= 2);
  set('#btnUngroup', layers.some(l => l.gid));
  set('#btnCut', layers.filter(l => l.type === 'rect' || l.type === 'ellipse').length >= 2);
  set('#btnMerge', layers.length >= 1);
}

// toolbar buttons for layers panel
export function wireLayerPanel() {
  const gBtn = $('#btnGroup');
  if (gBtn) gBtn.addEventListener('click', () => {
    if (selectionIds().length < 2) {
      emit('toast', 'Select two or more objects, then press Group');
      return;
    }
    groupSelection();
    syncLayerButtons();
    renderLayers(); renderInspector(); draw();
  });
  const uBtn = $('#btnUngroup');
  if (uBtn) uBtn.addEventListener('click', () => {
    if (!ungroupSelection()) {
      emit('toast', 'Nothing grouped in the selection');
      return;
    }
    syncLayerButtons();
    renderLayers(); renderInspector(); draw();
  });
  const cBtn = $('#btnCut');
  if (cBtn) cBtn.addEventListener('click', async () => {
    const { cutSelection } = await import('./model.js');
    const n = cutSelection();
    emit('toast', n ? 'Cut — the top shape was used as the cutter'
      : 'Select two shapes: the top one is cut out of the others');
    renderLayers(); renderInspector(); draw();
  });
  const mBtn = $('#btnMerge');
  if (mBtn) mBtn.addEventListener('click', async () => {
    if (!selLayers().length) {
      emit('toast', 'Select the objects to merge');
      return;
    }
    const { mergeSelection } = await import('./merge.js');
    const merged = await mergeSelection();
    if (merged) emit('toast', `Merged into one object (${Math.round(merged.w)} × ${Math.round(merged.h)} mm)`);
    renderLayers(); renderInspector(); draw();
  });
  $('#btnDupe').addEventListener('click', () => {
    if (state.sel) { duplicateLayer(state.sel); renderLayers(); renderInspector(); draw(); }
  });
  $('#btnDelete').addEventListener('click', () => {
    if (state.sel) { removeLayer(state.sel); renderLayers(); renderInspector(); draw(); }
  });
  $('#btnLayerUp').addEventListener('click', () => {
    if (!state.sel) return;
    const i = state.doc.layers.findIndex(l => l.id === state.sel);
    if (i < state.doc.layers.length - 1) { moveLayer(state.sel, 1); renderLayers(); draw(); }
  });
  $('#btnLayerDown').addEventListener('click', () => {
    if (!state.sel) return;
    const i = state.doc.layers.findIndex(l => l.id === state.sel);
    if (i > 0) { moveLayer(state.sel, -1); renderLayers(); draw(); }
  });
  document.querySelectorAll('#alignBar button').forEach(b => {
    b.addEventListener('click', async () => {
      const { alignSelection } = await import('./interact.js');
      if (state.sel) { alignSelection(b.dataset.align); renderInspector(); }
    });
  });
}

// add a quick shape (used from menus / future)
export function addQuickShape(type) {
  const L = layerDefaults(type, {
    x: state.doc.widthMm / 2 - 15, y: state.doc.heightMm / 2 - 10, w: 30, h: 20,
  });
  addLayer(L);
  renderLayers(); renderInspector(); draw();
}

