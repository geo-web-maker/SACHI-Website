import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../lib/api', () => ({ api: { post: vi.fn(), patch: vi.fn(), get: vi.fn(), delete: vi.fn() } }));
vi.mock('../../../lib/cloudinary', () => ({ uploadToCloudinary: vi.fn() }));

import { api } from '../../../lib/api';
import { uploadToCloudinary } from '../../../lib/cloudinary';
import { planImages, finalImages, knownHashMap } from '../imagePlan';
import { createUploadSession } from '../uploadSession';
import { buildProgrammePlan, runProgrammeImport } from '../../pages/ProgrammesAdmin/programmeImport';
import { buildGalleryPlan, runGalleryImport } from '../../pages/GalleryAdmin/galleryImport';

const blob = (t) => new Blob([t], { type: 'image/jpeg' });
const zipImg = (id, hash, caption = id) => ({ id, caption, src: 'zip', hash, blob: blob(hash), fileName: `${id}.jpg`, image_url: `images/${id}.jpg` });
const stored = (id, sha256, caption = id) => ({ id, caption, sha256, image_url: `https://cdn/${id}.jpg` });
const opts = { legacyUnchanged: false, mode: 'exact', knownHashes: new Map() };
const kinds = (r) => Object.fromEntries(r.photos.map((p) => [p.id, p.kind]));

describe('planImages', () => {
  it('same fingerprint = unchanged, different = replaced, new id = added', () => {
    const r = planImages([zipImg('a', 'h1'), zipImg('b', 'NEW'), zipImg('c', 'h3')], [stored('a', 'h1'), stored('b', 'h2')], opts);
    expect(kinds(r)).toEqual({ a: 'unchanged', b: 'replaced', c: 'added' });
    expect(r.counts.uploads).toBe(2);
  });
  it('legacy photos (no sha256): replaced by default, "unchanged + record fingerprint" when opted in', () => {
    const ex = [{ id: 'a', caption: 'a', image_url: 'https://cdn/a.jpg' }];
    expect(kinds(planImages([zipImg('a', 'h1')], ex, opts)).a).toBe('replaced');
    const on = planImages([zipImg('a', 'h1')], ex, { ...opts, legacyUnchanged: true });
    expect(kinds(on).a).toBe('legacy');
    expect(on.counts.uploads).toBe(0);
    expect(on.counts.legacyCandidates).toBe(1);
    expect(finalImages(on.photos, new Map())[0]).toMatchObject({ id: 'a', image_url: 'https://cdn/a.jpg', sha256: 'h1' });
  });
  it('photos missing from the file: removed (exact) or kept (merge)', () => {
    const ex = [stored('a', 'h1'), stored('z', 'hz')];
    const exact = planImages([zipImg('a', 'h1')], ex, opts);
    const merge = planImages([zipImg('a', 'h1')], ex, { ...opts, mode: 'merge' });
    expect(kinds(exact).z).toBe('removed');
    expect(finalImages(exact.photos, new Map()).map((i) => i.id)).toEqual(['a']);
    expect(kinds(merge).z).toBe('kept');
    expect(finalImages(merge.photos, new Map()).map((i) => i.id)).toEqual(['a', 'z']);
  });
  it('an identical picture already stored elsewhere is reused, not uploaded', () => {
    const known = knownHashMap([[stored('x', 'hx')]]);
    const r = planImages([zipImg('new', 'hx')], [], { ...opts, knownHashes: known });
    expect(r.counts.uploads).toBe(0);
    expect(finalImages(r.photos, new Map())[0].image_url).toBe('https://cdn/x.jpg');
  });
  it('an image path that is not in the ZIP is flagged and never applied', () => {
    const r = planImages([{ id: 'a', caption: 'a', src: 'missing', image_url: 'images/a.jpg' }], [stored('a', 'h1')], { ...opts, mode: 'merge' });
    expect(kinds(r).a).toBe('missing');
    expect(finalImages(r.photos, new Map())[0].image_url).toBe('https://cdn/a.jpg');
  });
});

describe('buildProgrammePlan', () => {
  const prog = (o = {}) => ({ slug: 'health', title: 'Health', icon: 'Heart', teaser: '<p>t</p>', body: '<p>b</p>', images: [stored('a', 'h1')], ...o });
  it('detects unchanged / update / new and text changes', () => {
    const rows = [{ ...prog(), images: [zipImg('a', 'h1')] }, { ...prog({ slug: 'wash', title: 'WASH' }), title: 'WASH2', images: [] }, { slug: 'brand-new-thing', title: 'Brand', icon: 'Leaf', teaser: 'x', body: 'y', images: [] }];
    const p = buildProgrammePlan(rows, [prog(), prog({ slug: 'wash', title: 'WASH', images: [] })], { legacyUnchanged: false, mode: 'exact' });
    expect(p.items.map((i) => i.status)).toEqual(['unchanged', 'update', 'new']);
    expect(p.items[1].fieldChanges[0]).toMatchObject({ field: 'Title', before: 'WASH', after: 'WASH2' });
    expect(p.importCount).toBe(2);
  });
  it('blocks bad rows and warns on a mistyped slug', () => {
    const p = buildProgrammePlan([{ slug: 'helth', title: 'Health', icon: 'Heart', teaser: 'x', images: [] }, { slug: 'Bad Slug', title: '', images: [] }], [prog()], { legacyUnchanged: false, mode: 'exact' });
    expect(p.errors.join()).toMatch(/must be lowercase/);
    expect(p.errors.join()).toMatch(/the title is missing/);
    expect(p.warnings.join()).toMatch(/very similar to “Health”/);
  });
});

beforeEach(() => { vi.clearAllMocks(); uploadToCloudinary.mockImplementation(async (f) => `https://cdn/up-${f.name}`); });

describe('runProgrammeImport', () => {
  const mk = (slug, imgs) => buildProgrammePlan([{ slug, title: slug, icon: 'Heart', teaser: 't', body: 'b', images: imgs }], [], { legacyUnchanged: false, mode: 'exact' }).items[0];
  const run = (items, session, signal = new AbortController().signal) => { const events = []; return runProgrammeImport({ items, session, signal, onRow: (k, s, d) => events.push([k, s, d]), onTick: () => {} }).then((r) => ({ r, events })); };

  it('uploads each distinct picture once, saves every programme, one failure does not stop the rest', async () => {
    const items = [mk('one', [zipImg('a', 'same')]), mk('two', [zipImg('b', 'same'), zipImg('c', 'other')]), mk('three', [])];
    api.post.mockImplementation(async (_u, b) => { if (b.slug === 'two') throw new Error('HTTP 500'); return { status: 'created', slug: b.slug }; });
    const session = createUploadSession();
    const { r, events } = await run(items, session);
    expect(uploadToCloudinary).toHaveBeenCalledTimes(2);          // 'same' deduped
    expect(r).toMatchObject({ created: 2, failed: ['two'] });
    expect(events.find((e) => e[0] === 'two' && e[1] === 'failed')[2]).toBe('HTTP 500');
    expect(api.post.mock.calls.find((c) => c[1].slug === 'one')[1].images[0]).toMatchObject({ image_url: expect.stringMatching(/^https:\/\/cdn\/up-/), sha256: 'same' });

    // Retry: only the failed one is re-run and nothing already uploaded is uploaded again.
    api.post.mockImplementation(async (_u, b) => ({ status: 'created', slug: b.slug }));
    const again = await run([items[1]], session);
    expect(again.r).toMatchObject({ created: 1, failed: [] });
    expect(uploadToCloudinary).toHaveBeenCalledTimes(2);
  });

  it('cancel stops the queue and marks the rest as not run', async () => {
    const ac = new AbortController();
    const items = [mk('one', []), mk('two', []), mk('three', [])];
    api.post.mockImplementation(async (_u, b) => { if (b.slug === 'one') ac.abort(); return { status: 'created', slug: b.slug }; });
    const { r } = await run(items, createUploadSession(), ac.signal);
    expect(r.created).toBe(1);
    expect(r.skipped).toEqual(['two', 'three']);
  });
});

describe('gallery', () => {
  it('adds new photos, records legacy fingerprints, removes in exact mode', async () => {
    const existing = [{ id: 'm1', caption: 'old', image_url: 'https://cdn/m1.jpg' }, { id: 'm2', caption: 'gone', image_url: 'https://cdn/m2.jpg', sha256: 'g2' }];
    const file = [zipImg('m1', 'h1', 'old'), zipImg('n1', 'h9', 'fresh')];
    const plan = buildGalleryPlan(file, existing, { legacyUnchanged: true, mode: 'exact' });
    expect(plan.ops.map((o) => o.kind).sort()).toEqual(['added', 'legacy', 'removed']);
    api.post.mockResolvedValue({}); api.patch.mockResolvedValue({}); api.delete.mockResolvedValue(null);
    const r = await runGalleryImport({ ops: plan.ops, session: createUploadSession(), signal: new AbortController().signal, onRow: () => {}, onTick: () => {} });
    expect(r).toMatchObject({ added: 1, fingerprints: 1, removed: 1, failed: [] });
    expect(api.post).toHaveBeenCalledWith('/api/admin/gallery', { caption: 'fresh', image_url: 'https://cdn/up-n1.jpg', sha256: 'h9' });
    expect(api.patch).toHaveBeenCalledWith('/api/admin/gallery/m1', { sha256: 'h1' });
    expect(api.delete).toHaveBeenCalledWith('/api/admin/gallery/m2');
  });
});
