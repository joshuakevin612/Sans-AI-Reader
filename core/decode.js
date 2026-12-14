// Entry point shared by the CLI and the MCP server: decode one document.
import { readFile } from 'node:fs/promises';
import { extname, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getTemplates } from './templates.js';
import { buildReferences } from './font-cipher.js';
import { decodeHtml } from './html.js';
import { decodePdf } from './pdf.js';
import { cleanText, foldConfusables, isPrivateUse } from './unicode.js';
import { renderToImages, ocrImages } from './fallback.js';

let refsPromise = null;
async function references(opts) {
  refsPromise ??= getTemplates(opts).then((t) => ({ version: t?.version ?? null, source: t?.source ?? null, refs: t ? buildReferences(t.fonts) : [] }));
  return refsPromise;
}

const looksLikePdf = (b) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;
const PUA = /[\uE000-\uF8FF]/u;

async function load(source, { stdin }) {
  if (source === '-' || source === undefined) return { kind: 'text', text: stdin ?? '' };
  if (/^https?:\/\//i.test(source)) {
    const res = await fetch(source, { headers: { 'user-agent': 'anti-sans (single-document reader)' } });
    if (!res.ok) throw new Error(`Could not fetch ${source}: HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (looksLikePdf(bytes) || /pdf/i.test(res.headers.get('content-type') ?? '')) return { kind: 'pdf', bytes, url: source };
    return { kind: 'html', html: new TextDecoder().decode(bytes), url: res.url || source };
  }
  const bytes = new Uint8Array(await readFile(source));
  if (looksLikePdf(bytes)) return { kind: 'pdf', bytes };
  const text = new TextDecoder().decode(bytes);
  if (/\.html?$/i.test(extname(source)) || /<(html|body|div|style|p)[\s>]/i.test(text)) return { kind: 'html', html: text, fileUrl: pathToFileURL(resolve(source)).href, localRoot: dirname(resolve(source)) };
  return { kind: 'text', text };
}

/**
 * decodeSource(source, options) → {
 *   text, kind, sansAI, confidence, unknown, templates, fonts, images?, ocrText?, notes[]
 * }
 * source: URL, file path, or '-' with options.stdin set to the pasted text.
 * options: fallback ('auto' | 'always' | 'never'), ocr (bool), offline (bool), refresh (bool), log(fn)
 */
export async function decodeSource(source, { stdin, fallback = 'auto', ocr = true, offline = false, refresh = false, log = () => {} } = {}) {
  const notes = [];
  const input = await load(source, { stdin });
  const tpl = await references({ offline, refresh, log });
  if (!tpl.refs.length) notes.push('Sans AI template fonts are unavailable (offline and nothing cached), so glyph matching is off.');

  let result;
  if (input.kind === 'pdf') {
    result = await decodePdf(input.bytes, { references: tpl.refs });
  } else if (input.kind === 'html') {
    result = await decodeHtml(input.html, { references: tpl.refs, baseUrl: input.url ?? input.fileUrl, localRoot: input.localRoot, log });
    if (!result.cipherChars && input.url && /<script/i.test(input.html)) {
      // The page may build its content with JavaScript; read the rendered DOM instead.
      try {
        const { launchBrowser } = await import('./browser.js');
        const browser = await launchBrowser();
        try {
          const page = await browser.newPage();
          await page.goto(input.url, { waitUntil: 'networkidle', timeout: 45000 });
          const rendered = await page.content();
          const again = await decodeHtml(rendered, { references: tpl.refs, baseUrl: input.url, log });
          if (again.cipherChars) { result = again; input.html = rendered; notes.push('Read the page after running its scripts.'); }
        } finally { await browser.close(); }
      } catch (e) { log(`render: ${e.message}`); }
    }
  } else {
    const cleaned = cleanText(input.text);
    const pua = [...cleaned.text].filter((c) => isPrivateUse(c.codePointAt(0))).length;
    if (pua) notes.push(`${pua} characters are private-use codes that need the document's own font. Pasted text has lost that font: give the page URL, the saved .html, or the PDF instead.`);
    result = { text: cleaned.text, cipherChars: pua, unknown: pua, confidence: pua ? 0 : 1, fonts: [], folded: cleaned.folded, changed: cleaned.text !== input.text };
  }

  // Look-alike folding on the final text (no-op for text that is genuinely non-Latin).
  if (input.kind !== 'text') {
    const f = foldConfusables(result.text);
    result.text = f.text;
    result.folded = f.folded;
  }

  const sansAI = result.cipherChars > 0 || result.changed || result.folded > 0 || /\u202E/.test(input.text ?? input.html ?? '');
  const out = {
    text: result.text,
    kind: input.kind,
    sansAI,
    confidence: Number(result.confidence.toFixed(3)),
    unknown: result.unknown,
    cipherChars: result.cipherChars,
    templates: tpl.version,
    fonts: result.fonts,
    notes,
  };

  const needFallback = fallback === 'always' || (fallback === 'auto' && input.kind !== 'text' && result.cipherChars > 0 && (result.unknown > 0 || result.confidence < 0.9));
  if (needFallback) {
    try {
      const { images } = await renderToImages(input.kind === 'pdf' ? { kind: 'pdf', bytes: input.bytes } : { kind: 'html', html: input.html, url: input.url });
      out.images = images;
      notes.push(fallback === 'always' ? 'The document was also rendered to images.' : 'Some glyphs could not be matched for certain, so the document was also rendered to images. Read them to check or fill in the text.');
      if (ocr) {
        const text = await ocrImages(images).catch((e) => (log(`ocr: ${e.message}`), null));
        if (text) out.ocrText = text;
      }
    } catch (e) {
      notes.push(`Image fallback failed: ${e.message}`);
    }
  }
  if (out.text.includes('�')) notes.push('� marks characters that could not be decoded.');
  return out;
}
