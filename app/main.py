"""FigureLab backend.

Serves the static editor, provides native macOS file dialogs, converts whatever
image the user picks (TIFF, 16-bit, JPEG, ...) into a PNG data URL the browser
can draw, and writes exports/projects to disk.

Run: python3 -m uvicorn app.main:app --port 8770
"""
from __future__ import annotations

import base64
import hmac
import io
import json
import os
import platform
import re
import subprocess
import urllib.parse
import urllib.request
import time
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

APP_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(APP_DIR, "static")
BUILD_TAG = "0.6.22"
# When the app is hosted beyond loopback, FL_TOKEN gates "/" and "/api/*".
# The token may be supplied once as ?token=... and is then kept in a cookie.
TOKEN = os.environ.get("FL_TOKEN", "").strip()
COOKIE = "fl_token"
AUTOSAVE_DIR = os.path.expanduser("~/Library/Application Support/FigureLab")
AUTOSAVE_PATH = os.path.join(AUTOSAVE_DIR, "autosave.figurelab")
IS_MAC = platform.system() == "Darwin"
MAX_STORED_PX = 4096

app = FastAPI(title="FigureLab", version=BUILD_TAG)


LOGIN_PAGE = """<!doctype html><meta charset=utf-8><title>FigureLab</title>
<style>body{font:14px -apple-system,Helvetica,Arial;background:#14161a;color:#e6e9ee;margin:0;
display:grid;place-content:center;height:100vh;text-align:center}
code{background:#21252c;padding:2px 6px;border-radius:4px}</style>
<h2 style="margin:0 0 8px">FigureLab</h2>
<p style="color:#a7aeba;margin:0">This server needs an access token.<br>
Open <code>/?token=YOUR_TOKEN</code> once — the browser will remember it.</p>"""


def _authorized(request: Request) -> bool:
    if not TOKEN:
        return True
    given = request.query_params.get("token", "")
    if given and hmac.compare_digest(given, TOKEN):
        return True
    return hmac.compare_digest(request.cookies.get(COOKIE, ""), TOKEN)


@app.middleware("http")
async def _guard_and_cache(request: Request, call_next):
    path = request.url.path
    if TOKEN and (path == "/" or path.startswith("/api/")):
        if not _authorized(request):
            if path == "/":
                return HTMLResponse(LOGIN_PAGE, status_code=401)
            return JSONResponse({"ok": False, "error": "unauthorized", "need_token": True}, status_code=401)
    resp = await call_next(request)
    if path == "/" or path.startswith("/static/") or path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store, max-age=0"
    if TOKEN and request.query_params.get("token", ""):
        # pin the token in a cookie so later requests (and a bare reload) stay signed in
        resp.set_cookie(COOKIE, TOKEN, max_age=30 * 24 * 3600, samesite="lax", path="/")
    return resp


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.get("/")
async def index():
    return FileResponse(os.path.join(STATIC_DIR, "index.html"))


@app.get("/api/health")
async def health():
    return {
        "ok": True,
        "build": BUILD_TAG,
        "platform": platform.system(),
        "mac_dialogs": IS_MAC,
        "autosave": AUTOSAVE_PATH,
        "library": LIBRARY_DIR,
        "auth": bool(TOKEN),
    }


# ---------------------------------------------------------------- native dialogs
def _osascript(lines: List[str], timeout: float = 300.0):
    cmd: List[str] = ["osascript"]
    for line in lines:
        cmd += ["-e", line]
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)


@app.post("/api/pick-images")
async def pick_images(_body: Optional[Dict[str, Any]] = None):
    """Native multi-select open dialog. Returns absolute paths ([] on cancel)."""
    if not IS_MAC:
        return {"ok": False, "paths": [], "reason": "native dialogs require macOS"}
    script = [
        'set out to ""',
        'set theFiles to choose file with prompt "Open images" with multiple selections allowed',
        'repeat with f in theFiles',
        'set out to out & (POSIX path of f) & linefeed',
        'end repeat',
        "return out",
    ]
    try:
        r = _osascript(script)
    except subprocess.TimeoutExpired:
        return {"ok": False, "paths": [], "reason": "dialog timed out"}
    if r.returncode != 0:
        return {"ok": False, "paths": [], "canceled": True}
    paths = [ln.strip() for ln in r.stdout.splitlines() if ln.strip()]
    return {"ok": True, "paths": paths}


def _choose_save_path(prompt: str, default_name: str) -> Dict[str, Any]:
    script = [
        f'set f to choose file name with prompt "{prompt}" default name "{default_name}"',
        "return POSIX path of f",
    ]
    r = _osascript(script)
    if r.returncode != 0:
        return {"ok": False, "canceled": True}
    path = r.stdout.strip()
    if not path:
        return {"ok": False, "canceled": True}
    return {"ok": True, "path": path}


# ---------------------------------------------------------------- image loading
def _pil_to_dataurl(img) -> Dict[str, Any]:
    """Convert a PIL image to a PNG data URL, downsizing absurd rasters."""
    from PIL import Image

    orig_w, orig_h = img.size
    if max(orig_w, orig_h) > MAX_STORED_PX:
        k = MAX_STORED_PX / max(orig_w, orig_h)
        img = img.resize((max(1, int(orig_w * k)), max(1, int(orig_h * k))), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=False, compress_level=6)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return {"dataUrl": "data:image/png;base64," + b64, "width": img.size[0], "height": img.size[1],
            "origWidth": orig_w, "origHeight": orig_h}


def _to_8bit(img):
    """8-bit RGB(A) for a possibly 16-bit / float / paletted / CMYK source."""
    from PIL import Image, ImageOps

    if img.mode in ("I;16", "I;16B", "I;16L", "I", "F"):
        import numpy as np
        a = np.asarray(img).astype("float32")
        lo, hi = float(np.nanmin(a)), float(np.nanmax(a))
        if not (hi > lo):
            hi = lo + 1.0
        a = (a - lo) / (hi - lo) * 255.0
        out = Image.fromarray(np.clip(a, 0, 255).astype("uint8"), "L")
        return out.convert("RGB")
    if img.mode in ("RGBA", "LA", "PA") or (img.mode == "P" and "transparency" in img.info):
        return img.convert("RGBA")
    if img.mode == "P":
        return img.convert("RGB")
    if img.mode not in ("RGB", "L"):
        return img.convert("RGB")
    return img.convert("RGB")


@app.post("/api/load-image")
async def load_image(body: Dict[str, Any]):
    path = (body or {}).get("path", "")
    if not path or not os.path.isfile(path):
        return JSONResponse({"ok": False, "error": "file not found"}, status_code=404)
    try:
        from PIL import Image
        Image.MAX_IMAGE_PIXELS = None
        with Image.open(path) as src:
            src.seek(0)
            dpi = src.info.get("dpi", (300, 300))
            try:
                dpi = float(dpi[0])
            except Exception:
                dpi = 300.0
            if not (1 < dpi < 6000):
                dpi = 300.0
            img = _to_8bit(src)
            meta = {
                "ok": True,
                "path": path,
                "name": os.path.basename(path),
                "dpi": round(dpi, 2),
                "size": os.path.getsize(path),
                "mtime": os.path.getmtime(path),
            }
            meta.update(_pil_to_dataurl(img))
            return meta
    except Exception as exc:  # pragma: no cover - reported to the UI
        return JSONResponse({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, status_code=400)


# ---------------------------------------------------------------- saving
def _write_bytes(path: str, data: bytes) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "wb") as fh:
        fh.write(data)
    os.replace(tmp, path)


@app.post("/api/save-file")
async def save_file(body: Dict[str, Any]):
    """Write base64 payload. Uses `path`, else a native save dialog."""
    path = body.get("path") or ""
    if not path:
        picked = _choose_save_path(body.get("prompt", "Save"), body.get("defaultName", "figure.png"))
        if not picked.get("ok"):
            return {"ok": False, "canceled": True}
        path = picked["path"]
    try:
        payload = body.get("base64", "")
        if "," in payload and payload.strip().startswith("data:"):
            payload = payload.split(",", 1)[1]
        _write_bytes(path, base64.b64decode(payload))
        return {"ok": True, "path": path, "bytes": os.path.getsize(path)}
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)


@app.post("/api/save-project")
async def save_project(body: Dict[str, Any]):
    path = body.get("path") or ""
    if not path:
        picked = _choose_save_path("Save project", body.get("defaultName", "figure.figurelab"))
        if not picked.get("ok"):
            return {"ok": False, "canceled": True}
        path = picked["path"]
        if not path.lower().endswith(".figurelab"):
            path += ".figurelab"
    try:
        text = json.dumps(body.get("doc", {}), separators=(",", ":"))
        _write_bytes(path, text.encode("utf-8"))
        return {"ok": True, "path": path, "bytes": os.path.getsize(path)}
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)


@app.post("/api/open-project")
async def open_project(_body: Optional[Dict[str, Any]] = None):
    if not IS_MAC:
        return {"ok": False, "canceled": True}
    script = [
        'set f to choose file with prompt "Open FigureLab project"',
        "return POSIX path of f",
    ]
    r = _osascript(script)
    if r.returncode != 0:
        return {"ok": False, "canceled": True}
    path = r.stdout.strip()
    try:
        with open(path, "r", encoding="utf-8") as fh:
            doc = json.loads(fh.read())
        return {"ok": True, "path": path, "doc": doc}
    except Exception as exc:
        return JSONResponse({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, status_code=400)


@app.post("/api/autosave")
async def autosave(body: Dict[str, Any]):
    try:
        os.makedirs(AUTOSAVE_DIR, exist_ok=True)
        text = json.dumps(body.get("doc", {}), separators=(",", ":"))
        _write_bytes(AUTOSAVE_PATH, text.encode("utf-8"))
        return {"ok": True, "bytes": os.path.getsize(AUTOSAVE_PATH), "t": time.time()}
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)


@app.get("/api/autosave")
async def get_autosave():
    if not os.path.isfile(AUTOSAVE_PATH):
        return {"ok": False}
    try:
        with open(AUTOSAVE_PATH, "r", encoding="utf-8") as fh:
            return {"ok": True, "doc": json.loads(fh.read()),
                    "mtime": os.path.getmtime(AUTOSAVE_PATH)}
    except Exception:
        return {"ok": False}


# ---------------------------------------------------------------- project library
# The gallery reads this folder. Everything is plain files on the host: one
# <id>.figurelab per figure (self-contained JSON with embedded images), a
# <id>.meta.json sidecar so listing never has to parse megabytes of assets, and
# a PNG thumbnail for the card.
LIBRARY_DIR = os.path.expanduser("~/Documents/FigureLab")
LIBRARY_THUMBS = os.path.join(LIBRARY_DIR, "thumbs")
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


def _ensure_library() -> None:
    os.makedirs(LIBRARY_THUMBS, exist_ok=True)


def _library_id() -> str:
    stamp = time.strftime("%Y%m%d-%H%M%S")
    tail = base64.b32encode(os.urandom(3)).decode("ascii").lower().rstrip("=")
    return f"fig-{stamp}-{tail}"


def _project_path(pid: str) -> str:
    return os.path.join(LIBRARY_DIR, pid + ".figurelab")


def _meta_path(pid: str) -> str:
    return os.path.join(LIBRARY_DIR, pid + ".meta.json")


def _thumb_path(pid: str) -> str:
    return os.path.join(LIBRARY_THUMBS, pid + ".png")


def _read_meta(pid: str) -> Optional[Dict[str, Any]]:
    try:
        with open(_meta_path(pid), "r", encoding="utf-8") as fh:
            m = json.loads(fh.read())
        return m if isinstance(m, dict) else None
    except Exception:
        return None


def _write_meta(pid: str, meta: Dict[str, Any]) -> None:
    _write_bytes(_meta_path(pid), json.dumps(meta).encode("utf-8"))


def _decode_dataurl(payload: str) -> bytes:
    if not payload:
        return b""
    if payload.strip().startswith("data:") and "," in payload:
        payload = payload.split(",", 1)[1]
    return base64.b64decode(payload)


def _doc_summary(blob: Dict[str, Any]) -> Dict[str, Any]:
    doc = (blob or {}).get("doc") or {}
    layers = doc.get("layers") or []
    return {
        "widthMm": doc.get("widthMm") or 0,
        "heightMm": doc.get("heightMm") or 0,
        "layers": len(layers) if isinstance(layers, list) else 0,
        "images": len([l for l in layers if isinstance(l, dict) and l.get("type") == "image"]),
    }


def _public_meta(meta: Dict[str, Any]) -> Dict[str, Any]:
    pid = meta.get("id", "")
    out = dict(meta)
    out["hasThumb"] = os.path.isfile(_thumb_path(pid))
    out["thumbUrl"] = f"/api/library/thumb?id={pid}" if out["hasThumb"] else None
    out["v"] = int(meta.get("updatedAt", 0))
    out.pop("path", None)
    return out


@app.get("/api/library")
async def library_list():
    """Every saved figure, newest edit first. Reads sidecars only."""
    _ensure_library()
    items: List[Dict[str, Any]] = []
    try:
        names = sorted(os.listdir(LIBRARY_DIR))
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=500)
    for name in names:
        if not name.endswith(".meta.json"):
            continue
        pid = name[: -len(".meta.json")]
        if not ID_RE.match(pid) or not os.path.isfile(_project_path(pid)):
            continue
        meta = _read_meta(pid)
        if not meta:
            continue
        meta["id"] = pid
        try:
            meta["bytes"] = os.path.getsize(_project_path(pid))
        except OSError:
            pass
        items.append(_public_meta(meta))
    items.sort(key=lambda m: float(m.get("updatedAt") or 0), reverse=True)
    return {"ok": True, "projects": items, "count": len(items), "dir": LIBRARY_DIR}


@app.get("/api/library/item")
async def library_item(id: str):
    """The full project blob (document + embedded assets)."""
    if not ID_RE.match(id or ""):
        return JSONResponse({"ok": False, "error": "bad id"}, status_code=400)
    path = _project_path(id)
    if not os.path.isfile(path):
        return JSONResponse({"ok": False, "error": "not found"}, status_code=404)
    try:
        with open(path, "r", encoding="utf-8") as fh:
            blob = json.loads(fh.read())
    except Exception as exc:
        return JSONResponse({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, status_code=400)
    meta = _read_meta(id) or {"id": id, "title": id}
    meta["id"] = id
    return {"ok": True, "id": id, "blob": blob, "meta": _public_meta(meta)}


@app.post("/api/library/save")
async def library_save(body: Dict[str, Any]):
    """Create or overwrite a figure. `id` empty/unknown -> a new entry."""
    _ensure_library()
    pid = str((body or {}).get("id") or "").strip()
    if pid and not ID_RE.match(pid):
        return JSONResponse({"ok": False, "error": "bad id"}, status_code=400)
    created = False
    if not pid or not os.path.isfile(_project_path(pid)):
        pid = _library_id()
        created = True
    blob = body.get("doc") or {}
    if not isinstance(blob, dict) or not isinstance(blob.get("doc"), dict):
        return JSONResponse({"ok": False, "error": "expected a project blob"}, status_code=400)
    title = str(body.get("title") or "").strip()[:140] or "Untitled figure"
    thumb = _decode_dataurl(str(body.get("thumb") or ""))
    now = time.time()
    old = _read_meta(pid) or {}
    summary = _doc_summary(blob)
    meta = {
        "id": pid,
        "title": title,
        "app": "FigureLab",
        "createdAt": old.get("createdAt") or now,
        "updatedAt": now,
        "widthMm": summary["widthMm"],
        "heightMm": summary["heightMm"],
        "layers": summary["layers"],
        "images": summary["images"],
        "build": blob.get("build") or BUILD_TAG,
    }
    try:
        _write_bytes(_project_path(pid), json.dumps(blob, separators=(",", ":")).encode("utf-8"))
        if thumb.startswith(PNG_MAGIC):
            _write_bytes(_thumb_path(pid), thumb)
        meta["bytes"] = os.path.getsize(_project_path(pid))
        _write_meta(pid, meta)
    except Exception as exc:
        return JSONResponse({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, status_code=400)
    return {"ok": True, "id": pid, "created": created, "meta": _public_meta(meta)}


@app.post("/api/library/rename")
async def library_rename(body: Dict[str, Any]):
    pid = str((body or {}).get("id") or "")
    if not ID_RE.match(pid) or not os.path.isfile(_project_path(pid)):
        return JSONResponse({"ok": False, "error": "not found"}, status_code=404)
    title = str(body.get("title") or "").strip()[:140]
    if not title:
        return JSONResponse({"ok": False, "error": "empty title"}, status_code=400)
    meta = _read_meta(pid) or {"id": pid, "createdAt": time.time()}
    meta["id"] = pid
    meta["title"] = title
    meta["updatedAt"] = time.time()
    _write_meta(pid, meta)
    return {"ok": True, "id": pid, "meta": _public_meta(meta)}


@app.post("/api/library/duplicate")
async def library_duplicate(body: Dict[str, Any]):
    pid = str((body or {}).get("id") or "")
    if not ID_RE.match(pid) or not os.path.isfile(_project_path(pid)):
        return JSONResponse({"ok": False, "error": "not found"}, status_code=404)
    new_id = _library_id()
    old = _read_meta(pid) or {"title": pid}
    try:
        with open(_project_path(pid), "rb") as fh:
            data = fh.read()
        _write_bytes(_project_path(new_id), data)
        if os.path.isfile(_thumb_path(pid)):
            with open(_thumb_path(pid), "rb") as fh:
                _write_bytes(_thumb_path(new_id), fh.read())
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
    now = time.time()
    meta = dict(old)
    meta.update({
        "id": new_id,
        "title": (str(old.get("title") or "Figure") + " copy")[:140],
        "createdAt": now,
        "updatedAt": now,
        "bytes": len(data),
    })
    _write_meta(new_id, meta)
    return {"ok": True, "id": new_id, "meta": _public_meta(meta)}


@app.post("/api/library/delete")
async def library_delete(body: Dict[str, Any]):
    pid = str((body or {}).get("id") or "")
    if not ID_RE.match(pid):
        return JSONResponse({"ok": False, "error": "bad id"}, status_code=400)
    removed = []
    for path in (_project_path(pid), _meta_path(pid), _thumb_path(pid)):
        try:
            if os.path.isfile(path):
                os.remove(path)
                removed.append(os.path.basename(path))
        except Exception as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
    return {"ok": True, "id": pid, "removed": removed}


@app.get("/api/library/thumb")
async def library_thumb(id: str):
    if not ID_RE.match(id or ""):
        return JSONResponse({"ok": False, "error": "bad id"}, status_code=400)
    path = _thumb_path(id)
    if not os.path.isfile(path):
        return JSONResponse({"ok": False, "error": "no thumbnail"}, status_code=404)
    return FileResponse(path, media_type="image/png",
                        headers={"Cache-Control": "no-store, max-age=0"})


@app.post("/api/library/reveal")
async def library_reveal(body: Dict[str, Any]):
    """Show the figure (or the library folder) in Finder."""
    _ensure_library()
    pid = str((body or {}).get("id") or "")
    target = _project_path(pid) if ID_RE.match(pid) and os.path.isfile(_project_path(pid)) else LIBRARY_DIR
    if not IS_MAC:
        return {"ok": True, "path": target, "revealed": False}
    r = subprocess.run(["open", "-R", target], capture_output=True, text=True)
    if r.returncode != 0:
        r = subprocess.run(["open", LIBRARY_DIR], capture_output=True, text=True)
    return {"ok": r.returncode == 0, "path": target, "revealed": r.returncode == 0}


# ---------------------------------------------------------------- TIFF
@app.post("/api/save-tiff")
async def save_tiff(body: Dict[str, Any]):
    """PNG bytes from the canvas -> TIFF with a real dpi tag.

    8-bit keeps colour (RGB). 16-bit is greyscale by necessity: the canvas is 8-bit, so the
    values are scaled by 257 into a 16-bit container (documented in the UI, not pretended).
    """
    import numpy as np
    from PIL import Image

    payload = body.get("base64", "")
    if "," in payload and payload.strip().startswith("data:"):
        payload = payload.split(",", 1)[1]
    bits = int(body.get("bits", 8))
    dpi = float(body.get("dpi", 300))
    try:
        src = Image.open(io.BytesIO(base64.b64decode(payload)))
        if bits >= 16:
            arr = np.asarray(src.convert("L")).astype(np.uint16) * 257
            out = Image.fromarray(arr)
        else:
            out = src.convert("RGB")
        buf = io.BytesIO()
        out.save(buf, format="TIFF", compression="tiff_lzw", dpi=(dpi, dpi))
        data = buf.getvalue()
    except Exception as exc:
        return JSONResponse({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, status_code=400)

    if body.get("download"):
        return {"ok": True, "base64": base64.b64encode(data).decode("ascii"),
                "bytes": len(data), "bits": bits, "mode": out.mode, "size": out.size, "dpi": dpi}
    path = body.get("path") or ""
    if not path:
        picked = _choose_save_path("Save TIFF", body.get("defaultName", "figure.tif"))
        if not picked.get("ok"):
            return {"ok": False, "canceled": True}
        path = picked["path"]
        if not path.lower().endswith((".tif", ".tiff")):
            path += ".tif"
    _write_bytes(path, data)
    return {"ok": True, "path": path, "bytes": len(data), "bits": bits, "mode": out.mode}


# ---------------------------------------------------------------- SVG library
ICONIFY = "https://api.iconify.design"


_SSL_CTX = None


def _ssl_context():
    """macOS python.org builds ship without a CA bundle; try the usual suspects first."""
    global _SSL_CTX
    if _SSL_CTX is not None:
        return _SSL_CTX
    import ssl
    candidates = [os.environ.get("SSL_CERT_FILE"), "/etc/ssl/cert.pem", "/usr/local/etc/openssl/cert.pem"]
    try:
        import certifi  # noqa: WPS433
        candidates.insert(0, certifi.where())
    except Exception:
        pass
    for cafile in candidates:
        try:
            if cafile and os.path.isfile(cafile):
                _SSL_CTX = ssl.create_default_context(cafile=cafile)
                return _SSL_CTX
        except Exception:
            continue
    _SSL_CTX = ssl.create_default_context()
    return _SSL_CTX


def _http_get(url: str, timeout: float = 10.0) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "FigureLab/0.1"})
    with urllib.request.urlopen(req, timeout=timeout, context=_ssl_context()) as r:
        return r.read()


@app.get("/api/svg/search")
async def svg_search(q: str = "", limit: int = 48):
    q = (q or "").strip()
    if not q:
        return {"ok": True, "icons": []}
    url = f"{ICONIFY}/search?query={urllib.parse.quote(q)}&limit={int(limit)}"
    try:
        import asyncio
        raw = await asyncio.to_thread(_http_get, url, 10.0)
        data = json.loads(raw.decode("utf-8"))
    except Exception as exc:
        return JSONResponse({"ok": False, "error": f"{type(exc).__name__}: {exc}",
                             "hint": "the icon library needs an internet connection"}, status_code=200)
    icons = []
    for name in (data.get("icons") or [])[:limit]:
        prefix, _, short = name.partition(":")
        icons.append({"id": name, "prefix": prefix, "name": short})
    return {"ok": True, "icons": icons, "total": data.get("total", len(icons))}


@app.get("/api/svg/fetch")
async def svg_fetch(name: str):
    if ":" not in name:
        return JSONResponse({"ok": False, "error": "expected prefix:name"}, status_code=400)
    prefix, _, short = name.partition(":")
    url = f"{ICONIFY}/{urllib.parse.quote(prefix)}/{urllib.parse.quote(short)}.svg"
    try:
        import asyncio
        raw = await asyncio.to_thread(_http_get, url, 10.0)
        svg = raw.decode("utf-8")
    except Exception as exc:
        return JSONResponse({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, status_code=200)
    if "<svg" not in svg:
        return JSONResponse({"ok": False, "error": "not an svg"}, status_code=200)
    return {"ok": True, "svg": svg, "name": name}


@app.post("/api/pick-svg")
async def pick_svg(_body: Optional[Dict[str, Any]] = None):
    if not IS_MAC:
        return {"ok": False, "paths": []}
    script = [
        'set out to ""',
        'set theFiles to choose file with prompt "Open SVG" with multiple selections allowed',
        'repeat with f in theFiles',
        'set out to out & (POSIX path of f) & linefeed',
        'end repeat',
        "return out",
    ]
    r = _osascript(script)
    if r.returncode != 0:
        return {"ok": False, "canceled": True, "paths": []}
    return {"ok": True, "paths": [p.strip() for p in r.stdout.splitlines() if p.strip()]}


@app.post("/api/read-text")
async def read_text(body: Dict[str, Any]):
    path = (body or {}).get("path", "")
    if not path or not os.path.isfile(path):
        return JSONResponse({"ok": False, "error": "file not found"}, status_code=404)
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            return {"ok": True, "text": fh.read(), "name": os.path.basename(path)}
    except Exception as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)


@app.post("/api/exists")
async def exists(body: Dict[str, Any]):
    p = (body or {}).get("path", "")
    return {"exists": bool(p) and os.path.exists(p)}
