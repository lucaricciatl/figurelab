// Modal shell + the two small dialogs the app needs (name prompt, confirm).
// Owns #modalBack so every caller shows exactly one panel at a time.

const $ = s => document.querySelector(s);

let nameResolve = null;
let confirmResolve = null;
let wired = false;

export function showModal(id) {
  $('#modalBack').classList.remove('hidden');
  document.querySelectorAll('.modal').forEach(m => m.classList.add('hidden'));
  const el = $('#' + id);
  if (el) el.classList.remove('hidden');
}

export function modalOpen() {
  return !$('#modalBack').classList.contains('hidden');
}

export function hideModal() {
  $('#modalBack').classList.add('hidden');
  if (nameResolve) { const r = nameResolve; nameResolve = null; r(null); }
  if (confirmResolve) { const r = confirmResolve; confirmResolve = null; r(false); }
}

function finishName(value) {
  const r = nameResolve;
  nameResolve = null;
  hideModalQuiet();
  if (r) r(value);
}

function finishConfirm(value) {
  const r = confirmResolve;
  confirmResolve = null;
  hideModalQuiet();
  if (r) r(value);
}

function hideModalQuiet() {
  $('#modalBack').classList.add('hidden');
}

function wire() {
  if (wired) return;
  wired = true;
  const stop = e => e.stopPropagation();

  $('#modalBack').addEventListener('click', e => { if (e.target.id === 'modalBack') hideModal(); });

  $('#btnNameCancel').addEventListener('click', () => finishName(null));
  $('#btnNameOk').addEventListener('click', () => finishName($('#nameInput').value.trim() || null));
  $('#nameInput').addEventListener('keydown', e => {
    stop(e);
    if (e.key === 'Enter') finishName($('#nameInput').value.trim() || null);
    if (e.key === 'Escape') finishName(null);
  });

  $('#btnCfCancel').addEventListener('click', () => finishConfirm(false));
  $('#btnCfOk').addEventListener('click', () => finishConfirm(true));
}

/** Ask for a figure name. Resolves with the trimmed string, or null if cancelled. */
export function askTitle({ title = 'Save figure', value = '', ok = 'Save', note = '' } = {}) {
  wire();
  $('#nameTitle').textContent = title;
  $('#nameInput').value = value;
  $('#btnNameOk').textContent = ok;
  const noteEl = $('#nameNote');
  noteEl.innerHTML = note;
  noteEl.style.display = note ? 'block' : 'none';
  showModal('nameModal');
  requestAnimationFrame(() => {
    const inp = $('#nameInput');
    inp.focus();
    inp.select();
  });
  return new Promise(res => { nameResolve = res; });
}

/** Yes/no confirmation. Resolves true only on the confirm button. */
export function askConfirm({ title = 'Are you sure?', text = '', ok = 'Delete', danger = true } = {}) {
  wire();
  $('#cfTitle').textContent = title;
  $('#cfText').textContent = text;
  const okBtn = $('#btnCfOk');
  okBtn.textContent = ok;
  okBtn.classList.toggle('dangerBtn', !!danger);
  showModal('confirmModal');
  requestAnimationFrame(() => okBtn.focus());
  return new Promise(res => { confirmResolve = res; });
}
