import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import Modal from '../components/Modal/Modal';
import PhotoCard from './PhotoCard';
import { plural } from './importUtils';
import styles from './import.module.css';

const BADGE = { new: 'New', update: 'Update', unchanged: 'Unchanged' };

function Section({ s, open, onToggle }) {
  return (
    <div className={styles.sec}>
      <button type="button" className={styles.secHead} onClick={onToggle} aria-expanded={open}>
        <ChevronRight size={14} className={`${styles.chev} ${open ? styles.chevOpen : ''}`} />
        <span className={`${styles.badge} ${styles[`badge_${s.status}`]}`}>{BADGE[s.status]}</span>
        <span className={styles.secTitle}>{s.title}</span>
        {s.slug && <code className={styles.secSlug}>{s.slug}</code>}
        <span className={styles.secSummary}>{s.summary}</span>
      </button>
      {open && (
        <div className={styles.secBody}>
          {s.warnings?.map((w) => <p key={w} className={styles.warnLine}>⚠ {w}</p>)}
          {s.fieldChanges?.length > 0 && (
            <div>
              <h4 className={styles.subHead}>Text changes</h4>
              <ul className={styles.changeList}>
                {s.fieldChanges.map((c) => (
                  <li key={c.field}>
                    <strong>{c.field}</strong>
                    <span className={styles.was}>{c.before || '—'}</span>
                    <span className={styles.arrow}>→</span>
                    <span className={styles.now}>{c.after || '—'}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {s.photos.length > 0 && (
            <div>
              <h4 className={styles.subHead}>Photos</h4>
              <div className={styles.photoGrid}>{s.photos.map((p, i) => <PhotoCard key={`${p.id}-${i}`} photo={p} />)}</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Generic "what will happen" screen. The caller supplies already-computed sections
 * (one per programme, or a single one for the Gallery), so the same screen serves every section.
 */
export default function ImportPreviewModal({
  fileInfo, chips, sections, errors = [], warnings = [], noun = 'programme',
  legacyCount, legacyUnchanged, onLegacy,
  mode, onMode, modeTitle = 'When a programme already has photos',
  uploadCount, importCount, onCancel, onConfirm, title, importLabel,
}) {
  const [hide, setHide] = useState(true);
  const [open, setOpen] = useState(() => new Set());
  const unchangedCount = sections.filter((s) => s.status === 'unchanged').length;
  const visible = hide ? sections.filter((s) => s.status !== 'unchanged') : sections;
  const toggle = (key) => setOpen((o) => { const n = new Set(o); if (n.has(key)) n.delete(key); else n.add(key); return n; });

  return (
    <Modal
      title={title ?? `Import preview — ${plural(sections.length, noun)}`}
      onClose={onCancel}
      wide
      footer={<>
        <span className={styles.footNote}>{uploadCount === 0 ? 'Nothing to upload.' : `${plural(uploadCount, 'photo')} to upload.`}</span>
        <button className="a-btn" onClick={onCancel}>Cancel</button>
        <button className="a-btn a-btn-primary" onClick={onConfirm} disabled={errors.length > 0 || importCount === 0}>
          {importCount === 0 ? 'Nothing to import' : importLabel ?? `Import ${plural(importCount, noun)}`}
        </button>
      </>}
    >
      <p className={styles.fileLine}><code>{fileInfo.fileName}</code> · {fileInfo.kind}, {plural(fileInfo.fileCount, 'file')}</p>

      <div className={styles.chipRow}>
        {chips.filter((c) => c.count > 0).map((c) => <span key={c.label} className={`${styles.chip} ${styles[`chip_${c.tone}`]}`}><strong>{c.count}</strong> {c.label}</span>)}
      </div>

      {errors.length > 0 && (
        <div className={styles.errorBox}>
          <strong>Fix these problems before importing:</strong>
          <ul>{errors.map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
      )}
      {warnings.length > 0 && (
        <div className={styles.warnBox}>
          <strong>Please check:</strong>
          <ul>{warnings.map((e) => <li key={e}>{e}</li>)}</ul>
        </div>
      )}

      {legacyCount > 0 && (
        <div className={styles.legacyBox}>
          <p><strong>{plural(legacyCount, 'photo')} saved before fingerprints existed.</strong> They match by ID, but we can’t confirm the picture is identical.</p>
          <label className={styles.check}>
            <input type="checkbox" checked={legacyUnchanged} onChange={(e) => onLegacy(e.target.checked)} />
            <span>Treat them as unchanged: skip re-uploading and only record their fingerprints (one-time).</span>
          </label>
        </div>
      )}

      <fieldset className={styles.fieldset}>
        <legend>{modeTitle}</legend>
        <label className={styles.radio}>
          <input type="radio" name="import-mode" checked={mode === 'exact'} onChange={() => onMode('exact')} />
          <span><strong>Match the file exactly</strong><small>Photos that aren’t in the file are removed.</small></span>
        </label>
        <label className={styles.radio}>
          <input type="radio" name="import-mode" checked={mode === 'merge'} onChange={() => onMode('merge')} />
          <span><strong>Keep photos missing from the file</strong><small>The file’s photos update or add; nothing is removed.</small></span>
        </label>
      </fieldset>

      {unchangedCount > 0 && (
        <label className={`${styles.check} ${styles.hideRow}`}>
          <input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} />
          <span>Hide {plural(unchangedCount, `unchanged ${noun}`, `unchanged ${noun}s`)} (they are skipped)</span>
        </label>
      )}

      <div className={styles.secList}>
        {visible.map((s) => <Section key={s.key} s={s} open={open.has(s.key)} onToggle={() => toggle(s.key)} />)}
      </div>
    </Modal>
  );
}
