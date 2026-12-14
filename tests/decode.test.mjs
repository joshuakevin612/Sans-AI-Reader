// Decodes every sample listed in samples/*/manifest.json (or samples/manifest.json) and
// compares with its ground truth. Uses cached templates only (no network in tests),
// unless ANTI_SANS_TEMPLATES points at a folder of template fonts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { decodeHtml } from '../core/html.js';
import { decodePdf } from '../core/pdf.js';
import { cleanText } from '../core/unicode.js';
import { buildReferences } from '../core/font-cipher.js';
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
