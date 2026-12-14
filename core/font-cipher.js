// Works out which letter each glyph of a Sans AI cipher font draws, by comparing its
// rendered shape with the shapes in the Sans AI template fonts. Code points and glyph
// order are random per document, but the shapes are only nudged by a couple of font units.
import { loadFont, rasterize, ink, distance } from './ttf.js';

const WHITESPACE = /^\s$/u;

/** Builds reference shapes from template fonts: [{style, glyphs: [{char, grid, ink, advance}]}]. */
export function buildReferences(templateFonts) {
  const refs = [];
  for (const { name, bytes } of templateFonts) {
    let font;
    try { font = loadFont(bytes); } catch { continue; }
    const seen = new Map();
    for (const [cp, gid] of [...font.codepoints].sort((a, b) => a[0] - b[0])) {
      const char = String.fromCodePoint(cp);
      if (WHITESPACE.test(char) || cp < 0x20) continue;
      const grid = rasterize(font.outline(gid), font.upm);
      const amount = ink(grid);
      if (!amount) continue;
      // Identical shapes (e.g. Ð and Đ) keep the lowest code point, which is the common one.
      const key = `${gid}`;
      if (seen.has(key)) continue;
      seen.set(key, true);
      refs.push({ style: name, char, grid, ink: amount, advance: (font.advance(gid) / font.upm) });
    }
  }
  const byStyle = new Map();
  for (const r of refs) {
    if (!byStyle.has(r.style)) byStyle.set(r.style, []);
    byStyle.get(r.style).push(r);
  }
  return [...byStyle].map(([style, glyphs]) => ({ style, glyphs }));
}

function nearest(grid, amount, glyphs) {
  let best = null, second = null;
  for (const g of glyphs) {
    const d = distance(grid, g.grid) / Math.max(1, amount + g.ink);
    if (!best || d < best.d) { second = best; best = { g, d }; }
    else if (!second || d < second.d) second = { g, d };
  }
  return { best, second };
}

// A jittered copy of the right glyph scores around 0.00-0.02; a different letter is far above.
const MATCH_LIMIT = 0.12;

/**
 * Decodes one cipher font. `glyphs` is a list of {key, gid} to identify (key is usually a
 * code point); by default every mapped code point in the font is used.
 * Returns { map: Map<key, string>, style, unknown: [key], confidence, details }.
 */
export function decodeFont(bytes, references, { glyphs } = {}) {
  const font = loadFont(bytes);
  const targets = glyphs ?? [...font.codepoints].map(([cp, gid]) => ({ key: cp, gid }));
  const shapes = targets.map(({ key, gid }) => {
    const grid = rasterize(font.outline(gid), font.upm);
    return { key, gid, grid, ink: ink(grid) };
  });
  const map = new Map();
  const unknown = [];
  const inked = shapes.filter((s) => s.ink > 0);
  for (const s of shapes) if (!s.ink) map.set(s.key, s.key === 0x20 || s.key === 0xa0 ? ' ' : ''); // blank glyphs: spaces or padding

  if (!references.length || !inked.length) {
    for (const s of inked) unknown.push(s.key);
    return { map, style: null, unknown, confidence: inked.length ? 0 : 1 };
  }
  // Pick the template style that fits this font best overall, on a sample of glyphs.
  const sample = inked.slice(0, 40);
  let style = references[0], bestTotal = Infinity;
  for (const ref of references) {
    const total = sample.reduce((sum, s) => sum + nearest(s.grid, s.ink, ref.glyphs).best.d, 0);
    if (total < bestTotal) { bestTotal = total; style = ref; }
  }
  let worst = 0;
  const ambiguous = [];
  for (const s of inked) {
    const { best, second } = nearest(s.grid, s.ink, style.glyphs);
    worst = Math.max(worst, best.d);
    if (best.d > MATCH_LIMIT) { unknown.push(s.key); continue; }
    map.set(s.key, best.g.char);
    // Uncertain when the runner-up (a different shape) is nearly as close.
    if (second && best.d > 0.6 * second.d) ambiguous.push(s.key);
  }
  const confidence = 1 - (unknown.length + 0.5 * ambiguous.length) / inked.length;
  return { map, style: style.style, unknown, ambiguous, confidence, worst };
}
