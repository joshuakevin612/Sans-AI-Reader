// Fetches the Sans AI template fonts from the latest public extension package, caching
// them per version. Nothing here is hard-coded to a version: when Sans AI ships an update,
// the next run (at most once a day) picks up its new templates.
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';

export const EXTENSION_ID = 'deppnpihfgjhhfenghjjnjojemlhlnaj';
const CRX_URL = `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=140.0&acceptformat=crx3&x=id%3D${EXTENSION_ID}%26uc`;
const DAY = 24 * 60 * 60 * 1000;

export const cacheDir = () => process.env.ANTI_SANS_CACHE || join(homedir(), '.anti-sans');

export async function fetchCrx() {
  const res = await fetch(CRX_URL, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Could not download the Sans AI extension (HTTP ${res.status})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { bytes, version: unpackCrx(bytes).version };
}

// CRX3: "Cr24", format version, header length, header, then a normal zip.
export function unpackCrx(bytes) {
  let zip = bytes;
  if (bytes[0] === 0x43 && bytes[1] === 0x72 && bytes[2] === 0x32 && bytes[3] === 0x34) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const format = view.getUint32(4, true);
    const start = format === 3 ? 12 + view.getUint32(8, true) : 16 + view.getUint32(8, true) + view.getUint32(12, true);
    zip = bytes.subarray(start);
  }
  const files = unzipSync(zip);
  const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
  return { files, version: manifest.version };
}

const isFont = (name) => /\.(ttf|otf|woff2?)$/i.test(name);

// A template font is one that draws ordinary letters and digits through a normal cmap.
// The cipher fonts it produces only map private-use code points, and brand/standard
// fonts are skipped by name.
function templateCandidates(files) {
  return Object.keys(files).filter((n) => isFont(n) && !/standard_fonts\/|brand\//i.test(n));
}

async function readState() {
  try { return JSON.parse(await readFile(join(cacheDir(), 'state.json'), 'utf8')); } catch { return {}; }
}
async function writeState(state) {
  await mkdir(cacheDir(), { recursive: true });
  await writeFile(join(cacheDir(), 'state.json'), JSON.stringify(state, null, 2));
}

async function cachedVersions() {
  const dir = join(cacheDir(), 'templates');
  if (!existsSync(dir)) return [];
  const names = await readdir(dir);
  return names.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
}

async function loadVersion(version) {
  const dir = join(cacheDir(), 'templates', version);
  const names = (await readdir(dir)).filter(isFont);
  return Promise.all(names.map(async (name) => ({ name, bytes: new Uint8Array(await readFile(join(dir, name))) })));
}

/**
 * Returns { version, fonts: [{name, bytes}], source } or null when no templates can be had.
 * Options: refresh (force a version check), offline (never touch the network).
 */
export async function getTemplates({ refresh = false, offline = false, log = () => {} } = {}) {
  const state = await readState();
  const versions = await cachedVersions();
  const stale = !state.checkedAt || Date.now() - state.checkedAt > DAY;
  if (!offline && (refresh || stale || versions.length === 0)) {
    try {
      const { bytes, version } = await fetchCrx();
      if (!versions.includes(version)) {
        const { files } = unpackCrx(bytes);
        const dir = join(cacheDir(), 'templates', version);
        await mkdir(dir, { recursive: true });
        for (const name of templateCandidates(files)) await writeFile(join(dir, name.split('/').pop()), files[name]);
        log(`Fetched Sans AI ${version} templates`);
      }
      await writeState({ ...state, checkedAt: Date.now(), latest: version });
      return { version, fonts: await loadVersion(version), source: 'network' };
    } catch (err) {
      log(`Template update failed: ${err.message}`);
    }
  }
  const pick = state.latest && versions.includes(state.latest) ? state.latest : versions[0];
  if (!pick) return null;
  return { version: pick, fonts: await loadVersion(pick), source: 'cache' };
}
