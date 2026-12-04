import JSZip from 'jszip';
import { api } from '../../../lib/api';
import { sha256Hex } from '../../../lib/fingerprint';
import { knownHashMap, planImages, finalImages } from '../../import/imagePlan';
import { CancelledError, downloadBlob, extFor, isAbsoluteUrl, plural, throwIfAborted, today } from '../../import/importUtils';

const FIELD_LABEL = { title: 'Title', icon: 'Icon', teaser: 'Teaser', body: 'Body' };
const strip = (html) => (html ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const short = (t, n = 70) => (t.length > n ? `${t.slice(0, n)}…` : t);
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

function distance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** Pure: turns the (prepared) file rows + what is stored into a reviewable plan. */
export function buildProgrammePlan(rows, existing, { legacyUnchanged, mode }) {
  const bySlug = new Map(existing.map((p) => [p.slug, p]));
  const knownHashes = knownHashMap(existing.map((p) => p.images ?? []));
  const errors = [];
  const warnings = [];
  const seen = new Set();

  const items = rows.map((row, i) => {
    const slug = String(row.slug ?? '').trim();
    const ex = bySlug.get(slug);
    const label = `Row ${i + 1} (${row.title || slug || '?'})`;
    const eff = { slug, title: row.title ?? ex?.title ?? '', icon: row.icon ?? ex?.icon ?? '', teaser: row.teaser ?? ex?.teaser ?? '', body: row.body ?? ex?.body ?? '' };
    const rowWarnings = [];

    if (!slug) errors.push(`${label}: the slug is missing`);
    else if (seen.has(slug)) errors.push(`${label}: slug "${slug}" appears twice in the file`);
    seen.add(slug);
    if (slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) errors.push(`${label}: slug "${slug}" must be lowercase letters, numbers and hyphens`);
    if (!eff.title) errors.push(`${label}: the title is missing`);
    if (!eff.icon) errors.push(`${label}: the icon is missing`);
    if (!ex && !eff.teaser && !eff.body) errors.push(`${label}: needs a teaser or a body`);

    const ids = new Set();
    for (const img of row.images ?? []) {
      if (img.id == null || img.id === '') errors.push(`${label}: a photo has no id`);
      else if (ids.has(String(img.id))) errors.push(`${label}: photo id "${img.id}" is used twice`);
      ids.add(String(img.id));
    }

    if (!ex) {
      const twin = existing.find((p) => norm(p.title) === norm(eff.title) || distance(p.slug, slug) <= 2);
      if (twin) rowWarnings.push(`This slug is very similar to “${twin.title}” (${twin.slug}). If it is the same programme, correct the slug; otherwise a second programme will be created.`);
    }

    const fieldChanges = ex
      ? Object.keys(FIELD_LABEL).filter((f) => row[f] !== undefined && String(row[f] ?? '').trim() !== String(ex[f] ?? '').trim())
          .map((f) => ({ field: FIELD_LABEL[f], before: short(f === 'icon' || f === 'title' ? ex[f] : strip(ex[f])), after: short(f === 'icon' || f === 'title' ? row[f] : strip(row[f])) }))
      : [];

    // No "images" key at all = leave photos untouched.
    const { photos, counts } = planImages(row.images ?? [], ex?.images ?? [], { legacyUnchanged, mode: row.images === undefined ? 'merge' : mode, knownHashes });
    photos.filter((p) => p.checksumMismatch).forEach((p) => rowWarnings.push(`Photo “${p.caption || p.id}”: checksum doesn’t match the sha256 listed in the file. The picture itself will be used.`));

    const status = !ex ? 'new' : counts.changes === 0 && fieldChanges.length === 0 ? 'unchanged' : 'update';
    const parts = [];
    if (counts.added) parts.push(`+${plural(counts.added, 'photo')}`);
    if (counts.replaced) parts.push(`${counts.replaced} replaced`);
    if (counts.removed) parts.push(`${counts.removed} removed`);
    if (counts.legacy) parts.push(`${plural(counts.legacy, 'fingerprint')} recorded`);
    if (counts.missing) parts.push(`${counts.missing} missing`);
    if (fieldChanges.length) parts.push(plural(fieldChanges.length, 'text change'));
    if (counts.captionChanged && !counts.added && !counts.replaced) parts.push(plural(counts.captionChanged, 'caption change'));

    return { key: slug || `row-${i}`, slug, title: eff.title || '(untitled)', status, effective: eff, photos, counts, fieldChanges, warnings: rowWarnings,
      summary: status === 'unchanged' ? 'no changes' : parts.join(' · ') || (status === 'new' ? 'new programme' : '') };
  });

  items.forEach((it) => it.photos.filter((p) => p.kind === 'missing').forEach((p) => warnings.push(`${it.title}: ${p.note}.`)));
  items.forEach((it) => it.warnings.forEach((w) => warnings.push(`${it.title}: ${w}`)));

  const active = items.filter((i) => i.status !== 'unchanged');
  const sum = (k) => active.reduce((n, i) => n + i.counts[k], 0);
  const uploadHashes = new Set(active.flatMap((i) => i.photos.filter((p) => p.needsUpload).map((p) => p.hash)));

  return {
    items, errors, warnings,
    importCount: active.length,
    uploadCount: uploadHashes.size,
    legacyCount: items.reduce((n, i) => n + i.counts.legacyCandidates, 0),
    chips: [
      { count: items.filter((i) => i.status === 'new').length, label: 'to create', tone: 'new' },
      { count: items.filter((i) => i.status === 'update').length, label: 'to update', tone: 'update' },
      { count: items.filter((i) => i.status === 'unchanged').length, label: 'unchanged', tone: 'info' },
      { count: sum('added'), label: 'photos added', tone: 'added' },
      { count: sum('replaced'), label: 'replaced', tone: 'replaced' },
      { count: sum('removed'), label: 'removed', tone: 'removed' },
      { count: sum('legacy'), label: 'fingerprints recorded', tone: 'info' },
    ],
  };
}

/**
 * Saves programmes one by one. Photos upload in the background (3 at a time) and each programme
 * is saved as soon as its own photos are ready, so both progress bars move independently.
 * onRow(slug, state, detail) — state: waiting | working | done | failed | skipped
 */
export async function runProgrammeImport({ items, session, signal, onRow, onTick }) {
  const result = { created: 0, updated: 0, failed: [], skipped: [], reused: 0, fingerprints: 0 };
  const jobs = new Map();
  for (const it of items) for (const p of it.photos) if (p.needsUpload && !session.urls.has(p.hash)) jobs.set(p.hash, p);
  const startUploaded = session.uploaded;
  const totalUploads = jobs.size;
  const tick = (saved) => onTick({ uploaded: session.uploaded - startUploaded, totalUploads, saved, totalSaves: items.length });

  items.forEach((it) => onRow(it.key, 'waiting', 'Waiting'));
  const requests = new Map();
  for (const p of jobs.values()) {
    const req = session.request(p, signal);
    req.catch(() => {});
    requests.set(p.hash, req);
  }
  tick(0);

  let saved = 0;
  for (const it of items) {
    if (signal.aborted) { result.skipped.push(it.key); onRow(it.key, 'skipped', 'Cancelled'); continue; }
    try {
      const pending = it.photos.filter((p) => p.needsUpload).map((p) => requests.get(p.hash) ?? session.request(p, signal));
      if (pending.length) { onRow(it.key, 'working', `Uploading ${plural(pending.length, 'photo')}…`); await Promise.all(pending); }
      throwIfAborted(signal);
      onRow(it.key, 'working', 'Saving…');
      const { effective: e } = it;
      const res = await api.post('/api/admin/programmes/import-row', {
        slug: e.slug, icon: e.icon, title: e.title, teaser: e.teaser, body: e.body, images: finalImages(it.photos, session.urls),
      });
      if (res.status === 'created') result.created++; else result.updated++;
      result.reused += it.counts.reused;
      result.fingerprints += it.counts.legacy;
      onRow(it.key, 'done', res.status === 'created' ? 'Created' : 'Updated');
      tick(++saved);
    } catch (err) {
      if (err instanceof CancelledError || signal.aborted) { result.skipped.push(it.key); onRow(it.key, 'skipped', 'Cancelled'); }
      else { result.failed.push(it.key); onRow(it.key, 'failed', err.message || 'Failed'); }
    }
  }
  result.uploaded = session.uploaded - startUploaded;
  return result;
}

/** Builds sachi-programmes-<date>.zip: programmes.json + captions.csv + images/ (same layout the importer reads). */
export async function exportProgrammesZip({ signal, onRow, onTick }) {
  const programmes = await api.get('/api/programmes');
  const totalPhotos = programmes.reduce((n, p) => n + p.images.filter((i) => i.image_url).length, 0);
  const zip = new JSZip();
  const csv = [['programme_slug', 'photo_id', 'caption', 'file']];
  const out = [];
  const failures = [];
  let fetched = 0;
  let written = 0;
  const tick = (packing = 0) => onTick({ fetched, totalPhotos, written, totalProgrammes: programmes.length, packing });

  programmes.forEach((p) => onRow(p.slug, 'waiting', 'Waiting', p.title));
  tick();
  for (const p of programmes) {
    throwIfAborted(signal);
    onRow(p.slug, 'working', `${plural(p.images.length, 'photo')}…`, p.title);
    const images = [];
    for (const [idx, img] of p.images.entries()) {
      const entry = { id: img.id, caption: img.caption };
      if (img.image_url) {
        try {
          if (!isAbsoluteUrl(img.image_url)) throw new Error('not a link');
          const res = await fetch(img.image_url, { signal });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const blob = await res.blob();
          const path = `images/${p.slug}-${String(idx + 1).padStart(2, '0')}.${extFor(blob, img.image_url)}`;
          zip.file(path, blob, { binary: true });
          entry.image_url = path;
          entry.sha256 = await sha256Hex(blob);
          csv.push([p.slug, img.id, img.caption, path]);
          fetched += 1;
        } catch {
          if (signal.aborted) throw new CancelledError();
          // Keep the link so the export is still complete; the importer treats absolute URLs as "already hosted".
          entry.image_url = img.image_url;
          if (img.sha256) entry.sha256 = img.sha256;
          failures.push(`${p.title}: ${img.caption || img.id}`);
          csv.push([p.slug, img.id, img.caption, img.image_url]);
        }
        tick();
      } else {
        csv.push([p.slug, img.id, img.caption, '']);
      }
      images.push(entry);
    }
    out.push({ slug: p.slug, icon: p.icon, title: p.title, teaser: p.teaser, body: p.body, images });
    const bad = failures.filter((f) => f.startsWith(`${p.title}:`)).length;
    written += 1;
    onRow(p.slug, bad ? 'failed' : 'done', bad ? `${plural(bad, 'photo')} kept as links (download failed)` : `${plural(p.images.length, 'photo')}`, p.title);
    tick();
  }

  zip.file('programmes.json', JSON.stringify(out, null, 2));
  zip.file('captions.csv', csv.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'));
  const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' }, (m) => { throwIfAborted(signal); tick(Math.round(m.percent)); });
  downloadBlob(blob, `sachi-programmes-${today()}.zip`);
  return { programmes: programmes.length, photos: fetched, failures, bytes: blob.size };
}
