// Gallery — the home page. Lists every figure saved in the library folder on
// the host, plus the "New figure" tile.
import { toast } from './model.js';
import * as io from './io.js';
import { askTitle, askConfirm } from './modal.js';

const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export const gallery = {
  items: [],
  filter: '',
  sort: 'updated',
  dir: '',
  loaded: false,
  error: '',
};

let nav = { newProject() {}, openProject() {} };
export function setGalleryNav({ newProject, openProject }) {
  nav = { newProject, openProject };
}

function relTime(sec) {
  if (!sec) return '';
  const d = Date.now() / 1000 - sec;
  if (d < 45) return 'just now';
  if (d < 3600) return `${Math.round(d / 60)} min ago`;
  if (d < 86400) return `${Math.round(d / 3600)} h ago`;
  if (d < 86400 * 7) return `${Math.round(d / 86400)} d ago`;
  return new Date(sec * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function kb(bytes) {
  if (!bytes) return '';
  return bytes > 1024 * 1024 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} kB`;
}

function visible() {
  const q = gallery.filter;
  let list = gallery.items.slice();
  if (q) list = list.filter(p => (p.title || '').toLowerCase().includes(q));
  const key = {
    updated: p => -(p.updatedAt || 0),
    created: p => -(p.createdAt || 0),
    title: p => (p.title || '').toLowerCase(),
  }[gallery.sort] || (p => -(p.updatedAt || 0));
  return list.sort((a, b) => (key(a) > key(b) ? 1 : key(a) < key(b) ? -1 : 0));
}

function cardHTML(p) {
  const thumb = p.thumbUrl
    ? `<img src="${esc(p.thumbUrl)}&v=${encodeURIComponent(p.v || 0)}" alt="" decoding="async">`
    : `<div class="gnoimg">no preview</div>`;
  const size = p.widthMm && p.heightMm ? `${Math.round(p.widthMm)} × ${Math.round(p.heightMm)} mm` : '';
  const layers = `${p.layers || 0} layer${(p.layers || 0) === 1 ? '' : 's'}`;
  const imgs = p.images ? ` · ${p.images} image${p.images === 1 ? '' : 's'}` : '';
  return `<article class="gcard" data-id="${esc(p.id)}" tabindex="0" role="button"
      aria-label="Open ${esc(p.title || 'figure')}">
    <div class="gthumb">${thumb}</div>
    <div class="ginfo">
      <div class="gtitle" title="${esc(p.title || '')}">${esc(p.title || 'Untitled figure')}</div>
      <div class="gsub">${esc(size)} · ${layers}${esc(imgs)}</div>
      <div class="gsub dim">edited ${esc(relTime(p.updatedAt))}${p.bytes ? ' · ' + kb(p.bytes) : ''}</div>
    </div>
    <div class="gacts">
      <button class="gact" data-act="open" title="Open">Open</button>
      <button class="gact" data-act="rename" title="Rename">Rename</button>
      <button class="gact" data-act="duplicate" title="Duplicate">Duplicate</button>
      <button class="gact" data-act="reveal" title="Show the file in Finder">Finder</button>
      <button class="gact danger" data-act="delete" title="Delete">Delete</button>
    </div>
  </article>`;
}

export function render(notice) {
  const grid = $('#galGrid');
  const list = visible();
  const tiles = [`<button class="gcard newtile" id="galNewTile" title="New figure (⌘N)">
      <div class="plus">+</div>
      <div class="gtitle">New figure</div>
      <div class="gsub dim">blank page · 180 × 120 mm</div>
    </button>`];
  for (const p of list) tiles.push(cardHTML(p));
  grid.innerHTML = tiles.join('');

  const total = gallery.items.length;
  const shown = list.length;
  $('#galCount').textContent = total === 0 ? 'no figures yet'
    : gallery.filter ? `${shown} of ${total} figure${total === 1 ? '' : 's'}` : `${total} figure${total === 1 ? '' : 's'}`;
  $('#galDir').textContent = gallery.dir ? gallery.dir.replace(/^.*\/([^/]+\/[^/]+)$/, '…/$1') : '';
  $('#galDir').title = gallery.dir || '';

  const empty = $('#galEmpty');
  const msg = notice || gallery.error;
  if (msg) {
    empty.innerHTML = `<div class="esTitle">Library error</div><div class="esSub">${esc(msg)}</div>`;
    empty.classList.remove('hidden');
  } else if (total === 0) {
    empty.innerHTML = `<div class="esTitle">No figures yet</div>
      <div class="esSub">Create a new one, or import a <code>.figurelab</code> file you saved before.</div>`;
    empty.classList.remove('hidden');
  } else if (shown === 0) {
    empty.innerHTML = `<div class="esTitle">Nothing matches “${esc(gallery.filter)}”</div>
      <div class="esSub">Clear the search to see all ${total} figures.</div>`;
    empty.classList.remove('hidden');
  } else {
    empty.classList.add('hidden');
  }
}

export async function refresh() {
  const res = await io.libraryList();
  if (!res.ok) {
    gallery.error = res.error ? `Could not read the library — ${res.error}` : 'Could not read the library';
    gallery.items = [];
    gallery.loaded = false;
    render();
    return gallery;
  }
  gallery.error = '';
  gallery.items = res.projects || [];
  gallery.dir = res.dir || '';
  gallery.loaded = true;
  render();
  return gallery;
}

export async function showGallery() {
  document.body.dataset.view = 'gallery';
  $('#galSearch').value = gallery.filter;
  await refresh();
}

async function openItem(id) {
  nav.openProject(id);
}

async function renameItem(id) {
  const p = gallery.items.find(x => x.id === id);
  const name = await askTitle({
    title: 'Rename figure', value: (p && p.title) || '', ok: 'Rename',
  });
  if (!name) return;
  const res = await io.libraryRename(id, name);
  if (res.ok) { toast('Renamed to “' + name + '”'); await refresh(); }
  else toast('Rename failed: ' + (res.error || 'unknown'));
}

async function duplicateItem(id) {
  const res = await io.libraryDuplicate(id);
  if (res.ok) { toast('Duplicated — “' + res.meta.title + '”'); await refresh(); }
  else toast('Duplicate failed: ' + (res.error || 'unknown'));
}

async function deleteItem(id) {
  const p = gallery.items.find(x => x.id === id);
  const title = (p && p.title) || 'this figure';
  const ok = await askConfirm({
    title: 'Delete figure?',
    text: `“${title}” and its thumbnail will be removed from the library folder. This cannot be undone.`,
    ok: 'Delete',
  });
  if (!ok) return;
  const res = await io.libraryDelete(id);
  if (res.ok) { toast('Deleted “' + title + '”'); await refresh(); }
  else toast('Delete failed: ' + (res.error || 'unknown'));
}

async function revealItem(id) {
  const res = await io.libraryReveal(id);
  if (res.ok) toast('Revealed in Finder');
  else toast('Finder said no');
}

async function importProjectFile(file) {
  if (!file) return;
  try {
    const blob = JSON.parse(await file.text());
    if (!blob || blob.app !== 'FigureLab' || !blob.doc) throw new Error('not a FigureLab project');
    const title = file.name.replace(/\.figurelab$/i, '').replace(/[_-]+/g, ' ').trim() || 'Imported figure';
    const thumb = await thumbFor(blob);
    const res = await io.librarySave({ title, doc: blob, thumb });
    if (!res.ok) throw new Error(res.error || 'save failed');
    toast('Imported “' + title + '”');
    await refresh();
  } catch (err) {
    toast('Import failed: ' + err.message);
  }
}

// A thumbnail for an imported project: draw its first image layer, else nothing.
async function thumbFor(blob) {
  const layers = (blob.doc && blob.doc.layers) || [];
  const assets = blob.assets || {};
  const imgLayer = layers.find(l => l && l.type === 'image' && l.assetId && assets[l.assetId]);
  if (!imgLayer) return null;
  const a = assets[imgLayer.assetId];
  try {
    const im = new Image();
    await new Promise((res, rej) => {
      im.onload = res; im.onerror = rej; im.src = a.dataUrl;
    });
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = Math.max(1, Math.round(640 * (blob.doc.heightMm || 120) / (blob.doc.widthMm || 180)));
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height);
    const r = Math.min(c.width / a.width, c.height / a.height);
    const w = a.width * r, h = a.height * r;
    g.drawImage(im, (c.width - w) / 2, (c.height - h) / 2, w, h);
    return c.toDataURL('image/png');
  } catch (_) { return null; }
}

export function wireGallery() {
  $('#galSearch').addEventListener('input', e => {
    gallery.filter = e.target.value.trim().toLowerCase();
    render();
  });
  $('#galSort').addEventListener('change', e => {
    gallery.sort = e.target.value;
    render();
  });
  $('#btnGalNew').addEventListener('click', () => nav.newProject());
  $('#btnGalRefresh').addEventListener('click', async () => { await refresh(); toast('Library refreshed'); });
  $('#btnGalImport').addEventListener('click', () => $('#projectFilePicker').click());
  $('#btnGalReveal').addEventListener('click', () => revealItem(null));
  $('#projectFilePicker').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    await importProjectFile(f);
  });

  $('#galGrid').addEventListener('click', async e => {
    if (e.target.closest('#galNewTile')) { nav.newProject(); return; }
    const card = e.target.closest('.gcard[data-id]');
    if (!card) return;
    const id = card.dataset.id;
    const act = e.target.closest('[data-act]');
    if (!act) { openItem(id); return; }
    if (act.dataset.act === 'open') openItem(id);
    else if (act.dataset.act === 'rename') renameItem(id);
    else if (act.dataset.act === 'duplicate') duplicateItem(id);
    else if (act.dataset.act === 'delete') deleteItem(id);
    else if (act.dataset.act === 'reveal') revealItem(id);
  });
  $('#galGrid').addEventListener('keydown', e => {
    const card = e.target.closest('.gcard[data-id]');
    if (!card) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openItem(card.dataset.id);
    }
  });

  // drop a .figurelab anywhere on the gallery to import it
  const view = $('#galleryView');
  view.addEventListener('dragover', e => {
    if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) {
      e.preventDefault();
      view.classList.add('dragover');
    }
  });
  view.addEventListener('dragleave', e => {
    if (e.target === view) view.classList.remove('dragover');
  });
  view.addEventListener('drop', async e => {
    e.preventDefault();
    view.classList.remove('dragover');
    const files = [...((e.dataTransfer && e.dataTransfer.files) || [])];
    const proj = files.find(f => /\.figurelab$/i.test(f.name));
    if (proj) await importProjectFile(proj);
    else toast('Drop a .figurelab project here, or open an image inside a figure');
  });
}
