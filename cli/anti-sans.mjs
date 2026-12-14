#!/usr/bin/env node
// anti-sans: print the readable text of one Sans AI-protected document.
import { parseArgs } from 'node:util';
import { decodeSource } from '../core/decode.js';

const HELP = `anti-sans: read text protected with the Sans AI font

usage:
  anti-sans <url | page.html | file.pdf>
  anti-sans -            (reads pasted text from stdin)

options:
  --json                 print the full result (text, confidence, images, notes) as JSON
  --fallback <mode>      auto (default) | always | never: also render to images for visual reading
  --no-ocr               don't OCR the fallback images
  --offline              don't check for new Sans AI templates
  --refresh              check for new Sans AI templates now
  -h, --help
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: 'boolean' },
    fallback: { type: 'string', default: 'auto' },
    'no-ocr': { type: 'boolean' },
    offline: { type: 'boolean' },
    refresh: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (values.help || positionals.length > 1) {
  process.stdout.write(HELP);
  process.exit(values.help ? 0 : 2);
}
const source = positionals[0] ?? '-';
let stdin;
if (source === '-') {
  if (process.stdin.isTTY) { process.stdout.write(HELP); process.exit(2); }
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  stdin = Buffer.concat(chunks).toString('utf8');
}

try {
  const result = await decodeSource(source, {
    stdin,
    fallback: values.fallback,
    ocr: !values['no-ocr'],
    offline: values.offline,
    refresh: values.refresh,
    log: (m) => process.stderr.write(`anti-sans: ${m}\n`),
  });
  if (values.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    process.stdout.write(result.text + '\n');
    const summary = [
      result.cipherChars ? `Sans AI cipher text: ${result.cipherChars} characters` : result.sansAI ? 'Sans AI scrambling removed' : 'no Sans AI text found',
      `confidence ${result.confidence}`,
      result.templates ? `templates v${result.templates}` : 'no templates',
    ];
    process.stderr.write(`\n[anti-sans] ${summary.join(' · ')}\n`);
    for (const n of result.notes) process.stderr.write(`[anti-sans] ${n}\n`);
    for (const img of result.images ?? []) process.stderr.write(`[anti-sans] image: ${img}\n`);
    if (result.ocrText) process.stderr.write(`[anti-sans] OCR of images:\n${result.ocrText}\n`);
  }
} catch (err) {
  process.stderr.write(`anti-sans: ${err.message}\n`);
  process.exit(1);
}
