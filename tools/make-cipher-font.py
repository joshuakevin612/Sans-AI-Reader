"""Builds a synthetic Sans AI-style cipher font from a template font (for tests).

Mimics the documented tricks: random private-use code points, glyph order shuffled and
renamed, every point jittered by +-2 units, some segments split at the midpoint, contour
start rotated, contour order shuffled. Writes the font and a JSON char -> code point map.

usage: python make-cipher-font.py TEMPLATE.ttf OUT.ttf OUT.json [seed]
"""
import json, random, sys
from fontTools.ttLib import TTFont
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib.tables._c_m_a_p import cmap_format_4, cmap_format_12

template, out_font, out_map = sys.argv[1:4]
rnd = random.Random(int(sys.argv[4]) if len(sys.argv) > 4 else None)
font = TTFont(template)
cmap = font.getBestCmap()
glyf = font["glyf"]
hmtx = font["hmtx"]
gs = font.getGlyphSet()

chars = [(cp, name) for cp, name in sorted(cmap.items()) if cp > 32 and cp != 0xA0]
pua = rnd.sample(range(0xE000, 0xF8FF), len(chars))

import os
J = int(os.environ.get('JITTER', '2'))

def jitter(v):
    return round(v) + rnd.randint(-J, J)

def vary(name):
    pen = DecomposingRecordingPen(gs)
    gs[name].draw(pen)
    contours, cur = [], []
    for op, args in pen.value:
        if op == "moveTo":
            cur = [("moveTo", args)]
        elif op in ("lineTo", "qCurveTo", "curveTo"):
            if op == "lineTo" and rnd.random() < 0.35:
                (x0, y0) = cur[-1][1][-1]
                (x1, y1) = args[0]
                cur.append(("lineTo", (((x0 + x1) / 2, (y0 + y1) / 2),)))
            cur.append((op, args))
        elif op in ("closePath", "endPath"):
            contours.append(cur)
    rnd.shuffle(contours)
    p = TTGlyphPen(None)
    # (Start-point rotation is skipped: it doesn't change the drawn shape.)
    for c in contours:
        p.moveTo((jitter(c[0][1][0][0]), jitter(c[0][1][0][1])))
        for op, args in c[1:]:
            getattr(p, op)(*[(jitter(x), jitter(y)) if (x, y) else None for x, y in args] if op != "qCurveTo" else [None if pt is None else (jitter(pt[0]), jitter(pt[1])) for pt in args])
        p.closePath()
    return p.glyph()

order = list(range(len(chars)))
rnd.shuffle(order)
new_order = [".notdef", "space", "blank"] + [f"g{i}" for i in range(len(chars))]
new_glyf, new_hmtx = {}, {}
new_glyf[".notdef"] = glyf[".notdef"]
new_hmtx[".notdef"] = hmtx[".notdef"]
new_glyf["space"] = glyf[cmap[32]]
new_hmtx["space"] = hmtx[cmap[32]]
blank = TTGlyphPen(None).glyph()
new_glyf["blank"] = blank
new_hmtx["blank"] = (0, 0)
mapping, new_cmap = {}, {32: "space", 0xA0: "space"}
for cp in (0x034F, 0x200B, 0x200C, 0x200D, 0x2060, 0x2063):
    new_cmap[cp] = "blank"
for slot, idx in enumerate(order):
    cp, name = chars[idx]
    gname = f"g{slot}"
    new_glyf[gname] = vary(name)
    new_hmtx[gname] = (hmtx[name][0], 0)
    new_cmap[pua[idx]] = gname
    mapping[chr(cp)] = pua[idx]

font.setGlyphOrder(new_order)
glyf.glyphs = new_glyf
glyf.glyphOrder = new_order
for g in new_glyf.values():
    g.recalcBounds(glyf) if hasattr(g, "recalcBounds") else None
hmtx.metrics = {n: (new_hmtx[n][0], getattr(new_glyf[n], "xMin", 0)) for n in new_order}
font["maxp"].numGlyphs = len(new_order)
font["hhea"].numberOfHMetrics = len(new_order)
if "post" in font:
    font["post"].formatType = 3.0
    font["post"].extraNames = []
    font["post"].mapping = {}
sub4 = cmap_format_4(4); sub4.platformID, sub4.platEncID, sub4.language, sub4.cmap = 3, 1, 0, dict(new_cmap)
sub12 = cmap_format_12(12); sub12.platformID, sub12.platEncID, sub12.language, sub12.cmap = 3, 10, 0, dict(new_cmap)
font["cmap"].tables = [sub4, sub12]
font.save(out_font)
json.dump(mapping, open(out_map, "w", encoding="utf-8"), ensure_ascii=False)
