// Tries to break the decoder using REAL Sans AI output (samples/real, made by the extension's
// own encoder) placed into harder situations than a bare snippet. Skipped if samples/real is absent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, writeFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeSource } from '../core/decode.js';

const dir = new URL('../samples/real/', import.meta.url);
const have = existsSync(new URL('manifest.json', dir));
const manifest = have ? JSON.parse(readFileSync(new URL('manifest.json', dir), 'utf8')) : { samples: [] };
const sample = (file) => ({ html: readFileSync(new URL(file, dir), 'utf8'), expected: manifest.samples.find((s) => s.file === file)?.expected });
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const opts = { fallback: 'never', offline: !process.env.ANTI_SANS_ONLINE };
const skip = !have && 'no real samples (run tools/gen-samples.mjs)';
const tmp = () => mkdtempSync(join(tmpdir(), 'anti-sans-adv-'));

// Pull the pieces out of a real snippet: style rule text, font base64, family, encoded div body.
function parts(html) {
  const family = html.match(/font-family:(SansAI[\w]+)/)[1];
  const b64 = html.match(/base64,([^)]+)\)/)[1];
  const div = html.match(/<div class="[^"]+" style="[^"]*">([\s\S]*?)<\/div>/)[1];
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  return { family, b64, div, style };
}
async function decodeHtmlString(html, name = 'page.html') {
  const d = tmp();
  const file = join(d, name);
  writeFileSync(file, html);
  return decodeSource(file, opts);
}

test('snippet inside a full blog page with other text and an ordinary web font', { skip }, async () => {
  const s = sample('web-regular-1.html');
  const p = parts(s.html);
  const page = `<!doctype html><html><head><meta charset="utf-8"><title>My blog</title>
    <style>body{font-family:Georgia,serif} nav a{color:red}</style><style>${p.style}</style></head>
    <body><nav><a href="/">Home</a> <a href="/about">About</a></nav>
    <article><h1>A post</h1><p>Normal intro paragraph.</p>
    <div class="${p.family}" style="font-family:${p.family},monospace;white-space:pre-wrap">${p.div}</div>
    <p>Normal closing paragraph.</p></article><script>console.log("hi")</script></body></html>`;
  const r = await decodeHtmlString(page);
  assert.equal(r.unknown, 0);
  assert.ok(norm(r.text).includes(norm(s.expected)), r.text);
  assert.ok(r.text.includes('Normal intro paragraph.') && r.text.includes('Normal closing paragraph.'));
  assert.ok(!r.text.includes('console.log'));
});

test('two snippets with different random fonts on one page (code points collide)', { skip }, async () => {
  const a = sample('web-regular-0.html'), b = sample('web-italic-2.html');
  const pa = parts(a.html), pb = parts(b.html);
  const page = `<style>${pa.style}${pb.style}</style><p>First:</p><div class="${pa.family}">${pa.div}</div><p>Second:</p><div class="${pb.family}">${pb.div}</div>`;
  const r = await decodeHtmlString(page);
  assert.equal(r.unknown, 0);
  assert.ok(norm(r.text).includes(norm(a.expected)), r.text);
  assert.ok(norm(r.text).includes(norm(b.expected)), r.text);
});

test('class-only styling (no inline style), quoted family name in CSS', { skip }, async () => {
  const s = sample('web-sans-2.html');
  const p = parts(s.html);
  const style = p.style.replace(`font-family:${p.family};`, `font-family:"${p.family}";`).replace(`.${p.family}{font-family:${p.family},`, `.${p.family}{font-family:'${p.family}',`);
  const r = await decodeHtmlString(`<style>${style}</style><section><div class="note ${p.family} big">${p.div}</div></section>`);
  assert.equal(norm(r.text), norm(s.expected));
});

test('a CMS splits the text into several elements, cutting through reversed chunks', { skip }, async () => {
  const s = sample('web-regular-1.html');
  const p = parts(s.html);
  // Cut the encoded body at several points (including inside LRI RLO … PDF PDI runs) into spans.
  const chars = [...p.div];
  const cuts = [7, 19, 33, 52, 80].filter((c) => c < chars.length);
  let html = '', last = 0;
  for (const c of cuts) { html += `<span>${chars.slice(last, c).join('')}</span>`; last = c; }
  html += `<em>${chars.slice(last).join('')}</em>`;
  const r = await decodeHtmlString(`<style>${p.style}</style><div class="${p.family}" style="font-family:${p.family}">${html}</div>`);
  assert.equal(r.unknown, 0);
  assert.equal(norm(r.text), norm(s.expected));
});

test('font linked as a separate file ("Download font" + "Copy CSS")', { skip }, async () => {
  const s = sample('web-italic-0.html');
  const p = parts(s.html);
  const d = tmp();
  writeFileSync(join(d, `${p.family}.ttf`), Buffer.from(p.b64, 'base64'));
  const css = p.style.replace(/url\(data:font\/ttf;base64,[^)]+\)/, `url(${p.family}.ttf)`);
  writeFileSync(join(d, 'site.css'), css);
  writeFileSync(join(d, 'page.html'), `<link rel="stylesheet" href="site.css"><div class="${p.family}">${p.div}</div>`);
  const r = await decodeSource(join(d, 'page.html'), opts);
  assert.equal(r.unknown, 0);
  assert.equal(norm(r.text), norm(s.expected));
});

test('page fetched over HTTP, font and stylesheet on the server', { skip }, async () => {
  const s = sample('web-sans-0.html');
  const p = parts(s.html);
  const css = p.style.replace(/url\(data:font\/ttf;base64,[^)]+\)/, `url(/fonts/x.ttf)`);
  const server = createServer((req, res) => {
    if (req.url === '/') return res.end(`<link rel=stylesheet href="/css/a.css"><div class="${p.family}">${p.div}</div>`);
    if (req.url === '/css/a.css') return res.end(css);
    if (req.url === '/fonts/x.ttf') return res.end(Buffer.from(p.b64, 'base64'));
    res.writeHead(404).end();
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    const r = await decodeSource(`http://127.0.0.1:${server.address().port}/`, opts);
    assert.equal(r.unknown, 0);
    assert.equal(norm(r.text), norm(s.expected));
  } finally { server.close(); }
});

test('HTML-entity-encoded snippet (CMS stores &#xE123; style references)', { skip }, async () => {
  const s = sample('web-regular-2.html');
  const p = parts(s.html);
  const encoded = [...p.div].map((c) => (c.codePointAt(0) > 127 ? `&#x${c.codePointAt(0).toString(16)};` : c)).join('');
  const r = await decodeHtmlString(`<style>${p.style}</style><div class="${p.family}">${encoded}</div>`);
  assert.equal(norm(r.text), norm(s.expected));
});

for (const form of ['NFC', 'NFKC']) {
  test(`social text after ${form} normalisation by a platform`, { skip }, async () => {
    for (const f of readdirSync(dir).filter((f) => /^social-\d\.txt$/.test(f))) {
      const r = await decodeSource('-', { ...opts, stdin: readFileSync(new URL(f, dir), 'utf8').normalize(form) });
      const want = manifest.samples.find((s) => s.file === f).expected;
      assert.equal(norm(r.text), norm(want.normalize(form)), f);
    }
  });
}

test('social text with its invisible characters already stripped by the platform', { skip }, async () => {
  const raw = readFileSync(new URL('social-1.txt', dir), 'utf8').replace(/[​-‍⁠-⁤͏]/g, '');
  const r = await decodeSource('-', { ...opts, stdin: raw });
  assert.equal(norm(r.text), norm(manifest.samples.find((s) => s.file === 'social-1.txt').expected));
});

test('social text posted on a web page (inside HTML)', { skip }, async () => {
  const raw = readFileSync(new URL('social-2.txt', dir), 'utf8');
  const esc = raw.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const r = await decodeHtmlString(`<html><body><p>${esc}</p></body></html>`);
  assert.equal(norm(r.text), norm(manifest.samples.find((s) => s.file === 'social-2.txt').expected));
});

test('copied text without its font is reported, not guessed', { skip }, async () => {
  const p = parts(sample('web-regular-0.html').html);
  const r = await decodeSource('-', { ...opts, stdin: p.div });
  assert.ok(r.unknown > 0);
  assert.ok(r.notes.some((n) => /font/.test(n)));
});

// ---- round 2 --------------------------------------------------------------------------
import { PDFDocument } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { decodeFont, buildReferences } from '../core/font-cipher.js';
import { getTemplates } from '../core/templates.js';

let browserOk = null;
async function canBrowse() {
  if (browserOk !== null) return browserOk;
  try { const { launchBrowser } = await import('../core/browser.js'); await (await launchBrowser()).close(); browserOk = true; } catch { browserOk = false; }
  return browserOk;
}

test('a page that inserts the Sans AI snippet with JavaScript', { skip }, async (t) => {
  if (!(await canBrowse())) return t.skip('no browser');
  const s = sample('web-regular-3.html');
  const json = JSON.stringify(s.html).replace(/</g, '\\u003c');
  const server = createServer((req, res) => {
    if (req.url === '/') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><body><div id="app">Loading…</div><script>document.getElementById('app').innerHTML = ${json};</script></body>`);
    res.writeHead(404).end();
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    const r = await decodeSource(`http://127.0.0.1:${server.address().port}/`, opts);
    assert.equal(r.unknown, 0);
    assert.ok(norm(r.text).includes(norm(s.expected)), r.text);
  } finally { server.close(); }
});

test('a Sans AI web page printed to PDF from Chrome', { skip }, async (t) => {
  if (!(await canBrowse())) return t.skip('no browser');
  const s = sample('web-sans-1.html');
  const { launchBrowser } = await import('../core/browser.js');
  const browser = await launchBrowser();
  let pdf;
  try {
    const page = await browser.newPage();
    await page.setContent(s.html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    pdf = await page.pdf({ format: 'A4' });
  } finally { await browser.close(); }
  const d = tmp();
  writeFileSync(join(d, 'printed.pdf'), pdf);
  const r = await decodeSource(join(d, 'printed.pdf'), opts);
  assert.equal(norm(r.text), norm(s.expected));
});

test('two-column PDF set in a real Sans AI cipher font', { skip }, async () => {
  const p = parts(sample('web-regular-0.html').html);
  const fontBytes = Buffer.from(p.b64, 'base64');
  const t = await getTemplates({ offline: true });
  const { map } = decodeFont(fontBytes, buildReferences(t.fonts));
  const enc = new Map([...map].filter(([, c]) => c).map(([cp, c]) => [c, String.fromCodePoint(cp)]));
  const left = ['Left column line one.', 'Left column line two.', 'Left column line three.'];
  const right = ['Right column line one.', 'Right column line two.', 'Right column line three.'];
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const f = await pdf.embedFont(fontBytes, { subset: true });
  const page = pdf.addPage([612, 792]);
  const glyphs = [];
  const lay = (lines, x0) => lines.forEach((line, n) => {
    let x = x0;
    for (const c of line) { if (c !== ' ') glyphs.push({ ch: enc.get(c), x, y: 700 - n * 14 }); x += f.widthOfTextAtSize(enc.get('a'), 10); }
  });
  lay(left, 60); lay(right, 330);
  glyphs.sort(() => Math.random() - 0.5);
  for (const g of glyphs) page.drawText(g.ch, { x: g.x, y: g.y, size: 10, font: f });
  const d = tmp();
  writeFileSync(join(d, 'cols.pdf'), await pdf.save());
  const r = await decodeSource(join(d, 'cols.pdf'), opts);
  assert.equal(r.unknown, 0);
  assert.equal(norm(r.text), norm([...left, ...right].join(' ')));
});

test('a page cannot make the tool read files outside its own folder', { skip }, async () => {
  const p = parts(sample('web-regular-0.html').html);
  const outside = tmp();
  writeFileSync(join(outside, 'secret.ttf'), Buffer.from(p.b64, 'base64'));
  const inside = tmp();
  const css = p.style.replace(/url\(data:font\/ttf;base64,[^)]+\)/, `url(../${outside.split(/[\\/]/).pop()}/secret.ttf)`);
  writeFileSync(join(inside, 'page.html'), `<style>${css}</style><div class="${p.family}">${p.div}</div>`);
  const r = await decodeSource(join(inside, 'page.html'), opts);
  assert.ok(r.unknown > 0, 'font outside the folder must not be read');
});
