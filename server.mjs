// Runs Dollhouse.
//   /app/   the app: listings, photos, staging, comparing, approving and downloading
// Settings:
//   PORT, HOST                where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   DOLLHOUSE_PASSWORD        the password (needed when not on your own computer)
//   DOLLHOUSE_OPENAI_KEY, DOLLHOUSE_FAL_KEY, DOLLHOUSE_REPLICATE_KEY   image service keys (or enter them in Settings)
//   DOLLHOUSE_DATA_DIR        where everything is kept (default ./data)
//   DOLLHOUSE_TRUST_PROXY     set to 1 behind a proxy such as Render's
//   DOLLHOUSE_SECRET          signs sign-in cookies (made and kept in the data folder if not set)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store, InputError } from './src/store.js';
import { makeProvider, PROVIDERS, ProviderError } from './src/providers.js';
import { stagingPrompt, ROOMS, STYLES } from './src/prompt.js';
import { hasFfmpeg, sniff, size, normalise, matchSize, stamp, thumb } from './src/images.js';
import { zip } from './src/zip.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const CSP = "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
const ENV_KEYS = { openai: 'DOLLHOUSE_OPENAI_KEY', fal: 'DOLLHOUSE_FAL_KEY', replicate: 'DOLLHOUSE_REPLICATE_KEY' };
const ENV_BASES = { openai: 'DOLLHOUSE_OPENAI_BASE', fal: 'DOLLHOUSE_FAL_BASE', replicate: 'DOLLHOUSE_REPLICATE_BASE' };
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'listing';

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'demo', 'logo.svg', 'favicon.svg', 'index.html', 'docs.css', 'example.png'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), fetch: doFetch = fetch, pollMs } = {}) {
  const dir = dataDir ?? env.DOLLHOUSE_DATA_DIR ?? path.join(here, 'data');
  const store = new Store(dir, { now });
  const password = env.DOLLHOUSE_PASSWORD || '';
  const trustProxy = env.DOLLHOUSE_TRUST_PROXY === '1';
  const auth = sessions(loadSecret(env, dir), { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const keyFor = (p) => env[ENV_KEYS[p]] || store.config.keys[p] || '';

  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const sendFile = (res, data, type, extra = {}) => { res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff', ...extra }); res.end(data); };
  const remoteOf = (req) => (trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress);
  const signedIn = (req) => {
    const s = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (s?.who === 'owner' && password && s.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readBody(req, max = 200000) {
    const chunks = [];
    let total = 0;
    for await (const c of req) { total += c.length; if (total > max) throw new InputError(max > 1e6 ? `That photo is over ${Math.round(max / 1048576)} MB.` : 'That\'s too big.'); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  async function readJson(req) {
    const b = await readBody(req);
    try { return JSON.parse(b.toString('utf8') || '{}'); } catch { throw new InputError("The request isn't valid JSON."); }
  }

  // ----- the staging queue: two at a time -----
  const queue = [];
  let running = 0;
  const pump = () => {
    while (running < 2 && queue.length) {
      const vid = queue.shift();
      running++;
      stageOne(vid).catch((e) => log(e)).finally(() => { running--; pump(); });
    }
  };
  async function stageOne(vid) {
    const f = store.findVersion(vid);
    if (!f) return;
    const v = f.version;
    v.status = 'working';
    v.startedAt = store.iso();
    store.save();
    try {
      const client = makeProvider(v.provider, { key: keyFor(v.provider), fetch: doFetch, base: env[ENV_BASES[v.provider]] || undefined, pollMs });
      const original = fs.readFileSync(store.photoFile(f.photo.id));
      const result = await client.stage({ image: { data: original, type: 'image/jpeg' }, prompt: stagingPrompt(v), model: v.model, inputName: store.config.replicateInput });
      if (!sniff(result.data)) throw new ProviderError('The image service sent back something that isn\'t a photo.');
      const fitted = await matchSize(result.data, f.photo.width, f.photo.height);
      fs.writeFileSync(store.stagedFile(v.id), fitted);
      fs.writeFileSync(store.stagedFile(v.id, 'thumb'), await thumb(fitted));
      v.status = 'done';
      v.finishedAt = store.iso();
    } catch (e) {
      v.status = 'failed';
      v.error = e instanceof ProviderError || e instanceof InputError ? e.message : `Something went wrong: ${e.message}`;
      if (!(e instanceof ProviderError)) log(e);
    }
    store.save();
  }

  const labelled = async (data, width) => (store.config.label ? stamp(data, { text: store.config.labelText, width }) : data);

  const state = async () => ({
    listings: store.listings,
    settings: {
      provider: store.config.provider, models: store.config.models, replicateInput: store.config.replicateInput, monthlyLimit: store.config.monthlyLimit,
      label: store.config.label, labelText: store.config.labelText, imagesLeft: store.imagesLeft(),
      keys: Object.fromEntries(Object.keys(PROVIDERS).map((p) => [p, Boolean(keyFor(p))])),
      keysFromServer: Object.fromEntries(Object.keys(PROVIDERS).map((p) => [p, Boolean(env[ENV_KEYS[p]])])),
    },
    providers: PROVIDERS, rooms: ROOMS, styles: Object.fromEntries(Object.entries(STYLES).map(([k, v]) => [k, v.split(':')[0]])),
    ffmpeg: await hasFfmpeg(),
    setup: { passwordSet: Boolean(password) },
  });

  async function api(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    let m;
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-dollhouse'] !== '1') return send(res, 403, { error: 'Sign in from the app.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req);
      if (!password || !sameText(String(b.password ?? ''), password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set DOLLHOUSE_PASSWORD to sign in from another computer.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('owner', version), { secure: trustProxy || req.socket.encrypted }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!signedIn(req)) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && req.headers['x-dollhouse'] !== '1') return send(res, 403, { error: 'Changes must come from the app.' });

    if (route === '/api/state' && method === 'GET') return send(res, 200, await state());
    if (route === '/api/settings' && method === 'PUT') { store.setSettings(await readJson(req)); return send(res, 200, { ok: true }); }
    if (route === '/api/listings' && method === 'POST') return send(res, 201, { listing: store.addListing(await readJson(req)) });
    if ((m = /^\/api\/listings\/([a-f0-9]{12})$/.exec(route))) {
      if (method === 'PUT') { const l = store.renameListing(m[1], (await readJson(req)).name); return l ? send(res, 200, { listing: l }) : send(res, 404, { error: 'That listing isn\'t here.' }); }
      if (method === 'DELETE') return store.removeListing(m[1]) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'That listing isn\'t here.' });
    }
    if ((m = /^\/api\/listings\/([a-f0-9]{12})\/photos$/.exec(route)) && method === 'POST') {
      if (!store.listing(m[1])) return send(res, 404, { error: 'That listing isn\'t here.' });
      if (!(await hasFfmpeg())) throw new InputError('Dollhouse needs ffmpeg on the server to read photos. Install it, or use the Docker image, which has it.');
      const raw = await readBody(req, 25 * 1048576);
      const kind = sniff(raw);
      if (!kind) throw new InputError('Use a JPEG, PNG or WebP photo.');
      if (kind === 'image/heic') throw new InputError('That\'s an iPhone HEIC photo. Export it as a JPEG first (in Photos, choose Export, then JPEG).');
      let data;
      try { data = await normalise(raw); } catch { throw new InputError('Dollhouse couldn\'t read that photo. Try saving it as a JPEG.'); }
      const { width, height } = await size(data);
      const name = decodeURIComponent(String(req.headers['x-filename'] ?? 'Photo')).replace(/\.[a-z0-9]+$/i, '');
      return send(res, 201, { photo: store.addPhoto(m[1], { name, data, thumb: await thumb(data), width, height }) });
    }
    if ((m = /^\/api\/photos\/([a-f0-9]{12})$/.exec(route))) {
      if (method === 'PUT') { const p = store.setPhoto(m[1], await readJson(req)); return p ? send(res, 200, { photo: p }) : send(res, 404, { error: 'That photo isn\'t here.' }); }
      if (method === 'DELETE') return store.removePhoto(m[1]) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'That photo isn\'t here.' });
    }
    if ((m = /^\/api\/photos\/([a-f0-9]{12})\/(original|thumb)$/.exec(route)) && method === 'GET') {
      const f = store.findPhoto(m[1]);
      if (!f) return send(res, 404, { error: 'That photo isn\'t here.' });
      return sendFile(res, fs.readFileSync(store.photoFile(m[1], m[2] === 'thumb' ? 'thumb' : '')), 'image/jpeg');
    }
    if ((m = /^\/api\/photos\/([a-f0-9]{12})\/stage$/.exec(route)) && method === 'POST') {
      const f = store.findPhoto(m[1]);
      if (!f) return send(res, 404, { error: 'That photo isn\'t here.' });
      const b = await readJson(req);
      if (b.room !== undefined || b.style !== undefined || b.notes !== undefined) store.setPhoto(m[1], b);
      const provider = store.config.provider;
      const model = store.config.models[provider] ?? '';
      if (!keyFor(provider)) throw new InputError(`Add your ${PROVIDERS[provider].name} key in Settings first.`);
      if (provider !== 'openai' && !model) throw new InputError(`Choose a ${PROVIDERS[provider].name} model in Settings first.`);
      store.spend();
      const v = store.addVersion(m[1], { provider, model });
      queue.push(v.id);
      pump();
      return send(res, 202, { version: v, imagesLeft: store.imagesLeft() });
    }
    if ((m = /^\/api\/versions\/([a-f0-9]{12})$/.exec(route))) {
      if (method === 'PUT') { const b = await readJson(req); const v = store.approve(m[1], b.approved); return v ? send(res, 200, { version: v }) : send(res, 404, { error: 'That version isn\'t here.' }); }
      if (method === 'DELETE') return store.removeVersion(m[1]) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'That version isn\'t here.' });
    }
    if ((m = /^\/api\/versions\/([a-f0-9]{12})\/(image|thumb)$/.exec(route)) && method === 'GET') {
      const f = store.findVersion(m[1]);
      if (!f || f.version.status !== 'done') return send(res, 404, { error: 'That version isn\'t ready.' });
      if (m[2] === 'thumb') return sendFile(res, fs.readFileSync(store.stagedFile(m[1], 'thumb')), 'image/jpeg');
      const data = await labelled(fs.readFileSync(store.stagedFile(m[1])), f.photo.width);
      const name = `${slug(f.listing.name)}-${slug(f.photo.name)}-staged.jpg`;
      return sendFile(res, data, 'image/jpeg', url.searchParams.has('download') ? { 'Content-Disposition': `attachment; filename="${name}"` } : {});
    }
    if ((m = /^\/api\/listings\/([a-f0-9]{12})\/download$/.exec(route)) && method === 'GET') {
      const l = store.listing(m[1]);
      if (!l) return send(res, 404, { error: 'That listing isn\'t here.' });
      const files = [];
      const used = new Set();
      for (const p of l.photos) {
        const v = p.versions.find((x) => x.approved && x.status === 'done');
        if (!v) continue;
        let base = slug(p.name);
        while (used.has(base)) base += '-2';
        used.add(base);
        files.push({ name: `${base}-virtually-staged.jpg`, data: await labelled(fs.readFileSync(store.stagedFile(v.id)), p.width) });
        files.push({ name: `${base}-original.jpg`, data: fs.readFileSync(store.photoFile(p.id)) });
      }
      if (!files.length) throw new InputError('Approve at least one staged photo first.');
      files.push({ name: 'READ-ME.txt', data: `Virtually staged photos for ${l.name}\r\n\r\nEach staged photo has its original beside it. The furniture in the staged photos was added digitally and is not part of the property.\r\n${store.config.label ? `Each staged photo is labelled "${store.config.labelText}".` : 'These photos are not labelled. Check your MLS rules: most require virtually staged photos to be marked as such.'}\r\nCheck your MLS and local rules before publishing, and show buyers the originals if they ask.\r\n` });
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${slug(l.name)}-staged-photos.zip"`, 'Cache-Control': 'no-store' });
      return res.end(zip(files, new Date(now())));
    }
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? 400 : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      send(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  Object.assign(server, { store, password, idle: () => running === 0 && queue.length === 0 });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', async () => {
    console.log(`Dollhouse is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No DOLLHOUSE_PASSWORD set, so it only works from this computer.');
    if (!(await hasFfmpeg())) console.log('  ffmpeg isn\'t installed. Dollhouse needs it to read photos: install ffmpeg, or use the Docker image.');
  });
  process.on('SIGTERM', () => process.exit(0));
  process.on('SIGINT', () => process.exit(0));
}
