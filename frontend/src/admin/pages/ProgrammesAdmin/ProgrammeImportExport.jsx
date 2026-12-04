import { useMemo, useRef, useState } from 'react';
import { api } from '../../../lib/api';
import ImportProgressModal from '../../import/ImportProgressModal';
import ImportPreviewModal from '../../import/ImportPreviewModal';
import { prepareRows } from '../../import/imagePlan';
import { createUploadSession } from '../../import/uploadSession';
import { CancelledError, plural, readImportFile } from '../../import/importUtils';
import { buildProgrammePlan, exportProgrammesZip, runProgrammeImport } from './programmeImport';

const IDLE = 'idle', READING = 'reading', PREVIEW = 'preview', RUNNING = 'running', DONE = 'done', EXPORTING = 'exporting', EXPORTED = 'exported', ERROR = 'error';
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);

/**
 * Export / Import buttons + every modal of the flow:
 *   export:  exporting → exported
 *   import:  reading → preview → running → done   (cancel / retry available)
 */
export default function ProgrammeImportExport({ programmes, canEdit, onChanged }) {
  const fileRef = useRef(null);
  const abortRef = useRef(null);
  const sessionRef = useRef(null);

  const [phase, setPhase] = useState(IDLE);
  const [error, setError] = useState('');
  const [source, setSource] = useState(null);             // { rows (prepared), fileInfo }
  const [legacyUnchanged, setLegacyUnchanged] = useState(false);
  const [mode, setMode] = useState('exact');
  const [read, setRead] = useState({ done: 0, total: 0 });
  const [rows, setRows] = useState({});                   // key -> { label, state, detail }
  const [order, setOrder] = useState([]);
  const [tick, setTick] = useState({ uploaded: 0, totalUploads: 0, saved: 0, totalSaves: 0 });
  const [result, setResult] = useState(null);
  const [exportTick, setExportTick] = useState({ fetched: 0, totalPhotos: 0, written: 0, totalProgrammes: 0, packing: 0 });
  const [exportResult, setExportResult] = useState(null);

  const plan = useMemo(
    () => (source ? buildProgrammePlan(source.rows, programmes, { legacyUnchanged, mode }) : null),
    [source, programmes, legacyUnchanged, mode]
  );

  const newAbort = () => { abortRef.current = new AbortController(); return abortRef.current.signal; };
  const reset = () => { setPhase(IDLE); setSource(null); setResult(null); setExportResult(null); setRows({}); setOrder([]); setError(''); setLegacyUnchanged(false); setMode('exact'); };
  const cancel = () => abortRef.current?.abort();

  // ── Export ────────────────────────────────────────────────────────────
  async function startExport() {
    const signal = newAbort();
    setRows({}); setOrder([]); setExportResult(null); setPhase(EXPORTING);
    try {
      const res = await exportProgrammesZip({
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
      const parsed = await readImportFile(file, 'programmes.json');
      const prepared = await prepareRows(parsed.rows, parsed.zip, { signal, onProgress: (done, total) => setRead({ done, total }) });
      setSource({ rows: prepared, fileInfo: { fileName: parsed.fileName, kind: parsed.kind, fileCount: parsed.fileCount } });
      sessionRef.current = createUploadSession({ onChange: () => {} });
      setPhase(PREVIEW);
    } catch (err) {
      if (err instanceof CancelledError || signal.aborted) return reset();
      setError(err.message || 'Could not read the file.'); setPhase(ERROR);
    }
  }

  // ── Import: run (also used by "Retry not saved") ─────────────────────
  async function run(items, { resume = false } = {}) {
    const signal = newAbort();
    if (!resume) { setRows(Object.fromEntries(items.map((i) => [i.key, { label: i.title, state: 'waiting', detail: 'Waiting' }]))); setOrder(items.map((i) => i.key)); }
    setPhase(RUNNING);
    const session = sessionRef.current;
    const res = await runProgrammeImport({
      items, session, signal,
      onRow: (key, state, detail) => setRows((r) => ({ ...r, [key]: { ...r[key], state, detail } })),
      onTick: setTick,
    });
    setResult((prev) => (resume && prev
      ? { ...res, total: prev.total, created: prev.created + res.created, updated: prev.updated + res.updated, reused: prev.reused + res.reused, fingerprints: prev.fingerprints + res.fingerprints, uploaded: prev.uploaded + res.uploaded, cancelled: signal.aborted }
      : { ...res, total: items.length, cancelled: signal.aborted }));
    setPhase(DONE);
    api.get('/api/programmes').then(onChanged).catch(() => {});
  }
  const confirmImport = () => run(plan.items.filter((i) => i.status !== 'unchanged'));
  const retryFailed = () => run(plan.items.filter((i) => result.failed.includes(i.key) || result.skipped.includes(i.key)), { resume: true });

  // ── Render ───────────────────────────────────────────────────────────
  const rowList = order.map((k) => ({ key: k, ...rows[k] }));

  return (
    <>
      <input ref={fileRef} type="file" accept=".json,.zip,application/json,application/zip" hidden onChange={onFile} />
      <button className="a-btn" onClick={startExport} title="Download all programmes and their photos as a ZIP">↓ Export</button>
      {canEdit && <button className="a-btn" onClick={() => fileRef.current?.click()} title="Import programmes from a ZIP or JSON file">↑ Import</button>}

      {phase === READING && (
        <ImportProgressModal title="Reading file…" percent={pct(read.done, read.total)}
          bars={read.total ? [{ label: 'Photos checked', done: read.done, total: read.total }] : []}
          message={read.total ? 'Fingerprinting photos so identical ones are never uploaded twice.' : 'Opening the file…'}
          actions={<button className="a-btn" onClick={cancel}>Cancel</button>} onClose={cancel} />
      )}

      {phase === PREVIEW && plan && (
        <ImportPreviewModal
          fileInfo={source.fileInfo} chips={plan.chips} sections={plan.items} errors={plan.errors} warnings={plan.warnings}
          legacyCount={plan.legacyCount} legacyUnchanged={legacyUnchanged} onLegacy={setLegacyUnchanged}
          mode={mode} onMode={setMode} uploadCount={plan.uploadCount} importCount={plan.importCount}
          onCancel={reset} onConfirm={confirmImport}
        />
      )}

      {phase === RUNNING && (
        <ImportProgressModal title="Importing…" tone="run"
          percent={pct(tick.uploaded + tick.saved, tick.totalUploads + tick.totalSaves)}
          bars={[{ label: 'Photos uploaded', done: tick.uploaded, total: tick.totalUploads }, { label: 'Programmes saved', done: tick.saved, total: tick.totalSaves }]}
          rows={rowList}
          actions={<button className="a-btn" onClick={cancel}>Cancel import</button>} onClose={cancel} />
      )}

      {phase === DONE && result && (() => {
        const problems = result.failed.length + result.skipped.length;
        const title = result.cancelled ? 'Import cancelled' : problems ? 'Import finished with problems' : 'Import complete';
        return (
          <ImportProgressModal title={title} tone={problems ? 'warn' : 'ok'}
            percent={pct(result.created + result.updated, result.total)}
            bars={[{ label: 'Photos uploaded', done: result.uploaded, total: result.uploaded }, { label: 'Programmes saved', done: result.created + result.updated, total: result.total }]}
            chips={[
              { count: result.created, label: 'created', tone: 'new' }, { count: result.updated, label: 'updated', tone: 'update' },
              { count: result.failed.length, label: 'failed', tone: 'failed' }, { count: result.skipped.length, label: 'not run', tone: 'info' },
              { count: result.uploaded, label: 'photos uploaded', tone: 'info' }, { count: result.reused, label: 'photos reused', tone: 'info' },
              { count: result.fingerprints, label: 'fingerprints recorded', tone: 'info' },
            ].filter((c) => c.count > 0)}
            message={result.cancelled ? 'Programmes saved before you cancelled stay saved.' : undefined}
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
          bars={[{ label: 'Photos downloaded', done: exportTick.fetched, total: exportTick.totalPhotos }, { label: 'Programmes written', done: exportTick.written, total: exportTick.totalProgrammes }]}
          message={exportTick.packing ? 'Packing the ZIP…' : undefined}
          rows={rowList}
          actions={<button className="a-btn" onClick={cancel}>Cancel export</button>} onClose={cancel} />
      )}

      {phase === EXPORTED && exportResult && (
        <ImportProgressModal title={exportResult.failures.length ? 'Export finished with problems' : 'Export complete'} tone={exportResult.failures.length ? 'warn' : 'ok'} percent={100}
          bars={[{ label: 'Photos downloaded', done: exportResult.photos, total: exportResult.photos + exportResult.failures.length }, { label: 'Programmes written', done: exportResult.programmes, total: exportResult.programmes }]}
          chips={[{ count: exportResult.programmes, label: 'programmes', tone: 'update' }, { count: exportResult.photos, label: 'photos in ZIP', tone: 'added' }, { count: exportResult.failures.length, label: 'kept as links', tone: 'failed' }]}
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
