"""Scan the macOS font directories and write app/static/fonts.json.

The frontend builds its font picker from this manifest, and the backend uses the same
entries to hand a TTF/OTF to the PDF writer for embedding, so the picker can never offer a
family that the exporter cannot embed.

Run after installing fonts:  python3 tools/font_manifest.py
"""
from __future__ import annotations

import json
import os
import struct
import sys

DIRS = [
    os.path.expanduser("~/Library/Fonts"),
    "/Library/Fonts",
    "/System/Library/Fonts",
    "/System/Library/Fonts/Supplemental",
]
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                   "app", "static", "fonts.json")

# families that need no @font-face and are always present
BUILTIN = ("Helvetica", "Arial", "Times New Roman", "Courier New", "Georgia", "Verdana")

# families we do not want in a scientific figure picker
SKIP_HINTS = ("braille", "emoji", "symbol", "dingbat", "ornament", "kufi", "naskh",
              "nastaleeq", "songti", "heiti", "kaiti", "yuanti", "wawati", "hannotate",
              "hanzipen", "libian", "weibei", "xingkai", "baoli", "yuppy", "apple chancery")


def read_name_table(buf: bytes, off: int):
    """Return (family, subfamily, full, psname) from a face at `off`."""
    num_tables = struct.unpack_from(">H", buf, off + 4)[0]
    tables = {}
    for i in range(num_tables):
        rec = off + 12 + i * 16
        tag, _checksum, toff, tlen = struct.unpack_from(">4sIII", buf, rec)
        tables[tag.decode("latin-1")] = (toff, tlen)
    if "name" not in tables:
        return None
    noff, nlen = tables["name"]
    fmt, count, str_off = struct.unpack_from(">HHH", buf, noff)
    names = {}
    for i in range(count):
        rec = noff + 6 + i * 12
        platform, encoding, language, nameid, length, offset = struct.unpack_from(">HHHHHH", buf, rec)
        raw = buf[noff + str_off + offset: noff + str_off + offset + length]
        try:
            if platform == 3 or (platform == 0):
                text = raw.decode("utf-16-be", errors="ignore")
            else:
                text = raw.decode("latin-1", errors="ignore")
        except Exception:
            continue
        # prefer English (0x409) records
        if nameid not in names or language == 0x409:
            names[nameid] = text.strip("\x00").strip()
    return names.get(1) or names.get(16), names.get(2) or names.get(17), names.get(4), names.get(6)


def read_os2_weight(buf: bytes, off: int):
    num_tables = struct.unpack_from(">H", buf, off + 4)[0]
    for i in range(num_tables):
        rec = off + 12 + i * 16
        tag, _c, toff, _l = struct.unpack_from(">4sIII", buf, rec)
        if tag == b"OS/2":
            return struct.unpack_from(">H", buf, toff + 4)[0]
    return 400


def read_post_italic(buf: bytes, off: int):
    num_tables = struct.unpack_from(">H", buf, off + 4)[0]
    for i in range(num_tables):
        rec = off + 12 + i * 16
        tag, _c, toff, _l = struct.unpack_from(">4sIII", buf, rec)
        if tag == b"post":
            angle = struct.unpack_from(">i", buf, toff + 4)[0] / 65536.0
            return abs(angle) > 0.5
    return False


def faces(path: str):
    """Yield (offset, index) for each face in a .ttf/.otf/.ttc."""
    with open(path, "rb") as fh:
        tag = fh.read(4)
        fh.seek(0)
        if tag == b"ttcf":
            buf = fh.read(12)
            count = struct.unpack_from(">I", buf, 8)[0]
            fh.seek(12)
            offs = struct.unpack(">" + "I" * count, fh.read(4 * count))
            return [("ttc", o, i) for i, o in enumerate(offs)]
    return [("file", 0, 0)]


WEIGHT_WORDS = {
    "thin": 100, "extralight": 200, "ultralight": 200, "light": 300, "book": 400,
    "regular": 400, "normal": 400, "medium": 500, "semibold": 600, "demibold": 600,
    "bold": 700, "extrabold": 800, "ultrabold": 800, "black": 900, "heavy": 900,
}


def split_family(family: str, weight: int):
    """macOS exposes each weight as its own family ("Montserrat Light"); merge them back."""
    words = family.split()
    if len(words) > 1:
        tail = "".join(words[-1:]).lower().replace("-", "")
        if tail in WEIGHT_WORDS:
            return " ".join(words[:-1]), WEIGHT_WORDS[tail]
        if len(words) > 2:
            tail2 = "".join(words[-2:]).lower().replace("-", "").replace(" ", "")
            for w, v in WEIGHT_WORDS.items():
                if tail2 == w:
                    return " ".join(words[:-2]), v
    return family, weight


def junk(family: str) -> bool:
    low = family.lower()
    return (low.startswith(".") or "pua" in low or "desk interface" in low
            or "interface" in low or "fallback" in low)


def main():
    entries = []
    seen = set()
    for d in DIRS:
        if not os.path.isdir(d):
            continue
        for name in sorted(os.listdir(d)):
            if not name.lower().endswith((".ttf", ".otf", ".ttc", ".otc")):
                continue
            path = os.path.join(d, name)
            try:
                with open(path, "rb") as fh:
                    buf = fh.read()
                for kind, off, index in faces(path):
                    parsed = read_name_table(buf, off)
                    if not parsed or not parsed[0]:
                        continue
                    family, subfamily, full, psname = parsed
                    if not family or junk(family) or any(h in family.lower() for h in SKIP_HINTS):
                        continue
                    weight = read_os2_weight(buf, off)
                    family, weight = split_family(family, weight)
                    italic = read_post_italic(buf, off)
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
            except Exception as exc:  # a broken font should not kill the scan
                print(f"  skip {name}: {exc}", file=sys.stderr)

    families = {}
    for e in entries:
        fam = families.setdefault(e["family"], {"family": e["family"], "faces": []})
        fam["faces"].append({"weight": e["weight"], "italic": e["italic"], "style": e["style"],
                             "ps": e["ps"], "path": e["path"], "face": e["face"], "ttc": e["ttc"]})

    # keep families that have at least a regular-ish face
    out = []
    for fam in families.values():
        fam["faces"].sort(key=lambda f: (f["italic"], f["weight"]))
        fam["weights"] = sorted({f["weight"] for f in fam["faces"] if not f["italic"]})
        fam["italic"] = any(f["italic"] for f in fam["faces"])
        out.append(fam)
    out.sort(key=lambda f: f["family"].lower())

    payload = {
        "generated_by": "tools/font_manifest.py",
        "dirs": [d for d in DIRS if os.path.isdir(d)],
        "builtin": list(BUILTIN),
        "families": out,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=1)
    print(f"{len(out)} families, {len(entries)} faces -> {OUT}")
    for fav in ("Montserrat", "Inter", "Helvetica Neue", "Georgia", "Futura", "Avenir Next"):
        hit = next((f for f in out if f["family"] == fav), None)
        print(f"  {fav:16s} {'OK weights=' + str(hit['weights']) if hit else 'MISSING'}")


if __name__ == "__main__":
    main()
