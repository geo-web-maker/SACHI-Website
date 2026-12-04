import { useCallback, useEffect, useState } from 'react';
import styles from './PhotoGrid.module.css';

// Captioned photo grid + lightbox.
//  - Grid: caption sits BELOW each photo and is always visible (works on touch,
//    no hover needed, never hides the picture).
//  - Lightbox: enlarged photo with the caption underneath; arrows / swipe-free
//    buttons / keyboard (Esc, ←, →).
// photos: [{ id, image_url, caption, tag? }]  — `tag` is a small label such as the programme name.

export default function PhotoGrid({ photos }) {
  const items = (photos ?? []).filter((p) => p.image_url);
  const [open, setOpen] = useState(null);

  const close = useCallback(() => setOpen(null), []);
  const step = useCallback(
    (d) => setOpen((i) => (i === null ? i : (i + d + items.length) % items.length)),
    [items.length]
  );

  useEffect(() => {
    if (open === null) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowLeft') step(-1);
      if (e.key === 'ArrowRight') step(1);
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, close, step]);

  if (items.length === 0) {
    return <p className={styles.empty}>No photos yet.</p>;
  }

  const current = open === null ? null : items[open];

  return (
    <>
      <div className={styles.grid}>
        {items.map((p, i) => (
          <figure className={styles.item} key={p.id ?? i}>
            <button type="button" className={styles.thumb} onClick={() => setOpen(i)} aria-label={`Enlarge: ${p.caption || 'photo'}`}>
              <img src={p.image_url} alt={p.caption || ''} loading="lazy" />
            </button>
            <figcaption className={styles.cap}>
              {p.tag && <span className={styles.tag}>{p.tag}</span>}
              {p.caption}
            </figcaption>
          </figure>
        ))}
      </div>

      {current && (
        <div className={styles.lightbox} role="dialog" aria-modal="true" aria-label="Photo viewer" onClick={close}>
          <figure className={styles.lbFigure} onClick={(e) => e.stopPropagation()}>
            <img src={current.image_url} alt={current.caption || ''} />
            <figcaption className={styles.lbCaption}>
              {current.tag && <span className={styles.tag}>{current.tag}</span>}
              {current.caption}
              <span className={styles.count}>{open + 1} / {items.length}</span>
            </figcaption>
          </figure>
          <button type="button" className={`${styles.nav} ${styles.close}`} onClick={close} aria-label="Close">×</button>
          {items.length > 1 && (
            <>
              <button type="button" className={`${styles.nav} ${styles.prev}`} onClick={(e) => { e.stopPropagation(); step(-1); }} aria-label="Previous photo">‹</button>
              <button type="button" className={`${styles.nav} ${styles.next}`} onClick={(e) => { e.stopPropagation(); step(1); }} aria-label="Next photo">›</button>
            </>
          )}
        </div>
      )}
    </>
  );
}
