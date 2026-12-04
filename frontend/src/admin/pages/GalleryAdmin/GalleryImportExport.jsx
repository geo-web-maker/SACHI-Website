import { useMemo, useRef, useState } from 'react';
import { api } from '../../../lib/api';
import ImportProgressModal from '../../import/ImportProgressModal';
import ImportPreviewModal from '../../import/ImportPreviewModal';
import { prepareRows } from '../../import/imagePlan';
import { createUploadSession } from '../../import/uploadSession';
import { CancelledError, plural, readImportFile } from '../../import/importUtils';
import { buildGalleryPlan, exportGalleryZip, runGalleryImport } from './galleryImport';

const IDLE = 'idle', READING = 'reading', PREVIEW = 'preview', RUNNING = 'running', DONE = 'done', EXPORTING = 'exporting', EXPORTED = 'exported', ERROR = 'error';
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

/**
 * Export / Import buttons + every modal of the flow:
 *   export:  exporting → exported
 *   import:  reading → preview → running → done   (cancel / retry available)
 */
export default function GalleryImportExport({ photos, canEdit, onChanged }) {
  const fileRef = useRef(null);
  const abortRef = useRef(null);
  const sessionRef = useRef(null);

  const [phase, setPhase] = useState(IDLE);
  const [error, setError] = useState('');
  const [source, setSource] = useState(null);             // { rows (prepared), fileInfo }
  const [legacyUnchanged, setLegacyUnchanged] = useState(false);
  const [mode, setMode] = useState('merge');
  const [read, setRead] = useState({ done: 0, total: 0 });
  const [rows, setRows] = useState({});                   // key -> { label, state, detail }
  const [order, setOrder] = useState([]);
  const [tick, setTick] = useState({ uploaded: 0, totalUploads: 0, saved: 0, totalSaves: 0 });
  const [result, setResult] = useState(null);
  const [exportTick, setExportTick] = useState({ fetched: 0, totalPhotos: 0, written: 0, totalProgrammes: 0, packing: 0 });
  const [exportResult, setExportResult] = useState(null);

  const plan = useMemo(
    () => (source ? buildGalleryPlan(source.rows[0].images, photos, { legacyUnchanged, mode }) : null),
    [source, photos, legacyUnchanged, mode]
  );

  const newAbort = () => { abortRef.current = new AbortController(); return abortRef.current.signal; };
  const reset = () => { setPhase(IDLE); setSource(null); setResult(null); setExportResult(null); setRows({}); setOrder([]); setError(''); setLegacyUnchanged(false); setMode('merge'); };
  const cancel = () => abortRef.current?.abort();

  // ── Export ────────────────────────────────────────────────────────────
  async function startExport() {
    const signal = newAbort();
    setRows({}); setOrder([]); setExportResult(null); setPhase(EXPORTING);
    try {
      const res = await exportGalleryZip({
        signal,
        onRow: (key, state, detail, label) => {
          setOrder((o) => (o.includes(key) ? o : [...o, key]));
          setRows((r) => ({ ...r, [key]: { label: label ?? r[key]?.label ?? key, state, detail } }));
        },
        onTick: setExportTick,
      });
      setExportResult(res); setPhase(EXPORTED);
    } catch (err) {
      if (err instanceof CancelledError || signal.aborted) return reset();
      setError(err.message || 'Export failed'); setPhase(ERROR);
    }
  }

  // ── Import: read the file, fingerprint photos, show the preview ──────
  async function onFile(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const signal = newAbort();
    setRead({ done: 0, total: 0 }); setPhase(READING);
    try {
      const parsed = await readImportFile(file, 'gallery.json');
      const prepared = await prepareRows([{ images: parsed.rows }], parsed.zip, { signal, onProgress: (done, total) => setRead({ done, total }) });
      setSource({ rows: prepared, fileInfo: { fileName: parsed.fileName, kind: parsed.kind, fileCount: parsed.fileCount } });
      sessionRef.current = createUploadSession({ onChange: () => {} });
      setPhase(PREVIEW);
    } catch (err) {
      if (err instanceof CancelledError || signal.aborted) return reset();
      setError(err.message || 'Could not read the file.'); setPhase(ERROR);
    }
  }

  // ── Import: run (also used by "Retry not saved") ─────────────────────
  async function run(ops, { resume = false } = {}) {
    const signal = newAbort();
    setRows((r) => (resume ? r : {})); if (!resume) setOrder([]);
    setPhase(RUNNING);
    const res = await runGalleryImport({
      ops, session: sessionRef.current, signal,
      onRow: (key, state, detail, label) => {
        setOrder((o) => (o.includes(key) ? o : [...o, key]));
        setRows((r) => ({ ...r, [key]: { label: label ?? r[key]?.label ?? key, state, detail } }));
      },
      onTick: setTick,
    });
    setResult((prev) => (resume && prev
      ? { ...res, total: prev.total, added: prev.added + res.added, replaced: prev.replaced + res.replaced, removed: prev.removed + res.removed, saved: prev.saved + res.saved, reused: prev.reused + res.reused, fingerprints: prev.fingerprints + res.fingerprints, uploaded: prev.uploaded + res.uploaded, cancelled: signal.aborted }
      : { ...res, total: ops.length, cancelled: signal.aborted }));
    setPhase(DONE);
    api.get('/api/gallery').then(onChanged).catch(() => {});
  }
  const confirmImport = () => run(plan.ops);
  const retryFailed = () => run(plan.ops.filter((p) => { const k = `${p.kind}:${p.id}`; return result.failed.includes(k) || result.skipped.includes(k); }), { resume: true });

  // ── Render ───────────────────────────────────────────────────────────
  const rowList = order.map((k) => ({ key: k, ...rows[k] }));

  return (
    <>
      <input ref={fileRef} type="file" accept=".json,.zip,application/json,application/zip" hidden onChange={onFile} />
      <button className="a-btn" onClick={startExport} title="Download the gallery and its photos as a ZIP">↓ Export</button>
      {canEdit && <button className="a-btn" onClick={() => fileRef.current?.click()} title="Import photos from a ZIP or JSON file">↑ Import</button>}

      {phase === READING && (
        <ImportProgressModal title="Reading file…" percent={pct(read.done, read.total)}
          bars={read.total ? [{ label: 'Photos checked', done: read.done, total: read.total }] : []}
          message={read.total ? 'Fingerprinting photos so identical ones are never uploaded twice.' : 'Opening the file…'}
          actions={<button className="a-btn" onClick={cancel}>Cancel</button>} onClose={cancel} />
      )}

      {phase === PREVIEW && plan && (
        <ImportPreviewModal
          noun="photo" title={`Import preview — ${plural(plan.photos.length, 'photo')}`} importLabel={`Apply ${plural(plan.importCount, 'change')}`} modeTitle="When the gallery already has photos"
          fileInfo={source.fileInfo} chips={plan.chips} sections={plan.sections} errors={plan.errors} warnings={plan.warnings}
          legacyCount={plan.legacyCount} legacyUnchanged={legacyUnchanged} onLegacy={setLegacyUnchanged}
          mode={mode} onMode={setMode} uploadCount={plan.uploadCount} importCount={plan.importCount}
          onCancel={reset} onConfirm={confirmImport}
        />
      )}

      {phase === RUNNING && (
        <ImportProgressModal title="Importing…" tone="run"
          percent={pct(tick.uploaded + tick.saved, tick.totalUploads + tick.totalSaves)}
          bars={[{ label: 'Photos uploaded', done: tick.uploaded, total: tick.totalUploads }, { label: 'Changes saved', done: tick.saved, total: tick.totalSaves }]}
          rows={rowList}
          actions={<button className="a-btn" onClick={cancel}>Cancel import</button>} onClose={cancel} />
      )}

      {phase === DONE && result && (() => {
        const problems = result.failed.length + result.skipped.length;
        const title = result.cancelled ? 'Import cancelled' : problems ? 'Import finished with problems' : 'Import complete';
        return (
          <ImportProgressModal title={title} tone={problems ? 'warn' : 'ok'}
            percent={pct(result.saved, result.total)}
            bars={[{ label: 'Photos uploaded', done: result.uploaded, total: result.uploaded }, { label: 'Changes saved', done: result.saved, total: result.total }]}
            chips={[
              { count: result.added, label: 'added', tone: 'new' }, { count: result.replaced, label: 'replaced', tone: 'update' }, { count: result.removed, label: 'removed', tone: 'removed' },
              { count: result.failed.length, label: 'failed', tone: 'failed' }, { count: result.skipped.length, label: 'not run', tone: 'info' },
              { count: result.uploaded, label: 'photos uploaded', tone: 'info' }, { count: result.reused, label: 'photos reused', tone: 'info' },
              { count: result.fingerprints, label: 'fingerprints recorded', tone: 'info' },
            ].filter((c) => c.count > 0)}
            message={result.cancelled ? 'Changes saved before you cancelled stay saved.' : undefined}
            rows={rowList}
            actions={<>
              {problems > 0 && <button className="a-btn" onClick={retryFailed}>Retry {problems} not saved</button>}
              <button className="a-btn a-btn-primary" onClick={reset}>Done</button>
            </>}
            onClose={reset} />
        );
      })()}

      {phase === EXPORTING && (
        <ImportProgressModal title="Exporting…" percent={exportTick.packing ? 90 + Math.round(exportTick.packing / 10) : Math.min(90, Math.round(pct(exportTick.fetched + exportTick.written, exportTick.totalPhotos + exportTick.totalProgrammes) * 0.9))}
          bars={[{ label: 'Photos downloaded', done: exportTick.fetched, total: exportTick.totalPhotos }, { label: 'Photos listed', done: exportTick.written, total: exportTick.totalProgrammes }]}
          message={exportTick.packing ? 'Packing the ZIP…' : undefined}
          rows={rowList}
          actions={<button className="a-btn" onClick={cancel}>Cancel export</button>} onClose={cancel} />
      )}

      {phase === EXPORTED && exportResult && (
        <ImportProgressModal title={exportResult.failures.length ? 'Export finished with problems' : 'Export complete'} tone={exportResult.failures.length ? 'warn' : 'ok'} percent={100}
          bars={[{ label: 'Photos downloaded', done: exportResult.photos, total: exportResult.photos + exportResult.failures.length }, { label: 'Photos listed', done: exportResult.programmes, total: exportResult.programmes }]}
          chips={[{ count: exportResult.programmes, label: 'photos listed', tone: 'update' }, { count: exportResult.photos, label: 'photos in ZIP', tone: 'added' }, { count: exportResult.failures.length, label: 'kept as links', tone: 'failed' }]}
          message={`${(exportResult.bytes / 1048576).toFixed(1)} MB downloaded. ${exportResult.failures.length ? `${plural(exportResult.failures.length, 'photo')} couldn’t be downloaded, so the ZIP keeps their links instead.` : 'Import this ZIP into another copy of the site to restore it.'}`}
          rows={rowList}
          actions={<button className="a-btn a-btn-primary" onClick={reset}>Done</button>} onClose={reset} />
      )}

      {phase === ERROR && (
        <ImportProgressModal title="Something went wrong" tone="error" percent={0} message={error}
          actions={<button className="a-btn a-btn-primary" onClick={reset}>Close</button>} onClose={reset} />
      )}
    </>
  );
}
