// Minimal TrueType reader and rasterizer: enough to pull glyph outlines out of any glyf-based
// font (including subset fonts from PDFs that have no cmap) and draw them onto a small grid.
// CFF/OTF fonts go through opentype.js instead (see loadFont).
import opentype from 'opentype.js';

function tables(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = v.getUint16(4);
  const out = {};
  for (let i = 0; i < n; i++) {
    const at = 12 + i * 16;
    const tag = String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
    out[tag] = { offset: v.getUint32(at + 8), length: v.getUint32(at + 12) };
  }
  return { v, t: out };
}

function readCmap(v, cmap) {
  const map = new Map();
  if (!cmap) return map;
  const base = cmap.offset;
  const count = v.getUint16(base + 2);
  const subs = [];
  for (let i = 0; i < count; i++) {
    const p = v.getUint16(base + 4 + i * 8), e = v.getUint16(base + 6 + i * 8), off = v.getUint32(base + 8 + i * 8);
    subs.push({ p, e, at: base + off, format: v.getUint16(base + off) });
  }
  // Prefer full-repertoire format 12, then a Unicode format 4.
  const pick = subs.find((s) => s.format === 12) ?? subs.find((s) => s.format === 4 && (s.p === 0 || (s.p === 3 && (s.e === 1 || s.e === 10)))) ?? subs.find((s) => s.format === 4);
  if (!pick) return map;
  const at = pick.at;
  if (pick.format === 12) {
    const groups = v.getUint32(at + 12);
    for (let i = 0; i < groups; i++) {
      const g = at + 16 + i * 12;
      const start = v.getUint32(g), end = v.getUint32(g + 4), gid = v.getUint32(g + 8);
      for (let cp = start; cp <= end; cp++) map.set(cp, gid + (cp - start));
    }
  } else {
    const seg = v.getUint16(at + 6) / 2;
    const ends = at + 14, starts = ends + seg * 2 + 2, deltas = starts + seg * 2, ranges = deltas + seg * 2;
    for (let i = 0; i < seg; i++) {
      const end = v.getUint16(ends + i * 2), start = v.getUint16(starts + i * 2);
      const delta = v.getInt16(deltas + i * 2), ro = v.getUint16(ranges + i * 2);
      for (let cp = start; cp <= end && cp !== 0xffff; cp++) {
        let gid;
        if (ro === 0) gid = (cp + delta) & 0xffff;
        else {
          const addr = ranges + i * 2 + ro + (cp - start) * 2;
          gid = v.getUint16(addr);
          if (gid) gid = (gid + delta) & 0xffff;
        }
        if (gid) map.set(cp, gid);
      }
    }
  }
  return map;
}

/** Reads a glyf-based TrueType font. Returns null for fonts without glyf (CFF). */
function readTrueType(bytes) {
  const { v, t } = tables(bytes);
  if (!t.glyf || !t.loca || !t.head || !t.maxp) return null;
  const upm = v.getUint16(t.head.offset + 18);
  const longLoca = v.getInt16(t.head.offset + 50) === 1;
  const count = v.getUint16(t.maxp.offset + 4);
  const metricCount = t.hhea ? v.getUint16(t.hhea.offset + 34) : 0;
  const loca = (i) => (longLoca ? v.getUint32(t.loca.offset + i * 4) : v.getUint16(t.loca.offset + i * 2) * 2);
  const advance = (i) => (t.hmtx && metricCount ? v.getUint16(t.hmtx.offset + Math.min(i, metricCount - 1) * 4) : 0);

  const cache = new Map();
  const contoursOf = (gid, depth = 0) => {
    if (cache.has(gid)) return cache.get(gid);
    if (gid >= count || depth > 8) return [];
    const start = t.glyf.offset + loca(gid), end = t.glyf.offset + loca(gid + 1);
    let result = [];
    if (end > start) {
      const nc = v.getInt16(start);
      result = nc >= 0 ? simpleGlyph(v, start, nc) : compositeGlyph(v, start + 10, (g) => contoursOf(g, depth + 1));
    }
    cache.set(gid, result);
    return result;
  };
  return { upm, count, cmap: readCmap(v, t.cmap), contours: contoursOf, advance };
}

function simpleGlyph(v, at, nc) {
  const ends = [];
  for (let i = 0; i < nc; i++) ends.push(v.getUint16(at + 10 + i * 2));
  const n = nc ? ends[nc - 1] + 1 : 0;
  let p = at + 10 + nc * 2;
  p += 2 + v.getUint16(p); // skip instructions
  const flags = [];
  while (flags.length < n) {
    const f = v.getUint8(p++);
    flags.push(f);
    if (f & 8) for (let r = v.getUint8(p++); r > 0; r--) flags.push(f);
  }
  const coord = (short, same) => {
    const out = [];
    let c = 0;
    for (const f of flags) {
      if (f & short) { const d = v.getUint8(p++); c += f & same ? d : -d; }
      else if (!(f & same)) { c += v.getInt16(p); p += 2; }
      out.push(c);
    }
    return out;
  };
  const xs = coord(2, 16), ys = coord(4, 32);
  const contours = [];
  let s = 0;
  for (const e of ends) {
    const c = [];
    for (let i = s; i <= e; i++) c.push({ x: xs[i], y: ys[i], on: !!(flags[i] & 1) });
    contours.push(c);
    s = e + 1;
  }
  return contours;
}

function compositeGlyph(v, p, load) {
  const out = [];
  for (;;) {
    const flags = v.getUint16(p), gid = v.getUint16(p + 2);
    p += 4;
    let dx, dy;
    if (flags & 1) { dx = v.getInt16(p); dy = v.getInt16(p + 2); p += 4; }
    else { dx = v.getInt8(p); dy = v.getInt8(p + 1); p += 2; }
    if (!(flags & 2)) { dx = 0; dy = 0; } // point-matching offsets: rare, ignored
    let a = 1, b = 0, c = 0, d = 1;
    const f2 = (o) => v.getInt16(o) / 16384;
    if (flags & 8) { a = d = f2(p); p += 2; }
    else if (flags & 0x40) { a = f2(p); d = f2(p + 2); p += 4; }
    else if (flags & 0x80) { a = f2(p); b = f2(p + 2); c = f2(p + 4); d = f2(p + 6); p += 8; }
    for (const contour of load(gid)) out.push(contour.map((q) => ({ x: a * q.x + c * q.y + dx, y: b * q.x + d * q.y + dy, on: q.on })));
    if (!(flags & 0x20)) break;
  }
  return out;
}

/** Converts TrueType contours (on/off quadratic points) into closed polylines. */
function quadPolylines(contours, steps = 6) {
  const lines = [];
  for (const contour of contours) {
    if (contour.length < 2) continue;
    const pts = [];
    for (let i = 0; i < contour.length; i++) {
      const p = contour[i], q = contour[(i + 1) % contour.length];
      pts.push(p);
      if (!p.on && !q.on) pts.push({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, on: true });
    }
    const first = pts.findIndex((p) => p.on);
    if (first < 0) continue;
    const ring = [...pts.slice(first), ...pts.slice(0, first)];
    const line = [ring[0]];
    for (let i = 1; i <= ring.length; i++) {
      const p = ring[i % ring.length];
      if (p.on) { line.push(p); continue; }
      const p0 = line.at(-1), p2 = ring[(i + 1) % ring.length];
      for (let s = 1; s <= steps; s++) {
        const t = s / steps, u = 1 - t;
        line.push({ x: u * u * p0.x + 2 * u * t * p.x + t * t * p2.x, y: u * u * p0.y + 2 * u * t * p.y + t * t * p2.y });
      }
      i++;
    }
    lines.push(line);
  }
  return lines;
}

/** Converts opentype.js path commands into closed polylines. */
function pathPolylines(commands, steps = 6) {
  const lines = [];
  let cur = null, x = 0, y = 0;
  for (const c of commands) {
    if (c.type === 'M') { cur = [{ x: c.x, y: c.y }]; lines.push(cur); }
    else if (c.type === 'L') cur.push({ x: c.x, y: c.y });
    else if (c.type === 'Q' || c.type === 'C') {
      for (let s = 1; s <= steps; s++) {
        const t = s / steps, u = 1 - t;
        cur.push(c.type === 'Q'
          ? { x: u * u * x + 2 * u * t * c.x1 + t * t * c.x, y: u * u * y + 2 * u * t * c.y1 + t * t * c.y }
          : { x: u ** 3 * x + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t ** 3 * c.x, y: u ** 3 * y + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t ** 3 * c.y });
      }
    }
    if (c.x !== undefined) { x = c.x; y = c.y; }
  }
  return lines;
}

/**
 * Loads a font and returns { upm, codepoints: Map<cp, gid>, glyphCount, outline(gid) -> polylines, advance(gid) }.
 * Outlines are in font units, y up.
 */
export function loadFont(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const tt = readTrueType(u8);
  if (tt) return { upm: tt.upm, codepoints: tt.cmap, glyphCount: tt.count, outline: (g) => quadPolylines(tt.contours(g)), advance: tt.advance };
  const font = opentype.parse(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength));
  const codepoints = new Map();
  for (let g = 0; g < font.glyphs.length; g++) for (const cp of font.glyphs.get(g).unicodes ?? []) codepoints.set(cp, g);
  return {
    upm: font.unitsPerEm,
    codepoints,
    glyphCount: font.glyphs.length,
    outline: (g) => pathPolylines(font.glyphs.get(g).getPath(0, 0, font.unitsPerEm).commands.map((c) => ({ ...c, y: -c.y, y1: c.y1 === undefined ? undefined : -c.y1, y2: c.y2 === undefined ? undefined : -c.y2 }))),
    advance: (g) => font.glyphs.get(g).advanceWidth ?? 0,
  };
}

// Raster frame in em units (y up). Wide enough for accented capitals and descenders.
const FRAME = { x0: -0.15, x1: 0.95, y0: -0.35, y1: 1.15 };
export const GRID = { w: 88, h: 120 };

/** Draws polylines (font units) onto a GRID with 2x2 supersampling, nonzero winding. Returns Uint8Array of 0..4. */
export function rasterize(polylines, upm) {
  const { w, h } = GRID;
  const out = new Uint8Array(w * h);
  if (!polylines.length) return out;
  const sx = w / ((FRAME.x1 - FRAME.x0) * upm), sy = h / ((FRAME.y1 - FRAME.y0) * upm);
  const edges = [];
  for (const line of polylines) {
    for (let i = 0; i < line.length; i++) {
      const a = line[i], b = line[(i + 1) % line.length];
      const ax = (a.x - FRAME.x0 * upm) * sx, ay = (FRAME.y1 * upm - a.y) * sy;
      const bx = (b.x - FRAME.x0 * upm) * sx, by = (FRAME.y1 * upm - b.y) * sy;
      if (ay !== by) edges.push({ ax, ay, bx, by, dir: ay < by ? 1 : -1 });
    }
  }
  for (let row = 0; row < h * 2; row++) {
    const y = (row + 0.5) / 2;
    const xs = [];
    for (const e of edges) {
      const lo = Math.min(e.ay, e.by), hi = Math.max(e.ay, e.by);
      if (y < lo || y >= hi) continue;
      xs.push({ x: e.ax + ((y - e.ay) / (e.by - e.ay)) * (e.bx - e.ax), dir: e.dir });
    }
    xs.sort((a, b) => a.x - b.x);
    let wind = 0;
    for (let k = 0; k < xs.length - 1; k++) {
      wind += xs[k].dir;
      if (!wind) continue;
      const from = Math.max(0, Math.ceil(xs[k].x * 2 - 0.5)), to = Math.min(w * 2 - 1, Math.floor(xs[k + 1].x * 2 - 0.5));
      for (let col = from; col <= to; col++) out[(row >> 1) * w + (col >> 1)]++;
    }
  }
  return out;
}

export function ink(grid) {
  let s = 0;
  for (const v of grid) s += v;
  return s;
}

export function distance(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  return d;
}
