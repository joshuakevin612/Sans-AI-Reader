// Decodes every sample listed in samples/*/manifest.json (or samples/manifest.json) and
// compares with its ground truth. Uses cached templates only (no network in tests),
// unless ANTI_SANS_TEMPLATES points at a folder of template fonts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import opentype from 'opentype.js';
import { decodeHtml } from '../core/html.js';
import { decodePdf } from '../core/pdf.js';
import { cleanText } from '../core/unicode.js';
import { buildReferences, decodeFont } from '../core/font-cipher.js';
import { getTemplates } from '../core/templates.js';

const root = new URL('../samples/', import.meta.url);
const manifests = [];
if (existsSync(new URL('manifest.json', root))) manifests.push(new URL('./', root));
if (existsSync(root)) for (const d of readdirSync(root, { withFileTypes: true })) if (d.isDirectory() && existsSync(new URL(`${d.name}/manifest.json`, root))) manifests.push(new URL(`${d.name}/`, root));

async function refs() {
  const dir = process.env.ANTI_SANS_TEMPLATES;
  if (dir) return buildReferences(readdirSync(dir).filter((n) => /\.ttf$/i.test(n)).map((name) => ({ name, bytes: readFileSync(join(dir, name)) })));
  const t = await getTemplates({ offline: !process.env.ANTI_SANS_ONLINE });
  return t ? buildReferences(t.fonts) : [];
}
const references = await refs();

// Plain-text social mode loses the original line breaks of nothing, but HTML/PDF layout
// may differ in whitespace, so compare with whitespace normalised.
const norm = (s) => s.replace(/\s+/g, ' ').trim();

for (const dir of manifests) {
  const { samples, synthetic } = JSON.parse(readFileSync(new URL('manifest.json', dir), 'utf8'));
  for (const s of samples) {
    const label = `${synthetic ? 'synthetic' : 'real'} ${s.file}`;
    test(label, { skip: s.mode !== 'social' && !references.length && 'no templates cached' }, async () => {
      const path = new URL(s.file, dir);
      if (s.mode === 'social') {
        assert.equal(norm(cleanText(readFileSync(path, 'utf8')).text), norm(s.expected));
      } else if (s.mode === 'web') {
        const r = await decodeHtml(readFileSync(path, 'utf8'), { references });
        assert.equal(r.unknown, 0, 'every cipher glyph matched');
        assert.equal(norm(r.text), norm(s.expected));
      } else if (s.mode === 'pdf') {
        const r = await decodePdf(new Uint8Array(readFileSync(path)), { references });
        assert.equal(r.unknown, 0, 'every cipher glyph matched');
        assert.equal(norm(r.text), norm(s.expected));
      }
    });
  }
}

test('pasted text with private-use codes is reported, not guessed', () => {
  const r = cleanText(' hi');
  assert.ok(r.text.includes(''));
});

test('genuine Cyrillic text is not folded to Latin', () => {
  assert.equal(cleanText('Привет, как дела?').text, 'Привет, как дела?');
});

// A small font of boxes: `glyphs` is [code point, box height, nudge in font units].
function boxFont(glyphs) {
  const glyph = (name, unicode, h, d = 0) => {
    const path = new opentype.Path();
    if (h) { path.moveTo(100 + d, 0); path.lineTo(100, h + d); path.lineTo(400 - d, h); path.lineTo(400, d); path.close(); }
    return new opentype.Glyph({ name, unicode, advanceWidth: 500, path });
  };
  const list = [glyph('.notdef', undefined, 0), ...glyphs.map(([cp, h, d], i) => glyph(`g${i}`, cp, h, d))];
  return new Uint8Array(new opentype.Font({ familyName: 'Boxes', styleName: 'Regular', unitsPerEm: 1000, ascender: 800, descender: -200, glyphs: list }).toArrayBuffer());
}

test('characters a template draws with one shape decode to the common one', () => {
  // Sans AI 6.2 templates draw \u201A like a comma and \uA7AE like a capital I.
  const refs = buildReferences([{ name: 't.ttf', bytes: boxFont([[0x2c, 200], [0x49, 700], [0x78, 450], [0x201a, 200], [0xa7ae, 700]]) }]);
  // The jittered comma and I sit closer to the rare twin's cipher slot than to their own.
  const r = decodeFont(boxFont([[0xe001, 200, 2], [0xe002, 700, 2], [0xe003, 450, 1], [0xe004, 200], [0xe005, 700]]), refs);
  assert.deepEqual([0xe001, 0xe002, 0xe003, 0xe004, 0xe005].map((k) => r.map.get(k)), [',', 'I', 'x', ',', 'I']);
  assert.equal(r.confidence, 1);
});

test('a visually hidden screen-reader note is left out, other text is kept', async () => {
  const html = '<p class="sr-only" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)">Note: hidden</p><p style="max-width:1px;line-height:1px;clip:auto">Shown</p>';
  assert.equal((await decodeHtml(html, { references: [] })).text, 'Shown');
});
