#!/usr/bin/env node
// Builds SYNTHETIC Sans AI-style test documents (our own re-creation of the documented
// format, not the extension's output). Real samples come from tools/gen-samples.mjs.
//   node tools/make-fixtures.mjs [templates-dir] [out=samples/synthetic]
// Without a templates dir, the current Sans AI templates are fetched (and cached).
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { getTemplates, cacheDir } from '../core/templates.js';

let templates = process.argv[2] && process.argv[2] !== '-' ? resolve(process.argv[2]) : null;
if (!templates) {
  const t = await getTemplates();
  if (!t) throw new Error('Could not get Sans AI templates');
  templates = join(cacheDir(), 'templates', t.version);
}
const out = resolve(process.argv[3] ?? 'samples/synthetic');
mkdirSync(out, { recursive: true });

const TEXTS = [
  'The quick brown fox jumps over the lazy dog. 0123456789',
  `"Hello," she said — it's 9:45 & the café costs €12.50 (or £10)! Are you sure? [yes/no] {maybe} <ok> #1 @home 50% *note* ~approx_ \`code\` a+b=c; x^2 | y \\ z`,
  'Ångström, naïve façade, Œuvre, Łódź, Ḏḻ — “curly quotes” ‘single’ • bullet… end.',
  'INT. KITCHEN - NIGHT\n\nMARA pours tea. The kettle whistles twice.\n\n    MARA\n  We were never here.',
];

let seed = 1;
const rand = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
const ZW = ['\u200C', '\u200D', '\u2060', '\u2063', '\u034F'];
const SIMPLE = /^(?:[0-9]|[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]|[!-/:-@[-`{-~])$/u;
const MIRRORED = /^[()<>[\]{}]$/;
const HOMO = { a: 'а', c: 'с', e: 'е', o: 'о', p: 'р', s: 'ѕ', x: 'х', y: 'у', A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', M: 'М', O: 'О', P: 'Р', T: 'Т' };

// Same documented shape as Sans AI's perturbation: reversed 2-4 char chunks in LRI RLO … PDF PDI,
// 1-3 zero-width characters between simple characters.
function perturb(text, homoglyphs = false) {
  const g = [...text];
  const sub = g.map((c) => (homoglyphs && HOMO[c] && rand(2) ? HOMO[c] : c));
  const gap = g.map((c, i) => (i && SIMPLE.test(g[i - 1]) && SIMPLE.test(c) ? Array.from({ length: 1 + rand(3) }, () => ZW[rand(5)]).join('') : ''));
  const swappable = (c) => SIMPLE.test(c) && !MIRRORED.test(c);
  let s = '', i = 0;
  while (i < g.length) {
    if (!swappable(g[i])) { s += gap[i] + sub[i]; i++; continue; }
    let end = i;
    while (end < g.length && swappable(g[end])) end++;
    while (i < end) {
      let len = Math.min(2 + rand(3), end - i);
      if (end - i - len === 1) len = end - i;
      if (len < 2) s += gap[i] + sub[i];
      else {
        s += gap[i] + '\u2066\u202E';
        for (let t = i + len - 1; t >= i; t--) { s += sub[t]; if (t > i) s += gap[t]; }
        s += '\u202C\u2069';
      }
      i += len;
    }
  }
  return s;
}

const manifest = { synthetic: true, samples: [] };
const styles = { regular: 'cipher-template.ttf', sans: 'cipher-template-sans.ttf', italic: 'cipher-template-italic.ttf' };
for (const [style, file] of Object.entries(styles)) {
  if (!existsSync(join(templates, file))) continue;
  const fontPath = join(out, `font-${style}.ttf`), mapPath = join(out, `font-${style}.json`);
  try {
    execFileSync(process.env.PYTHON || 'python', [resolve('tools/make-cipher-font.py'), join(templates, file), fontPath, mapPath, String(seed++)], { stdio: ['ignore', 'inherit', 'pipe'] });
  } catch (e) {
    throw new Error(`make-cipher-font.py failed (needs Python with fontTools: pip install fonttools)\n${e.stderr?.toString() ?? e.message}`);
  }
  const map = JSON.parse(readFileSync(mapPath, 'utf8'));
  const fontBytes = readFileSync(fontPath);
  const enc = (s) => [...s].map((c) => (map[c] ? String.fromCodePoint(map[c]) : c)).join('');
  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  for (const [i, plain] of TEXTS.entries()) {
    const fam = `SansAI${Buffer.from(`${style}${i}`).toString('hex')}`;
    const rules = `font-family:${fam},monospace;white-space:pre-wrap;direction:ltr;unicode-bidi:isolate;`;
    const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Sans AI text</title><style>@font-face{font-family:${fam};src:url(data:font/ttf;base64,${fontBytes.toString('base64')}) format('truetype');} .${fam}{${rules}}</style><div class="${fam}" style="${rules}">${esc(enc(perturb(plain)))}</div></html>`;
    const name = `web-${style}-${i}.html`;
    writeFileSync(join(out, name), html);
    manifest.samples.push({ file: name, mode: 'web', style, expected: plain });
  }

  // PDF: every glyph drawn on its own, in shuffled order, spaces not drawn.
  const lines = TEXTS.slice(0, 3);
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const f = await pdf.embedFont(fontBytes, { subset: true });
  const page = pdf.addPage([612, 792]);
  const glyphs = [];
  lines.forEach((line, n) => {
    let x = 72;
    for (const c of line) {
      if (c !== ' ' && map[c]) glyphs.push({ ch: String.fromCodePoint(map[c]), x, y: 720 - n * 18 });
      x += f.widthOfTextAtSize(map[c] ? String.fromCodePoint(map[c]) : ' ', 11);
    }
  });
  glyphs.sort(() => rand(3) - 1);
  for (const g of glyphs) page.drawText(g.ch, { x: g.x, y: g.y, size: 11, font: f, color: rgb(0, 0, 0) });
  const pdfName = `pdf-${style}.pdf`;
  writeFileSync(join(out, pdfName), await pdf.save());
  manifest.samples.push({ file: pdfName, mode: 'pdf', style, expected: lines.join('\n') });
}

for (const [i, plain] of TEXTS.entries()) {
  writeFileSync(join(out, `social-${i}.txt`), perturb(plain));
  manifest.samples.push({ file: `social-${i}.txt`, mode: 'social', expected: plain });
  writeFileSync(join(out, `social-homoglyph-${i}.txt`), perturb(plain, true));
  manifest.samples.push({ file: `social-homoglyph-${i}.txt`, mode: 'social', expected: plain });
}
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`Wrote ${manifest.samples.length} synthetic samples to ${out}`);
