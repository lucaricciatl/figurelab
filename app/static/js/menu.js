// A small context menu: items with labels, shortcuts, separators, checkmarks and one level of
// submenu. Built for the canvas right-click menu, usable anywhere.

let root = null;
let onOutside = null;
let onKey = null;

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

export function closeMenu() {
  if (!root) return;
  root.remove();
  root = null;
  if (onOutside) { document.removeEventListener('pointerdown', onOutside, true); onOutside = null; }
  if (onKey) { document.removeEventListener('keydown', onKey, true); onKey = null; }
}

export function menuOpen() {
  return !!root;
}

const narrow = () => window.matchMedia('(max-width: 860px)').matches;

function buildList(items, depth) {
  const list = el('div', 'ctxlist' + (depth ? ' sub' : ''));
  for (const it of items) {
    if (!it) continue;
    if (it.sep) { list.append(el('div', 'ctxsep')); continue; }
    // on a phone a flyout submenu would fall off the screen: show it inline instead
    if (it.sub && narrow()) {
      list.append(el('div', 'ctxheader', it.label));
      const inner = buildList(it.sub(), depth);
      inner.classList.add('inline');
      list.append(inner);
      continue;
    }
    const row = el('button', 'ctxitem' + (it.disabled ? ' off' : '') + (it.sub ? ' hassub' : ''));
    row.type = 'button';
    if (it.title) row.title = it.title;
    const mark = el('span', 'ctxmark', it.checked ? '✓' : '');
    const label = el('span', 'ctxlabel', it.label);
    const key = el('span', 'ctxkey', it.shortcut || '');
    row.append(mark, label, key);
    if (it.sub) {
      const arrow = el('span', 'ctxarrow', '›');
      row.append(arrow);
      const sub = buildList(it.sub(), depth + 1);
      sub.classList.add('hidden');
      row.append(sub);
      row.addEventListener('pointerenter', () => {
        sub.classList.remove('hidden');
        positionSub(row, sub, depth + 1);
      });
      row.addEventListener('pointerleave', e => {
        if (!sub.contains(e.relatedTarget)) sub.classList.add('hidden');
      });
    } else {
      row.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        if (it.disabled) return;
        closeMenu();
        it.action && it.action();
      });
    }
    list.append(row);
  }
  return list;
}

function positionSub(row, sub, depth) {
  const r = row.getBoundingClientRect();
  sub.style.left = r.width - 4 + 'px';
  sub.style.top = '0px';
  // flip to the left when it would leave the viewport
  requestAnimationFrame(() => {
    const s = sub.getBoundingClientRect();
    if (s.right > window.innerWidth - 6) sub.style.left = -(s.width - 4) + 'px';
    if (s.bottom > window.innerHeight - 6) sub.style.top = -(s.bottom - (window.innerHeight - 6)) + 'px';
    sub.style.maxHeight = (window.innerHeight - 12) + 'px';
    sub.style.overflowY = 'auto';
  });
}

export function openMenu(x, y, items) {
  closeMenu();
  root = el('div', 'ctxmenu');
  root.append(buildList(items, 0));
  root.style.visibility = 'hidden';
  document.body.append(root);

  // a phone-sized screen cannot show every item at once: scroll instead of clipping
  const maxH = window.innerHeight - 12;
  let r = root.getBoundingClientRect();
  if (r.height > maxH) {
    root.style.maxHeight = maxH + 'px';
    root.style.overflowY = 'auto';
    r = root.getBoundingClientRect();
  }
  const px = Math.max(6, Math.min(x, window.innerWidth - r.width - 6));
  const py = Math.max(6, Math.min(y, window.innerHeight - r.height - 6));
  root.style.left = px + 'px';
  root.style.top = py + 'px';
  root.style.visibility = '';

  onOutside = e => { if (!root || !root.contains(e.target)) closeMenu(); };
  document.addEventListener('pointerdown', onOutside, true);
  onKey = e => {
    if (e.key === 'Escape') { e.preventDefault(); closeMenu(); }
  };
  document.addEventListener('keydown', onKey, true);
  return root;
}
