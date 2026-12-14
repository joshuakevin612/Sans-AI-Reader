// Reads an HTML page, finds embedded/linked web fonts, decodes cipher fonts, and returns the
// page's readable text with Sans AI blocks turned back into plain text.
import { parse } from 'node-html-parser';
import { inflateSync } from 'node:zlib';
import { decodeFont } from './font-cipher.js';
import { resolveBidi, stripInvisible, isPrivateUse } from './unicode.js';

const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'head', 'title']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'tr', 'table', 'figure', 'figcaption', 'dd', 'dt', 'hr', 'br']);
const MAX_STYLESHEETS = 20;

const firstFamily = (value) => value?.split(',')[0]?.trim().replace(/^['"]|['"]$/g, '');

async function fetchBytes(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return new Uint8Array(await res.arrayBuffer());
}

function dataUrlBytes(url) {
  const m = url.match(/^data:[^,]*?(;base64)?,(.*)$/s);
  if (!m) return null;
  return m[1] ? new Uint8Array(Buffer.from(m[2], 'base64')) : new TextEncoder().encode(decodeURIComponent(m[2]));
}

// WOFF 1.0 → plain sfnt (WOFF2 is not handled; the fallback covers it).
function unwoff(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.getUint32(0) !== 0x774f4646) return bytes;
  const flavor = v.getUint32(4), n = v.getUint16(12);
  const dir = [];
  for (let i = 0; i < n; i++) {
    const at = 44 + i * 20;
    dir.push({ tag: v.getUint32(at), offset: v.getUint32(at + 4), comp: v.getUint32(at + 8), orig: v.getUint32(at + 12), checksum: v.getUint32(at + 16) });
  }
  let size = 12 + n * 16;
  const datas = dir.map((d) => {
    const raw = bytes.subarray(d.offset, d.offset + d.comp);
    const data = d.comp < d.orig ? new Uint8Array(inflateSync(raw)) : raw;
    return data;
  });
  for (const d of datas) size += (d.length + 3) & ~3;
  const out = new Uint8Array(size);
  const o = new DataView(out.buffer);
  o.setUint32(0, flavor); o.setUint16(4, n);
  let pos = 12 + n * 16;
  dir.forEach((d, i) => {
    o.setUint32(12 + i * 16, d.tag); o.setUint32(16 + i * 16, d.checksum); o.setUint32(20 + i * 16, pos); o.setUint32(24 + i * 16, datas[i].length);
    out.set(datas[i], pos);
    pos += (datas[i].length + 3) & ~3;
  });
  return out;
}

function parseCss(css, baseUrl) {
  const faces = [], classFamilies = new Map();
  for (const m of css.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const family = firstFamily(m[1].match(/font-family\s*:\s*([^;]+)/i)?.[1]);
    const urls = [...m[1].matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/g)].map((u) => u[2]);
    if (family && urls.length) faces.push({ family, urls: urls.map((u) => (u.startsWith('data:') || !baseUrl ? u : new URL(u, baseUrl).href)) });
  }
  const noFaces = css.replace(/@font-face\s*\{[^}]*\}/g, '');
  for (const m of noFaces.matchAll(/([^{}@]+)\{([^}]*)\}/g)) {
    const family = firstFamily(m[2].match(/font-family\s*:\s*([^;]+)/i)?.[1]);
    if (!family) continue;
    for (const sel of m[1].split(',')) {
      const cls = sel.trim().match(/^\.([\w-]+)$/)?.[1];
      if (cls) classFamilies.set(cls, family);
    }
  }
  return { faces, classFamilies };
}

/**
 * Decodes an HTML document. Returns { text, blocks, fonts: [...], unknown, confidence }.
 * `references` comes from buildReferences(templates). `baseUrl` resolves linked fonts/CSS.
 */
export async function decodeHtml(html, { references, baseUrl, log = () => {} } = {}) {
  const root = parse(html, { comment: false, blockTextElements: { script: true, style: true, pre: true } });
  let css = root.querySelectorAll('style').map((s) => s.text).join('\n');
  if (baseUrl) {
    const links = root.querySelectorAll('link[rel~="stylesheet"]').slice(0, MAX_STYLESHEETS);
    for (const link of links) {
      try { css += '\n' + new TextDecoder().decode(await fetchBytes(new URL(link.getAttribute('href'), baseUrl).href)); } catch (e) { log(`stylesheet: ${e.message}`); }
    }
  }
  const { faces, classFamilies } = parseCss(css, baseUrl);

  // Decode every font that draws private-use code points.
  const families = new Map();
  const fonts = [];
  for (const face of faces) {
    for (const url of face.urls) {
      let bytes;
      try { bytes = url.startsWith('data:') ? dataUrlBytes(url) : baseUrl ? await fetchBytes(url) : null; } catch (e) { log(`font ${face.family}: ${e.message}`); }
      if (!bytes) continue;
      try {
        const result = decodeFont(unwoff(bytes), references);
        const pua = [...result.map.keys(), ...result.unknown].filter((cp) => typeof cp === 'number' && isPrivateUse(cp)).length;
        if (!pua) break; // an ordinary web font
        families.set(face.family, result);
        fonts.push({ family: face.family, style: result.style, glyphs: result.map.size, unknown: result.unknown.length, confidence: result.confidence });
      } catch (e) { log(`font ${face.family}: ${e.message}`); }
      break;
    }
  }

  const familyOf = (el) => {
    for (let n = el; n && n.tagName !== undefined; n = n.parentNode) {
      const inline = firstFamily(n.getAttribute?.('style')?.match(/font-family\s*:\s*([^;]+)/i)?.[1]);
      if (inline && families.has(inline)) return inline;
      for (const cls of n.classList?.value ?? []) {
        const f = classFamilies.get(cls) ?? (families.has(cls) ? cls : null);
        if (f && families.has(f)) return f;
      }
    }
    return null;
  };

  const only = families.size === 1 ? [...families.keys()][0] : null;
  let unknown = 0, cipherChars = 0;
  const blocks = [];
  const decodeRun = (raw, family) => {
    const visual = stripInvisible(resolveBidi(raw));
    const candidates = family ? [family] : only ? [only] : [...families.keys()];
    let best = null;
    for (const f of candidates) {
      const { map } = families.get(f);
      let miss = 0, out = '';
      for (const ch of visual) {
        const cp = ch.codePointAt(0);
        if (isPrivateUse(cp)) {
          if (map.has(cp)) out += map.get(cp);
          else { miss++; out += '�'; }
        } else out += ch;
      }
      if (!best || miss < best.miss) best = { out, miss };
    }
    if (!best) {
      const n = [...visual].filter((c) => isPrivateUse(c.codePointAt(0))).length;
      return { out: visual, miss: n };
    }
    return best;
  };

  const parts = [];
  const walk = (node, pre) => {
    if (node.nodeType === 3) {
      if (/^\s*<!/.test(node.rawText)) return; // doctype
      const raw = node.text; // entities decoded
      const hasCipher = [...raw].some((c) => isPrivateUse(c.codePointAt(0)) || /[\u202A-\u202E\u2066-\u2069]/.test(c));
      if (hasCipher) {
        const family = familyOf(node.parentNode);
        const { out, miss } = decodeRun(raw, family);
        cipherChars += [...raw].filter((c) => isPrivateUse(c.codePointAt(0))).length;
        unknown += miss;
        blocks.push(out);
        parts.push(out);
      } else parts.push(pre ? raw : raw.replace(/\s+/g, ' '));
      return;
    }
    const tag = node.tagName?.toLowerCase();
    if (tag && SKIP.has(tag)) return;
    const isPre = pre || tag === 'pre' || /white-space\s*:\s*pre/i.test(node.getAttribute?.('style') ?? '');
    const block = tag && BLOCK.has(tag);
    if (block) parts.push('\n');
    for (const child of node.childNodes) walk(child, isPre);
    if (block) parts.push('\n');
  };
  walk(root, false);

  const text = parts.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const confidence = cipherChars ? Math.min(1 - unknown / cipherChars, ...fonts.map((f) => f.confidence)) : 1;
  return { text, blocks, fonts, cipherChars, unknown, confidence };
}
