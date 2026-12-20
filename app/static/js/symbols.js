// Symbols palette and the SVG icon library (search + local import).
import {
  state, layerDefaults, addLayer, uid, changed, emit, toast, selLayer,
} from './model.js';
import { draw, syncTextMetrics } from './render.js';
import { registerSvgAsset } from './assets.js';
import * as io from './io.js';

const $ = sel => document.querySelector(sel);
const h = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

// where to drop new symbols: last pointer position, else the page centre
function insertPoint() {
  const p = state.hover;
  if (p && p.x >= 0 && p.y >= 0 && p.x <= state.doc.widthMm && p.y <= state.doc.heightMm) return p;
  return { x: state.doc.widthMm / 2, y: state.doc.heightMm / 2 };
}

const GREEK_LOWER = ['α', 'β', 'γ', 'δ', 'ε', 'ζ', 'η', 'θ', 'κ', 'λ', 'μ', 'ν', 'ξ', 'π', 'ρ', 'σ', 'τ', 'φ', 'χ', 'ψ', 'ω'];
const GREEK_UPPER = ['Γ', 'Δ', 'Θ', 'Λ', 'Ξ', 'Π', 'Σ', 'Φ', 'Ψ', 'Ω'];
const MATH = ['±', '∓', '×', '÷', '≈', '≠', '≤', '≥', '∼', '∝', '∞', '∑', '∫', '∂', '∇', '√', '∏', '∈', '∉', '∅', '‰', '°', '′', '″', 'Å', 'µ', 'Ω', '·'];
const ARROWS = ['→', '←', '↑', '↓', '↔', '⇒', '⇐', '⇌', '↦', '⟶', '↗', '↘'];
const SIG = ['*', '**', '***', '†', '‡', '§', '¶', 'n.s.'];
const MARKERS = ['●', '○', '■', '□', '▲', '△', '▼', '◆', '◇', '✕', '✚', '★', '☆'];

export const SYMBOL_GROUPS = [
  { title: 'Significance', items: SIG.map(g => ({ kind: 'text', value: g, size: 12, bold: false })) },
  { title: 'Markers', items: MARKERS.map(g => ({ kind: 'text', value: g, size: 10, bold: false })) },
  { title: 'Greek', items: [...GREEK_LOWER, ...GREEK_UPPER].map(g => ({ kind: 'text', value: g, size: 10, bold: false, italic: true })) },
  { title: 'Math & units', items: MATH.map(g => ({ kind: 'text', value: g, size: 10, bold: false })) },
  { title: 'Arrows', items: ARROWS.map(g => ({ kind: 'text', value: g, size: 10, bold: false })) },
  {
    title: 'Numbered callouts',
    items: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => ({ kind: 'callout', value: n })),
  },
  {
    title: 'Dashed regions',
    items: [
      { kind: 'region', value: 'rect', label: '▭ rect' },
      { kind: 'region', value: 'ellipse', label: '◯ ellipse' },
      { kind: 'region', value: 'circle', label: '○ circle' },
    ],
  },
];

function addTextSymbol(glyph) {
  const p = insertPoint();
  const sizePt = 11;
  const L = layerDefaults('text', {
    text: glyph, x: p.x, y: p.y - sizePt * 0.35 * 0.5, sizePt,
    color: '#111318', bold: false, align: 'left',
  });
  syncTextMetrics(L);
  L.x = p.x - L.w / 2;
  L.y = p.y - L.h / 2;
  addLayer(L);
  emit('layers'); emit('selection');
  draw();
}

function addCallout(n) {
  const p = insertPoint();
  const sz = 6;
  const L = layerDefaults('callout', { n, x: p.x - sz / 2, y: p.y - sz / 2, w: sz, h: sz });
  addLayer(L);
  emit('layers'); emit('selection');
  draw();
}

function addRegion(kind) {
  const p = insertPoint();
  const base = {
    x: p.x - 20, y: p.y - 12.5, fillOn: false, strokeOn: true,
    stroke: '#d32f2f', strokeW: 0.4, dash: 1.2,
  };
  let L;
  if (kind === 'rect') L = layerDefaults('rect', { ...base, w: 40, h: 25, radius: 1.5 });
  else if (kind === 'circle') L = layerDefaults('ellipse', { ...base, x: p.x - 10, y: p.y - 10, w: 20, h: 20 });
  else L = layerDefaults('ellipse', { ...base, w: 30, h: 20 });
  addLayer(L);
  emit('layers'); emit('selection');
  draw();
}

export function insertSymbol(item) {
  if (item.kind === 'text') addTextSymbol(item.value);
  else if (item.kind === 'callout') addCallout(item.value);
  else if (item.kind === 'region') addRegion(item.value);
}

// ------------------------------------------------------------------ symbols modal
export function openSymbols() {
  const host = $('#symbolsBody');
  host.innerHTML = '';
  for (const g of SYMBOL_GROUPS) {
    const block = h('div', 'symgroup');
    block.append(h('div', 'symtitle', g.title));
    const grid = h('div', 'symgrid');
    for (const item of g.items) {
      const b = h('button', 'sym' + (item.kind !== 'text' ? ' wide' : ''),
        item.kind === 'callout' ? String(item.value) : (item.label || item.value));
      b.title = item.kind === 'text' ? `Insert ${item.value}` : `Insert ${g.title.toLowerCase()}`;
      if (item.kind === 'text') b.style.fontStyle = item.italic ? 'italic' : 'normal';
      b.addEventListener('click', () => {
        insertSymbol(item);
        b.classList.add('flash');
        setTimeout(() => b.classList.remove('flash'), 260);
      });
      grid.append(b);
    }
    block.append(grid);
    host.append(block);
  }
  show('symbolsModal');
}

// ------------------------------------------------------------------ icon library
let iconCache = new Map();     // id -> svg text
let lastResults = [];

export function openIcons() {
  const host = $('#iconsResults');
  host.innerHTML = '<div class="icons-empty">Type a word and hit Search — power arrow, cell, bacterium, flask, molecule…</div>';
  show('iconsModal');
  const input = $('#iconsQuery');
  const count = $('#iconsCount');
  if (count && !count.textContent) count.textContent = '';
  if (!input.value) { input.value = ''; input.focus(); }
}

async function doSearch() {
  const q = $('#iconsQuery').value.trim();
  const host = $('#iconsResults');
  if (!q) return;
  host.innerHTML = '<div class="icons-empty">Searching…</div>';
  const res = await io.svgSearch(q, 36);
  if (!res.ok) {
    host.innerHTML = `<div class="icons-empty">${escapeHtml(res.error || 'search failed')}<br>` +
      `<span style="color:#6f7885">${escapeHtml(res.hint || 'check the connection')}</span></div>`;
    return;
  }
  lastResults = res.icons || [];
  const count = $('#iconsCount');
  if (count) count.textContent = `${lastResults.length} of ${res.total ?? lastResults.length} matches — click one to place it`;
  if (!lastResults.length) { host.innerHTML = '<div class="icons-empty">No icons for that word.</div>'; return; }
  host.innerHTML = '';
  // fetch through the backend (cached) so previews can be inserted without a second round trip
  await Promise.all(lastResults.map(async (ic) => {
    if (!iconCache.has(ic.id)) {
      const r = await io.svgFetch(ic.id);
      if (r.ok) iconCache.set(ic.id, r.svg);
    }
    const svg = iconCache.get(ic.id);
    const cell = h('button', 'iconcell');
    cell.title = ic.id;
    if (svg) {
      cell.innerHTML = svg.replace(/currentColor/gi, '#e6e9ee');
    } else {
      cell.textContent = '?';
    }
    cell.addEventListener('click', async () => {
      const text = iconCache.get(ic.id) || (await io.svgFetch(ic.id)).svg;
      if (!text) { toast('Could not load that icon'); return; }
      await placeSvg(text, ic.id);
      toast('Added ' + ic.id);
    });
    host.append(cell);
  }));
}

export async function placeSvg(svgText, name = 'Icon', color = '#111318') {
  const id = uid('a');
  const a = await registerSvgAsset(id, svgText, color);
  const aspect = a.height ? a.width / a.height : 1;
  const w = 18, hh = Math.max(4, Math.min(40, w / (aspect || 1)));
  const p = insertPoint();
  const L = layerDefaults('svg', {
    assetId: id, svg: svgText, name: name || 'Icon', color,
    w, h: hh, x: p.x - w / 2, y: p.y - hh / 2,
  });
  addLayer(L);
  emit('layers'); emit('selection');
  draw(); changed();
  return L;
}

export async function importSvgFiles(paths) {
  let n = 0;
  for (const p of paths) {
    const r = await io.readTextFile(p);
    if (!r.ok || !/<svg/i.test(r.text || '')) { toast('Not an SVG: ' + p.split('/').pop()); continue; }
    await placeSvg(r.text, (r.name || 'Icon').replace(/\.svg$/i, ''));
    n++;
  }
  if (n) toast(n > 1 ? `${n} SVGs placed` : 'SVG placed');
}

export async function importSvgFromFile(file) {
  const text = await file.text();
  if (!/<svg/i.test(text)) { toast('Not an SVG file'); return; }
  await placeSvg(text, file.name.replace(/\.svg$/i, ''));
}

// ------------------------------------------------------------------ helpers
function show(id) {
  $('#modalBack').classList.remove('hidden');
  document.querySelectorAll('.modal').forEach(m => m.classList.add('hidden'));
  $('#' + id).classList.remove('hidden');
}
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function wireSymbols() {
  $('#symbolsSearch')?.addEventListener('input', () => { /* filtering is by group title only */ });
  $('#iconsSearchBtn')?.addEventListener('click', doSearch);
  $('#iconsQuery')?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });
  $('#iconsImportBtn')?.addEventListener('click', async () => {
    const paths = await io.pickSvgPaths();
    if (paths.length) await importSvgFiles(paths);
    else $('#iconFilePicker')?.click();
  });
  $('#iconFilePicker')?.addEventListener('change', async e => {
    for (const f of [...e.target.files]) await importSvgFromFile(f);
    e.target.value = '';
  });
}
