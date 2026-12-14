// Starts a headless browser using whatever Chromium-family browser is already installed
// (Chrome, Edge), or Playwright's own Chromium if one has been downloaded.
import { chromium } from 'playwright-core';

export async function launchBrowser() {
  const errors = [];
  for (const opts of [{ channel: 'chrome' }, { channel: 'msedge' }, {}]) {
    try {
      return await chromium.launch({ headless: true, ...opts });
    } catch (err) {
      errors.push(`${opts.channel ?? 'playwright chromium'}: ${err.message.split('\n')[0]}`);
    }
  }
  throw new Error(`No Chromium-based browser found. Install Chrome or Edge, or run "npx playwright install chromium".\n${errors.join('\n')}`);
}
