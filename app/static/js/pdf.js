// Minimal PDF 1.4 writer for the figure scene: vector paths, standard-font text and
// embedded raster images. No dependencies. Text stays vector when it only uses Latin-1 plus
// Greek (Greek goes through the built-in Symbol font); any other glyph falls back to a
// 600-dpi raster of that layer, so nothing is silently dropped.
import { state, PT_TO_MM, arrowSegments, effWeight, arrowEndGeometry, tipStraight, dashArray, layerCenter } from './model.js';
import { layoutRich, SCRIPT } from './richtext.js';
import { headGeometry, rasterLayerToCanvas, renderDeformedRaster, segTangent, layerFrameCmds, layerRasterBox, headSize, headTrim, trimSegments, trimPolyline } from './render.js';
import { shiftCmds } from './frame.js';
import { isWarped, isDeformed, has3d } from './warp.js';
import { shapeCmds, baseCmds, hasPerCorner, holesOverlap } from './cut.js';
import { hasBend } from './bend.js';
import { standardPdfFamily } from './fonts.js';

const K = 72 / 25.4;                 // mm -> pt
const pt = v => v * K;
const num = v => (Math.round(v * 1000) / 1000).toString();

// ---------------------------------------------------------------- encodings
const WIN_EXTRA = {
  0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86,
  0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C,
  0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95,
  0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B,
  0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F,
};
const GREEK_SYM = {
  'α': 'a', 'β': 'b', 'γ': 'g', 'δ': 'd', 'ε': 'e', 'ζ': 'z', 'η': 'h', 'θ': 'q',
  'ι': 'i', 'κ': 'k', 'λ': 'l', 'μ': 'm', 'ν': 'n', 'ξ': 'x', 'ο': 'o', 'π': 'p',
  'ρ': 'r', 'σ': 's', 'τ': 't', 'υ': 'u', 'φ': 'f', 'χ': 'c', 'ψ': 'y', 'ω': 'w',
  'Α': 'A', 'Β': 'B', 'Γ': 'G', 'Δ': 'D', 'Ε': 'E', 'Ζ': 'Z', 'Η': 'H', 'Θ': 'Q',
  'Ι': 'I', 'Κ': 'K', 'Λ': 'L', 'Μ': 'M', 'Ν': 'N', 'Ξ': 'X', 'Ο': 'O', 'Π': 'P',
  'Ρ': 'R', 'Σ': 'S', 'Τ': 'T', 'Υ': 'U', 'Φ': 'F', 'Χ': 'C', 'Ψ': 'Y', 'Ω': 'W',
  'ς': 'V', 'ϕ': 'j', 'ϑ': 'J',
};

function charSupported(ch) {
  const c = ch.codePointAt(0);
  if (c === 10 || c === 13 || c === 9) return true;
  if (c >= 0x20 && c <= 0x7E) return true;
  if (c >= 0xA0 && c <= 0xFF) return true;
  if (WIN_EXTRA[c]) return true;
  return !!GREEK_SYM[ch];
}
function textSupported(str) {
  for (const ch of String(str ?? '')) if (!charSupported(ch)) return false;
  return true;
}
const isGreek = ch => !!GREEK_SYM[ch];

function fontKey(L) {
  const fam = L.family || 'Helvetica';
  const mono = /Mono|Menlo|Courier/i.test(fam);
  const sans = /sans|Helvetica|Arial/i.test(fam);
  const times = !sans && /Times|Georgia|serif/i.test(fam);
  if (mono) return L.bold ? 'Courier-Bold' : 'Courier';
  const base = times ? 'Times' : 'Helvetica';
  if (L.bold && L.italic) return `${base}-BoldItalic`;
  if (L.bold) return `${base}-Bold`;
  if (L.italic) return `${base}-Italic`;
  return times ? 'Times-Roman' : 'Helvetica';
}
const SYMBOL_FONT = 'Symbol';

function pdfString(str) {
  let out = '';
  for (const ch of String(str)) {
    const c = ch.codePointAt(0);
    let b;
    if (c >= 0x20 && c <= 0x7E) b = c;
    else if (c >= 0xA0 && c <= 0xFF) b = c;
    else if (WIN_EXTRA[c]) b = WIN_EXTRA[c];
    else if (GREEK_SYM[ch]) b = GREEK_SYM[ch].charCodeAt(0);
    else b = 0x3F;
    if (b === 0x28 || b === 0x29 || b === 0x5C) out += '\\' + String.fromCharCode(b);
    else if (b < 32 || b > 126) out += '\\' + b.toString(8).padStart(3, '0');
    else out += String.fromCharCode(b);
  }
  return out;
}

function fontRuns(str, baseFont) {
  const runs = [];
  for (const ch of String(str)) {
    const f = isGreek(ch) ? SYMBOL_FONT : baseFont;
    const last = runs[runs.length - 1];
    if (last && last.font === f) last.str += ch;
    else runs.push({ str: ch, font: f });
  }
  return runs;
}

// CSS/canvas blend name → PDF /BM name
const BM = {
  normal: 'Normal', multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay',
  darken: 'Darken', lighten: 'Lighten', 'color-dodge': 'ColorDodge', 'color-burn': 'ColorBurn',
  'hard-light': 'HardLight', 'soft-light': 'SoftLight', difference: 'Difference',
  exclusion: 'Exclusion', hue: 'Hue', saturation: 'Saturation', color: 'Color', luminosity: 'Luminosity',
};

function hexToRgb(c) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c || '#000'));
  if (!m) return { r: 0, g: 0, b: 0 };
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
}

function bytesFromBase64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deflate(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate');
    const writer = cs.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    return new Uint8Array(buf);
  } catch (_) { return null; }
}

// ---------------------------------------------------------------- pdf objects
class Pdf {
  constructor() { this.objs = []; }
  add(body) { this.objs.push(body); return this.objs.length; }
  reserve() { return this.add('<< >>\n'); }
  set(id, body) { this.objs[id - 1] = body; }
  addStream(dict, bytes) {
    const d = Object.entries(dict).map(([k, v]) => `/${k} ${v}`).join(' ');
    return this.add({ dict: d, bytes });
  }
  build(rootId, infoId) {
    const parts = [];
    let offset = 0;
    const push = chunk => {
      const buf = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk;
      parts.push(buf);
      offset += buf.length;
    };
    push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    const offsets = [];
    this.objs.forEach((o, i) => {
      offsets[i] = offset;
      push(`${i + 1} 0 obj\n`);
      if (typeof o === 'string') push(o);
      else {
        push(`<< ${o.dict} /Length ${o.bytes.length} >>\nstream\n`);
        push(o.bytes);
        push('\nendstream\n');
      }
      push('endobj\n');
    });
    const xrefPos = offset;
    let xref = `xref\n0 ${this.objs.length + 1}\n0000000000 65535 f \n`;
    for (const off of offsets) xref += `${String(off).padStart(10, '0')} 00000 n \n`;
    push(xref);
    push(`trailer\n<< /Size ${this.objs.length + 1} /Root ${rootId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
    const total = parts.reduce((n, b) => n + b.length, 0);
    const out = new Uint8Array(total);
    let at = 0;
    for (const b of parts) { out.set(b, at); at += b.length; }
    return out;
  }
}

// ---------------------------------------------------------------- page
class Page {
  constructor(w, h) { this.w = w; this.h = h; this.ops = []; this._gs = new Map(); }
  raw(s) { this.ops.push(s); }
  X(x) { return pt(x); }
  Y(y) { return pt(this.h - y); }
  save() { this.raw('q'); }
  restore() { this.raw('Q'); }
  col(c) { const { r, g, b } = hexToRgb(c); return `${num(r / 255)} ${num(g / 255)} ${num(b / 255)}`; }

  // Transparency and blend live in one ExtGState per (alpha, blend) pair.
  gs(alpha, blend) {
    const k = Math.max(1, Math.round(alpha * 100));
    const bm = blend && blend !== 'normal' ? BM[blend] : null;
    const key = bm ? `${k}_${bm}` : String(k);
    this._gs.set(key, { k, bm });
    return key;
  }
  applyGs(alpha = 1, blend = null) {
    if (alpha < 1 || (blend && blend !== 'normal')) this.raw(`/GS${this.gs(alpha, blend)} gs`);
  }

  paint({ fill, stroke, lw = 0, dash = 0, evenOdd = false }) {
    const arr = Array.isArray(dash) ? dash : (dash > 0 ? [dash, dash * 0.8] : []);
    this.raw(arr.length ? `[${arr.map(v => num(pt(v))).join(' ')}] 0 d` : '[] 0 d');
    // a dot is a zero-length dash: round caps make it a disc, as on the canvas
    this.raw(arr.some(v => v <= 0.2) ? '1 J' : '0 J');
    if (fill && stroke) {
      this.raw(`${this.col(fill)} rg ${this.col(stroke)} RG ${num(pt(lw))} w B${evenOdd ? '*' : ''}`);
    } else if (fill) {
      this.raw(`${this.col(fill)} rg f${evenOdd ? '*' : ''}`);
    } else if (stroke) {
      this.raw(`${this.col(stroke)} RG ${num(pt(lw))} w S`);
    }
  }

  rect(x, y, w, h, { fill = null, stroke = null, lw = 0, dash = 0, radius = 0, alpha = 1, blend = null } = {}) {
    this.save();
    this.applyGs(alpha, blend);
    const X = this.X(x), Y = this.Y(y + h), W = pt(w), H = pt(h);
    const r = Math.min(radius || 0, Math.min(w, h) / 2) * K;
    if (r > 0.2) {
      const k = 0.5523 * r;
      this.raw(`${num(X + r)} ${num(Y)} m`);
      this.raw(`${num(X + W - r)} ${num(Y)} l`);
      this.raw(`${num(X + W - r + k)} ${num(Y)} ${num(X + W)} ${num(Y + r - k)} ${num(X + W)} ${num(Y + r)} c`);
      this.raw(`${num(X + W)} ${num(Y + H - r)} l`);
      this.raw(`${num(X + W)} ${num(Y + H - r + k)} ${num(X + W - r + k)} ${num(Y + H)} ${num(X + W - r)} ${num(Y + H)} c`);
      this.raw(`${num(X + r)} ${num(Y + H)} l`);
      this.raw(`${num(X + r - k)} ${num(Y + H)} ${num(X)} ${num(Y + H - r + k)} ${num(X)} ${num(Y + H - r)} c`);
      this.raw(`${num(X)} ${num(Y + r)} l`);
      this.raw(`${num(X)} ${num(Y + r - k)} ${num(X + r - k)} ${num(Y)} ${num(X + r)} ${num(Y)} c h`);
    } else {
      this.raw(`${num(X)} ${num(Y)} ${num(W)} ${num(H)} re`);
    }
    this.paint({ fill, stroke, lw, dash });
    this.restore();
  }

  ellipse(cx, cy, rx, ry, { fill = null, stroke = null, lw = 0, dash = 0, alpha = 1, blend = null } = {}) {
    this.save();
    this.applyGs(alpha, blend);
    const X = this.X(cx), Y = this.Y(cy), RX = pt(rx), RY = pt(ry);
    const kx = 0.5523 * RX, ky = 0.5523 * RY;
    this.raw(`${num(X + RX)} ${num(Y)} m`);
    this.raw(`${num(X + RX)} ${num(Y + ky)} ${num(X + kx)} ${num(Y + RY)} ${num(X)} ${num(Y + RY)} c`);
    this.raw(`${num(X - kx)} ${num(Y + RY)} ${num(X - RX)} ${num(Y + ky)} ${num(X - RX)} ${num(Y)} c`);
    this.raw(`${num(X - RX)} ${num(Y - ky)} ${num(X - kx)} ${num(Y - RY)} ${num(X)} ${num(Y - RY)} c`);
    this.raw(`${num(X + kx)} ${num(Y - RY)} ${num(X + RX)} ${num(Y - ky)} ${num(X + RX)} ${num(Y)} c`);
    this.paint({ fill, stroke, lw, dash });
    this.restore();
  }

  // points in mm; optional single quadratic control point
  path(points, { fill = null, stroke = null, lw = 0, dash = 0, alpha = 1, blend = null, close = false, ctrl = null } = {}) {
    this.save();
    this.applyGs(alpha, blend);
    const X = p => this.X(p.x), Y = p => this.Y(p.y);
    this.raw(`${num(X(points[0]))} ${num(Y(points[0]))} m`);
    if (ctrl) {
      const p0 = points[0], p2 = points[points.length - 1];
      const c1 = { x: p0.x + (2 / 3) * (ctrl.x - p0.x), y: p0.y + (2 / 3) * (ctrl.y - p0.y) };
      const c2 = { x: p2.x + (2 / 3) * (ctrl.x - p2.x), y: p2.y + (2 / 3) * (ctrl.y - p2.y) };
      this.raw(`${num(X(c1))} ${num(Y(c1))} ${num(X(c2))} ${num(Y(c2))} ${num(X(p2))} ${num(Y(p2))} c`);
    } else {
      for (let i = 1; i < points.length; i++) this.raw(`${num(X(points[i]))} ${num(Y(points[i]))} l`);
    }
    if (close) this.raw('h');
    this.paint({ fill, stroke, lw, dash });
    this.restore();
  }

  text(x, y, str, { font, sizeMm, color, alpha = 1, blend = null, strokeColor = null, strokeW = 0 }) {
    this.save();
    this.applyGs(alpha, blend);
    const mode = strokeColor ? `2 Tr ${this.col(strokeColor)} RG ${num(pt(strokeW || 0.2))} w` : '0 Tr';
    this.raw(`BT 1 0 0 1 ${num(this.X(x))} ${num(this.Y(y))} Tm ` +
      `/${font} ${num(pt(sizeMm))} Tf ${this.col(color)} rg ${mode} (${pdfString(str)}) Tj ET`);
    this.restore();
  }

  // path from a segment list (L / Q), used by multi-node arrows
  segments(segs, { stroke = null, lw = 0, dash = 0, alpha = 1, blend = null } = {}) {
    this.save();
    this.applyGs(alpha, blend);
    const X = p => this.X(p.x), Y = p => this.Y(p.y);
    this.raw(`${num(X(segs[0].p0))} ${num(Y(segs[0].p0))} m`);
    for (const s of segs) {
      if (s.type === 'Q') {
        const c1 = { x: s.p0.x + (2 / 3) * (s.c.x - s.p0.x), y: s.p0.y + (2 / 3) * (s.c.y - s.p0.y) };
        const c2 = { x: s.p1.x + (2 / 3) * (s.c.x - s.p1.x), y: s.p1.y + (2 / 3) * (s.c.y - s.p1.y) };
        this.raw(`${num(X(c1))} ${num(Y(c1))} ${num(X(c2))} ${num(Y(c2))} ${num(X(s.p1))} ${num(Y(s.p1))} c`);
      } else {
        this.raw(`${num(X(s.p1))} ${num(Y(s.p1))} l`);
      }
    }
    this.paint({ fill: null, stroke, lw, dash });
    this.restore();
  }

  // A closed outline built from frame commands (M / L / C / Z) in mm page coordinates.
  // `rot` rotates about (cx, cy) with the same matrix Page.image uses, so a frame and the
  // raster image inside it stay aligned.
  cmdsPath(cmds, { fill = null, stroke = null, lw = 0, dash = 0, alpha = 1, blend = null, rot = 0, cx = 0, cy = 0, evenOdd = false, noTransform = false } = {}) {
    this.save();
    this.applyGs(alpha, blend);
    if (!noTransform && rot) {
      const a = -rot * Math.PI / 180;
      const cos = Math.cos(a), sin = Math.sin(a);
      const X = this.X(cx), Y = this.Y(cy);
      this.raw(`1 0 0 1 ${num(X)} ${num(Y)} cm`);
      this.raw(`${num(cos)} ${num(sin)} ${num(-sin)} ${num(cos)} 0 0 cm`);
      this.raw(`1 0 0 1 ${num(-X)} ${num(-Y)} cm`);
    }
    this.emitCmds(cmds);
    this.paint({ fill, stroke, lw, dash, evenOdd });
    this.restore();
  }

  emitCmds(cmds) {
    for (const c of cmds) {
      if (c.t === 'M') this.raw(`${num(this.X(c.x))} ${num(this.Y(c.y))} m`);
      else if (c.t === 'L') this.raw(`${num(this.X(c.x))} ${num(this.Y(c.y))} l`);
      else if (c.t === 'C') {
        this.raw(`${num(this.X(c.x1))} ${num(this.Y(c.y1))} ` +
          `${num(this.X(c.x2))} ${num(this.Y(c.y2))} ` +
          `${num(this.X(c.x))} ${num(this.Y(c.y))} c`);
      } else if (c.t === 'Z') this.raw('h');
    }
  }

  // Set a clipping path and leave it in force: the caller must close it with restore().
  clipCmds(cmds, { rot = 0, cx = 0, cy = 0 } = {}) {
    this.save();
    if (rot) {
      const a = -rot * Math.PI / 180;
      const cos = Math.cos(a), sin = Math.sin(a);
      const X = this.X(cx), Y = this.Y(cy);
      this.raw(`1 0 0 1 ${num(X)} ${num(Y)} cm`);
      this.raw(`${num(cos)} ${num(sin)} ${num(-sin)} ${num(cos)} 0 0 cm`);
      this.raw(`1 0 0 1 ${num(-X)} ${num(-Y)} cm`);
    }
    this.emitCmds(cmds);
    this.raw('W n');
  }

  image(name, w, h, cx, cy, rot, alpha = 1, blend = null) {
    const a = -(rot || 0) * Math.PI / 180;
    const cos = Math.cos(a), sin = Math.sin(a);
    this.save();
    this.applyGs(alpha, blend);
    this.raw(`${num(cos)} ${num(sin)} ${num(-sin)} ${num(cos)} ${num(pt(cx))} ${num(pt(this.h - cy))} cm`);
    this.raw(`${num(pt(w))} 0 0 ${num(pt(h))} ${num(-pt(w / 2))} ${num(-pt(h / 2))} cm`);
    this.raw(`/${name} Do`);
    this.restore();
  }
}

// ---------------------------------------------------------------- raster helper
function rasterRecord(c) {
  let alpha = null;
  try {
    const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let transparent = false;
    const a = new Uint8Array(c.width * c.height);
    for (let i = 0, p = 3; i < a.length; i++, p += 4) {
      a[i] = data[p];
      if (data[p] < 250) transparent = true;
    }
    if (transparent) alpha = a;
  } catch (_) { /* tainted canvas: skip the mask */ }
  const jpeg = bytesFromBase64(c.toDataURL('image/jpeg', 0.94).split(',')[1]);
  return { jpeg, w: c.width, h: c.height, alpha, canvas: c };
}

async function rasterOf(L, dpi, box = null) {
  return rasterRecord(rasterLayerToCanvas(L, dpi, box));
}

// ---------------------------------------------------------------- main
export async function buildPDF(opts = {}) {
  const dpi = opts.dpi || 300;
  const doc = state.doc;
  const page = new Page(doc.widthMm, doc.heightMm);
  const pdf = new Pdf();
  const pagesId = pdf.reserve();
  const fontsUsed = new Set();
  const images = [];      // {name, w, h, jpeg, alpha}
  const rasterized = [];

  if (!opts.transparent) page.rect(0, 0, doc.widthMm, doc.heightMm, { fill: doc.background || '#ffffff' });

  for (const L of doc.layers) {
    if (!L.visible) continue;
    const alpha = L.opacity ?? 1;
    const blend = L.blend && L.blend !== 'normal' ? L.blend : null;
    if ((has3d(L) || hasBend(L)) && L.type !== 'image') {
      const { canvas, box } = renderDeformedRaster(L, dpi);
      const r = rasterRecord(canvas);
      images.push({ name: `Im${images.length + 1}`, ...r });
      page.image(images[images.length - 1].name, box.w, box.h,
        L.x + box.x + box.w / 2, L.y + box.y + box.h / 2, L.rot, alpha, blend);
      continue;
    }
    switch (L.type) {
      case 'rect': case 'ellipse': {
        if (Array.isArray(L.cuts) && L.cuts.length && holesOverlap(L)) {
          // overlapping holes erase cumulatively: bake that rather than XOR the shapes
          const { canvas, box } = renderDeformedRaster(L, Math.max(dpi, 400));
          const r = rasterRecord(canvas);
          images.push({ name: `Im${images.length + 1}`, ...r });
          page.image(images[images.length - 1].name, box.w, box.h,
            L.x + box.x + box.w / 2, L.y + box.y + box.h / 2, L.rot, alpha, blend);
          break;
        }
        if (Array.isArray(L.cuts) && L.cuts.length) {
          const c = layerCenter(L);
          const base = shiftCmds(baseCmds(L), L.x, L.y);
          const all = shiftCmds(shapeCmds(L), L.x, L.y);
          // clip the holes to the outline, then stroke the outline so its stroke stays whole
          page.clipCmds(base, { rot: L.rot, cx: c.x, cy: c.y });
          page.cmdsPath(all, {
            fill: L.fillOn ? L.fill : null, stroke: L.strokeOn ? L.stroke : null,
            lw: L.strokeW, dash: dashArray(L), alpha, blend, evenOdd: false, noTransform: true,
          });
          if (L.strokeOn) page.cmdsPath(base, { stroke: L.stroke, lw: L.strokeW, dash: dashArray(L), noTransform: true });
          page.restore();
          break;
        }
        if (L.type === 'ellipse') {
          page.ellipse(L.x + L.w / 2, L.y + L.h / 2, L.w / 2, L.h / 2, {
            fill: L.fillOn ? L.fill : null, stroke: L.strokeOn ? L.stroke : null,
            lw: L.strokeW, dash: dashArray(L), alpha, blend,
          });
          break;
        }
        if (hasPerCorner(L)) {
          page.cmdsPath(shiftCmds(shapeCmds(L), L.x, L.y), {
            fill: L.fillOn ? L.fill : null, stroke: L.strokeOn ? L.stroke : null,
            lw: L.strokeW, dash: dashArray(L), alpha, blend,
          });
          break;
        }
        page.rect(L.x, L.y, L.w, L.h, {
          fill: L.fillOn ? L.fill : null, stroke: L.strokeOn ? L.stroke : null,
          lw: L.strokeW, dash: dashArray(L), radius: L.radius, alpha, blend,
        });
        break;
      }
      case 'line': case 'arrow': {
        const hasEndW = L.arrow === 'end' || L.arrow === 'both';
        const hasStartW = L.arrow === 'start' || L.arrow === 'both';
        const trimW = headTrim(L);
        if (Math.abs(L.wave || 0) > 0.01) {
          const g = arrowEndGeometry(L);
          const pts = trimPolyline(g.pts, hasStartW ? trimW : 0, hasEndW ? trimW : 0);
          const straightW = tipStraight(L);
          page.path(pts, { stroke: L.stroke, lw: L.strokeW, dash: dashArray(L), alpha, blend });
          const hsW = headSize(L);
          const headsW = [];
          if (hasEndW) headsW.push([g.last.p, straightW ? g.last.chord : g.last.ang]);
          if (hasStartW) headsW.push([g.first.p, straightW ? g.first.chord : g.first.ang]);
          for (const [p2, ang] of headsW) {
            const gg = headGeometry(L.headStyle || 'triangle', p2, ang, hsW);
            if (gg.kind === 'poly') page.path(gg.pts, { fill: L.stroke, alpha, blend, close: true });
            else if (gg.kind === 'polyline' || gg.kind === 'line') page.path(gg.pts, { stroke: L.stroke, lw: L.strokeW, alpha, blend });
            else page.ellipse(gg.center.x, gg.center.y, gg.r, gg.r, { fill: L.stroke, alpha, blend });
          }
          break;
        }
        const fullW = arrowSegments(L);
        const segsW = trimSegments(fullW, hasStartW ? trimW : 0, hasEndW ? trimW : 0);
        page.segments(segsW, { stroke: L.stroke, lw: L.strokeW, dash: dashArray(L), alpha, blend });
        const hs = headSize(L);
        const first = fullW[0], last = fullW[fullW.length - 1];
        const chordW = Math.atan2(last.p1.y - first.p0.y, last.p1.x - first.p0.x);
        const straightW2 = tipStraight(L);
        const heads = [];
        if (hasEndW) heads.push([last.p1, straightW2 ? chordW : segTangent(last, 'end')]);
        if (hasStartW) heads.push([first.p0, straightW2 ? chordW + Math.PI : segTangent(first, 'start') + Math.PI]);
        for (const [p, ang] of heads) {
          const g = headGeometry(L.headStyle || 'triangle', p, ang, hs);
          if (g.kind === 'poly') page.path(g.pts, { fill: L.stroke, alpha, blend, close: true });
          else if (g.kind === 'polyline') page.path(g.pts, { stroke: L.stroke, lw: L.strokeW, alpha, blend });
          else if (g.kind === 'line') page.path(g.pts, { stroke: L.stroke, lw: L.strokeW, alpha, blend });
          else page.ellipse(g.center.x, g.center.y, g.r, g.r, { fill: L.stroke, alpha, blend });
        }
        break;
      }
      case 'text': {
        const sizeMm = (L.sizePt || 8) * PT_TO_MM;
        const pad = L.boxOn ? Math.max(0, L.boxPad ?? 1.1) : 0;
        const glyphStroke = L.outlineOn
          ? { strokeColor: L.outline || '#ffffff', strokeW: Math.max(0.02, L.outlineW || 0.2) }
          : null;
        // a PDF can only carry the standard 14 fonts: keep text vector for their metric
        // twins (Helvetica/Arial, Times/Georgia, Courier/Mono) and rasterise everything
        // else (Montserrat, Futura, …) at 600 dpi instead of silently substituting a font.
        const stdFont = textSupported(L.text || '')
          ? standardPdfFamily(L.family || 'Helvetica Neue', effWeight(L), L.italic)
          : null;
        if (stdFont) {
          if (L.boxOn) {
            const shape = L.boxShape || 'round';
            const fill = L.boxFillOn !== false ? (L.boxFill || '#ffffff') : null;
            const stroke = L.boxStrokeOn ? (L.boxStroke || '#111318') : null;
            if (shape === 'ellipse') {
              page.ellipse(L.x + L.w / 2, L.y + L.h / 2, L.w / 2, L.h / 2,
                { fill, stroke, lw: L.boxStrokeW || 0.3, alpha, blend });
            } else {
              const r = shape === 'pill' ? Math.min(L.w, L.h) / 2
                : shape === 'round' ? Math.min(L.boxRadius ?? 1.2, Math.min(L.w, L.h) / 2) : 0;
              page.rect(L.x, L.y, L.w, L.h, { fill, stroke, lw: L.boxStrokeW || 0.3, radius: r, alpha });
            }
          }
          const baseFont = stdFont;
          const lay = layoutRich(L.text, L.family || 'Helvetica', effWeight(L), L.italic, L.lh || 1.25);
          lay.lines.forEach(line => {
            const baseY = pad ? L.y + pad + (line.y + (line.base || 0.8)) * sizeMm
                              : L.y + (line.y + (line.base || 0.8)) * sizeMm;
            for (const it of line.items) {
              if (it.kind === 'text') {
                let x = pad + L.x + it.x * sizeMm;
                for (const r of fontRuns(it.str, baseFont)) {
                  fontsUsed.add(r.font);
                  page.text(x, baseY + it.shift * sizeMm, r.str,
                    { font: r.font, sizeMm: sizeMm * it.scale, color: L.color, alpha, blend, ...(glyphStroke || {}) });
                  x += layoutRich(r.str, L.family || 'Helvetica', effWeight(L), L.italic).w * sizeMm * it.scale;
                }
              } else {
                // fraction: numerator, rule, denominator (Greek splits into Symbol runs)
                const s = sizeMm * SCRIPT;
                const drawPart = (text, x0, y0) => {
                  let x = x0;
                  for (const r of fontRuns(text, baseFont)) {
                    fontsUsed.add(r.font);
                    page.text(x, y0, r.str, { font: r.font, sizeMm: s, color: L.color, alpha, blend, ...(glyphStroke || {}) });
                    x += layoutRich(r.str, L.family || 'Helvetica', effWeight(L), L.italic).w * s;
                  }
                };
                drawPart(it.num, pad + L.x + it.numX * sizeMm, baseY - 0.30 * sizeMm);
                drawPart(it.den, pad + L.x + it.denX * sizeMm, baseY + 0.52 * sizeMm);
                page.path([{ x: pad + L.x + (it.x + 0.02) * sizeMm, y: baseY + 0.10 * sizeMm },
                           { x: pad + L.x + (it.x + it.w - 0.02) * sizeMm, y: baseY + 0.10 * sizeMm }],
                  { stroke: L.color, lw: Math.max(0.02, sizeMm * 0.05), alpha, blend });
              }
            }
          });
        } else {
          const r = await rasterOf(L, Math.max(dpi, 600));
          images.push({ name: `Im${images.length + 1}`, ...r });
          rasterized.push(L.name || 'text');
          page.image(images[images.length - 1].name, L.w, L.h, L.x + L.w / 2, L.y + L.h / 2, L.rot, alpha, blend);
        }
        break;
      }
      case 'label': {
        const sizeMm = (L.sizePt || 12) * PT_TO_MM;
        if (L.boxed) {
          page.rect(L.x - sizeMm * 0.22, L.y - sizeMm * 0.22, L.w + sizeMm * 0.44, L.h + sizeMm * 0.3,
            { fill: L.boxColor || '#ffffff', alpha, blend });
        }
        const f = standardPdfFamily(L.family || 'Helvetica Neue', effWeight(L) || 700, false) || 'Helvetica-Bold';
        fontsUsed.add(f);
        page.text(L.x, L.y + sizeMm * 0.80, L.text || 'a', { font: f, sizeMm, color: L.color, alpha, blend });
        break;
      }
      case 'scalebar': {
        page.rect(L.x, L.y, L.w, L.h, { fill: L.color, alpha, blend });
        if (L.ticks) {
          const tw = Math.min(0.7, L.w * 0.08);
          page.rect(L.x, L.y - L.h * 0.8, tw, L.h * 2.6, { fill: L.color, alpha, blend });
          page.rect(L.x + L.w - tw, L.y - L.h * 0.8, tw, L.h * 2.6, { fill: L.color, alpha, blend });
        }
        if (L.label) {
          const s = (L.labelSizePt || 7) * PT_TO_MM;
          const w = layoutRich(L.label, 'Helvetica', false, false).w * s;
          fontsUsed.add('Helvetica');
          page.text(L.x + L.w / 2 - w / 2, L.y + L.h + s * 1.05, L.label, { font: 'Helvetica', sizeMm: s, color: L.color, alpha, blend });
        }
        break;
      }
      case 'callout': {
        const sz = L.w;
        if (L.shape === 'square') {
          page.rect(L.x, L.y, L.w, L.h, { fill: L.fill, stroke: L.strokeOn ? L.stroke : null, lw: L.strokeW, alpha, blend });
        } else {
          page.ellipse(L.x + sz / 2, L.y + sz / 2, sz / 2, sz / 2,
            { fill: L.fill, stroke: L.strokeOn ? L.stroke : null, lw: L.strokeW, alpha, blend });
        }
        const s = sz * 0.60;
        const f = L.bold ? 'Helvetica-Bold' : 'Helvetica';
        fontsUsed.add(f);
        const tw = layoutRich(String(L.n), 'Helvetica', L.bold, false).w * s;
        page.text(L.x + (L.w - tw) / 2, L.y + L.h / 2 + s * 0.36, String(L.n), { font: f, sizeMm: s, color: L.color, alpha, blend });
        break;
      }
      case 'image': case 'svg': {
        const box = L.type === 'image' ? layerRasterBox(L) : null;
        const r = isDeformed(L) && L.type === 'image'
          ? rasterRecord(renderDeformedRaster(L, dpi).canvas)
          : await rasterOf(L, dpi, box);
        images.push({ name: `Im${images.length + 1}`, ...r });
        const bx = box || { x: 0, y: 0, w: L.w, h: L.h };
        page.image(images[images.length - 1].name, bx.w, bx.h,
          L.x + bx.x + bx.w / 2, L.y + bx.y + bx.h / 2, L.rot, alpha, blend);
        if (L.border && L.border.on && !isWarped(L)) {
          const { cmds } = layerFrameCmds(L);
          page.cmdsPath(shiftCmds(cmds, L.x, L.y), {
            stroke: L.border.color || '#111318', lw: L.border.w ?? 0.3, alpha, blend,
            dash: dashArray({ strokeW: L.border.w ?? 0.3, dash: L.border.dash, dashStyle: L.border.dashStyle }),
            rot: L.rot || 0, cx: L.x + L.w / 2, cy: L.y + L.h / 2,
          });
        }
        break;
      }
      default: break;
    }
  }

  // ---- assemble objects
  const contentId = pdf.addStream({}, new TextEncoder().encode(page.ops.join('\n')));

  const fontIds = {};
  for (const f of fontsUsed) {
    const enc = f === SYMBOL_FONT ? '' : ' /Encoding /WinAnsiEncoding';
    fontIds[f] = pdf.add(`<< /Type /Font /Subtype /Type1 /BaseFont /${f}${enc} >>\n`);
  }
  const imgIds = {};
  for (const im of images) {
    let smask = null;
    if (im.alpha) {
      const z = await deflate(im.alpha);
      const bytes = z || im.alpha;
      smask = pdf.addStream({
        Type: '/XObject', Subtype: '/Image', Width: im.w, Height: im.h,
        ColorSpace: '/DeviceGray', BitsPerComponent: 8,
        Filter: z ? '/FlateDecode' : '/FlateDecode',
      }, bytes);
    }
    imgIds[im.name] = pdf.addStream({
      Type: '/XObject', Subtype: '/Image', Width: im.w, Height: im.h,
      ColorSpace: '/DeviceRGB', BitsPerComponent: 8, Filter: '/DCTDecode',
      ...(smask ? { SMask: `${smask} 0 R` } : {}),
    }, im.jpeg);
  }

  const gsIds = {};
  for (const [key, { k, bm }] of page._gs) {
    const a = num(Math.min(1, k / 100));
    gsIds[key] = pdf.add(`<< /Type /ExtGState /ca ${a} /CA ${a}${bm ? ` /BM /${bm}` : ''} >>\n`);
  }

  const fontRes = Object.entries(fontIds).map(([k, id]) => `/${k} ${id} 0 R`).join(' ');
  const xobjRes = Object.entries(imgIds).map(([k, id]) => `/${k} ${id} 0 R`).join(' ');
  const gsRes = Object.entries(gsIds).map(([k, id]) => `/GS${k} ${id} 0 R`).join(' ');

  const pageId = pdf.add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${num(pt(doc.widthMm))} ${num(pt(doc.heightMm))}] ` +
    `/Resources << /Font << ${fontRes || '/Helvetica ' + (fontIds.Helvetica || 0) + ' 0 R'} >> ` +
    `/XObject << ${xobjRes} >> /ExtGState << ${gsRes} >> >> /Contents ${contentId} 0 R >>\n`);
  pdf.set(pagesId, `<< /Type /Pages /Kids [${pageId} 0 R] /Count 1 >>\n`);
  const infoId = pdf.add('<< /Producer (FigureLab PDF 1.0) /Creator (FigureLab) >>\n');
  const catalogId = pdf.add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>\n`);

  return { bytes: pdf.build(catalogId, infoId), rasterized, dpi };
}
