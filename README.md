# anti-sans

Lets your AI assistant read text protected with **Sans AI**, the "machine-resistant font" released in December 2026 by RMIT University, TBWA\Australia and the Australian Writers' Guild. People see normal text. An AI reading the page, the copied text or the PDF gets private-use symbols, reversed fragments and invisible characters. anti-sans turns **one document at a time** back into plain text.

![Real Sans AI output: what a person sees, what an AI gets, and what anti-sans recovers](docs/demo.gif)

Everything runs on your own computer. There's no server, account or API key.

## Install

**Claude Code** (plugin: the skill plus the MCP tool)
```
/plugin marketplace add joshuakevin612/Sans-AI-Reader
/plugin install anti-sans@anti-sans
```

**Claude Desktop, Cursor, or any MCP client.** Add this to the client's MCP config (for Claude Desktop, `claude_desktop_config.json`):
```json
{
  "mcpServers": {
    "anti-sans": { "command": "npx", "args": ["-y", "--package=github:joshuakevin612/Sans-AI-Reader", "anti-sans-mcp"] }
  }
}
```
Then ask: *"Read this Sans AI page: https://…"*. The AI calls `read_sans_ai`.

**Command line**
```
npm install -g github:joshuakevin612/Sans-AI-Reader   # once
anti-sans https://example.com/protected-post
anti-sans essay.pdf
anti-sans page.html --json
pbpaste | anti-sans -        # text pasted from a social post
```

You need Node 20 or newer. The image fallback also uses Chrome or Edge if you have one installed, otherwise run `npx playwright install chromium`.

## What it handles

| Sans AI mode | What the protection does | How anti-sans undoes it |
|---|---|---|
| Web snippet | Each character becomes a random private-use code, drawn by a font made for that one document. Chunks are reversed with bidi overrides, with zero-width characters between letters. | Resolves the bidi controls, removes invisible characters, and identifies each glyph by its **shape**, compared with the Sans AI template fonts. |
| Social | Chunks reversed with RLO, zero-width characters between letters. Older versions also used Cyrillic/Greek look-alike letters. | Generic Unicode bidi and Default_Ignorable cleanup, plus Unicode's UTS #39 confusables table. |
| PDF | The cipher font is embedded, and every glyph is drawn separately in shuffled order. | Decodes the embedded font, then rebuilds reading order from each glyph's position. |

Text copied out of a web page has lost its font, so private-use codes can't be decoded from the copy alone. Give the URL, the saved `.html`, or the PDF instead.

## Keeping up with Sans AI updates (no manual work)
- **Templates update themselves.** The glyph shapes come from the public Sans AI extension package. anti-sans checks for a new version at most once a day, downloads the templates, and caches them in `~/.anti-sans`. None of them are bundled or hand-maintained.
- **Nothing is version-specific.** Bidi handling, invisible-character removal and look-alike folding follow Unicode's own definitions, not a list of Sans AI's current tricks.
- **There's an image fallback.** If glyph matching is unsure, or templates aren't available, the document is rendered as a person sees it and saved as PNGs. Vision-capable assistants read the images directly, and they're also OCR'd. Sans AI's own documentation says screenshots stay readable.
- **A daily canary runs on GitHub.** `.github/workflows/auto-update.yml` notices a new Sans AI version, regenerates real samples with that version's own encoder in a sandboxed headless browser, and runs the tests. It publishes a patch release if they pass and opens an issue if they don't. It's free on GitHub Actions for public repos. Publishing to npm is optional and needs an `NPM_TOKEN` secret; without it, installs come straight from this GitHub repo.

## Please read
Writers use Sans AI to keep their work out of AI training scrapers. This tool is for reading **a document you were given or are reading anyway**: accessibility (Sans AI doesn't work with screen readers), quoting, translating, or asking your assistant about it. It deliberately has no crawling or batch mode. Respect the author's wishes about reuse. Laws on getting around technical protection measures differ by country, so it's your responsibility to check what applies to you.

## Development
```
npm install
npm test                                   # decodes every sample in samples/*/ against ground truth
node tools/make-fixtures.mjs               # synthetic test documents (needs Python + fontTools; samples/ is not committed)
node tools/gen-samples.mjs --out samples/real   # real samples from the current extension
node tools/update-confusables.mjs          # refresh Unicode confusables data
node tools/demo/server.mjs                 # local demo page (http://127.0.0.1:5179): paste Sans AI output, see it decoded
```
Layout: `core/` (decoder), `cli/`, `mcp/`, `plugin/` (Claude Code plugin + skill), `tools/`, `tests/`. `research/FINDINGS.md` describes the Sans AI v6.0.0 format.
