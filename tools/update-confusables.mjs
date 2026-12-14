#!/usr/bin/env node
// Rebuilds core/data/confusables.json from the official Unicode UTS #39 data.
// Keeps only letters from non-Latin scripts whose skeleton is one Latin/ASCII character.
import { writeFile, readFile } from 'node:fs/promises';

const url = 'https://www.unicode.org/Public/security/latest/confusables.txt';
const src = process.argv[2] ? await readFile(process.argv[2], 'utf8') : await (await fetch(url)).text();
const map = {};
for (const line of src.split('\n')) {
  const m = line.match(/^([0-9A-F]+)\s*;\s*([0-9A-F ]+?)\s*;/);
  if (!m) continue;
  const from = String.fromCodePoint(parseInt(m[1], 16));
  const to = m[2].trim().split(/\s+/).map((h) => String.fromCodePoint(parseInt(h, 16))).join('');
  if ([...to].length !== 1) continue;
  if (!/\p{L}/u.test(from) || /\p{Script=Latin}/u.test(from)) continue;
  if (!/^[\p{Script=Latin}0-9]$/u.test(to)) continue;
  map[from] = to;
}
const version = src.match(/Version:\s*([\d.]+)/)?.[1] ?? 'unknown';
await writeFile(new URL('../core/data/confusables.json', import.meta.url), JSON.stringify({ version, map }));
console.log(`confusables ${version}: ${Object.keys(map).length} mappings`);
