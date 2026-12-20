# FigureLab

A local web app for assembling publication figures: import microscope/AFM/plot images,
crop them, fade their edges (vignette), stack them in layers, and add the shapes a figure
needs — scale bars, panel labels, arrows, text, frames — then export a print-ready PNG or
a vector SVG.

Everything runs on your machine. No build step, no cloud, no account.

```
./run.sh          # or double-click FigureLab.command
```

Opens http://127.0.0.1:8770. The port is fixed on purpose: a project's autosave lives in
`~/Library/Application Support/FigureLab/` and the browser remembers the session per origin.

## What it does

**Page** — millimetres, not pixels. Set 85 / 114 / 180 mm (single, 1.5, double column),
120 mm square, A4. Rulers in mm along the top and left edges.

**Images** — native macOS "Open images…" dialog (or drag & drop, or paste). PNG, JPEG,
TIFF, 16-bit and float rasters are converted server-side; the file's own dpi decides the
placement size, so a 300 dpi micrograph lands at its true physical width.

**Crop** — non-destructive. `C` or the Crop button, drag a rectangle (or the eight green
handles), Enter to apply. Numeric left/top/width/height fields in % for exact work.
Reset always gets the whole frame back.

**Vignette** — two modes:
- *Feather*: elliptical or rectangular mask with a soft edge; everything outside fades to
  transparent (or keep only the outside, inverted).
- *Shade*: darkening towards the edges, like an optical vignette.
Radius 10–140 % of the frame, feather, centre X/Y, strength. Rendered once per unique
setting and cached, so dragging sliders stays responsive on large images.

**Layers** — drag to reorder, eye to hide, lock to protect, double-click to rename.
Opacity 0–100 % and 12 blend modes per layer. Text and shape layers keep vector output.

**Shapes and annotations** — rectangle, ellipse, line, arrow (one or both heads), text,
panel label (auto-increments a, b, c…), scale bar with physical label. Frames around
images. Stroke width in pt, dash in mm, fills with independent on/off.

**Transform** — move, eight-handle resize (Shift keeps the aspect ratio), rotate about the
centre (Shift snaps to 15°). Moving snaps to the page edges/centre and to other layers'
edges/centres, with magenta guides; hold Alt to defeat snapping.

**Export** — `Export…`:
- PNG at 150 / 300 / 600 / 1200 dpi, white or transparent background.
- SVG in millimetres, with text and shapes as real vector elements; images are embedded,
  and only cropped/vignetted images are rasterised (at the chosen dpi).

**Project files** — `.figurelab` JSON with the images embedded, so a project is a single
portable file. Save/Open use native dialogs. The session autosaves continuously and is
restored on the next launch.

## Keyboard

| key | action | key | action |
|---|---|---|---|
| `V` | select/move | `H` / `Space` | pan |
| `R` `E` `L` `A` | rect, ellipse, line, arrow | `T` `P` `S` | text, panel label, scale bar |
| `C` | crop selected image | `0` | fit page |
| `⌘Z` / `⇧⌘Z` | undo / redo | `⌘D` | duplicate layer |
| `⌘S` | save project | `⌫` | delete layer |
| `[` `]` | send back / bring forward | arrows | nudge (Shift = 1 mm) |
| `⌘`/`Ctrl`+wheel | zoom at cursor | plain wheel | scroll the page |

## Layout of the code

```
app/main.py                 FastAPI: static host, native dialogs, image + project IO, autosave
app/static/js/model.js      document model in mm, layer factories, hit tests, undo, autosave
app/static/js/assets.js     image loading + the vignette compositing cache
app/static/js/render.js     page, layers, rulers, snap guides, selection chrome, export render
app/static/js/interact.js   pointer tools: move/resize/rotate/crop/create, snapping, zoom/pan
app/static/js/inspector.js  layers panel + per-type property groups
app/static/js/export.js     PNG/SVG writers
app/static/js/probe.js      verification harness (synthetic gestures + pixel assertions)
samples/                    synthetic AFM map, fluorescence micrograph (+16-bit TIFF), a plot
tools/make_samples.py       regenerates samples/
tools/check-modules.sh      parses every module as ESM (node --check on .js is not enough)
```

Geometry is millimetres everywhere; the screen transform is view-only
(`state.view = {zoom, panX, panY}`), so zooming never changes the document.

## Verifying a change

Start the app, then in the browser console:

```js
const m = await import('/static/js/probe.js'); await m.run();
```

It drives real pointer gestures on the canvas and asserts the results: shape creation
geometry, move, resize with a fixed anchor, rotation, fill and opacity pixels, undo/redo,
text metrics, crop arithmetic (50 % crop must yield exactly half the millimetres), vignette
alpha at centre vs corner, inverted vignette, PNG export dimensions at 300 dpi, white page,
SVG structure, and snapping to page edges.

```
./tools/check-modules.sh     # after editing JS: every module must parse as ESM
```

## Notes

- The backend converts images with Pillow and is capped at 4096 px on the long side for the
  embedded copy; place a panel at the dpi you need and export at the matching dpi.
- Autosave is written to `~/Library/Application Support/FigureLab/autosave.figurelab`, not to
  localStorage — a 20 MP figure would blow the 5 MB quota.
- Exports clip to the page: anything hanging off the edge is cut, as in the preview.
