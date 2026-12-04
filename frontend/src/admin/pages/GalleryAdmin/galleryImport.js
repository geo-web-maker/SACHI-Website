import JSZip from 'jszip';
import { api } from '../../../lib/api';
import { sha256Hex } from '../../../lib/fingerprint';
import { knownHashMap, planImages } from '../../import/imagePlan';
import { CancelledError, downloadBlob, extFor, isAbsoluteUrl, plural, throwIfAborted, today } from '../../import/importUtils';

/** One section ("Gallery photos") holding every photo decision, in the shape ImportPreviewModal expects. */
export function buildGalleryPlan(fileImages, existing, { legacyUnchanged, mode }) {
  const knownHashes = knownHashMap([existing]);
  const { photos, counts } = planImages(fileImages, existing, { legacyUnchanged, mode, knownHashes });
  const warnings = photos.filter((p) => p.kind === 'missing').map((p) => `${p.caption || p.id}: ${p.note}.`);
  photos.filter((p) => p.checksumMismatch).forEach((p) => warnings.push(`“${p.caption || p.id}”: checksum doesn’t match the sha256 listed in the file. The picture itself will be used.`));
  const errors = [];
  const ids = new Set();
  fileImages.forEach((f, i) => {
    if (f.id != null && f.id !== '') { if (ids.has(String(f.id))) errors.push(`Photo ${i + 1}: id "${f.id}" is used twice`); ids.add(String(f.id)); }
  });

  // Operations the runner performs (one per changed photo).
  const ops = photos.filter((p) => p.kind === 'added' || p.kind === 'replaced' || p.kind === 'legacy' || p.kind === 'removed' || (p.kind === 'unchanged' && p.captionChanged));
  const parts = [];
  if (counts.added) parts.push(`+${plural(counts.added, 'photo')}`);
  if (counts.replaced) parts.push(`${counts.replaced} replaced`);
  if (counts.removed) parts.push(`${counts.removed} removed`);
  if (counts.legacy) parts.push(`${plural(counts.legacy, 'fingerprint')} recorded`);
  const uploadHashes = new Set(ops.filter((p) => p.needsUpload).map((p) => p.hash));

  return {
    errors, warnings, ops, photos, counts,
    importCount: ops.length,
    uploadCount: uploadHashes.size,
    legacyCount: counts.legacyCandidates,
    sections: [{ key: 'gallery', status: ops.length ? 'update' : 'unchanged', title: 'Gallery photos', slug: '', summary: parts.join(' · ') || 'no changes', photos, fieldChanges: [], warnings: [] }],
    chips: [
      { count: counts.added, label: 'photos added', tone: 'added' },
      { count: counts.replaced, label: 'replaced', tone: 'replaced' },
      { count: counts.removed, label: 'removed', tone: 'removed' },
      { count: counts.unchanged, label: 'unchanged', tone: 'info' },
      { count: counts.legacy, label: 'fingerprints recorded', tone: 'info' },
    ],
  };
}

const opLabel = (p) => p.caption || p.existing?.caption || String(p.id);

export async function runGalleryImport({ ops, session, signal, onRow, onTick }) {
  const result = { added: 0, replaced: 0, removed: 0, fingerprints: 0, reused: 0, failed: [], skipped: [] };
  const key = (p) => `${p.kind}:${p.id}`;
  const jobs = new Map();
  for (const p of ops) if (p.needsUpload && !session.urls.has(p.hash)) jobs.set(p.hash, p);
  const start = session.uploaded;
  const totalUploads = jobs.size;
  const tick = (saved) => onTick({ uploaded: session.uploaded - start, totalUploads, saved, totalSaves: ops.length });

  ops.forEach((p) => onRow(key(p), 'waiting', 'Waiting', opLabel(p)));
  const requests = new Map();
  for (const p of jobs.values()) { const r = session.request(p, signal); r.catch(() => {}); requests.set(p.hash, r); }
  tick(0);

  let saved = 0;
  for (const p of ops) {
    const k = key(p);
    if (signal.aborted) { result.skipped.push(k); onRow(k, 'skipped', 'Cancelled'); continue; }
    try {
      let url = p.url ?? p.reuseUrl ?? null;
      if (p.needsUpload) { onRow(k, 'working', 'Uploading…'); url = await (requests.get(p.hash) ?? session.request(p, signal)); }
      throwIfAborted(signal);
      onRow(k, 'working', 'Saving…');
      let detail;
      if (p.kind === 'added') {
        await api.post('/api/admin/gallery', { caption: p.caption || 'Untitled photo', image_url: url, sha256: p.hash ?? null });
        result.added++; detail = 'Added';
      } else if (p.kind === 'replaced') {
        await api.patch(`/api/admin/gallery/${p.existing.id}`, { caption: p.caption, image_url: url, sha256: p.hash ?? null });
        result.replaced++; detail = 'Replaced';
      } else if (p.kind === 'legacy') {
        await api.patch(`/api/admin/gallery/${p.existing.id}`, { sha256: p.hash, ...(p.captionChanged ? { caption: p.caption } : {}) });
        result.fingerprints++; detail = 'Fingerprint recorded';
      } else if (p.kind === 'removed') {
        await api.delete(`/api/admin/gallery/${p.existing.id}`);
        result.removed++; detail = 'Removed';
      } else {
        await api.patch(`/api/admin/gallery/${p.existing.id}`, { caption: p.caption });
        detail = 'Caption updated';
      }
      if (p.file?.src === 'zip' && !p.needsUpload) result.reused++;
      onRow(k, 'done', detail);
      tick(++saved);
    } catch (err) {
      if (err instanceof CancelledError || signal.aborted) { result.skipped.push(k); onRow(k, 'skipped', 'Cancelled'); }
      else { result.failed.push(k); onRow(k, 'failed', err.message || 'Failed'); }
    }
  }
  result.uploaded = session.uploaded - start;
  result.saved = saved;
  return result;
}

export async function exportGalleryZip({ signal, onRow, onTick }) {
  const photos = await api.get('/api/gallery');
  const withImg = photos.filter((p) => p.image_url).length;
  const zip = new JSZip();
  const csv = [['photo_id', 'caption', 'file']];
  const out = [];
  const failures = [];
  let fetched = 0;
  const tick = (packing = 0) => onTick({ fetched, totalPhotos: withImg, written: out.length, totalProgrammes: photos.length, packing });
  photos.forEach((p) => onRow(p.id, 'waiting', 'Waiting', p.caption));
  tick();
  for (const [idx, p] of photos.entries()) {
    throwIfAborted(signal);
    const entry = { id: p.id, caption: p.caption };
    onRow(p.id, 'working', 'Downloading…', p.caption);
    let state = 'done', detail = p.image_url ? 'Saved' : 'No picture';
    if (p.image_url) {
      try {
        if (!isAbsoluteUrl(p.image_url)) throw new Error('not a link');
        const res = await fetch(p.image_url, { signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const path = `images/gallery-${String(idx + 1).padStart(3, '0')}.${extFor(blob, p.image_url)}`;
        zip.file(path, blob, { binary: true });
        entry.image_url = path; entry.sha256 = await sha256Hex(blob);
        csv.push([p.id, p.caption, path]);
        fetched += 1;
      } catch {
        if (signal.aborted) throw new CancelledError();
        entry.image_url = p.image_url; if (p.sha256) entry.sha256 = p.sha256;
        failures.push(p.caption || p.id); csv.push([p.id, p.caption, p.image_url]);
        state = 'failed'; detail = 'Download failed — kept as link';
      }
    } else csv.push([p.id, p.caption, '']);
    out.push(entry);
    onRow(p.id, state, detail, p.caption);
    tick();
  }
  zip.file('gallery.json', JSON.stringify(out, null, 2));
  zip.file('captions.csv', csv.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'));
  const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' }, (m) => { throwIfAborted(signal); tick(Math.round(m.percent)); });
  downloadBlob(blob, `sachi-gallery-${today()}.zip`);
  return { programmes: photos.length, photos: fetched, failures, bytes: blob.size };
}
