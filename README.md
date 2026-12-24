# FigureLab

A local web app for assembling publication figures: import microscope/AFM/plot images,
crop them, fade their edges (vignette), stack them in layers, and add the shapes a figure
needs — scale bars, panel labels, arrows, text, frames — then export a print-ready PNG or
a vector SVG.

Everything runs on your machine. No build step, no cloud, no account.

```
./run.sh          # this Mac only, no token — or double-click FigureLab.command
./host.sh         # LAN hosting, token required (see "Hosting" below)
```

Opens http://127.0.0.1:8770. The port is fixed on purpose: a project's autosave lives in
`~/Library/Application Support/FigureLab/` and the browser remembers the session per origin.

## Hosting

`./host.sh` binds to all interfaces and gates `/` and every `/api/*` call behind a token that
is generated once into `~/Library/Application Support/FigureLab/token` (0600). Open the URL it
prints — the token goes into a cookie, so a later bare reload stays signed in. Wrong or missing
token → 401; static JS/CSS stays open so the page itself can load.

`com.figurelab.server` is installed as a launchd agent (`~/Library/LaunchAgents/`), so the
server starts at login and is restarted if it dies. Log: `~/Library/Logs/FigureLab.log`.

```
launchctl kickstart -k gui/$(id -u)/com.figurelab.server   # restart
launchctl bootout gui/$(id -u)/com.figurelab.server        # stop
tail -f ~/Library/Logs/FigureLab.log                       # URL + token
```

Reaching it from another machine means typing that URL once. Two things only work for the
person sitting at this Mac: the native “Open images…”/save dialogs (they open on this screen),
and drag & drop of local files. Remote users should upload through the browser file picker that
appears when native dialogs are unavailable — that path is used automatically off-macOS.
There is no HTTPS on the LAN: the token is sent in clear text over the local network.

## The gallery and the library

The app opens on a gallery of your figures, not on a blank page. Each card shows a thumbnail of
the actual page, the name, the page size, the layer count and when it was last edited; the tile
at the top left makes a new figure. Cards carry Open / Rename / Duplicate / Finder / Delete, and
the search box filters by name.

Everything lives as plain files on this Mac, so you can copy, back up or sync the folder:

```
~/Documents/FigureLab/
  fig-20261220-154544-ycnow.figurelab    one figure — JSON, images embedded, self-contained
  fig-20261220-154544-ycnow.meta.json    name, timestamps, page size, layer count (listing reads these)
  thumbs/fig-20261220-154544-ycnow.png   640 px preview used by the card
```

**Save** (⌘S) writes to the library and returns you to the same entry next time; the first save
asks for a name. **Save as…** (⇧⌘S) always makes a new entry. Nothing pops a native dialog any
more — a save is a plain write into that folder. Between saves the document is autosaved to
`~/Library/Application Support/FigureLab/autosave.figurelab` on a fixed 30-second cadence: edits
only raise a flag, the timer writes once, and nothing is announced in the UI. Closing the tab or
a crash loses nothing: reopening the figure offers the restored draft ahead of the last manual
save.

**Export** downloads in the browser, into your Downloads folder. The server never writes export
files; only PNG/PDF/SVG/TIFF bytes cross the wire (TIFF is encoded server-side, then handed back).
"Import…" in the gallery brings any older `.figurelab` back into the library — drag & drop onto
the gallery works too.

## What it does

**Page** — millimetres, not pixels. Set 85 / 114 / 180 mm (single, 1.5, double column),
120 mm square, A4. Rulers in mm along the top and left edges.

**Images** — native macOS "Open images…" dialog (or drag & drop, or paste). PNG, JPEG,
TIFF, 16-bit and float rasters are converted server-side; the file's own dpi decides the
placement size, so a 300 dpi micrograph lands at its true physical width.

**Frames** — any image can sit in a frame shape: rectangle, rounded rectangle with a mm corner
radius, pill, ellipse, circle, arch (semicircular top), hexagon, octagon or diamond. The image
is clipped to the shape — the pixels are not repainted — and the frame stroke follows it, so a
circle-cropped micrograph keeps its full resolution. Shapes survive SVG export as a real
`<clipPath>`, and in PDF the clip is carried in the embedded image's alpha mask.

**Deform** — *Deform* in the Image group turns the picture into a four-corner (projective) warp:
drag any corner to keystone, skew or perspective-correct it, Enter applies, Esc cancels, *Reset
deform* restores the rectangle. The image is remapped, never resampled into the document: PNG,
TIFF, PDF and SVG all render the same warp, and the outline follows the quad. A warp defines the
silhouette, so it replaces the frame shape while it is active.

**Blend modes** — 16 modes per layer: normal, multiply, screen, overlay, darken, lighten,
colour dodge/burn, hard/soft light, difference, exclusion, hue, saturation, colour and
luminosity. They are real in the file, not just on screen: canvas compositing for PNG/TIFF,
`mix-blend-mode` in SVG, and `/BM` in the PDF graphics state.

**Rotate** — the grip above a selected layer rotates it with the mouse, and so does dragging in
the free corner just outside any of the four handles (a rotate cursor shows both). Shift steps
in 15°, double-clicking the grip (or ⟲ in the inspector) puts it back to 0°. The angle is typed
in degrees too, and the on-canvas size chip shows it live while dragging. Crop, vignette and
frame shape all rotate with the layer.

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

**Shapes and annotations** — rectangle, ellipse, line, text, panel label (auto-increments
a, b, c…), scale bar with physical label. Frames around images. Stroke width in pt, dash in
mm, fills with independent on/off.

**Lines & arrows** — one `L` tool: you always draw a line first, then the Style row turns it into
an arrow (head at the end), a double arrow, a curved one or a wavy one — all properties of the same
layer, so nothing is redrawn. `A`, `B` and `W` start the tool with the head / bend / wave already
on. Five head styles (solid, stealth, open, tee, dot), on the end, both ends or
neither, any size. Heads scale with the stroke (a 4 mm shaft gets a 12.8 mm head) so a thick line
never flattens the tip, and the shaft stops under a solid head instead of poking through it —
Tip size is the minimum length. **Curved arrows**: the `B` start (or Bend on any line) bows it;
re-bend by dragging the diamond at its midpoint or by typing a signed offset in mm
(“bend +12 mm” bows one way, −12 the other). Heads rotate with the tangent, on screen and in
every export.
**Wavy arrows** — Wavy in the Style row (or Wave > 0 on any line): a sine with
amplitude and period in mm, whole cycles so the wave starts and ends exactly on the nodes. The
wave fades into both ends (smoothstep, zero slope) so a head sits straight on the tip; **Tip
align** switches between *Straight* (the overall direction, default for wavy lines) and *Follow
path* (the local curve). Wave combines with bend and with multi-node paths, and exports as a
sampled polyline (vector, not a bitmap).

**Snapping** — works everywhere you place a point: moving a layer, resizing it, dragging an arrow
node, and while drawing a new shape or arrow (both the press point and the end snap). Edges and
centres snap to the grid, the page edges, the page centre and other layers' edges/centres (5–6 px
pull), with pink guide lines showing what it caught; layer and page edges take priority over the
grid. The magnet button in the top bar (or `G`) turns snapping on and off; Alt during a drag ignores
snapping for that gesture, and Shift keeps its own job (constrain angle / ratio).

**On a phone or tablet** — open `http://<host>:8770/` in the phone browser (same network) and add it
to the home screen if you want it full-screen: there is a web app manifest, a theme colour and safe
area handling, so it launches without browser chrome and nothing sits under the notch or the swipe
bar. The editor adapts instead of hiding features: the tool rail becomes a
scrolling strip along the bottom, the layer/properties panel is a drawer opened by the floating ☰
button (it shows the selected layer's name), and the top bar wraps. Touch input is first-class: one
finger selects, moves and resizes (grab targets grow to a fingertip), two fingers pinch to zoom and
pan around the point between them, and the rotate grip, nodes, crop and warp handles all work with a
finger. The gallery becomes a single-column list. Everything the desktop does — snapping, grid,
patterns, exports — is available.

**Grid** — a millimetre grid on the page (minor lines every step, stronger every fifth, default
5 mm), shown with the grid button (`⇧G`) and configured when nothing is selected: Show grid,
Snap to grid, Grid step. Hiding the grid stops grid snapping too; the grid is a screen aid only and
is never exported.

**Figure line size** — one weight for the whole figure: Page panel → *Line size* (pt). It is the
width every new line and shape starts with, and **Apply to all shapes** stamps it on every stroked
layer at once (undoable). Per-layer Width still overrides it for a single shape.

**Groups: separate objects that move together** — a group is not a merged object; it is its members.
Anything you apply to the group is applied to *every* member, solidly: one box around the lot with the
eight resize handles (scaling geometry, images and type sizes together), the round grip that turns them
about the shared centre, the square grip that tips them out of the page with one camera and one pair of
angles, plus X / Y / W / H / Rotate / Tilt X / Tilt Y in the inspector, and duplicate, delete, lock,
nudge, align and the stacking moves. You cannot pick a member on its own — any click on the group
selects the whole group, and the group panel lists the parts read-only; **Ungroup** when you really
want to touch one object by itself. the round grip rotates everything about the centre of the
selection (Shift snaps to 15°, and every member keeps its distance from the centre), the square grip
tips the whole selection out of the page — one camera for the group, one pair of angles for every
member, so the members foreshorten together instead of each rotating on its own.

**Grouping and cutting** — the Layers header carries the three buttons that were only in menus before:
**⧈ Group** (enabled once two or more objects are selected), **⧅ Ungroup**, and **✂ Cut**. Cutting takes
a rectangle or an ellipse and punches it out of another one: select both (the top one is the cutter —
"minus front"), press ✂ or right-click → *Cut out the front shape*. For a single shape, right-click →
*Cut with shape…* and then click the cutter. Holes are real holes — they follow the base when it moves
or rotates, clicks fall through them, and they reach SVG and PDF as one even-odd path, so nothing is
rasterised. Ctrl/⌘+Z takes a cut back.

**Bend in 3D** — any image, shape, text, label or icon can be bent out of the page, like a sheet of
paper: the Bend row (under Rotate) offers **Curl** (wraps left↔right, the ends turn away), **Ripple** (a
sine in depth across the width) and **Lean** (wraps top↔bottom, the edges lean back), with an **Amount**
from −100 % to +100 %. The surface really leaves the plane: it is projected through the same pinhole
camera as the 3D tilt, so the curved part foreshortens and the silhouette curves instead of the picture
being squashed, and the sheet is **lit**: every mesh cell takes a Lambert term from its own surface
normal (light from the upper left, ambient floor so the far side stays readable), which is what makes a
curl read as a cylinder rather than a smear. It composes with the manual deform and the tilt, is drawn through the same mesh, and is
baked into the layer's raster for SVG and PDF (the raster box samples the surface, so nothing clips).
**Anchor** picks the edge that must not move — Left / Centre / Right for a Curl or Ripple, Top / Middle /
Bottom for a Lean — and that edge keeps its place exactly while the rest of the sheet wraps away from it,
so a deformed panel can stay flush with its neighbour or the page edge.
Right-click → *Remove bend* flattens it again; one undo step either way.

**Merge into one object** — the Merge button (Layers panel, right-click, or the selection panel) bakes
the selected objects into a single image object in the selection's box: what was a group or a
hand-picked set becomes one thing to move, scale or export. It paints exactly what you see — rotation,
3D tilt, deforms, frames, opacity and blends — at 300 dpi, keeps the z-position of the top-most object,
and is one undo step.

**Right-click menu** — right-clicking an object (on the canvas or in the layers panel) opens a menu for
it: duplicate, delete, group/ungroup, the four stacking moves, align to page, crop or deform an image,
edit a text, reset a deform, flatten a 3D tilt, lock. Right-clicking empty canvas offers the ways to
create something where you clicked, select all, the grid and snapping switches (ticked when on), fit
page, zoom 100% and the shortcuts. Escape or a click elsewhere closes it.

**Selecting many, and groups** — shift-click adds or removes an object, and dragging on empty canvas
drags a band that picks up everything it touches (whole groups included). The inspector switches to a
selection panel: X/Y/W/H, rotate and tilt act on the whole set, **Apply to all** changes opacity, fill,
stroke, stroke width, dash pattern, bend (kind, amount, anchor) and the per-object tilt on every selected
object at once (one undo step each), and it can align the lot to the page, delete it, or **Group** it
(`⌘G`); a group selects, moves,
duplicates and deletes as one, appears as a single row in the layers panel (expandable with ▸), and
**Ungroup** (`⇧⌘G`) frees the members again. Dragging an object that is already part of a selection
moves the whole selection, so a multi-selection behaves like a group without being one.

**3D tilt** — images, shapes, text, labels, callouts and icons can be turned out of the page plane:
drag the square grip that sits next to the rotate grip (horizontal drag turns about the vertical
axis, vertical about the horizontal, Shift snaps to 15°, double-click flattens it again) or type
Tilt X / Tilt Y in Position & size (limited to ±89°). A rotated plane is a quad, so the layer is
projected with real perspective, composes with the manual deform, and reaches SVG and PDF as a
projected raster in its own box. Lines and arrows keep to the plane.

**Stroke patterns** — every line, arrow, rectangle, ellipse and image frame has a Pattern in the
inspector: Solid, Dotted, Dashed or Dash-dot. Dash sets one dash length in mm (0 sizes the pattern
from the stroke width, so a 2 pt line gets proportionally longer dashes); dotted strokes are round
dots spaced about two dot diameters apart. Patterns stay vector in the exports — `stroke-dasharray`
in SVG, a dash array plus round caps in PDF — and arrow heads stay solid.

**Multi-node arrows** — an arrow is a list of nodes, not a segment: double-click anywhere on
a line, click a `+` handle at a segment midpoint, or use `+ Node` / `+ Mid` in the inspector
to add one; drag any node (Shift constrains it to 0/45/90° from its neighbour); delete it from
the node list in the inspector. With three or more nodes the same `curve` value becomes a
corner radius in mm, so the same control gives a sharp elbow (0) or a rounded routing (4–8).
Each node's X/Y can be typed exactly.

**Rounded rectangles** — Corner (mm) in Fill & stroke rounds all four corners (capped at half the
short side). Tick **Per corner** to give each corner its own radius — 18/0/0/0 rounds a single corner,
0/12/12/0 keeps the left side flush against a frame — and the exporter writes such a shape as a path in
SVG and PDF, since `<rect rx>` can only carry one radius.

**Transform** — move, eight-handle resize (Shift keeps the aspect ratio), rotate about the
centre (Shift snaps to 15°). Moving snaps to the page edges/centre and to other layers'
edges/centres, with magenta guides; hold Alt to defeat snapping.

**Typography** — text layers understand a small TeX subset: `x^{2}` and `x_{1}` for
sub/superscripts, `\frac{a}{b}` for stacked fractions, and macros for Greek and operators
(`\alpha \Delta \mu \pm \times \approx \leq \rightarrow \infty` …). Unicode works too.
The layout is computed once and reused by the canvas, the SVG writer and the PDF writer, so
all three agree.

**Fonts** — the picker lists every family installed on this machine (330 on the build Mac,
625 faces), grouped into Suggested / Sans / Serif / Mono / Handwriting / Display, with each row
previewed in its own typeface and a search box. Montserrat is first in Suggested with all nine
weights (Thin 100 … Black 900); any layer gets a numeric weight, so medium/semibold are real
choices, not just bold-on. The list comes from `app/static/fonts.json`, generated by
`python3 tools/font_manifest.py` — re-run it after installing fonts and the picker follows.

**Text boxes** — any text layer can carry a box: rect / rounded / pill / ellipse, fill colour,
edge colour and width, padding and corner radius. Separate from that, a glyph outline (text
edge colour + width) puts a halo around the letters — the thing you need to keep a label
legible over a micrograph. Six one-click styles: Plain, Caption, Chip, Frame, Mark, Halo.
Padding is part of the layer's box, so selection, snapping and export all follow it.

**Symbols** — `Ω Symbols` opens a palette of significance marks, markers, Greek, math and unit
symbols, twelve arrow glyphs, numbered callouts (1–9) and ready-made dashed regions. Click to
place at the cursor.

**Icon library** — `Icons…` searches 150 000+ open SVG icons (Iconify, through the local
backend) and inserts the chosen one as a real vector layer you can tint, scale and rotate.
`Import SVG file…` (or dropping a `.svg` on the page) adds your own. Imported icons stay vector
in SVG and PDF exports.

**Export** — `Export…`:
- PNG at 150 / 300 / 600 / 1200 dpi, white or transparent background.
- SVG in millimetres, with text and shapes as real vector elements; images are embedded,
  and only cropped/vignetted images are rasterised (at the chosen dpi).
- **PDF** — single page, true vector text with the standard fonts (Helvetica / Times /
  Courier) and the built-in Symbol font for Greek. Images are embedded as JPEG with an alpha
  mask where needed. Two cases fall back to a 600-dpi raster of that layer rather than
  substituting a font silently: glyphs outside the standard encodings (≈, →, ∞, CJK), and
  families a PDF cannot carry (Montserrat, Futura, …). Helvetica/Arial, Times/Georgia and
  Courier/Mono stay vector at any weight.
- **TIFF 8-bit** — RGB, LZW, with the dpi tag. **TIFF 16-bit** — greyscale in a 16-bit
  container (the canvas is 8-bit, so values are scaled ×257; the UI says so rather than
  implying extra precision).

**Project files** — `.figurelab` JSON with the images embedded, so a project is a single
portable file. Save/Open use native dialogs. The session autosaves continuously and is
restored on the next launch.

## Keyboard

| key | action | key | action |
|---|---|---|---|
| `V` | select/move | `H` / `Space` | pan |
| `R` `E` `L` `A` | rect, ellipse, line, arrow | `B` | curved arrow |
| `T` `P` `S` | text, panel label, scale bar | `0` | fit page |
| `C` | crop selected image | `⌘`/`Ctrl`+wheel | zoom at cursor |
| `⌘Z` / `⇧⌘Z` | undo / redo | `⌘D` | duplicate layer |
| `⌘S` | save project | `⌫` | delete layer |
| `[` `]` | send back / bring forward | arrows | nudge (Shift = 1 mm) |
| `⌘/Ctrl wheel` | zoom at cursor | plain wheel | scroll the page |

## Layout of the code

```
app/main.py                 FastAPI: static host, native dialogs, image IO, autosave, project library
app/static/js/gallery.js    the home page: cards, thumbnails, search, rename/duplicate/delete
app/static/js/modal.js      modal shell + the name/confirm dialogs
app/static/js/model.js      document model in mm, layer factories, hit tests, undo, autosave
app/static/js/assets.js     image loading + the vignette compositing cache
app/static/js/render.js     page, layers, rulers, snap guides, selection chrome, export render
app/static/js/interact.js   pointer tools: move/resize/rotate/crop/create, snapping, zoom/pan
app/static/js/inspector.js  layers panel + per-type property groups
app/static/js/export.js     PNG/SVG/PDF/TIFF writers (dispatch + scene → SVG)
app/static/js/pdf.js        dependency-free PDF 1.4 writer (paths, standard fonts, images)
app/static/js/richtext.js   sub/superscript + TeX-subset parser and layout (canvas/SVG/PDF)
app/static/js/symbols.js    symbol palette, numbered callouts, icon library + SVG import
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
SVG structure, snapping to page edges, arrow heads and bend handles, rich-text measurement
(scripts + fractions), Greek macro ink, callouts, an imported icon's ink and vector output,
PDF structure (header, page tree, MediaBox in points, vector text ops), both TIFF modes
through the backend, multi-node arrows (insertion, corner rounding, per-node dragging, hit
testing the new segment), text boxes (padding arithmetic, painted fill, glyph outline
colour, SVG `paint-order`) and the library/gallery round trip — save, list, thumbnail served as
a real PNG, card rendering with a decoded preview, rename, duplicate, reopen, delete, plus the
assertion that an export in download mode calls no write endpoint. 75 assertions.

```
./tools/check-modules.sh     # after editing JS: every module must parse as ESM
```

## Notes

- The backend converts images with Pillow and is capped at 4096 px on the long side for the
  embedded copy; place a panel at the dpi you need and export at the matching dpi.
- Autosave is written to `~/Library/Application Support/FigureLab/autosave.figurelab`, not to
  localStorage — a 20 MP figure would blow the 5 MB quota.
- Exports clip to the page: anything hanging off the edge is cut, as in the preview.
