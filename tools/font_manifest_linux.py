"""Linux equivalent of tools/font_manifest.py.

The upstream scanner only walks macOS font directories. On Linux the fonts live under
/usr/share/fonts (plus ~/.fonts, ~/.local/share/fonts), so this reuses the same parser
but walks the fontconfig tree and writes the exact same app/static/fonts.json.

Run after installing fonts:  python3 tools/font_manifest_linux.py
"""
from __future__ import annotations

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import font_manifest as fm  # noqa: E402

DIRS = [
    os.path.expanduser("~/.fonts"),
    os.path.expanduser("~/.local/share/fonts"),
    "/usr/local/share/fonts",
    "/usr/share/fonts",
]


def walk_fonts():
    for root in DIRS:
        if not os.path.isdir(root):
            continue
        for dirpath, _dirnames, filenames in os.walk(root):
            for name in sorted(filenames):
                if name.lower().endswith((".ttf", ".otf", ".ttc", ".otc")):
                    yield os.path.join(dirpath, name)


def main():
    entries = []
    seen = set()
    for path in walk_fonts():
        try:
            with open(path, "rb") as fh:
                buf = fh.read()
            for kind, off, index in fm.faces(path):
                parsed = fm.read_name_table(buf, off)
                if not parsed or not parsed[0]:
                    continue
                family, subfamily, full, psname = parsed
                if not family or fm.junk(family) or any(h in family.lower() for h in fm.SKIP_HINTS):
                    continue
                weight = fm.read_os2_weight(buf, off)
                family, weight = fm.split_family(family, weight)
                italic = fm.read_post_italic(buf, off)
                key = (family, weight, bool(italic))
                if key in seen:
                    continue
                seen.add(key)
                entries.append({
                    "family": family,
                    "style": (subfamily or "").strip(),
                    "weight": weight,
                    "italic": bool(italic),
                    "ps": psname or full or family,
                    "path": path,
                    "face": index if kind == "ttc" else 0,
                    "ttc": kind == "ttc",
                })
        except Exception as exc:
            print(f"  skip {path}: {exc}", file=sys.stderr)

    families = {}
    for e in entries:
        fam = families.setdefault(e["family"], {"family": e["family"], "faces": []})
        fam["faces"].append({"weight": e["weight"], "italic": e["italic"], "style": e["style"],
                             "ps": e["ps"], "path": e["path"], "face": e["face"], "ttc": e["ttc"]})

    out = []
    for fam in families.values():
        fam["faces"].sort(key=lambda f: (f["italic"], f["weight"]))
        fam["weights"] = sorted({f["weight"] for f in fam["faces"] if not f["italic"]})
        fam["italic"] = any(f["italic"] for f in fam["faces"])
        out.append(fam)
    out.sort(key=lambda f: f["family"].lower())

    payload = {
        "generated_by": "tools/font_manifest_linux.py",
        "dirs": [d for d in DIRS if os.path.isdir(d)],
        "builtin": list(fm.BUILTIN),
        "families": out,
    }
    os.makedirs(os.path.dirname(fm.OUT), exist_ok=True)
    with open(fm.OUT, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=1)
    print(f"{len(out)} families, {len(entries)} faces -> {fm.OUT}")
    for fav in ("Montserrat", "Lato", "Liberation Sans", "Liberation Serif", "DejaVu Sans"):
        hit = next((f for f in out if f["family"] == fav), None)
        print(f"  {fav:18s} {'OK weights=' + str(hit['weights']) if hit else 'MISSING'}")


if __name__ == "__main__":
    main()
