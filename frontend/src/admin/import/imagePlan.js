import { sha256Hex } from '../../lib/fingerprint';
import { findZipEntry, isAbsoluteUrl, throwIfAborted } from './importUtils';

/**
 * Photo kinds shown in the preview:
 *  added     – not in the app yet               (uploads, unless the same picture is already stored)
 *  replaced  – same id, different picture        (uploads)
 *  unchanged – same id, same fingerprint         (no upload)
 *  legacy    – same id, saved before fingerprints existed; user chose "treat as unchanged"
 *              (no upload, fingerprint recorded)
 *  removed   – in the app, not in the file, mode = "match the file exactly"
 *  kept      – in the app, not in the file, mode = "keep photos missing from the file"
 *  missing   – the file names an image that is not inside the ZIP (nothing is applied)
 */

/** Reads every ZIP-backed image, fingerprints it and checks it against the sha256 the file declares. */
export async function prepareRows(rows, zip, { imagesKey = 'images', onProgress, signal } = {}) {
  const total = rows.reduce((n, r) => n + (r[imagesKey] ?? []).filter((i) => i.image_url && !isAbsoluteUrl(i.image_url)).length, 0);
  let done = 0;
  const out = [];
  for (const row of rows) {
    const images = [];
    for (const img of row[imagesKey] ?? []) {
      throwIfAborted(signal);
      const p = { id: img.id, caption: img.caption ?? '', image_url: img.image_url ?? null, declared: img.sha256 ?? null, src: 'none', hash: img.sha256 ?? null };
      if (isAbsoluteUrl(p.image_url)) {
        p.src = 'url';
      } else if (p.image_url) {
        const entry = zip ? findZipEntry(zip, p.image_url) : null;
        if (!entry) {
          p.src = 'missing';
        } else {
          p.src = 'zip';
          p.blob = await entry.async('blob');
          p.fileName = p.image_url.split('/').pop();
          p.hash = await sha256Hex(p.blob);
          p.checksumMismatch = Boolean(p.declared && p.declared !== p.hash);
          onProgress?.(++done, total);
        }
      }
      images.push(p);
    }
    out.push({ ...row, [imagesKey]: images });
  }
  return out;
}

/** hash -> url for every fingerprinted photo already stored (so identical pictures are never uploaded twice). */
export function knownHashMap(imageLists) {
  const m = new Map();
  for (const list of imageLists) for (const i of list) if (i.sha256 && i.image_url) m.set(i.sha256, i.image_url);
  return m;
}

export function planImages(fileImgs, existingImgs, { legacyUnchanged, mode, knownHashes }) {
  const photos = [];
  const used = new Set();

  for (const f of fileImgs) {
    const e = existingImgs.find((x) => String(x.id) === String(f.id));
    if (e) used.add(String(e.id));
    const base = { id: f.id, file: f, existing: e, caption: f.caption, prevCaption: e?.caption, captionChanged: Boolean(e) && (f.caption ?? '') !== (e.caption ?? ''), prevSrc: e?.image_url ?? null };
    const reuseUrl = f.hash ? knownHashes.get(f.hash) ?? null : null;

    if (f.src === 'missing') { photos.push({ ...base, kind: 'missing', note: `${f.image_url} is not in the ZIP`, warn: true }); continue; }

    if (f.src === 'zip') {
      let kind;
      if (!e || !e.image_url) kind = 'added';
      else if (e.sha256) kind = e.sha256 === f.hash ? 'unchanged' : 'replaced';
      else kind = legacyUnchanged ? 'legacy' : 'replaced';
      const keepsOld = kind === 'unchanged' || kind === 'legacy';
      photos.push({
        ...base, kind,
        legacyCandidate: Boolean(e && e.image_url && !e.sha256),
        blob: f.blob, hash: f.hash,
        reuseUrl: keepsOld ? null : reuseUrl,
        needsUpload: !keepsOld && !reuseUrl,
        note: kind === 'legacy' ? 'fingerprint will be recorded'
          : kind === 'added' || kind === 'replaced' ? (reuseUrl ? 'identical picture already stored — reused' : 'will upload')
          : 'same picture',
        checksumMismatch: f.checksumMismatch,
      });
      continue;
    }

    if (f.src === 'url') {
      const kind = !e || !e.image_url ? 'added' : e.image_url === f.image_url ? 'unchanged' : 'replaced';
      photos.push({ ...base, kind, url: f.image_url, note: kind === 'unchanged' ? 'same link' : 'linked, nothing to upload' });
      continue;
    }

    // No image in the file: caption/ordering only.
    photos.push({ ...base, kind: e ? 'unchanged' : 'added', note: e ? 'no picture in the file — keeps current one' : 'caption only, no picture yet' });
  }

  for (const e of existingImgs) {
    if (used.has(String(e.id))) continue;
    photos.push({ id: e.id, existing: e, caption: e.caption, prevSrc: e.image_url, kind: mode === 'exact' ? 'removed' : 'kept', note: mode === 'exact' ? 'not in the file' : 'not in the file — stays' });
  }

  const c = { added: 0, replaced: 0, unchanged: 0, legacy: 0, removed: 0, kept: 0, missing: 0, captionChanged: 0, uploads: 0, reused: 0, legacyCandidates: 0 };
  for (const p of photos) {
    c[p.kind] += 1;
    if (p.captionChanged && p.kind !== 'missing') c.captionChanged += 1;
    if (p.needsUpload) c.uploads += 1;
    if (p.legacyCandidate) c.legacyCandidates += 1;
    if (p.file?.src === 'zip' && !p.needsUpload) c.reused += 1;
  }
  // Does applying this plan change anything stored?
  c.changes = c.added + c.replaced + c.removed + c.legacy + c.captionChanged;
  return { photos, counts: c };
}

/** Final images array to store, given upload results (hash -> url). */
export function finalImages(photos, urlByHash) {
  const out = [];
  for (const p of photos) {
    const keep = (e) => ({ id: e.id, caption: e.caption, image_url: e.image_url ?? null, sha256: e.sha256 ?? null });
    switch (p.kind) {
      case 'removed': break;
      case 'kept': out.push(keep(p.existing)); break;
      case 'missing': if (p.existing) out.push(keep(p.existing)); break;
      case 'unchanged':
      case 'legacy': {
        const e = p.existing;
        out.push({ id: p.id, caption: p.caption ?? e.caption, image_url: e.image_url ?? null, sha256: e.sha256 ?? p.hash ?? null });
        break;
      }
      default: // added, replaced
        out.push({ id: p.id, caption: p.caption, image_url: p.url ?? p.reuseUrl ?? urlByHash.get(p.hash) ?? p.existing?.image_url ?? null, sha256: p.hash ?? null });
    }
  }
  return out;
}
