import JSZip from 'jszip';
import { uploadToCloudinary } from '../../lib/cloudinary';

export const isAbsoluteUrl = (s) => typeof s === 'string' && /^https?:\/\//i.test(s);

export class CancelledError extends Error {
  constructor() { super('Cancelled'); this.name = 'CancelledError'; }
}
export function throwIfAborted(signal) { if (signal?.aborted) throw new CancelledError(); }

export const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new CancelledError()); }, { once: true });
  });

const realEntries = (zip) => Object.values(zip.files).filter((f) => !f.dir && !f.name.startsWith('__MACOSX/') && !/(^|\/)\.DS_Store$/.test(f.name));

/**
 * Reads a .json or .zip import file.
 * ZIP: finds `<jsonName>` (any folder depth, shallowest wins). Returns { rows, zip, fileCount, kind }.
 */
export async function readImportFile(file, jsonName) {
  if (/\.zip$/i.test(file.name)) {
    const zip = await JSZip.loadAsync(file);
    const entries = realEntries(zip);
    const jsonEntry = entries
      .filter((f) => f.name.split('/').pop() === jsonName)
      .sort((a, b) => a.name.split('/').length - b.name.split('/').length)[0];
    if (!jsonEntry) throw new Error(`No ${jsonName} found inside the ZIP.`);
    const rows = unwrapRows(JSON.parse(await jsonEntry.async('string')), jsonName);
    return { rows, zip, fileCount: entries.length, kind: 'ZIP', fileName: file.name };
  }
  const rows = unwrapRows(JSON.parse(await file.text()), jsonName);
  return { rows, zip: null, fileCount: 1, kind: 'JSON', fileName: file.name };
}

function unwrapRows(parsed, jsonName) {
  const key = jsonName.replace('.json', '');
  const rows = Array.isArray(parsed) ? parsed : (parsed[key] ?? parsed.items ?? []);
  if (!rows.length) throw new Error(`${jsonName} contains nothing to import.`);
  return rows;
}

/** Finds a ZIP entry by the path written in the JSON (tolerates a wrapping folder and ./ prefixes). */
export function findZipEntry(zip, path) {
  if (!zip || !path) return null;
  const clean = String(path).replace(/^\.?\//, '');
  return zip.file(clean) ?? realEntries(zip).find((f) => f.name.endsWith('/' + clean)) ?? null;
}

/** Upload with retries (network blips). Cancel aborts the in-flight request. */
export async function uploadWithRetry(file, { signal, retries = 2 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    throwIfAborted(signal);
    try {
      return await uploadToCloudinary(file, { signal });
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') throw new CancelledError();
      lastErr = err;
      if (attempt < retries) await sleep(700 * (attempt + 1), signal);
    }
  }
  throw lastErr;
}

/** Runs `worker(item)` over items with at most `limit` in flight. */
export async function pool(items, limit, worker) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) { const item = items[i++]; await worker(item); }
    })
  );
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const today = () => new Date().toISOString().slice(0, 10);

export function extFor(blob, url = '') {
  const fromType = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/svg+xml': 'svg' }[blob?.type];
  if (fromType) return fromType;
  const m = String(url).split('?')[0].match(/\.([a-z0-9]{2,5})$/i);
  return m ? m[1].toLowerCase() : 'jpg';
}

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
