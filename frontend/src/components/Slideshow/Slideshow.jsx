import { useEffect, useRef, useState } from 'react';
import styles from './Slideshow.module.css';

// The frame keeps ONE fixed aspect ratio (the `aspect` prop) for every photo, so
// the page layout never jumps when the slideshow moves between landscape and
// portrait pictures. Each photo is shown whole (`fit="contain"`, the default) on
// top of a blurred copy of itself, so nothing important is cropped out and there
// are no empty bars. Use `fit="cover"` only for purely decorative images.
//
// All photos are mounted at once (stacked, opacity-toggled) so slide changes
// crossfade smoothly instead of hard-cutting.
//
// Identity for each slide is keyed by its array position, not img.id —
// backend/Cloudinary-sourced photos don't always carry a stable id field,
// and reusing one key across multiple images breaks React's ability to
// tell them apart once the slideshow auto-advances.

export default function Slideshow({
  images,
  aspect = '16 / 8',
  fit = 'contain',
  showThumbnails = false,
  showCaption = false,
  captionBelow = false,
  autoPlay = true,
  intervalMs = 4000,
}) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const timerRef = useRef(null);

  const count = images?.length ?? 0;

  useEffect(() => {
    if (!autoPlay || paused || count <= 1) return undefined;

    timerRef.current = setInterval(() => {
      setIndex((i) => (i + 1) % count);
    }, intervalMs);

    return () => clearInterval(timerRef.current);
  }, [autoPlay, paused, count, intervalMs]);

  if (!images || count === 0) {
    return (
      <div className={styles.slide} style={{ aspectRatio: aspect }}>
        [ no photos yet ]
      </div>
    );
  }

  const current = images[index];
  const backdrop = current.image_url ? `url("${encodeURI(current.image_url)}")` : undefined;

  return (
    <div
      className={`${styles.wrapper} ${showThumbnails ? styles.wrapperSide : ''}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className={styles.main}>
      <div
        className={`${styles.slide} ${fit === 'cover' ? '' : styles.slideBlur}`}
        style={{ aspectRatio: aspect, '--bg': backdrop }}
      >
        {images.map((img, i) =>
          img.image_url ? (
            <img
              key={img.id ?? i}
              className={`${styles.slideImg} ${fit === 'cover' ? styles.fitCover : styles.fitContain} ${i === index ? styles.slideImgActive : ''}`}
              src={img.image_url}
              alt={img.caption}
            />
          ) : null
        )}
        {!current.image_url && (
          <span className={styles.placeholder}>[ {current.caption} ]</span>
        )}
        {showCaption && !captionBelow && current.image_url && current.caption && (
          <figcaption key={index} className={styles.caption}>
            {current.caption}
          </figcaption>
        )}
      </div>
      {captionBelow && current.caption && (
        <p key={index} className={styles.captionBelow}>{current.caption}</p>
      )}
      </div>

      {count > 1 && showThumbnails && (
        <div className={styles.thumbRow}>
          {images.map((img, i) => (
            <button
              key={img.id ?? i}
              className={`${styles.thumb} ${i === index ? styles.thumbActive : ''}`}
              onClick={() => setIndex(i)}
            >
              {img.image_url && <img src={img.image_url} alt="" loading="lazy" />}
              <span>{img.caption}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
