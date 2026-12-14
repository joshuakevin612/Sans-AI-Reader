#!/usr/bin/env node
// Produces real Sans AI samples (web, social, PDF) with ground truth, using the
// extension's own encoder code. The extension code only ever runs inside a
// sandboxed headless browser page, never in Node.
//
//   node tools/gen-samples.mjs [--crx path/to/sansai.crx] [--out samples]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fetchCrx, unpackCrx } from '../core/templates.js';
import { launchBrowser } from '../core/browser.js';

const { values } = parseArgs({ options: { crx: { type: 'string' }, out: { type: 'string', default: 'samples' } } });
const outDir = resolve(values.out);
await mkdir(outDir, { recursive: true });

const crxBytes = values.crx ? new Uint8Array(await readFile(values.crx)) : (await fetchCrx()).bytes;
const { files, version } = unpackCrx(crxBytes);
const text = (name) => new TextDecoder().decode(files[name]);

// Expose the extension's internal functions by inserting one line before a section that
// touches chrome.* APIs. The bundles are built with esbuild and keep "// path" section comments.
function expose(source, beforeMarker, names) {
  const at = source.indexOf(beforeMarker);
  if (at < 0) throw new Error(`Marker not found: ${beforeMarker} (extension layout changed)`);
  const line = `globalThis.__sansai = { ${names.map((n) => `${n}: typeof ${n} === 'undefined' ? undefined : ${n}`).join(', ')} };\n`;
  return source.slice(0, at) + line + source.slice(at);
}
const background = expose(text('background.js'), '// chrome-extension/destinations.ts', ['combineWithTemplate', 'perturb', 'createVariationCode', 'variationFamily']);
const pdfBundle = expose(text('pdf.js'), '// chrome-extension/pending-pdf.ts', ['protectPdf']);

const TEXTS = [
  'The quick brown fox jumps over the lazy dog. 0123456789',
  `"Hello," she said — it's 9:45 & the café costs €12.50 (or £10)! Are you sure? [yes/no] {maybe} <ok> #1 @home 50% *note* ~approx_ \`code\` a+b=c; x^2 | y \\ z`,
  'Ångström, naïve façade, Œuvre, Łódź, Ḏḻ — “curly quotes” ‘single’ • bullet… end.',
  'A screenplay page:\n\nINT. KITCHEN - NIGHT\n\nMARA pours tea. The kettle whistles twice.\n\n    MARA\n  We were never here.',
];

const browser = await launchBrowser();
const page = await browser.newPage();
// Serve the bundles from a made-up origin; block every other request.
await page.route('**/*', (route) => {
  const url = route.request().url();
  if (url === 'https://sansai.test/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><body></body>' });
  if (url === 'https://sansai.test/bg.js') return route.fulfill({ contentType: 'text/javascript', body: background });
  if (url === 'https://sansai.test/pdf.js') return route.fulfill({ contentType: 'text/javascript', body: pdfBundle });
  return route.abort();
});
await page.goto('https://sansai.test/');
await page.addScriptTag({ url: 'https://sansai.test/bg.js', type: 'module' }).catch(() => {});
await page.waitForFunction(() => globalThis.__sansai?.combineWithTemplate, null, { timeout: 15000 });
const webFns = await page.evaluate(() => Object.keys(globalThis.__sansai).filter((k) => globalThis.__sansai[k]));
const keep = await page.evaluate(() => (globalThis.__bg = globalThis.__sansai, true));
await page.addScriptTag({ url: 'https://sansai.test/pdf.js', type: 'module' }).catch(() => {});
const hasPdf = await page.waitForFunction(() => globalThis.__sansai?.protectPdf, null, { timeout: 15000 }).then(() => true, () => false);
console.log(`Sans AI ${version}: web functions ${webFns.join(', ')}${hasPdf ? ', protectPdf' : ' (no PDF encoder found)'}`);
void keep;

const b64 = (u8) => Buffer.from(u8).toString('base64');
const styles = { regular: 'cipher-template.ttf', sans: 'cipher-template-sans.ttf', italic: 'cipher-template-italic.ttf' };
const manifest = { version, samples: [] };

for (const [style, file] of Object.entries(styles)) {
  if (!files[`fonts/${file}`]) continue;
  const template = b64(files[`fonts/${file}`]);
  for (const [i, plain] of TEXTS.entries()) {
    // Web mode, random key.
    const web = await page.evaluate(({ plain, template, style }) => {
      const bytes = Uint8Array.from(atob(template), (c) => c.charCodeAt(0));
      const fam = `SansAI${crypto.randomUUID().replaceAll('-', '')}`;
      const r = globalThis.__bg.combineWithTemplate(plain, bytes.buffer, { random: (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n, family: fam, allowUnsupported: true });
      return r.document;
    }, { plain, template, style });
    const name = `web-${style}-${i}.html`;
    await writeFile(join(outDir, name), web);
    manifest.samples.push({ file: name, mode: 'web', style, expected: plain });
  }
  // Web mode with a shared "variation code" key.
  if (style === 'regular' && webFns.includes('createVariationCode')) {
    const doc = await page.evaluate(({ plain, template }) => {
      const bytes = Uint8Array.from(atob(template), (c) => c.charCodeAt(0));
      const variation = globalThis.__bg.createVariationCode();
      const family = globalThis.__bg.variationFamily(variation, 'regular');
      return globalThis.__bg.combineWithTemplate(plain, bytes.buffer, { random: (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n, family, variation, allowUnsupported: true }).document;
    }, { plain: TEXTS[0], template });
    await writeFile(join(outDir, 'web-variation.html'), doc);
    manifest.samples.push({ file: 'web-variation.html', mode: 'web', style, expected: TEXTS[0] });
  }
}

// Social mode: plain text, no font.
for (const [i, plain] of TEXTS.entries()) {
  const social = await page.evaluate((plain) => globalThis.__bg.perturb(plain, { homoglyphs: false }), plain);
  const name = `social-${i}.txt`;
  await writeFile(join(outDir, name), social);
  manifest.samples.push({ file: name, mode: 'social', expected: plain });
  // Older builds also swapped in Cyrillic/Greek look-alikes; keep a sample of that too.
  const homo = await page.evaluate((plain) => globalThis.__bg.perturb(plain, { homoglyphs: true }), plain);
  await writeFile(join(outDir, `social-homoglyph-${i}.txt`), homo);
  manifest.samples.push({ file: `social-homoglyph-${i}.txt`, mode: 'social', expected: plain });
}

// PDF mode: lay text out as pdf.js-style items (one per line), then let protectPdf draw it.
if (hasPdf) {
  for (const [style, file] of Object.entries(styles)) {
    if (!files[`fonts/${file}`]) continue;
    const plain = TEXTS.slice(0, 3).join('\n');
    const pages = [{ width: 612, height: 792, rotate: 0, items: plain.split('\n').map((line, n) => ({ text: line, x: 72, y: 720 - n * 18, size: 11, angle: 0, width: line.length * 6.6 })) }];
    const pdf = await page.evaluate(async ({ pages, template }) => {
      const bytes = Uint8Array.from(atob(template), (c) => c.charCodeAt(0));
      const r = await globalThis.__sansai.protectPdf(pages, bytes.buffer, { allowUnsupported: true });
      let s = ''; for (const b of r.bytes) s += String.fromCharCode(b); return btoa(s);
    }, { pages, template: b64(files[`fonts/${file}`]) });
    const name = `pdf-${style}.pdf`;
    await writeFile(join(outDir, name), Buffer.from(pdf, 'base64'));
    manifest.samples.push({ file: name, mode: 'pdf', style, expected: plain });
  }
}

await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
await browser.close();
console.log(`Wrote ${manifest.samples.length} samples to ${outDir}`);
