# FigureLab on this Linux box (self-hosted)

Installed at /opt/figurelab (clone of https://github.com/lucaricciatl/figurelab, commit 732fb5b).
Dependencies live in /opt/figurelab/.venv (Python 3.13, fastapi/uvicorn/pillow/numpy).

## Running

    systemctl status figurelab     # is it up
    systemctl restart figurelab    # after editing code
    journalctl -u figurelab -f     # logs
    systemctl stop figurelab       # stop

Unit: /etc/systemd/system/figurelab.service  (enabled in multi-user.target, Restart=always)
Bind: 0.0.0.0:8770, no auth — anyone who can reach the port gets the editor

Open on this machine or the LAN:

    http://127.0.0.1:8770/
    http://192.168.1.33:8770/

Token auth is off. The old token still sits in /etc/figurelab/env (0600) if you want it back:
add `EnvironmentFile=/etc/figurelab/env` to the unit's [Service] section, restart, and the app
gates "/" and every /api/* call again (open `/?token=<token>` once; it becomes a cookie).
There is no HTTPS either way, so an enabled token would cross the LAN in clear text.

## Where data lives

    /root/Documents/FigureLab/<id>.figurelab      one figure, JSON with images embedded
    /root/Documents/FigureLab/<id>.meta.json      title, timestamps, page size, layer count
    /root/Documents/FigureLab/thumbs/<id>.png     640 px card preview
    /root/Library/Application Support/FigureLab/autosave.figurelab   draft between saves
    /root/Library/Application Support/FigureLab/token                same token as /etc/figurelab/env

Back up /root/Documents/FigureLab to keep the figure library.

## Public HTTPS access (figurelab.atledtechnology.com)

The app speaks plain HTTP on 8770 and has no TLS of its own; TLS is terminated in front.
Current state of the name (2026-12-20):

    figurelab.atledtechnology.com  A     217.160.0.98              IONOS shared hosting  <-- wrong
    figurelab.atledtechnology.com  AAAA  2001:8d8:100f:f000::200   IONOS                 <-- wrong
    www.atledtechnology.com        A     185.248.242.84            this network's WAN

Browsers hit the IONOS box, which does plain HTTP but has no certificate for the name, so they
show ERR_SSL_PROTOCOL_ERROR ("tlsv1 alert internal error", no peer certificate). Two changes
are needed, both outside this container:

1. At the IONOS DNS panel (ns*.ui-dns.*): A -> 185.248.242.84, and delete the AAAA.
2. On the openresty box 192.168.1.2 (the one answering 443 for www.atledtechnology.com):
   add the vhost in /opt/figurelab/nginx-figurelab.conf and `nginx -t && nginx -s reload`.
   It reuses the existing wildcard cert CN=*.atledtechnology.com (Sectigo, valid to 2027-04-21),
   which already covers this name — no new certificate, no certbot.

The router must forward 80/443 to 192.168.1.2, as it already does for www. Nothing on this box
needs to change for that path to work; the app serves relative URLs only, so it is proxy-safe.

Unrelated, worth checking: https://www.atledtechnology.com returned 502 from the WAN on
2026-12-20 while this was being set up.

## Linux-specific notes

* Native "Open images..." / save dialogs are macOS-only; off macOS the app uses the
  browser file picker automatically, so imports, saves and exports all work over the LAN.
  Only drag & drop of local files still works from a browser on this machine.
* Fonts: app/static/fonts.json shipped with the repo listed the author's macOS fonts.
  It was regenerated for this machine with `python3 tools/font_manifest_linux.py`
  (scans /usr/share/fonts and writes the same schema). Installed: Montserrat (9 weights),
  Lato, Liberation Sans/Serif/Mono (Arial/Times/Courier metric twins, so PDFs stay vector
  Helvetica/Times/Courier), Carlito, DejaVu. Re-run that script after adding fonts.
* The upstream verification harness (app/static/js/probe.js) hardcodes a macOS sample path
  and expects Montserrat; on this box it reports 79/80 with an image already placed — the one
  miss is S1, because the regenerated fonts.json lists 22 families, not >50 that the check asks
  for. Nothing functional.

* Local feature on top of upstream 732fb5b: image frame shapes (rect, rounded, pill, ellipse,
  circle, arch, hexagon, octagon, diamond) in the inspector's Frame group, and a visible rotate
  grip above the selection (Shift = 15° steps, double-click = reset). Frame geometry lives in
  app/static/js/frame.js and is shared by the canvas, the SVG writer (clipPath) and the PDF
  writer (alpha mask + vector outline). Touched: frame.js (new), model.js, render.js,
  interact.js, export.js, pdf.js, inspector.js, probe.js (D2–D4, I4–I8), index.html (help),
  README.md — so `git pull` now touches more files.
* Autosave is a fixed 30 s silent draft (app/static/js/model.js: scheduleAutosave only raises a
  flag, startAutosave() runs the interval from boot). No toast and no status change comes from
  it; only the library Save writes "saved".
* Rotation: grip above the selection, or any free corner outside the four resize handles; Shift
  steps 15°, double-click the grip resets. The build tag in the top bar (v0.3.0) is the quickest
  way to tell whether a browser tab is running the patched JS — an older tag means reload.
* Image deform: a four-corner projective warp (app/static/js/warp.js). The quad is stored
  normalised on the layer, rendered as a subdivided textured mesh on the canvas; SVG embeds the
  warped raster (app/static/js/render.js layerRasterBox) and PDF does the same with an alpha mask.
  Warp overrides the frame shape and draws its outline on the quad.
* Lines are one layer type with properties: the tool creates a plain line (`state.linePreset`
  from L/A/B/W / the toolbar button), and interact.js applyLinePreset() adds heads, bend or wave to
  an existing line from the inspector's Style row. Names are kept in sync while they are still
  auto names (Line / Arrow / Curved arrow / Wavy arrow / Double arrow).
* Stroke patterns: model.js dashArray(L) turns `dashStyle` + `dash` (mm, 0 = auto from strokeW) into
  one mm array used by the canvas (setLineDash), the SVG writer (stroke-dasharray) and the PDF
  writer (dash array in pt, plus `1 J` round caps so dots are discs). Old documents with only
  `dash` read as dashed.
* Wavy arrows: `wave` / `waveLen` on line and arrow layers, sampled in model.js wavyPolyline()
  (whole cycles, ends pinned to the nodes) and exported as a polyline by the SVG and PDF writers.
  The `W` tool creates one; the inspector exposes amplitude and period.
* Arrow heads: render.js headSize() = max(Tip size, 3.2 × stroke), headTrim() hides the shaft
  under a solid head (a round cap otherwise pokes past the tip and the arrow looks flat), and the
  start head is drawn with the reversed tangent so it points away from the path.
* Wavy tips: wavyPolyline() fades the amplitude into both ends with a smoothstep (zero slope), so
  the path arrives along the chord; model.js tipStraight(L) then decides whether the head uses the
  chord (default for pure wavy arrows) or the local tangent (`tipStraight: true|false`, chosen with
  Tip align in the inspector).
* Snapping: `state.snap` (G or the magnet button) gates the move snap in interact.js and the new
  edge snap in resizeTo(); Alt during a drag bypasses both.
* Blend modes: 16 CSS/canvas modes in model.js BLENDS; the PDF writer maps them to /BM in the
  ExtGState (pdf.js BM table) instead of silently ignoring them.
* Draft durability: besides the 30 s tick, the draft is flushed when the tab is hidden and, for
  small figures, sent on `pagehide` with a beacon.
* Cached vignette canvases are validated before reuse (zero-size or lost-context entries are
  dropped and recomposited) and never cached before the source image is decoded — a discarded
  canvas used to paint the layer blank until the cache key changed.

* Samples to play with: /opt/figurelab/samples/ (afm_height.png, fluorescence.png,
  fluorescence_16bit.tif, spectrum_panel.png) — upload them through "Add images...".

## Updating

    cd /opt/figurelab && git pull
    ./.venv/bin/pip install -r requirements.txt
    systemctl restart figurelab

`git pull` is clean: the only tracked files changed locally are app/static/fonts.json
(generated) and the three that drop the "Drop images here" canvas hint
(app/static/index.html, app/static/js/render.js, app/static/css/app.css); plus
tools/font_manifest_linux.py and this note are untracked. If fonts.json conflicts,
re-run tools/font_manifest_linux.py.

## Phones and tablets

The editor is served from the same port, so any device on the network can use it:

- open `http://<host-ip>:8770/` (e.g. `http://192.168.1.33:8770/`) in the phone browser;
- the layout switches by width (≤ 860 px): tool rail along the bottom, layers/properties in a
  drawer behind the floating ☰ button, wrapped top bar;
- touch: one finger selects/moves/resizes, two fingers pinch-zoom and pan; handles and the
  rotate grip use finger-sized hit targets;
- "Add images…" opens the phone's photo picker (the server-side file dialog is only used when the
  platform has one), and exports download through the browser;
- `static/manifest.webmanifest` + `static/icon.svg` make it installable: "Add to Home Screen"
  launches it full-screen with the theme colour, and `env(safe-area-inset-*)` keeps the bars clear
  of the notch and the home indicator;
- an open tab polls `/api/health`; if the server was updated, a "newer version is installed" bar
  offers a reload, so a stale copy cannot linger.
