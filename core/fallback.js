// Fallback that needs no knowledge of the encoding: draw the document the way a person sees
// it (with its own fonts) and save PNGs. A vision-capable AI can read those directly, or
// tesseract.js can OCR them. Sans AI itself says screenshots stay readable.
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { launchBrowser } from './browser.js';
import { cacheDir } from './templates.js';

const require = createRequire(import.meta.url);

/** input: {kind:'html', html, url?} | {kind:'pdf', bytes}. Returns { images: [path] }. */
export async function renderToImages(input, { maxPages = 10 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'anti-sans-'));
  const browser = await launchBrowser();
  const images = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 1200 }, deviceScaleFactor: 2 });
    if (input.kind === 'html') {
      if (input.url) await page.goto(input.url, { waitUntil: 'networkidle', timeout: 45000 });
      else await page.setContent(input.html, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      // Prefer just the Sans AI blocks: elements whose text is mostly private-use code points.
      const handles = await page.$$eval('body *', (els) => els
        .map((el, i) => ({ i, own: [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join('') }))
        .filter(({ own }) => /[\uE000-\uF8FF]/.test(own))
        .map(({ i }) => i));
      const all = await page.$$('body *');
      for (const i of handles.slice(0, 20)) {
        const file = join(dir, `block-${images.length + 1}.png`);
        await all[i].screenshot({ path: file });
        images.push(file);
      }
      if (!images.length) {
        const file = join(dir, 'page.png');
        await page.screenshot({ path: file, fullPage: true });
        images.push(file);
      }
    } else {
      // Render PDF pages with pdf.js inside the headless browser.
      const pdfDir = dirname(require.resolve('pdfjs-dist/package.json'));
      await page.route('https://render.local/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0"></body>' });
        if (path === '/doc.pdf') return route.fulfill({ contentType: 'application/pdf', body: Buffer.from(input.bytes) });
        if (path.startsWith('/pdfjs/')) return route.fulfill({ contentType: 'text/javascript', body: await readFile(join(pdfDir, 'build', path.slice(7))) });
        return route.abort();
      });
      await page.goto('https://render.local/');
      const count = await page.evaluate(async (maxPages) => {
        const pdfjs = await import('https://render.local/pdfjs/pdf.min.mjs');
        pdfjs.GlobalWorkerOptions.workerSrc = 'https://render.local/pdfjs/pdf.worker.min.mjs';
        const doc = await pdfjs.getDocument({ url: 'https://render.local/doc.pdf' }).promise;
        const n = Math.min(doc.numPages, maxPages);
        for (let p = 1; p <= n; p++) {
          const pg = await doc.getPage(p);
          const vp = pg.getViewport({ scale: 2 });
          const canvas = Object.assign(document.createElement('canvas'), { width: vp.width, height: vp.height, id: `p${p}` });
          document.body.append(canvas);
          await pg.render({ canvasContext: canvas.getContext('2d'), viewport: vp, canvas }).promise;
        }
        return n;
      }, maxPages);
      for (let p = 1; p <= count; p++) {
        const file = join(dir, `page-${p}.png`);
        await (await page.$(`#p${p}`)).screenshot({ path: file });
        images.push(file);
      }
    }
  } finally {
    await browser.close();
  }
  return { images, dir };
}

/** OCR with tesseract.js if it is installed. Returns text or null. */
export async function ocrImages(images) {
  let Tesseract;
  try { Tesseract = (await import('tesseract.js')).default; } catch { return null; }
  const cachePath = join(cacheDir(), 'tesseract');
  await mkdir(cachePath, { recursive: true });
  const worker = await Tesseract.createWorker('eng', 1, { cachePath });
  try {
    const out = [];
    for (const img of images) out.push((await worker.recognize(img)).data.text.trim());
    return out.join('\n\n');
  } finally {
    await worker.terminate();
  }
}

export async function saveText(text, name = 'decoded.txt') {
  const dir = await mkdtemp(join(tmpdir(), 'anti-sans-'));
  const file = join(dir, name);
  await writeFile(file, text);
  return file;
}
