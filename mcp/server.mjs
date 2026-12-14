#!/usr/bin/env node
// MCP server (stdio). Runs on the user's own machine; their AI app starts it when needed.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { decodeSource } from '../core/decode.js';

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const server = new McpServer({ name: 'anti-sans', version: pkg.version });

server.registerTool(
  'read_sans_ai',
  {
    title: 'Read Sans AI text',
    description:
      'Returns the readable text of ONE document protected with the Sans AI font (text that looks normal to people but comes out as ' +
      'gibberish, private-use symbols, reversed fragments or look-alike letters when copied). Give a URL, a local .html/.pdf path, ' +
      'or the pasted text. Pasted text that contains private-use symbols cannot be decoded without the original page or PDF.',
    inputSchema: {
      source: z.string().optional().describe('URL, or absolute path to a .html/.pdf file'),
      text: z.string().optional().describe('Pasted text, when there is no URL or file'),
      fallback: z.enum(['auto', 'always', 'never']).optional().describe('Also render to images for visual reading (default auto: only when glyph matching is unsure)'),
    },
  },
  async ({ source, text, fallback = 'auto' }) => {
    if (!source && text === undefined) return { isError: true, content: [{ type: 'text', text: 'Give a source (URL or file path) or text.' }] };
    try {
      const r = await decodeSource(source ?? '-', { stdin: text, fallback, ocr: true });
      const content = [{ type: 'text', text: r.text }];
      const meta = {
        sansAI: r.sansAI, kind: r.kind, confidence: r.confidence, unknownCharacters: r.unknown,
        cipherCharacters: r.cipherChars, templatesVersion: r.templates, notes: r.notes,
      };
      content.push({ type: 'text', text: `---\n${JSON.stringify(meta, null, 2)}` });
      if (r.ocrText) content.push({ type: 'text', text: `--- OCR of rendered images ---\n${r.ocrText}` });
      for (const path of (r.images ?? []).slice(0, 4)) {
        content.push({ type: 'image', mimeType: 'image/png', data: (await readFile(path)).toString('base64') });
      }
      return { content };
    } catch (err) {
      return { isError: true, content: [{ type: 'text', text: `anti-sans: ${err.message}` }] };
    }
  },
);

await server.connect(new StdioServerTransport());
