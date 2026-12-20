// FIGURE EXPORT: raster PNG at a chosen dpi, or SVG with real vector overlays.
import { state, layerCenter, layerSize, PT_TO_MM } from './model.js';
import { renderToCanvas, renderLayerRaster, syncTextMetrics } from './render.js';
import { getAsset } from './assets.js';
import { saveBase64, blobToBase64, downloadBlob, downloadText } from './io.js';

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

function rotAttr(L, cx, cy) {
  return L.rot ? ` transform="rotate(${L.rot} ${fmt(cx)} ${fmt(cy)})"` : '';
}
const fmt = v => (Math.round(v * 1000) / 1000).toString();

function opacityAttr(L) {
  const o = L.opacity ?? 1;
  return o < 1 ? ` opacity="${fmt(o)}"` : '';
}
function blendAttr(L) {
  return L.blend && L.blend !== 'normal' ? ` style="mix-blend-mode:${L.blend}"` : '';
}

function imageHref(L, dpi) {
  const a = getAsset(L);
  if (!a) return null;
  const c = L.crop || { x: 0, y: 0, w: 1, h: 1 };
  const cropFull = c.x === 0 && c.y === 0 && c.w === 1 && c.h === 1;
  const noVig = !(L.vignette && L.vignette.on);
  if (cropFull && noVig) return a.dataUrl;
  const raster = renderLayerRaster(L, dpi);
  return raster.toDataURL('image/png');
}

function svgText(L) {
  syncTextMetrics(L);
  const sizeMm = Math.max(0.2, (L.sizePt || 8) * PT_TO_MM);
  const lines = String(L.text ?? '').split('\n');
  const lh = (L.type === 'label' ? 1.15 : (L.lh || 1.25)) * sizeMm;
  const anchor = L.align === 'center' ? 'middle' : L.align === 'right' ? 'end' : 'start';
  const x = L.align === 'center' ? L.x + L._w / 2 : L.align === 'right' ? L.x + L._w : L.x;
  const fam = (L.family || 'Helvetica, Arial, sans-serif').replace(/"/g, "'");
  const weight = L.bold ? ' font-weight="700"' : '';
  const style = L.italic ? ' font-style="italic"' : '';
  const tspans = lines.map((ln, i) =>
    `<tspan x="${fmt(x)}" y="${fmt(L.y + i * lh + sizeMm * 0.78)}">${esc(ln)}</tspan>`).join('');
  const c = layerCenter(L);
  return `<text font-family="${esc(fam)}" font-size="${fmt(sizeMm)}" fill="${L.color || '#111'}"` +
    `${weight}${style} text-anchor="${anchor}"${rotAttr(L, c.x, c.y)}>${tspans}</text>`;
}

function svgLabel(L) {
  syncTextMetrics(L);
  const sizeMm = Math.max(0.2, (L.sizePt || 12) * PT_TO_MM);
  const c = layerCenter(L);
  let out = '';
  if (L.boxed) {
    const pad = sizeMm * 0.22;
    out += `<rect x="${fmt(L.x - pad)}" y="${fmt(L.y - pad)}" width="${fmt(L._w + pad * 2)}" ` +
      `height="${fmt(L._h + pad * 1.25)}" fill="${L.boxColor || '#fff'}"/>`;
  }
  const fam = 'Helvetica, Arial, sans-serif';
  out += `<text font-family="${fam}" font-size="${fmt(sizeMm)}" font-weight="700" ` +
    `fill="${L.color || '#111'}" x="${fmt(L.x)}" y="${fmt(L.y + sizeMm * 0.82)}">${esc(L.text || 'a')}</text>`;
  return out;
}

function svgScaleBar(L) {
  const c = layerCenter(L);
  const g = [];
  g.push(`<rect x="${fmt(L.x)}" y="${fmt(L.y)}" width="${fmt(L.w)}" height="${fmt(L.h)}" fill="${L.color || '#111'}"/>`);
  if (L.ticks) {
    const tw = Math.min(0.7, L.w * 0.08);
    g.push(`<rect x="${fmt(L.x)}" y="${fmt(L.y - L.h * 0.8)}" width="${fmt(tw)}" height="${fmt(L.h * 2.6)}" fill="${L.color || '#111'}"/>`);
    g.push(`<rect x="${fmt(L.x + L.w - tw)}" y="${fmt(L.y - L.h * 0.8)}" width="${fmt(tw)}" height="${fmt(L.h * 2.6)}" fill="${L.color || '#111'}"/>`);
  }
  if (L.label) {
    const s = Math.max(0.2, (L.labelSizePt || 7) * PT_TO_MM);
    g.push(`<text font-family="Helvetica, Arial, sans-serif" font-size="${fmt(s)}" fill="${L.color || '#111'}" ` +
      `text-anchor="middle" x="${fmt(L.x + L.w / 2)}" y="${fmt(L.y + L.h + s * 1.05)}">${esc(L.label)}</text>`);
  }
  return `<g${rotAttr(L, c.x, c.y)}>${g.join('')}</g>`;
}

function svgArrowHead(L, p, ang) {
  const hs = Math.max(0.5, L.head || 2.2);
  const a1 = ang - 0.38, a2 = ang + 0.38;
  const p1 = { x: p.x - hs * Math.cos(a1), y: p.y - hs * Math.sin(a1) };
  const p2 = { x: p.x - hs * Math.cos(a2), y: p.y - hs * Math.sin(a2) };
  return `<polygon points="${fmt(p.x)},${fmt(p.y)} ${fmt(p1.x)},${fmt(p1.y)} ${fmt(p2.x)},${fmt(p2.y)}" fill="${L.stroke}"/>`;
}

function layerToSVG(L, dpi) {
  if (!L.visible) return '';
  let inner = '';
  switch (L.type) {
    case 'image': {
      const href = imageHref(L, dpi);
      if (!href) return '';
      const c = layerCenter(L);
      inner = `<image x="${fmt(L.x)}" y="${fmt(L.y)}" width="${fmt(L.w)}" height="${fmt(L.h)}" ` +
        `preserveAspectRatio="none"${rotAttr(L, c.x, c.y)} href="${href}"/>`;
      if (L.border && L.border.on) {
        inner += `<rect x="${fmt(L.x)}" y="${fmt(L.y)}" width="${fmt(L.w)}" height="${fmt(L.h)}" ` +
          `fill="none" stroke="${L.border.color || '#111'}" stroke-width="${fmt(L.border.w ?? 0.3)}"${rotAttr(L, c.x, c.y)}/>`;
      }
      return `<g${opacityAttr(L)}${blendAttr(L)}>${inner}</g>`;
    }
    case 'rect': {
      const c = layerCenter(L);
      const dash = L.dash > 0 ? ` stroke-dasharray="${fmt(L.dash)} ${fmt(L.dash * 0.8)}"` : '';
      inner = `<rect x="${fmt(L.x)}" y="${fmt(L.y)}" width="${fmt(L.w)}" height="${fmt(L.h)}"` +
        (L.radius ? ` rx="${fmt(L.radius)}"` : '') +
        ` fill="${L.fillOn ? L.fill : 'none'}" stroke="${L.strokeOn ? L.stroke : 'none'}"` +
        ` stroke-width="${fmt(L.strokeW)}"${dash}${rotAttr(L, c.x, c.y)}/>`;
      return `<g${opacityAttr(L)}${blendAttr(L)}>${inner}</g>`;
    }
    case 'ellipse': {
      const c = layerCenter(L);
      const dash = L.dash > 0 ? ` stroke-dasharray="${fmt(L.dash)} ${fmt(L.dash * 0.8)}"` : '';
      inner = `<ellipse cx="${fmt(c.x)}" cy="${fmt(c.y)}" rx="${fmt(L.w / 2)}" ry="${fmt(L.h / 2)}"` +
        ` fill="${L.fillOn ? L.fill : 'none'}" stroke="${L.strokeOn ? L.stroke : 'none'}"` +
        ` stroke-width="${fmt(L.strokeW)}"${dash}${rotAttr(L, c.x, c.y)}/>`;
      return `<g${opacityAttr(L)}${blendAttr(L)}>${inner}</g>`;
    }
    case 'line': case 'arrow': {
      const dash = L.dash > 0 ? ` stroke-dasharray="${fmt(L.dash)} ${fmt(L.dash * 0.8)}"` : '';
      inner = `<line x1="${fmt(L.x1)}" y1="${fmt(L.y1)}" x2="${fmt(L.x2)}" y2="${fmt(L.y2)}" ` +
        `stroke="${L.stroke}" stroke-width="${fmt(L.strokeW)}" stroke-linecap="round"${dash}/>`;
      const ang = Math.atan2(L.y2 - L.y1, L.x2 - L.x1);
      if (L.arrow === 'end' || L.arrow === 'both') inner += svgArrowHead(L, { x: L.x2, y: L.y2 }, ang);
      if (L.arrow === 'both') inner += svgArrowHead(L, { x: L.x1, y: L.y1 }, ang + Math.PI);
      return `<g${opacityAttr(L)}${blendAttr(L)}>${inner}</g>`;
    }
    case 'text': return `<g${opacityAttr(L)}${blendAttr(L)}>${svgText(L)}</g>`;
    case 'label': return `<g${opacityAttr(L)}${blendAttr(L)}>${svgLabel(L)}</g>`;
    case 'scalebar': return `<g${opacityAttr(L)}${blendAttr(L)}>${svgScaleBar(L)}</g>`;
    default: return '';
  }
}

export function buildSVG(dpi = 300, transparent = false) {
  const d = state.doc;
  const body = d.layers.map(L => layerToSVG(L, dpi)).filter(Boolean).join('\n');
  const bg = transparent ? '' :
    `<rect x="0" y="0" width="${fmt(d.widthMm)}" height="${fmt(d.heightMm)}" fill="${d.background || '#fff'}"/>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
     width="${fmt(d.widthMm)}mm" height="${fmt(d.heightMm)}mm"
     viewBox="0 0 ${fmt(d.widthMm)} ${fmt(d.heightMm)}">
<title>FigureLab export</title>
${bg}
${body}
</svg>`;
}

export async function exportFigure({ format = 'png', dpi = 300, transparent = false, filename, mode = 'save' }) {
  const d = state.doc;
  let name = filename || 'figure';
  name = name.replace(/\.(png|svg)$/i, '');
  if (format === 'svg') {
    const svg = buildSVG(dpi, transparent);
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    name += '.svg';
    if (mode === 'download') { downloadText(svg, name); return { ok: true, download: true }; }
    const b64 = await blobToBase64(blob);
    const res = await saveBase64(b64, name, 'Save figure');
    return { ...res, name };
  }
  const canvas = renderToCanvas(dpi, { transparent, background: '#ffffff' });
  const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
  name += '.png';
  if (!blob) return { ok: false, error: 'render failed' };
  if (mode === 'download') { downloadBlob(blob, name); return { ok: true, download: true, bytes: blob.size }; }
  const b64 = await blobToBase64(blob);
  const res = await saveBase64(b64, name, 'Save figure');
  return { ...res, name, bytes: blob.size };
}

export function exportDimensions(dpi, format) {
  const d = state.doc;
  if (format === 'svg') return `${fmt(d.widthMm)} × ${fmt(d.heightMm)} mm (vector)`;
  const w = Math.round(d.widthMm / 25.4 * dpi), hh = Math.round(d.heightMm / 25.4 * dpi);
  return `${w} × ${hh} px · ${fmt(d.widthMm)} × ${fmt(d.heightMm)} mm`;
}
