// FIGURE EXPORT: raster PNG at a chosen dpi, or SVG with real vector overlays.
import { state, layerCenter, layerSize, PT_TO_MM, curveCtrl, arrowSegments, effWeight, arrowEndGeometry, tipStraight, dashArray } from './model.js';
import { fontStack } from './fonts.js';
import { renderToCanvas, renderLayerRaster, renderDeformedRaster, syncTextMetrics, headGeometry, segTangent, layerFrameCmds, layerRasterBox, headSize, headTrim, trimSegments, trimPolyline } from './render.js';
import { getAsset } from './assets.js';
import { shiftCmds, pathD } from './frame.js';
import { isWarped, isDeformed, has3d } from './warp.js';
import { shapeCmds, baseCmds, hasPerCorner, holesOverlap } from './cut.js';
import { hasBend } from './bend.js';
import { saveBase64, saveTiff, blobToBase64, downloadBlob, downloadText } from './io.js';
import { richToSVG } from './richtext.js';
import { buildPDF } from './pdf.js';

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
  if (cropFull && noVig && !isDeformed(L)) return a.dataUrl;
  if (isDeformed(L)) return renderDeformedRaster(L, dpi).canvas.toDataURL('image/png');
  const raster = renderLayerRaster(L, dpi);
  return raster.toDataURL('image/png');
}

function textBoxPath(L) {
  const shape = L.boxShape || 'round';
  const r = shape === 'pill' ? Math.min(L.w, L.h) / 2
    : shape === 'round' ? Math.min(L.boxRadius ?? 1.2, Math.min(L.w, L.h) / 2) : 0;
  const paint = `fill="${L.boxFillOn !== false ? (L.boxFill || '#fff') : 'none'}"` +
    (L.boxStrokeOn ? ` stroke="${L.boxStroke}" stroke-width="${fmt(L.boxStrokeW || 0.3)}"` : ' stroke="none"');
  if (shape === 'ellipse') {
    return `<ellipse cx="${fmt(L.x + L.w / 2)}" cy="${fmt(L.y + L.h / 2)}" rx="${fmt(L.w / 2)}" ry="${fmt(L.h / 2)}" ${paint}/>`;
  }
  return `<rect x="${fmt(L.x)}" y="${fmt(L.y)}" width="${fmt(L.w)}" height="${fmt(L.h)}"` +
    (r > 0 ? ` rx="${fmt(r)}"` : '') + ` ${paint}/>`;
}

function svgText(L) {
  syncTextMetrics(L);
  const sizeMm = Math.max(0.2, (L.sizePt || 8) * PT_TO_MM);
  const fam = fontStack(L.family);
  const pad = L.boxOn ? Math.max(0, L.boxPad ?? 1.1) : 0;
  const opts = L.outlineOn ? { stroke: { color: L.outline || '#fff', w: Math.max(0.02, L.outlineW || 0.2) } } : null;
  const box = L.boxOn ? textBoxPath(L) : '';
  const text = richToSVG(L.text, sizeMm, L.x + pad, L.y + pad, fam, effWeight(L), L.italic,
    L.color || '#111', L.lh || 1.25, esc, opts).svg;
  return box + text;
}

function svgCallout(L) {
  const c = layerCenter(L);
  const sz = Math.min(L.w, L.h);
  const shape = L.shape === 'square'
    ? `<rect x="${fmt(L.x)}" y="${fmt(L.y)}" width="${fmt(L.w)}" height="${fmt(L.h)}"` +
      ` fill="${L.fillOn !== false ? L.fill : 'none'}"` +
      `${L.strokeOn ? ` stroke="${L.stroke}" stroke-width="${fmt(L.strokeW)}"` : ''}/>`
    : `<ellipse cx="${fmt(L.x + L.w / 2)}" cy="${fmt(L.y + L.h / 2)}" rx="${fmt(L.w / 2)}" ry="${fmt(L.h / 2)}"` +
      ` fill="${L.fillOn !== false ? L.fill : 'none'}"` +
      `${L.strokeOn ? ` stroke="${L.stroke}" stroke-width="${fmt(L.strokeW)}"` : ''}/>`;
  const s = sz * 0.60;
  const tw = layoutWidth(String(L.n), L.bold) * s;
  const txt = `<text x="${fmt(L.x + (L.w - tw) / 2)}" y="${fmt(L.y + L.h / 2 + s * 0.36)}" ` +
    `font-family="Helvetica, Arial, sans-serif" font-size="${fmt(s)}"` +
    `${L.bold ? ' font-weight="700"' : ''} fill="${L.color}">${esc(String(L.n))}</text>`;
  return `<g${rotAttr(L, c.x, c.y)}>${shape}${txt}</g>`;
}

function layoutWidth(str, bold) {
  // rough advance for centring a callout digit (Helvetica digit = 0.556 em)
  let w = 0;
  for (const ch of String(str)) w += ch === ' ' ? 0.28 : /[0-9]/.test(ch) ? 0.556 : 0.6;
  return w * (bold ? 1.02 : 1);
}

function svgIcon(L) {
  const a = getAsset(L);
  const svgText = a && a.isSvg ? a.svg : (L.svg || '');
  if (!svgText) return '';
  const c = layerCenter(L);
  const inner = /<svg[^>]*>([\s\S]*)<\/svg>/i.exec(svgText);
  const vb = /viewBox="([^"]+)"/i.exec(svgText);
  const body = (inner ? inner[1] : svgText).replace(/currentColor/gi, L.color || '#111318');
  const viewBox = vb ? vb[1] : `0 0 ${a ? a.width : 100} ${a ? a.height : 100}`;
  return `<svg x="${fmt(L.x)}" y="${fmt(L.y)}" width="${fmt(L.w)}" height="${fmt(L.h)}" ` +
    `viewBox="${viewBox}" preserveAspectRatio="none"${rotAttr(L, c.x, c.y)}>${body}</svg>`;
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

function dashAttr(L) {
  const arr = dashArray(L);
  if (!arr.length) return '';
  const cap = arr[0] <= 0.1 ? ' stroke-linecap="round"' : '';
  return ` stroke-dasharray="${arr.map(fmt).join(' ')}"${cap}`;
}

function svgHead(L, p, ang) {
  const s = headSize(L);
  const g = headGeometry(L.headStyle || 'triangle', p, ang, s);
  const col = L.stroke;
  const sw = fmt(L.strokeW);
  if (g.kind === 'poly') {
    return `<polygon points="${g.pts.map(q => `${fmt(q.x)},${fmt(q.y)}`).join(' ')}" fill="${col}"/>`;
  }
  if (g.kind === 'polyline') {
    return `<polyline points="${g.pts.map(q => `${fmt(q.x)},${fmt(q.y)}`).join(' ')}" fill="none" stroke="${col}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  if (g.kind === 'line') {
    return `<line x1="${fmt(g.pts[0].x)}" y1="${fmt(g.pts[0].y)}" x2="${fmt(g.pts[1].x)}" y2="${fmt(g.pts[1].y)}" stroke="${col}" stroke-width="${sw}" stroke-linecap="round"/>`;
  }
  return `<circle cx="${fmt(g.center.x)}" cy="${fmt(g.center.y)}" r="${fmt(g.r)}" fill="${col}"/>`;
}

function layerToSVG(L, dpi) {
  if (!L.visible) return '';
  // a tilted shape/text/icon is no longer a rect or a text run: bake it to a raster in its box
  if ((has3d(L) || hasBend(L)) && L.type !== 'image') {
    const { canvas, box } = renderDeformedRaster(L, dpi);
    const c = layerCenter(L);
    const href = canvas.toDataURL('image/png');
    return `<g${opacityAttr(L)}${blendAttr(L)}>` +
      `<image x="${fmt(L.x + box.x)}" y="${fmt(L.y + box.y)}" width="${fmt(box.w)}" height="${fmt(box.h)}" ` +
      `preserveAspectRatio="none"${rotAttr(L, c.x, c.y)} href="${href}"/></g>`;
  }
  let inner = '';
  switch (L.type) {
    case 'image': {
      const href = imageHref(L, dpi);
      if (!href) return '';
      const c = layerCenter(L);
      const { shape, cmds } = layerFrameCmds(L);
      const warped = isDeformed(L);
      const box = layerRasterBox(L);
      const outline = shiftCmds(cmds, L.x, L.y);
      const d = pathD(outline);
      const clipId = `fc-${L.id}`;
      inner = '';
      // a warped layer is embedded as a raster that already carries its quad outline
      if (shape !== 'rect' && !warped) {
        inner += `<clipPath id="${clipId}" clipPathUnits="userSpaceOnUse"><path d="${d}"/></clipPath>`;
      }
      inner += `<image x="${fmt(L.x + box.x)}" y="${fmt(L.y + box.y)}" ` +
        `width="${fmt(box.w)}" height="${fmt(box.h)}" ` +
        `preserveAspectRatio="none"${rotAttr(L, c.x, c.y)}` +
        (shape !== 'rect' && !warped ? ` clip-path="url(#${clipId})"` : '') + ` href="${href}"/>`;
      if (L.border && L.border.on && !warped) {
        inner += `<path d="${d}" fill="none" stroke="${L.border.color || '#111'}" ` +
          `stroke-width="${fmt(L.border.w ?? 0.3)}"${dashAttr({ strokeW: L.border.w ?? 0.3, dash: L.border.dash, dashStyle: L.border.dashStyle })}${rotAttr(L, c.x, c.y)}/>`;
      }
      return `<g${opacityAttr(L)}${blendAttr(L)}>${inner}</g>`;
    }
    case 'rect': case 'ellipse': {
      if (Array.isArray(L.cuts) && L.cuts.length && holesOverlap(L)) {
        // overlapping holes erase cumulatively, which a single path cannot express: bake it
        const { canvas, box } = renderDeformedRaster(L, dpi);
        const c = layerCenter(L);
        return `<g${opacityAttr(L)}${blendAttr(L)}>` +
          `<image x="${fmt(L.x + box.x)}" y="${fmt(L.y + box.y)}" width="${fmt(box.w)}" height="${fmt(box.h)}" ` +
          `preserveAspectRatio="none"${rotAttr(L, c.x, c.y)} href="${canvas.toDataURL('image/png')}"/></g>`;
      }
      if (Array.isArray(L.cuts) && L.cuts.length) {
        const c = layerCenter(L);
        const clipId = `cut-${L.id}`;
        const dBase = pathD(shiftCmds(baseCmds(L), L.x, L.y));
        const dAll = pathD(shiftCmds(shapeCmds(L), L.x, L.y));
        // holes are clipped to the outline, and the outline is stroked separately so its stroke is
        // not half cut away
        inner = `<clipPath id="${clipId}" clipPathUnits="userSpaceOnUse"><path d="${dBase}"/></clipPath>` +
          `<g${rotAttr(L, c.x, c.y)}>` +
          `<path d="${dAll}" clip-path="url(#${clipId})" fill-rule="nonzero" ` +
          `fill="${L.fillOn ? L.fill : 'none'}" ` +
          `stroke="${L.strokeOn ? L.stroke : 'none'}" stroke-width="${fmt(L.strokeW)}"${dashAttr(L)}/>` +
          (L.strokeOn ? `<path d="${dBase}" fill="none" stroke="${L.stroke}" stroke-width="${fmt(L.strokeW)}"${dashAttr(L)}/>` : '') +
          `</g>`;
        return `<g${opacityAttr(L)}${blendAttr(L)}>${inner}</g>`;
      }
    }
    case 'rect': {
      const c = layerCenter(L);
      const dash = dashAttr(L);
      if (hasPerCorner(L)) {
        // one radius per corner: <rect> cannot say that, so the outline goes out as a path
        const d = pathD(shiftCmds(shapeCmds(L), L.x, L.y));
        inner = `<path d="${d}" fill="${L.fillOn ? L.fill : 'none'}" stroke="${L.strokeOn ? L.stroke : 'none'}"` +
          ` stroke-width="${fmt(L.strokeW)}" stroke-linejoin="round"${dash}${rotAttr(L, c.x, c.y)}/>`;
        return `<g${opacityAttr(L)}${blendAttr(L)}>${inner}</g>`;
      }
      inner = `<rect x="${fmt(L.x)}" y="${fmt(L.y)}" width="${fmt(L.w)}" height="${fmt(L.h)}"` +
        (L.radius ? ` rx="${fmt(L.radius)}"` : '') +
        ` fill="${L.fillOn ? L.fill : 'none'}" stroke="${L.strokeOn ? L.stroke : 'none'}"` +
        ` stroke-width="${fmt(L.strokeW)}"${dash}${rotAttr(L, c.x, c.y)}/>`;
      return `<g${opacityAttr(L)}${blendAttr(L)}>${inner}</g>`;
    }
    case 'ellipse': {
      const c = layerCenter(L);
      const dash = dashAttr(L);
      inner = `<ellipse cx="${fmt(c.x)}" cy="${fmt(c.y)}" rx="${fmt(L.w / 2)}" ry="${fmt(L.h / 2)}"` +
        ` fill="${L.fillOn ? L.fill : 'none'}" stroke="${L.strokeOn ? L.stroke : 'none'}"` +
        ` stroke-width="${fmt(L.strokeW)}"${dash}${rotAttr(L, c.x, c.y)}/>`;
      return `<g${opacityAttr(L)}${blendAttr(L)}>${inner}</g>`;
    }
    case 'line': case 'arrow': {
      const dash = dashAttr(L);
      const wavy = Math.abs(L.wave || 0) > 0.01;
      const hasEnd = L.arrow === 'end' || L.arrow === 'both';
      const hasStart = L.arrow === 'start' || L.arrow === 'both';
      const trim = headTrim(L);
      if (wavy) {
        const g = arrowEndGeometry(L);
        const pts = trimPolyline(g.pts, hasStart ? trim : 0, hasEnd ? trim : 0);
        const straight = tipStraight(L);
        const d = `M ${pts.map(p => `${fmt(p.x)} ${fmt(p.y)}`).join(' L ')}`;
        inner = `<path d="${d}" fill="none" stroke="${L.stroke}" stroke-width="${fmt(L.strokeW)}" ` +
          `stroke-linecap="round" stroke-linejoin="round"${dash}/>`;
        if (hasEnd) inner += svgHead(L, g.last.p, straight ? g.last.chord : g.last.ang);
        if (hasStart) inner += svgHead(L, g.first.p, straight ? g.first.chord : g.first.ang);
        return `<g${opacityAttr(L)}${blendAttr(L)}>${inner}</g>`;
      }
      const full = arrowSegments(L);
      const segs = trimSegments(full, hasStart ? trim : 0, hasEnd ? trim : 0);
      let d = `M ${fmt(segs[0].p0.x)} ${fmt(segs[0].p0.y)}`;
      for (const s of segs) {
        d += s.type === 'Q'
          ? ` Q ${fmt(s.c.x)} ${fmt(s.c.y)} ${fmt(s.p1.x)} ${fmt(s.p1.y)}`
          : ` L ${fmt(s.p1.x)} ${fmt(s.p1.y)}`;
      }
      inner = `<path d="${d}" fill="none" stroke="${L.stroke}" stroke-width="${fmt(L.strokeW)}" stroke-linecap="round" stroke-linejoin="round"${dash}/>`;
      const first = full[0], last = full[full.length - 1];
      const chord = Math.atan2(last.p1.y - first.p0.y, last.p1.x - first.p0.x);
      const straight = tipStraight(L);
      if (hasEnd) inner += svgHead(L, last.p1, straight ? chord : segTangent(last, 'end'));
      if (hasStart) inner += svgHead(L, first.p0, straight ? chord + Math.PI : segTangent(first, 'start') + Math.PI);
      return `<g${opacityAttr(L)}${blendAttr(L)}>${inner}</g>`;
    }
    case 'text': return `<g${opacityAttr(L)}${blendAttr(L)}>${svgText(L)}</g>`;
    case 'label': {
      const c = layerCenter(L);
      const sizeMm = Math.max(0.2, (L.sizePt || 12) * PT_TO_MM);
      const box = L.boxed
        ? `<rect x="${fmt(L.x - sizeMm * 0.22)}" y="${fmt(L.y - sizeMm * 0.22)}" width="${fmt(L.w + sizeMm * 0.44)}" height="${fmt(L.h + sizeMm * 0.3)}" fill="${L.boxColor || '#fff'}"/>`
        : '';
      const t = richToSVG(L.text || 'a', sizeMm, L.x, L.y, fontStack(L.family || 'Helvetica Neue'), effWeight(L) || 700, false, L.color || '#111', 1.15, esc).svg;
      return `<g${opacityAttr(L)}${blendAttr(L)}>${box}${t}</g>`;
    }
    case 'scalebar': return `<g${opacityAttr(L)}${blendAttr(L)}>${svgScaleBar(L)}</g>`;
    case 'callout': return `<g${opacityAttr(L)}${blendAttr(L)}>${svgCallout(L)}</g>`;
    case 'svg': return `<g${opacityAttr(L)}${blendAttr(L)}>${svgIcon(L)}</g>`;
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
  name = name.replace(/\.(png|svg|pdf|tif|tiff)$/i, '');

  if (format === 'pdf') {
    const { bytes, rasterized } = await buildPDF({ dpi, transparent });
    const blob = new Blob([bytes], { type: 'application/pdf' });
    name += '.pdf';
    if (mode === 'download') { downloadBlob(blob, name); return { ok: true, download: true, bytes: bytes.length, rasterized }; }
    const b64 = await blobToBase64(blob);
    const res = await saveBase64(b64, name, 'Save figure');
    return { ...res, name, bytes: bytes.length, rasterized };
  }

  if (format === 'tiff8' || format === 'tiff16') {
    const canvas = renderToCanvas(dpi, { transparent: false });
    const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
    const b64 = await blobToBase64(blob);
    name += '.tif';
    const bits = format === 'tiff16' ? 16 : 8;
    const res = await saveTiff({ base64: b64, bits, dpi, defaultName: name, prompt: 'Save TIFF', download: mode === 'download' });
    if (res.ok && res.base64) {
      const bytes = Uint8Array.from(atob(res.base64), c => c.charCodeAt(0));
      downloadBlob(new Blob([bytes], { type: 'image/tiff' }), name);
      return { ok: true, download: true, bytes: bytes.length };
    }
    return { ...res, name };
  }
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
  if (format === 'pdf') return `${fmt(d.widthMm)} × ${fmt(d.heightMm)} mm · vector text + embedded images`;
  if (format === 'tiff16') {
    const w = Math.round(d.widthMm / 25.4 * dpi), hh = Math.round(d.heightMm / 25.4 * dpi);
    return `${w} × ${hh} px · 16-bit greyscale TIFF @ ${dpi} dpi`;
  }
  if (format === 'tiff8') {
    const w = Math.round(d.widthMm / 25.4 * dpi), hh = Math.round(d.heightMm / 25.4 * dpi);
    return `${w} × ${hh} px · 8-bit RGB TIFF @ ${dpi} dpi`;
  }
  const w = Math.round(d.widthMm / 25.4 * dpi), hh = Math.round(d.heightMm / 25.4 * dpi);
  return `${w} × ${hh} px · ${fmt(d.widthMm)} × ${fmt(d.heightMm)} mm`;
}
