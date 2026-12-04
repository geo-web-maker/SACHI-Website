import { uploadWithRetry, throwIfAborted } from './importUtils';

function makeLimiter(n) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= n || !queue.length) return;
    active += 1;
    const { fn, resolve, reject } = queue.shift();
    fn().then(resolve, reject).finally(() => { active -= 1; next(); });
  };
  return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); });
}

/**
 * One import = one session. It remembers finished uploads (hash -> url), so
 *  - the same picture used in two programmes uploads once, and
 *  - "Retry failed" never re-uploads what already succeeded.
 */
export function createUploadSession({ concurrency = 3, onChange } = {}) {
  const urls = new Map();       // hash -> secure_url
  const inflight = new Map();   // hash -> Promise<url>
  const limit = makeLimiter(concurrency);
  const session = {
    urls, uploaded: 0,
    request(photo, signal) {
      if (urls.has(photo.hash)) return Promise.resolve(urls.get(photo.hash));
      if (inflight.has(photo.hash)) return inflight.get(photo.hash);
      const p = limit(async () => {
        throwIfAborted(signal);
        const file = new File([photo.blob], photo.file.fileName || 'photo.jpg', { type: photo.blob.type || 'image/jpeg' });
        const url = await uploadWithRetry(file, { signal });
        urls.set(photo.hash, url);
        session.uploaded += 1;
        onChange?.();
        return url;
      });
      inflight.set(photo.hash, p);
      p.catch(() => inflight.delete(photo.hash)); // a failed upload may be retried later
      return p;
    },
  };
  return session;
}
