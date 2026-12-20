// Rich text for scientific labels: sub/superscripts, small TeX subset, Unicode Greek.
// Layout is computed once in "em" units (1 = font size) and reused by the canvas,
// the SVG writer and the PDF writer, so all three agree.

const SCRIPT = 0.70;      // script size relative to base
const SUP_SHIFT = -0.42;  // baseline shift for superscript (em)
const SUB_SHIFT = 0.16;   // baseline shift for subscript (em)

export const GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ',
  nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ',
  phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ',
  Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};

export const MACROS = {
  pm: '±', mp: '∓', times: '×', cdot: '·', div: '÷', approx: '≈', sim: '∼',
  leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', ll: '≪', gg: '≫',
  to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔', Rightarrow: '⇒',
  mapsto: '↦', rightleftharpoons: '⇌', partial: '∂', nabla: '∇', infty: '∞',
  sum: '∑', int: '∫', prod: '∏', sqrt: '√', propto: '∝', perp: '⊥', parallel: '∥',
  angle: '∠', degree: '°', deg: '°', Angstrom: 'Å', micro: 'µ', ohm: 'Ω',
  circ: '∘', bullet: '•', pmn: '±', ldots: '…', dots: '…', therefore: '∴', because: '∵',
  in: '∈', notin: '∉', subset: '⊂', cup: '∪', cap: '∩', emptyset: '∅',
  ast: '∗', star: '⋆', dagger: '†', ddagger: '‡', S: '§', para: '¶',
  alpha2: 'α', quad: '\u2003', ',': '\u2009', ';': '\u2005', ' ': ' ', '\\': '\n',
};

let mctx = null;
function measureEm(str, family, bold, italic) {
  if (!mctx) mctx = document.createElement('canvas').getContext('2d');
  const style = italic ? 'italic ' : 'normal ';
  const weight = bold ? '700 ' : '400 ';
  mctx.font = `${style}${weight}100px ${family}`;
  return mctx.measureText(str).width / 100;
}

/**
 * Parse a label into lines of atoms. Supported syntax:
 *   x^{2}, x_{i}, x^2, x_i      superscript / subscript
 *   \frac{a}{b}                 vertical fraction (one level)
 *   \alpha \Delta \pm \times … macros (see MACROS / GREEK)
 *   \\                          line break
 *   \mu, \Omega                 Greek via the GREEK table
 */
export function parseRich(text) {
  const rawLines = String(text ?? '').replace(/\r/g, '').split(/\n|\\\\/);
  const lines = [];
  for (const raw of rawLines) {
    const atoms = [];
    let buf = '';
    const pushBuf = () => { if (buf) { atoms.push({ kind: 'text', str: buf, script: 0 }); buf = ''; } };
    let i = 0;
    const readGroup = () => {
      // returns the content of {..} or a single character after ^ / _
      if (raw[i] === '{') {
        let depth = 1, out = '';
        i++;
        while (i < raw.length && depth > 0) {
          if (raw[i] === '{') depth++;
          else if (raw[i] === '}') { depth--; if (!depth) break; }
          if (depth > 0) out += raw[i];
          i++;
        }
        i++; // closing brace
        return out;
      }
      const ch = raw[i] || '';
      i++;
      return ch;
    };
    while (i < raw.length) {
      const ch = raw[i];
      if (ch === '^' || ch === '_') {
        pushBuf();
        i++;
        const group = readGroup();
        atoms.push({ kind: 'text', str: group, script: ch === '^' ? 1 : -1 });
      } else if (ch === '\\') {
        const rest = raw.slice(i + 1);
        if (rest.startsWith('frac')) {
          pushBuf();
          i += 5;
          const num = readGroup();
          const den = readGroup();
          atoms.push({ kind: 'frac', num, den });
        } else {
          const m = /^[A-Za-z]+|^[^A-Za-z]/.exec(rest);
          const name = m ? m[0] : '';
          const symbol = GREEK[name] || MACROS[name];
          if (symbol !== undefined) {
            buf += symbol;
            i += 1 + name.length;
          } else {
            buf += name;       // unknown macro: keep the letters
            i += 1 + name.length;
          }
        }
      } else {
        buf += ch;
        i++;
      }
    }
    pushBuf();
    if (atoms.length) lines.push(atoms);
  }
  return lines;
}

/**
 * Lay out parsed atoms in em units.
 * @returns {{lines: Array, w: number, h: number, lineH: number}}
 */
export function layoutRich(text, family, bold, italic, lh = 1.25) {
  const parsed = parseRich(text);
  const out = [];
  const lineH = lh;
  let maxW = 0, y = 0;
  for (const atoms of parsed) {
    let x = 0, above = 0, below = 0;
    const items = [];
    for (const a of atoms) {
      if (a.kind === 'frac') {
        const nw = measureEm(a.num, family, bold, italic) * SCRIPT;
        const dw = measureEm(a.den, family, bold, italic) * SCRIPT;
        const w = Math.max(nw, dw) + 0.10;
        items.push({
          kind: 'frac', x, w, num: a.num, den: a.den,
          numW: nw, denW: dw, numX: x + (w - nw) / 2, denX: x + (w - dw) / 2,
        });
        // a stacked fraction needs real room above and below the baseline
        above = Math.max(above, 0.95);
        below = Math.max(below, 0.48);
        x += w;
      } else {
        const scale = a.script ? SCRIPT : 1;
        const shift = a.script > 0 ? SUP_SHIFT : a.script < 0 ? SUB_SHIFT : 0;
        const w = measureEm(a.str, family, bold, italic) * scale;
        items.push({ kind: 'text', x, w, str: a.str, scale, shift });
        if (a.script > 0) above = Math.max(above, 0.52);
        if (a.script < 0) below = Math.max(below, 0.22);
        x += w;
      }
    }
    const boxH = Math.max(lineH, above + below + 0.18);
    const base = Math.max(0.80, above + 0.24);
    out.push({ items, w: x, y, above, below, boxH, base });
    maxW = Math.max(maxW, x);
    y += boxH;
  }
  return { lines: out, w: maxW, h: Math.max(lineH, y), lineH };
}

/** Draw at the layer's origin, in millimetres, using the canvas. */
export function drawRich(ctx, text, sizeMm, family, bold, italic, color, lh = 1.25, opts = null) {
  const lay = layoutRich(text, family, bold, italic, lh);
  const style = italic ? 'italic ' : 'normal ';
  const weight = bold ? '700 ' : '400 ';
  const outline = opts && opts.stroke ? opts.stroke : null;
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.lineJoin = 'round';
  const put = (str, x, y, size) => {
    if (outline) {
      ctx.lineWidth = Math.max(0.02, outline.w);
      ctx.strokeStyle = outline.color;
      ctx.strokeText(str, x, y);
    }
    ctx.fillStyle = color;
    ctx.fillText(str, x, y);
  };
  for (const line of lay.lines) {
    const baseY = (line.y + (line.base || 0.8)) * sizeMm;   // baseline inside the line box
    for (const it of line.items) {
      if (it.kind === 'text') {
        ctx.font = `${style}${weight}${(sizeMm * it.scale).toFixed(3)}px ${family}`;
        put(it.str, it.x * sizeMm, baseY + it.shift * sizeMm, sizeMm * it.scale);
      } else {
        ctx.font = `${style}${weight}${(sizeMm * SCRIPT).toFixed(3)}px ${family}`;
        put(it.num, it.numX * sizeMm, baseY - 0.30 * sizeMm, sizeMm * SCRIPT);
        put(it.den, it.denX * sizeMm, baseY + 0.52 * sizeMm, sizeMm * SCRIPT);
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(0.02, sizeMm * 0.05);
        ctx.beginPath();
        ctx.moveTo((it.x + 0.02) * sizeMm, baseY + 0.10 * sizeMm);
        ctx.lineTo((it.x + it.w - 0.02) * sizeMm, baseY + 0.10 * sizeMm);
        ctx.stroke();
      }
    }
  }
  ctx.restore();
  return lay;
}

/** SVG fragments for the same layout, positioned at x0/y0 (mm). */
export function richToSVG(text, sizeMm, x0, y0, family, bold, italic, color, lh = 1.25, esc, opts = null) {
  const lay = layoutRich(text, family, bold, italic, lh);
  const fam = (family || 'Helvetica').replace(/"/g, "'");
  const weight = bold ? ' font-weight="700"' : '';
  const style = italic ? ' font-style="italic"' : '';
  const outline = opts && opts.stroke
    ? ` stroke="${opts.stroke.color}" stroke-width="${fmt(opts.stroke.w)}" paint-order="stroke" stroke-linejoin="round"`
    : '';
  const parts = [];
  for (const line of lay.lines) {
    const baseY = y0 + (line.y + (line.base || 0.8)) * sizeMm;
    for (const it of line.items) {
      if (it.kind === 'text') {
        parts.push(`<text x="${fmt(x0 + it.x * sizeMm)}" y="${fmt(baseY + it.shift * sizeMm)}" ` +
          `font-family="${esc(fam)}" font-size="${fmt(sizeMm * it.scale)}"${weight}${style} ` +
          `fill="${color}"${outline}>${esc(it.str)}</text>`);
      } else {
        parts.push(`<text x="${fmt(x0 + it.numX * sizeMm)}" y="${fmt(baseY - 0.30 * sizeMm)}" ` +
          `font-family="${esc(fam)}" font-size="${fmt(sizeMm * SCRIPT)}"${weight}${style} fill="${color}"${outline}>${esc(it.num)}</text>`);
        parts.push(`<text x="${fmt(x0 + it.denX * sizeMm)}" y="${fmt(baseY + 0.52 * sizeMm)}" ` +
          `font-family="${esc(fam)}" font-size="${fmt(sizeMm * SCRIPT)}"${weight}${style} fill="${color}"${outline}>${esc(it.den)}</text>`);
        parts.push(`<line x1="${fmt(x0 + (it.x + 0.02) * sizeMm)}" y1="${fmt(baseY + 0.10 * sizeMm)}" ` +
          `x2="${fmt(x0 + (it.x + it.w - 0.02) * sizeMm)}" y2="${fmt(baseY + 0.10 * sizeMm)}" ` +
          `stroke="${color}" stroke-width="${fmt(Math.max(0.02, sizeMm * 0.05))}"/>`);
      }
    }
  }
  return { svg: parts.join(''), layout: lay };
}

function fmt(v) { return (Math.round(v * 1000) / 1000).toString(); }

export { SCRIPT, SUP_SHIFT, SUB_SHIFT };
