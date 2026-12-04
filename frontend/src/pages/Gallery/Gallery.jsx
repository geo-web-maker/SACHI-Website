import { useMemo, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import PageHead from '../../components/PageHead/PageHead';
import SupportNote from '../../components/SupportNote/SupportNote';
import CtaBand from '../../components/CtaBand/CtaBand';
import PhotoGrid from '../../components/PhotoGrid/PhotoGrid';
import { useFetch } from '../../hooks/useFetch';
import styles from './Gallery.module.css';

const GENERAL = 'general';

export default function Gallery() {
  const { data: standalone, loading: loadingGallery } = useFetch('/api/gallery');
  const { data: programmes, loading: loadingProgrammes } = useFetch('/api/programmes');
  const [filter, setFilter] = useState('all');
  const loading = loadingGallery || loadingProgrammes;

  // Every programme photo + every photo added straight to the gallery.
  // A gallery photo that is the same picture as a programme photo is shown once.
  const { photos, groups } = useMemo(() => {
    const all = [];
    const seen = new Set();
    const keyOf = (p) => p.sha256 || p.image_url;
    const counts = {};

    (programmes ?? []).forEach((prog) => {
      (prog.images ?? []).forEach((img) => {
        if (!img.image_url) return;
        const k = keyOf(img);
        if (seen.has(k)) return;
        seen.add(k);
        all.push({ ...img, id: `${prog.slug}:${img.id}`, tag: prog.title, group: prog.slug });
        counts[prog.slug] = (counts[prog.slug] || 0) + 1;
      });
    });

    (standalone ?? []).forEach((img) => {
      if (!img.image_url) return;
      const k = keyOf(img);
      if (seen.has(k)) return;
      seen.add(k);
      all.push({ ...img, id: `g:${img.id}`, group: GENERAL });
      counts[GENERAL] = (counts[GENERAL] || 0) + 1;
    });

    const chips = (programmes ?? [])
      .filter((p) => counts[p.slug])
      .map((p) => ({ key: p.slug, label: p.title, n: counts[p.slug] }));
    if (counts[GENERAL]) chips.push({ key: GENERAL, label: 'General', n: counts[GENERAL] });
    return { photos: all, groups: chips };
  }, [programmes, standalone]);

  const visible = filter === 'all' ? photos : photos.filter((p) => p.group === filter);

  return (
    <>
      <Helmet><title>SACHI — Gallery</title></Helmet>

      <PageHead eyebrow="Gallery" title="A glimpse into our work in the field.">
        <p className={styles.headText}>
          Community health sessions, outreach programmes, training workshops, and the people we're proud to serve across Uganda.
        </p>
      </PageHead>

      <section className={styles.section}>
        <div className="wrap">
          {groups.length > 1 && (
            <div className={styles.chips} role="group" aria-label="Filter photos">
              <button type="button" className={`${styles.chip} ${filter === 'all' ? styles.chipOn : ''}`} onClick={() => setFilter('all')}>
                All <span>{photos.length}</span>
              </button>
              {groups.map((g) => (
                <button key={g.key} type="button" className={`${styles.chip} ${filter === g.key ? styles.chipOn : ''}`} onClick={() => setFilter(g.key)}>
                  {g.label} <span>{g.n}</span>
                </button>
              ))}
            </div>
          )}
          {loading ? <p>Loading photos…</p> : <PhotoGrid photos={visible} />}
          <SupportNote text="Each of these moments was made possible by donor support. Help us create more of them." />
        </div>
      </section>

      <CtaBand
        title="Be part of the change in your community"
        text="Every photo tells a story of lives impacted. Partner with us and let's create more stories worth telling."
        ctaLabel="Get involved"
      />
    </>
  );
}
