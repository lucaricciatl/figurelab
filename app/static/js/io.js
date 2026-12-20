// Thin wrappers around the local backend.
async function post(path, body) {
  const r = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  try { return await r.json(); } catch (_) { return { ok: false, error: 'bad response' }; }
}

export async function health() {
  try { return await (await fetch('/api/health')).json(); } catch (_) { return { ok: false }; }
}

export async function pickImagePaths() {
  const j = await post('/api/pick-images', {});
  return j.ok ? j.paths : [];
}

export async function loadImagePath(path) {
  return post('/api/load-image', { path });
}

export async function saveBase64(base64, defaultName, prompt = 'Save figure') {
  return post('/api/save-file', { base64, defaultName, prompt });
}

export async function saveTiff({ base64, bits, dpi, defaultName, prompt, download }) {
  return post('/api/save-tiff', { base64, bits, dpi, defaultName, prompt, download });
}

export async function svgSearch(q, limit = 48) {
  try {
    const r = await fetch(`/api/svg/search?q=${encodeURIComponent(q)}&limit=${limit}`);
    return await r.json();
  } catch (e) { return { ok: false, error: String(e) }; }
}

export async function svgFetch(name) {
  try {
    const r = await fetch(`/api/svg/fetch?name=${encodeURIComponent(name)}`);
    return await r.json();
  } catch (e) { return { ok: false, error: String(e) }; }
}

export async function pickSvgPaths() {
  const j = await post('/api/pick-svg', {});
  return j.ok ? j.paths : [];
}

export async function readTextFile(path) {
  return post('/api/read-text', { path });
}

export async function saveProjectBlob(blob, defaultName, path) {
  return post('/api/save-project', { doc: blob, defaultName, path });
}

export async function openProjectDialog() {
  return post('/api/open-project', {});
}

export async function readAutosave() {
  try { return await (await fetch('/api/autosave')).json(); } catch (_) { return { ok: false }; }
}

// ---------------------------------------------------------------- library
export async function libraryList() {
  try { return await (await fetch('/api/library')).json(); } catch (e) { return { ok: false, error: String(e) }; }
}

export async function libraryItem(id) {
  try {
    return await (await fetch(`/api/library/item?id=${encodeURIComponent(id)}`)).json();
  } catch (e) { return { ok: false, error: String(e) }; }
}

export async function librarySave({ id, title, doc, thumb }) {
  return post('/api/library/save', { id: id || null, title, doc, thumb: thumb || null });
}

export async function libraryRename(id, title) {
  return post('/api/library/rename', { id, title });
}

export async function libraryDuplicate(id) {
  return post('/api/library/duplicate', { id });
}

export async function libraryDelete(id) {
  return post('/api/library/delete', { id });
}

export async function libraryReveal(id) {
  return post('/api/library/reveal', id ? { id } : {});
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => {
      const s = String(fr.result);
      resolve(s.slice(s.indexOf(',') + 1));
    };
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadText(text, filename, mime = 'image/svg+xml') {
  downloadBlob(new Blob([text], { type: mime }), filename);
}
