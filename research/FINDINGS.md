# How Sans AI v6.0.0 encodes text

Source: the public extension package (Chrome Web Store id `deppnpihfgjhhfenghjjnjojemlhlnaj`, v6.0.0, 1.8 MiB), unpacked to `research/crx/unpacked/`. Its code is not minified.

## Template fonts
- `fonts/cipher-template.ttf` (regular), `cipher-template-sans.ttf`, `cipher-template-italic.ttf`.
- Glyph 0 is notdef, glyph 1 is space, and glyph `i+2` draws `FONT_CHARACTERS[i]`. That list (~330 characters: ASCII printable, Latin-1, Latin Extended-A, a few Ḏ Ḻ Ṉ Ṟ Ṯ, dashes, quotes, bullet, ellipsis, €) lives in `background.js`, not in the font.

## Web mode (`combineWithTemplate`)
1. `perturb(text, {homoglyphs:false})`:
   - Runs of "swappable" characters are cut into 2–4 character chunks. Each chunk is written in reverse inside `U+2066 U+202E … U+202C U+2069` (LRI RLO … PDF PDI). Mirrored brackets are never placed in chunks.
   - 1–3 zero-width characters (U+200C, U+200D, U+2060, U+2063, U+034F) go between adjacent simple characters.
2. `remapFont`: each FONT_CHARACTER gets a random unique PUA code point in U+E000–U+F8FF.
   - With a "variation code" (24 characters, xoshiro128-style PRNG), the mapping is deterministic, so many documents can share one.
3. `buildCipherFont`:
   - Glyph order is **shuffled**, so the glyph id doesn't reveal the letter.
   - Every contour is jittered by ±2 font units. Each segment has a 35% chance of being split at its midpoint, the contour start point is rotated, and contour order is shuffled.
   - Advances are kept. Invisible code points (U+034F, U+200B–U+200F, …) map to an empty glyph.
   - The other tables are copied from the template, so don't trust `post` glyph names.
4. Output is `<style>@font-face{font-family:SansAI<hex>;src:url(data:font/ttf;base64,…)}</style><div class="SansAI…">…</div>`.

## Social mode
`perturb` only: bidi chunk reversal plus zero-width characters, with no font and no homoglyphs in v6. The Cyrillic/Greek homoglyph table still exists in the code (`CODEPOINTS`) but is turned off. The decoder still folds confusables in case it's turned back on.

## PDF mode (`protectPdf`, in pdf.js)
- Text is pulled out with pdf.js, then redrawn with pdf-lib using the PUA cipher font, embedded as a fontkit subset.
- Each glyph is drawn **one by one with its own text matrix**, in **shuffled order**. Spaces aren't drawn. Unsupported characters fall back to Courier.
- Metadata and Info are removed.
- To decode: map each glyph through its font, then rebuild reading order from positions (group into lines by y, sort by x, infer spaces from gaps).

## Decode strategy that survives changes
- Undo Unicode tricks generically: resolve bidi overrides, drop Default_Ignorable code points, fold confusables.
- Identify cipher glyphs by **rasterized shape** compared against the template glyphs. Jitter of ±2/1000 em and midpoint splits barely change the rendered shape.
- Fetch templates **and** FONT_CHARACTERS from the latest CRX automatically: match the template glyph id to the character order parsed from `background.js`. If that parse fails, fall back to OCR of the rendered template glyph.

## Changes in v6.2.0
- The templates have more characters (556), some drawn with the same outline as a common one (`‚`/`,`, `Ɪ`/`I`, `ǃ`/`!`, `∕`/`/`). Shape alone can't tell them apart, so the decoder returns the lowest code point.
- Web snippets start with a visually hidden `<p class="sr-only">` note for screen readers. The decoder skips it, since it isn't seen on the page.
