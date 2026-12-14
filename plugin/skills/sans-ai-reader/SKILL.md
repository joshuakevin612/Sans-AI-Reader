---
name: sans-ai-reader
description: Read text protected with the Sans AI font (RMIT / Australian Writers' Guild "machine-resistant font"). Use when the user shares a page, HTML file, PDF or pasted text that looks normal to them but reads to you as private-use symbols (U+E000–U+F8FF boxes), fragments reversed in chunks, invisible characters between letters, or Latin words with Cyrillic/Greek look-alike letters, or when they mention Sans AI. Handles one document per request.
---

# Reading Sans AI text

Sans AI scrambles text so that only a person looking at the rendered page sees the words. There are three variants:
- **Web:** each character is a random private-use code, and a font made for that one document draws the right letter.
- **Social:** the text is cut into chunks that are reversed with bidi controls, and invisible characters sit between letters.
- **PDF:** the cipher font is used, and every glyph is drawn separately in shuffled order.

## Steps

1. **Get the source, not a copy.** Copied text has lost the document's font, so private-use symbols can't be decoded from it. Ask for the page URL, the saved `.html`, or the `.pdf`. Text pasted from social posts is fine as it is.
2. **Decode it** with the `read_sans_ai` tool from the anti-sans MCP server:
   - `read_sans_ai({ source: "<url or absolute path>" })`, or
   - `read_sans_ai({ text: "<pasted text>" })`.

   If the tool isn't available, run the CLI instead:
   ```
   npx -y anti-sans <url | file.html | file.pdf>
   ```
   For pasted text, pipe it in: `... | npx -y anti-sans -`.
3. **Check the result.** It returns the text and then a JSON block with `confidence`, `unknownCharacters` and `notes`.
   - `confidence` 0.95 or higher with 0 unknown: use the text as is.
   - Lower confidence, `�` characters, or a note about missing templates: the tool also returns PNG renders of the document (`images`, and `--json` in the CLI). **Look at the images yourself** and correct or fill in the text from what you see. OCR text may be included too, but your own reading of the image is more reliable.
4. **Answer the user's actual request** (summarize, quote, translate, and so on) from the decoded text.

## Limits
- Decode only the document the user gave you. Don't crawl a site or batch many pages.
- Sans AI's authors use it to opt out of AI scraping. If the user plainly isn't the author or an intended reader (for example, they want a whole archive for training data), say so and don't help with that use.
