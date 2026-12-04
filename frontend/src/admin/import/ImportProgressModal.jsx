import { Check, X, Circle, Loader2, Minus } from 'lucide-react';
import Modal from '../components/Modal/Modal';
import styles from './import.module.css';

const ICONS = {
  waiting: <Circle size={13} />,
  working: <Loader2 size={14} className={styles.spin} />,
  done: <Check size={14} />,
  failed: <X size={14} />,
  skipped: <Minus size={14} />,
};

const pct = (done, total) => (total ? Math.round((done / total) * 100) : 0);

/**
 * Presentational progress screen shared by every import/export flow:
 * overall bar, optional sub-bars, result chips, and a per-item status list.
 *   tone: 'run' (teal) | 'ok' (green) | 'warn' (amber) | 'error' (red)
 */
export default function ImportProgressModal({ title, percent, tone = 'run', bars = [], chips = [], rows = [], message, actions, onClose }) {
  return (
    <Modal title={title} onClose={onClose} wide footer={actions}>
      <div className={styles.progressTop}>
        <div className={styles.bar} role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <div className={`${styles.barFill} ${styles[`tone_${tone}`]}`} style={{ width: `${percent}%` }} />
        </div>
        <span className={styles.percent}>{percent}%</span>
      </div>

      {bars.length > 0 && (
        <div className={styles.subBars}>
          {bars.map((b) => (
            <div key={b.label}>
              <div className={styles.subLabel}>{b.label} <strong>{b.done}/{b.total}</strong></div>
              <div className={`${styles.bar} ${styles.barThin}`}>
                <div className={`${styles.barFill} ${styles.tone_run}`} style={{ width: `${pct(b.done, b.total)}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}

      {message && <p className={styles.message}>{message}</p>}

      {chips.length > 0 && (
        <div className={styles.chipRow}>
          {chips.map((c) => <span key={c.label} className={`${styles.chip} ${styles[`chip_${c.tone}`]}`}><strong>{c.count}</strong> {c.label}</span>)}
        </div>
      )}

      {rows.length > 0 && (
        <ul className={styles.statusList}>
          {rows.map((r) => (
            <li key={r.key} className={`${styles.statusRow} ${r.state === 'failed' ? styles.statusFailed : ''}`}>
              <span className={`${styles.statusIcon} ${styles[`icon_${r.state}`]}`}>{ICONS[r.state]}</span>
              <span className={styles.statusLabel}>{r.label}</span>
              <span className={styles.statusDetail} title={r.detail}>{r.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
