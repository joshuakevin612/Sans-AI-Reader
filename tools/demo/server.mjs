#!/usr/bin/env node
// Local demo: paste a Sans AI snippet (web code or social text) and see what a reader sees,
// what a scraper gets, and what anti-sans recovers. Listens on 127.0.0.1 only.
//   node tools/demo/server.mjs [port=5179]
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeSource } from '../../core/decode.js';

const port = Number(process.argv[2] ?? 5179);
const page = await readFile(new URL('./index.html', import.meta.url));

createServer(async (req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(page);
  }
  if (req.method === 'POST' && req.url === '/decode') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const input = Buffer.concat(chunks).toString('utf8');
    try {
      const isHtml = /<(style|div|span|p)[\s>]/i.test(input);
      let result;
      if (isHtml) {
        const dir = await mkdtemp(join(tmpdir(), 'anti-sans-demo-'));
        const file = join(dir, 'snippet.html');
        await writeFile(file, input);
        result = await decodeSource(file, { fallback: 'never' });
      } else {
        result = await decodeSource('-', { stdin: input, fallback: 'never' });
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(result));
    } catch (e) {
      res.writeHead(500, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: e.message }));
    }
  }
  res.writeHead(404).end();
}).listen(port, '127.0.0.1', () => console.log(`anti-sans demo on http://127.0.0.1:${port}`));
