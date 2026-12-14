// Generic Unicode clean-up: undoes bidi-override reversal, removes invisible characters,
// and folds look-alike letters from other scripts back to Latin. None of this is specific
// to one Sans AI version; it follows Unicode's own definitions.
import { readFileSync } from 'node:fs';

const CONFUSABLES = JSON.parse(readFileSync(new URL('./data/confusables.json', import.meta.url), 'utf8')).map;
// UTS #39 skeletons fold capital I to lowercase l; keep capitals as capitals.
for (const [from, to] of Object.entries(CONFUSABLES)) if (to === 'l' && /\p{Lu}/u.test(from)) CONFUSABLES[from] = 'I';

const OPEN = { '\u202A': 'LRE', '\u202B': 'RLE', '\u202D': 'LRO', '\u202E': 'RLO', '\u2066': 'LRI', '\u2067': 'RLI', '\u2068': 'FSI' };
const ISOLATES = new Set(['LRI', 'RLI', 'FSI']);
const PDF = '\u202C', PDI = '\u2069';
const MARKS = /[\u200E\u200F\u061C]/gu; // LRM, RLM, ALM

/**
 * Turns text stored in logical order with explicit bidi controls into the order a reader
 * sees it. Only directional *overrides* change the order of letters in Latin-like text
 * (an RLO run is drawn right to left), so those runs are reversed, treating each nested
 * group as one unit. Embeddings and isolates are unwrapped without reordering.
 */
export function resolveBidi(text) {
  if (!/[\u202A-\u202E\u2066-\u2069]/u.test(text)) return text;
  return resolveBidiArray([...text], (c) => c).join('');
}

/** Same as resolveBidi, over an array of units (e.g. characters tagged with their font). */
export function resolveBidiArray(units, charOf) {
  const root = { kind: 'ROOT', items: [] };
  const stack = [root];
  for (const unit of units) {
    const ch = charOf(unit);
    const top = stack.at(-1);
    if (OPEN[ch]) {
      const node = { kind: OPEN[ch], items: [] };
      top.items.push(node);
      stack.push(node);
    } else if (ch === PDF) {
      // PDF closes the innermost embedding/override, but never an isolate.
      if (stack.length > 1 && !ISOLATES.has(top.kind)) stack.pop();
    } else if (ch === PDI) {
      // PDI closes the innermost isolate and anything opened inside it.
      const at = stack.findLastIndex((n) => ISOLATES.has(n.kind));
      if (at > 0) stack.length = at;
    } else {
      top.items.push({ unit });
    }
  }
  const render = (node) => {
    const parts = node.items.map((it) => (it.unit !== undefined ? [it.unit] : render(it)));
    if (node.kind === 'RLO') parts.reverse();
    return parts.flat();
  };
  return render(root);
}

const IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;
const PICTO = /\p{Extended_Pictographic}/u;

/** Removes invisible characters, keeping joiners and selectors that belong to emoji. */
export function stripInvisible(text) {
  const chars = [...text];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (!IGNORABLE.test(ch)) { out += ch; continue; }
    const prev = chars[i - 1] ?? '', next = chars[i + 1] ?? '';
    const emojiJoin = ch === '\u200D' && PICTO.test(prev) && PICTO.test(next);
    const emojiSelector = /[︎️]/u.test(ch) && PICTO.test(prev);
    if (emojiJoin || emojiSelector) out += ch;
  }
  return out.replace(MARKS, '');
}

/**
 * Replaces Cyrillic/Greek/etc. look-alikes with Latin letters, but only when the text is
 * mostly Latin, so genuine Russian or Greek text is left alone.
 */
export function foldConfusables(text) {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (!letters.length) return { text, folded: 0 };
  const latin = letters.filter((c) => /\p{Script=Latin}/u.test(c)).length;
  const foldable = letters.filter((c) => CONFUSABLES[c]).length;
  const ratio = (latin + foldable) / letters.length;
  // Real Cyrillic/Greek prose always contains letters with no Latin look-alike (и, д, λ…),
  // so text made almost entirely of look-alikes is disguised Latin, even when few letters
  // are actually Latin.
  const disguised = ratio >= 0.97 || (ratio >= 0.9 && latin / letters.length >= 0.5);
  if (!disguised) return { text, folded: 0 };
  let folded = 0;
  const out = [...text].map((c) => (CONFUSABLES[c] ? (folded++, CONFUSABLES[c]) : c)).join('');
  return { text: out, folded };
}

/** Full Unicode clean-up. */
export function cleanText(text) {
  const visual = resolveBidi(text);
  const visible = stripInvisible(visual);
  return foldConfusables(visible);
}

export const isPrivateUse = (cp) => (cp >= 0xe000 && cp <= 0xf8ff) || (cp >= 0xf0000 && cp <= 0xffffd) || (cp >= 0x100000 && cp <= 0x10fffd);
