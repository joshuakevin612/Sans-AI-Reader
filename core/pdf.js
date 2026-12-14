// Reads a PDF. Fonts whose ToUnicode map points at private-use code points are decoded by
// glyph shape. Sans AI draws every glyph on its own, in shuffled order, so for pages that use
// such fonts we interpret the page's text operators ourselves and rebuild reading order from
// each glyph's position. Other pages are read with pdf.js.
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRawStream, PDFRef, PDFNumber, PDFStream, decodePDFRawStream } from 'pdf-lib';
import { decodeFont } from './font-cipher.js';
import { isPrivateUse, stripInvisible } from './unicode.js';

const N = (s) => PDFName.of(s);

function makeLookup(doc) {
  return (obj) => (obj instanceof PDFRef ? doc.context.lookup(obj) : obj);
}
const streamBytes = (s) => (s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s?.getContents?.());
const num = (o) => (o instanceof PDFNumber ? o.asNumber() : typeof o?.asNumber === 'function' ? o.asNumber() : Number(o));

// ToUnicode CMap → { map: Map<code, string>, bytes: code length }
function parseToUnicode(text) {
  const map = new Map();
  const toStr = (h) => {
    const units = (h.match(/.{1,4}/g) ?? []).map((x) => parseInt(x, 16));
    return String.fromCharCode(...units);
  };
  let bytes = 1;
  const range = text.match(/begincodespacerange\s*<([0-9a-fA-F]+)>/);
  if (range) bytes = range[1].length / 2;
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(m[1], 16), toStr(m[2]));
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(\[[^\]]*\]|<[0-9a-fA-F]+>)/g)) {
      const lo = parseInt(m[1], 16), hi = parseInt(m[2], 16);
      if (m[3].startsWith('[')) [...m[3].matchAll(/<([0-9a-fA-F]+)>/g)].forEach((d, i) => map.set(lo + i, toStr(d[1])));
      else {
        const hex = m[3].slice(1, -1), base = parseInt(hex, 16);
        for (let c = lo; c <= hi; c++) map.set(c, toStr((base + c - lo).toString(16).padStart(hex.length, '0')));
      }
    }
  }
  return { map, bytes };
}

/** Collects info for one font dictionary: code→unicode, widths, and (for cipher fonts) decoding. */
function readFont(lookup, font, references, cache) {
  const key = font;
  if (cache.has(key)) return cache.get(key);
  const info = { codeBytes: 1, toUnicode: new Map(), width: () => 500, cipher: false };
  const subtype = lookup(font.get(N('Subtype')))?.toString();
  const toUni = lookup(font.get(N('ToUnicode')));
  if (toUni instanceof PDFStream) {
    const parsed = parseToUnicode(new TextDecoder('latin1').decode(streamBytes(toUni)));
    info.toUnicode = parsed.map;
    info.codeBytes = parsed.bytes;
  }
  let descriptor = lookup(font.get(N('FontDescriptor')));
  let cidToGid = null;
  if (subtype === '/Type0') {
    info.codeBytes = 2;
    const cid = lookup(lookup(font.get(N('DescendantFonts')))?.get(0));
    descriptor = lookup(cid?.get(N('FontDescriptor')));
    const c2g = lookup(cid?.get(N('CIDToGIDMap')));
    if (c2g instanceof PDFStream) cidToGid = streamBytes(c2g);
    const dw = cid?.get(N('DW')) ? num(lookup(cid.get(N('DW')))) : 1000;
    const widths = new Map();
    const W = lookup(cid?.get(N('W')));
    if (W instanceof PDFArray) {
      const arr = W.asArray().map(lookup);
      for (let i = 0; i < arr.length;) {
        const first = num(arr[i]);
        if (arr[i + 1] instanceof PDFArray) { arr[i + 1].asArray().forEach((w, k) => widths.set(first + k, num(lookup(w)))); i += 2; }
        else { const last = num(arr[i + 1]), w = num(arr[i + 2]); for (let c = first; c <= last; c++) widths.set(c, w); i += 3; }
      }
    }
    info.width = (code) => widths.get(code) ?? dw;
  } else {
    const first = font.get(N('FirstChar')) ? num(lookup(font.get(N('FirstChar')))) : 0;
    const W = lookup(font.get(N('Widths')));
    const arr = W instanceof PDFArray ? W.asArray().map((w) => num(lookup(w))) : [];
    info.width = (code) => arr[code - first] ?? 500;
  }
  const pua = [...info.toUnicode].filter(([, s]) => [...s].length === 1 && isPrivateUse(s.codePointAt(0)));
  if (pua.length) {
    info.cipher = true;
    const file = descriptor && ['FontFile2', 'FontFile3', 'FontFile'].map((k) => lookup(descriptor.get(N(k)))).find(Boolean);
    const name = font.get(N('BaseFont'))?.toString();
    if (!file) info.result = { name, error: 'font program not embedded', map: new Map(), unknown: pua.map(([, s]) => s.codePointAt(0)), confidence: 0 };
    else {
      const glyphs = pua.map(([code, s]) => ({ key: s.codePointAt(0), gid: cidToGid ? (cidToGid[code * 2] << 8) | cidToGid[code * 2 + 1] : code }));
      try { info.result = { name, ...decodeFont(streamBytes(file), references, { glyphs }) }; }
      catch (e) { info.result = { name, error: e.message, map: new Map(), unknown: glyphs.map((g) => g.key), confidence: 0 }; }
    }
  }
  cache.set(key, info);
  return info;
}

// ---- content stream tokenizer -------------------------------------------------------
function* tokens(bytes) {
  const n = bytes.length;
  let i = 0;
  const ws = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
  const delim = (c) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
  while (i < n) {
    const c = bytes[i];
    if (ws(c)) { i++; continue; }
    if (c === 37) { while (i < n && bytes[i] !== 10 && bytes[i] !== 13) i++; continue; } // comment
    if (c === 40) { // literal string
      const out = [];
      let depth = 1;
      i++;
      while (i < n && depth) {
        let b = bytes[i++];
        if (b === 92) {
          b = bytes[i++];
          const esc = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 }[b];
          if (esc !== undefined) out.push(esc);
          else if (b >= 48 && b <= 55) {
            let v = b - 48;
            for (let k = 0; k < 2 && bytes[i] >= 48 && bytes[i] <= 55; k++) v = v * 8 + bytes[i++] - 48;
            out.push(v & 255);
          } else if (b === 13) { if (bytes[i] === 10) i++; }
          else if (b !== 10) out.push(b);
        } else {
          if (b === 40) depth++;
          else if (b === 41 && --depth === 0) break;
          out.push(b);
        }
      }
      yield { s: Uint8Array.from(out) };
      continue;
    }
    if (c === 60 && bytes[i + 1] === 60) { i += 2; yield { op: '<<' }; continue; }
    if (c === 62 && bytes[i + 1] === 62) { i += 2; yield { op: '>>' }; continue; }
    if (c === 60) { // hex string
      let hex = '';
      i++;
      while (i < n && bytes[i] !== 62) { if (!ws(bytes[i])) hex += String.fromCharCode(bytes[i]); i++; }
      i++;
      if (hex.length % 2) hex += '0';
      yield { s: Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16)) };
      continue;
    }
    if (c === 91) { i++; yield { op: '[' }; continue; }
    if (c === 93) { i++; yield { op: ']' }; continue; }
    if (c === 47) { // name
      let s = '';
      i++;
      while (i < n && !ws(bytes[i]) && !delim(bytes[i])) s += String.fromCharCode(bytes[i++]);
      yield { name: s.replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) };
      continue;
    }
    let s = '';
    while (i < n && !ws(bytes[i]) && !delim(bytes[i])) s += String.fromCharCode(bytes[i++]);
    if (!s) { i++; continue; }
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) { yield { n: parseFloat(s) }; continue; }
    if (s === 'BI') { // inline image: skip to EI
      while (i < n && !(bytes[i] === 69 && bytes[i + 1] === 73 && ws(bytes[i + 2] ?? 32) && ws(bytes[i - 1]))) i++;
      i += 2;
      continue;
    }
    yield { op: s };
  }
}

const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];

/** Interprets text operators and returns positioned glyphs [{str, x, y, size, width}]. */
function runContent(bytes, resources, ctx, ctm0 = [1, 0, 0, 1, 0, 0], depth = 0) {
  const { lookup, references, cache, glyphs } = ctx;
  const fontsDict = lookup(resources?.get(N('Font')));
  const xobjects = lookup(resources?.get(N('XObject')));
  let ctm = ctm0;
  const stack = [];
  let tm = [1, 0, 0, 1, 0, 0], tlm = tm;
  let font = null, fs = 0, tc = 0, tw = 0, th = 1, tl = 0, rise = 0;
  let operands = [];
  // Marked content: /Span << /ActualText (...) >> BDC … EMC says what the enclosed glyphs mean.
  const marked = []; // stack of { actual: string|null, used: bool }
  const utf16 = (bytes) => {
    if (bytes[0] === 0xfe && bytes[1] === 0xff) { let s = ''; for (let i = 2; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]); return s; }
    return String.fromCharCode(...bytes);
  };
  let arrayStack = null;

  const show = (str) => {
    if (!font) return;
    const b = font.codeBytes;
    for (let i = 0; i + b - 1 < str.length; i += b) {
      let code = 0;
      for (let k = 0; k < b; k++) code = code * 256 + str[i + k];
      const w0 = font.width(code) / 1000;
      const trm = mul([fs * th, 0, 0, fs, 0, rise], mul(tm, ctm));
      const size = Math.hypot(trm[2], trm[3]);
      let uni = font.toUnicode.get(code);
      if (uni === undefined) uni = b === 1 ? String.fromCharCode(code) : '';
      const span = marked.findLast((m) => m.actual !== null);
      if (span) { uni = span.used ? '' : span.actual; span.used = true; }
      glyphs.push({ str: uni, x: trm[4], y: trm[5], size, width: w0 * Math.hypot(trm[0], trm[1]) });
      const tx = (w0 * fs + tc + (b === 1 && code === 32 ? tw : 0)) * th;
      tm = mul([1, 0, 0, 1, tx, 0], tm);
    }
  };

  for (const t of tokens(bytes)) {
    if (t.op === '[') { arrayStack = []; continue; }
    if (t.op === ']') { operands.push({ arr: arrayStack }); arrayStack = null; continue; }
    if (arrayStack) { arrayStack.push(t); continue; }
    if (t.op === undefined || t.op === '<<' || t.op === '>>') { operands.push(t); continue; }
    const o = operands;
    const v = (k) => o[o.length - k]?.n ?? 0;
    switch (t.op) {
      case 'q': stack.push(ctm); break;
      case 'Q': ctm = stack.pop() ?? ctm; break;
      case 'cm': ctm = mul([v(6), v(5), v(4), v(3), v(2), v(1)], ctm); break;
      case 'BT': tm = tlm = [1, 0, 0, 1, 0, 0]; break;
      case 'BMC': marked.push({ actual: null }); break;
      case 'BDC': {
        const at = o.findIndex((x) => x.name === 'ActualText');
        marked.push({ actual: at >= 0 && o[at + 1]?.s ? utf16(o[at + 1].s) : null, used: false });
        break;
      }
      case 'EMC': marked.pop(); break;
      case 'Tf': {
        const name = o[o.length - 2]?.name;
        fs = v(1);
        const ref = name && fontsDict instanceof PDFDict ? fontsDict.get(N(name)) : null;
        const dict = lookup(ref);
        font = dict instanceof PDFDict ? readFont(lookup, dict, references, cache) : null;
        break;
      }
      case 'Tc': tc = v(1); break;
      case 'Tw': tw = v(1); break;
      case 'Tz': th = v(1) / 100; break;
      case 'TL': tl = v(1); break;
      case 'Ts': rise = v(1); break;
      case 'Td': tm = tlm = mul([1, 0, 0, 1, v(2), v(1)], tlm); break;
      case 'TD': tl = -v(1); tm = tlm = mul([1, 0, 0, 1, v(2), v(1)], tlm); break;
      case 'Tm': tm = tlm = [v(6), v(5), v(4), v(3), v(2), v(1)]; break;
      case 'T*': tm = tlm = mul([1, 0, 0, 1, 0, -tl], tlm); break;
      case 'Tj': if (o.at(-1)?.s) show(o.at(-1).s); break;
      case "'": tm = tlm = mul([1, 0, 0, 1, 0, -tl], tlm); if (o.at(-1)?.s) show(o.at(-1).s); break;
      case '"': tw = v(3); tc = v(2); tm = tlm = mul([1, 0, 0, 1, 0, -tl], tlm); if (o.at(-1)?.s) show(o.at(-1).s); break;
      case 'TJ':
        for (const el of o.at(-1)?.arr ?? []) {
          if (el.s) show(el.s);
          else if (el.n !== undefined) tm = mul([1, 0, 0, 1, (-el.n / 1000) * fs * th, 0], tm);
        }
        break;
      case 'Do': {
        const name = o.at(-1)?.name;
        const xo = name && xobjects instanceof PDFDict ? lookup(xobjects.get(N(name))) : null;
        if (xo instanceof PDFStream && depth < 6 && lookup(xo.dict.get(N('Subtype')))?.toString() === '/Form') {
          const m = lookup(xo.dict.get(N('Matrix')));
          const matrix = m instanceof PDFArray ? m.asArray().map((x) => num(lookup(x))) : [1, 0, 0, 1, 0, 0];
          const res = lookup(xo.dict.get(N('Resources'))) ?? resources;
          runContent(streamBytes(xo), res, ctx, mul(matrix, ctm), depth + 1);
        }
        break;
      }
      default: break;
    }
    operands = [];
  }
}

/**
 * Groups positioned glyphs into lines, words and columns. Lines are found by baseline; a wide
 * gap that recurs at the same x on many lines marks a column boundary, and columns are then
 * read one after another (left to right), each top to bottom.
 */
function layout(items) {
  const sorted = items.filter((i) => i.str).sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const it of sorted) {
    const line = lines.find((l) => Math.abs(l.y - it.y) < Math.max(1, it.size * 0.45));
    if (line) line.items.push(it);
    else lines.push({ y: it.y, size: it.size, items: [it] });
  }
  lines.sort((a, b) => b.y - a.y);

  // Split each line into segments at wide gaps; build words inside segments.
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    line.segments = [];
    let seg = null, end = null;
    for (const it of line.items) {
      const gap = end === null ? 0 : it.x - end;
      if (!seg || gap > it.size * 2.5) { seg = { x: it.x, text: '' }; line.segments.push(seg); }
      else if (gap > it.size * 0.2 && !seg.text.endsWith(' ') && !it.str.startsWith(' ')) seg.text += ' ';
      seg.text += it.str;
      end = Math.max(end ?? -Infinity, it.x + it.width);
    }
    for (const sg of line.segments) sg.text = sg.text.trimEnd();
  }

  // Column boundaries: starts of later segments that recur on several lines.
  const multi = lines.filter((l) => l.segments.length > 1);
  let bounds = [];
  if (multi.length >= 2 && multi.length >= lines.length * 0.3) {
    const starts = multi.flatMap((l) => l.segments.slice(1).map((sg) => ({ x: sg.x, size: l.size }))).sort((a, b) => a.x - b.x);
    const clusters = [];
    for (const st of starts) {
      const c = clusters.at(-1);
      if (c && st.x - c.max < st.size * 2) { c.max = st.x; c.n++; } else clusters.push({ min: st.x, max: st.x, n: 1 });
    }
    bounds = clusters.filter((c) => c.n >= 2).map((c) => c.min - 1);
  }
  const colOf = (x) => bounds.filter((b) => x >= b).length;

  const out = [];
  for (let col = 0; col <= bounds.length; col++) {
    let prevY = null;
    for (const line of lines) {
      const segs = bounds.length ? line.segments.filter((sg) => colOf(sg.x) === col) : line.segments;
      if (!segs.length) continue;
      if (prevY !== null && prevY - line.y > line.size * 2.2) out.push('');
      out.push(segs.map((sg) => sg.text).join(' '));
      prevY = line.y;
    }
    if (col < bounds.length) out.push('');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Decodes a PDF. Returns { text, pages, fonts, cipherChars, unknown, confidence }. */
export async function decodePdf(bytes, { references } = {}) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const doc = await PDFDocument.load(data.slice(), { ignoreEncryption: true, updateMetadata: false });
  const lookup = makeLookup(doc);
  const cache = new Map();
  const pageTexts = [];
  let cipherChars = 0, unknown = 0;
  let pdfjsDoc = null, task = null;
  try {
    const pages = doc.getPages();
    for (let p = 0; p < pages.length; p++) {
      const page = pages[p];
      const resources = page.node.Resources();
      // Does this page use a cipher font?
      const fontsDict = lookup(resources?.get(N('Font')));
      let usesCipher = false;
      if (fontsDict instanceof PDFDict) for (const [, ref] of fontsDict.entries()) { const d = lookup(ref); if (d instanceof PDFDict && readFont(lookup, d, references, cache).cipher) usesCipher = true; }
      if (usesCipher) {
        const contents = lookup(page.node.get(N('Contents')));
        const streams = contents instanceof PDFArray ? contents.asArray().map(lookup) : [contents];
        const parts = streams.filter(Boolean).map(streamBytes);
        const all = new Uint8Array(parts.reduce((s, b) => s + b.length + 1, 0));
        let at = 0;
        for (const b of parts) { all.set(b, at); at += b.length; all[at++] = 10; }
        const glyphs = [];
        runContent(all, resources, { lookup, references, cache, glyphs });
        const decoded = glyphs.map((g) => {
          let str = '';
          for (const ch of g.str) {
            const cp = ch.codePointAt(0);
            if (!isPrivateUse(cp)) { str += ch; continue; }
            cipherChars++;
            let hit;
            for (const f of cache.values()) if (f.result?.map.has(cp)) { hit = f.result.map.get(cp); break; }
            if (hit === undefined) { unknown++; str += '�'; } else str += hit;
          }
          return { ...g, str: stripInvisible(str) };
        });
        pageTexts.push(layout(decoded));
      } else {
        if (!pdfjsDoc) {
          const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
          task = pdfjs.getDocument({ data: data.slice(), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 });
          pdfjsDoc = await task.promise;
        }
        const pg = await pdfjsDoc.getPage(p + 1);
        const content = await pg.getTextContent();
        pageTexts.push(content.items.map((i) => (i.str ?? '') + (i.hasEOL ? '\n' : '')).join(''));
        pg.cleanup();
      }
    }
  } finally {
    if (task) await task.destroy();
  }
  const fonts = [...cache.values()].filter((f) => f.result).map(({ result: r }) => ({ name: r.name, style: r.style, glyphs: r.map.size, unknown: r.unknown.length, confidence: r.confidence, error: r.error }));
  const confidence = cipherChars ? Math.min(1 - unknown / cipherChars, ...fonts.map((f) => f.confidence)) : 1;
  return { text: pageTexts.join('\n\n'), pages: pageTexts.length, fonts, cipherChars, unknown, confidence };
}
