import { useEffect, useMemo } from 'react';
import styles from './import.module.css';

const LABEL = { added: 'Added', replaced: 'Replaced', unchanged: 'Unchanged', legacy: 'Unchanged', removed: 'Removed', kept: 'Kept', missing: 'Missing' };

function useBlobUrl(blob) {
  const url = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return url;
}

export default function PhotoCard({ photo }) {
  const blobUrl = useBlobUrl(photo.blob);
  const src = blobUrl ?? photo.url ?? photo.prevSrc;
  const showBefore = photo.kind === 'replaced' && photo.prevSrc && src !== photo.prevSrc;

  return (
    <figure className={`${styles.photo} ${styles[`photo_${photo.kind}`]}`}>
      <div className={styles.photoThumb}>
        {src ? <img src={src} alt={photo.caption || ''} loading="lazy" /> : <span>no picture</span>}
        {showBefore && <img className={styles.photoBefore} src={photo.prevSrc} alt="Current picture" title="Current picture (will be replaced)" />}
      </div>
      <figcaption>
        <span className={`${styles.pill} ${styles[`pill_${photo.kind}`]}`}>{LABEL[photo.kind]}</span>
        {photo.note && <span className={styles.photoNote}>{photo.note}</span>}
        {photo.checksumMismatch && <span className={styles.photoWarn}>The file’s checksum doesn’t match the sha256 declared for it</span>}
        <span className={styles.photoCaption}>{photo.caption || <em>No caption</em>}</span>
        {photo.captionChanged && photo.kind !== 'removed' && photo.kind !== 'missing' && (
          <span className={styles.photoWas}>Caption was: {photo.prevCaption || 'empty'}</span>
        )}
      </figcaption>
    </figure>
  );
}
