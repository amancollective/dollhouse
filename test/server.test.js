import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { start, fakeServices, photo, KEYS, tmpDir } from './helpers.js';
import { staticFile } from '../server.mjs';
import { size } from '../src/images.js';

async function listingWithPhoto(t, { name = '12 Elm St', file = 'Living room.jpg', data = photo() } = {}) {
  const { listing } = await t.json('/api/listings', { method: 'POST', body: { name } });
  const r = await t.call(`/api/listings/${listing.id}/photos`, { method: 'POST', raw: data, headers: { 'X-Filename': encodeURIComponent(file), 'Content-Type': 'application/octet-stream' } });
  assert.equal(r.status, 201, await r.clone().text());
  return { listing, photo: (await r.json()).photo };
}

test('the app loads, and only from this computer without a password', async () => {
  const t = await start();
  try {
    const page = await fetch(`${t.base}/app/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    const s = await t.json('/api/state');
    assert.equal(s.settings.provider, 'openai');
    assert.equal(s.settings.label, true);
    assert.equal(s.settings.labelText, 'Virtually staged');
    assert.equal(s.ffmpeg, true);
    // Changes need the app's header.
    const r = await fetch(`${t.base}/api/listings`, { method: 'POST', body: '{"name":"x"}' });
    assert.equal(r.status, 403);
    // A request that came through a proxy is not "this computer".
    const p = await fetch(`${t.base}/api/state`, { headers: { 'X-Forwarded-For': '203.0.113.9' } });
    assert.equal(p.status, 401);
  } finally { await t.close(); }
});

test('a password protects everything', async () => {
  const t = await start({ DOLLHOUSE_PASSWORD: 'open sesame' });
  try {
    assert.equal((await t.call('/api/state')).status, 401);
    assert.equal((await t.call('/api/login', { method: 'POST', body: { password: 'nope' } })).status, 401);
    assert.equal((await t.call('/api/login', { method: 'POST', body: { password: 'open sesame' } })).status, 200);
    assert.equal((await t.call('/api/state')).status, 200);
  } finally { await t.close(); }
});

test('photos: upload, resize, previews and the formats it turns down', async () => {
  const t = await start();
  try {
    const { listing, photo: p } = await listingWithPhoto(t, { data: photo({ width: 4000, height: 3000, format: 'png' }) });
    assert.equal(p.name, 'Living room');
    assert.deepEqual([p.width, p.height], [2048, 1536]);
    const orig = await t.call(`/api/photos/${p.id}/original`);
    assert.equal(orig.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(await size(Buffer.from(await orig.arrayBuffer())), { width: 2048, height: 1536 });
    assert.equal((await size(Buffer.from(await (await t.call(`/api/photos/${p.id}/thumb`)).arrayBuffer()))).width, 480);
    // Not a photo
    let r = await t.call(`/api/listings/${listing.id}/photos`, { method: 'POST', raw: Buffer.from('hello'), headers: { 'Content-Type': 'application/octet-stream' } });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /JPEG, PNG or WebP/);
    // An iPhone HEIC file gets its own message.
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(32)]);
    r = await t.call(`/api/listings/${listing.id}/photos`, { method: 'POST', raw: heic, headers: { 'Content-Type': 'application/octet-stream' } });
    assert.match((await r.json()).error, /HEIC/);
    // Room and style
    r = await t.call(`/api/photos/${p.id}`, { method: 'PUT', body: { room: 'garage' } });
    assert.equal(r.status, 400);
    const u = await t.json(`/api/photos/${p.id}`, { method: 'PUT', body: { room: 'bedroom', style: 'coastal', notes: 'twin beds' } });
    assert.equal(u.photo.room, 'bedroom');
  } finally { await t.close(); }
});

test('staging with OpenAI: the key, the instructions, the label and approving', async () => {
  const svc = await fakeServices();
  const t = await start(svc.env);
  try {
    const { listing, photo: p } = await listingWithPhoto(t);
    // No key yet
    let r = await t.call(`/api/photos/${p.id}/stage`, { method: 'POST', body: {} });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /OpenAI key/);
    await t.json('/api/settings', { method: 'PUT', body: { keys: { openai: KEYS.openai } } });
    // The key is kept owner-only and never sent back.
    assert.equal(fs.statSync(path.join(t.dataDir, 'config.json')).mode & 0o777, 0o600);
    const s = await t.json('/api/state');
    assert.equal(s.settings.keys.openai, true);
    assert.ok(!JSON.stringify(s).includes(KEYS.openai));

    r = await t.call(`/api/photos/${p.id}/stage`, { method: 'POST', body: { room: 'dining', style: 'farmhouse', notes: 'a round table' } });
    assert.equal(r.status, 202);
    const { version, imagesLeft } = await r.json();
    assert.equal(imagesLeft, 99);
    await t.settle();
    const sent = svc.calls.find((c) => c.path === '/openai/v1/images/edits');
    assert.match(sent.body.prompt, /dining room/);
    assert.match(sent.body.prompt, /modern farmhouse/);
    assert.match(sent.body.prompt, /a round table/);
    assert.match(sent.body.images[0].image_url, /^data:image\/jpeg;base64,/);
    assert.equal(sent.body.model, undefined);

    let st = await t.json('/api/state');
    const v = st.listings[0].photos[0].versions[0];
    assert.equal(v.status, 'done', v.error);
    // The staged photo comes back the same size as the original, whatever size the service made.
    const plain = Buffer.from(await (await t.call(`/api/versions/${version.id}/thumb`)).arrayBuffer());
    assert.equal((await size(plain)).width, 480);
    const img = await t.call(`/api/versions/${version.id}/image?download`);
    assert.match(img.headers.get('content-disposition'), /12-elm-st-living-room-staged\.jpg/);
    const labelled = Buffer.from(await img.arrayBuffer());
    assert.deepEqual(await size(labelled), { width: 1200, height: 900 });
    // The label is stamped on: the bottom left corner is dark, where the plain staged photo is olive.
    const corner = (buf) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vf', 'crop=4:4:40:ih-40,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { input: buf });
    const stored = fs.readFileSync(path.join(t.dataDir, 'staged', `${version.id}.jpg`));
    assert.ok(corner(labelled)[1] < corner(stored)[1] - 20, 'label is drawn');

    // No download until something is approved.
    r = await t.call(`/api/listings/${listing.id}/download`);
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /Approve/);
    await t.json(`/api/versions/${version.id}`, { method: 'PUT', body: { approved: true } });
    st = await t.json('/api/state');
    assert.equal(st.listings[0].photos[0].versions[0].approved, true);

    r = await t.call(`/api/listings/${listing.id}/download`);
    assert.equal(r.headers.get('content-type'), 'application/zip');
    const zipFile = path.join(tmpDir(), 'photos.zip');
    fs.writeFileSync(zipFile, Buffer.from(await r.arrayBuffer()));
    const list = execFileSync('unzip', ['-Z1', zipFile]).toString().trim().split('\n').sort();
    assert.deepEqual(list, ['READ-ME.txt', 'living-room-original.jpg', 'living-room-virtually-staged.jpg']);
    execFileSync('unzip', ['-tq', zipFile]);
    assert.match(execFileSync('unzip', ['-p', zipFile, 'READ-ME.txt']).toString(), /labelled "Virtually staged"/);

    // Turning the label off is the owner's call, and the read-me says so.
    await t.json('/api/settings', { method: 'PUT', body: { label: false } });
    const unl = Buffer.from(await (await t.call(`/api/versions/${version.id}/image`)).arrayBuffer());
    assert.ok(unl.equals(stored));
    r = await t.call(`/api/listings/${listing.id}/download`);
    fs.writeFileSync(zipFile, Buffer.from(await r.arrayBuffer()));
    assert.match(execFileSync('unzip', ['-p', zipFile, 'READ-ME.txt']).toString(), /not labelled/);
  } finally { await t.close(); await svc.close(); }
});

test('the service\'s errors reach the user, and the monthly limit holds', async () => {
  const svc = await fakeServices();
  const t = await start(svc.env);
  try {
    const { photo: p } = await listingWithPhoto(t);
    await t.json('/api/settings', { method: 'PUT', body: { keys: { openai: 'sk-wrong' }, monthlyLimit: 2 } });
    await t.call(`/api/photos/${p.id}/stage`, { method: 'POST', body: {} });
    await t.settle();
    let v = (await t.json('/api/state')).listings[0].photos[0].versions[0];
    assert.equal(v.status, 'failed');
    assert.match(v.error, /OpenAI turned down the key: Incorrect API key/);

    await t.json('/api/settings', { method: 'PUT', body: { keys: { openai: KEYS.openai } } });
    svc.state.openaiFails = 'Your request was rejected by the safety system.';
    await t.call(`/api/photos/${p.id}/stage`, { method: 'POST', body: {} });
    await t.settle();
    v = (await t.json('/api/state')).listings[0].photos[0].versions[1];
    assert.match(v.error, /refused this photo/);

    const r = await t.call(`/api/photos/${p.id}/stage`, { method: 'POST', body: {} });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /this month's 2 photos/);
    // A version that failed can be removed.
    assert.equal((await t.call(`/api/versions/${v.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await t.call(`/api/versions/${v.id}`, { method: 'PUT', body: { approved: true } })).status, 404);
  } finally { await t.close(); await svc.close(); }
});

test('staging with fal and with Replicate', async () => {
  const svc = await fakeServices();
  const t = await start({ ...svc.env, DOLLHOUSE_FAL_KEY: KEYS.fal, DOLLHOUSE_REPLICATE_KEY: KEYS.replicate });
  try {
    const { photo: p } = await listingWithPhoto(t);
    const s = await t.json('/api/state');
    assert.deepEqual(s.settings.keysFromServer, { openai: false, fal: true, replicate: true });

    await t.json('/api/settings', { method: 'PUT', body: { provider: 'fal' } });
    await t.call(`/api/photos/${p.id}/stage`, { method: 'POST', body: {} });
    await t.settle();
    const falPost = svc.calls.find((c) => c.method === 'POST' && c.path.startsWith('/fal/'));
    assert.equal(falPost.path, '/fal/fal-ai/flux-pro/kontext');
    assert.match(falPost.body.image_url, /^data:image\/jpeg/);
    assert.ok(svc.calls.filter((c) => c.path.endsWith('/status')).length >= 2, 'waited for fal');

    await t.json('/api/settings', { method: 'PUT', body: { provider: 'replicate', models: { replicate: 'acme/stager' }, replicateInput: 'image' } });
    await t.call(`/api/photos/${p.id}/stage`, { method: 'POST', body: {} });
    await t.settle();
    const rep = svc.calls.find((c) => c.method === 'POST' && c.path.startsWith('/replicate/'));
    assert.equal(rep.path, '/replicate/v1/models/acme/stager/predictions');
    assert.match(rep.body.input.image, /^data:image\/jpeg/);

    svc.state.replicateStatus = 'failed';
    await t.call(`/api/photos/${p.id}/stage`, { method: 'POST', body: {} });
    await t.settle();
    const vs = (await t.json('/api/state')).listings[0].photos[0].versions;
    assert.deepEqual(vs.map((v) => v.status), ['done', 'done', 'failed']);
    assert.deepEqual(vs.map((v) => v.provider), ['fal', 'replicate', 'replicate']);
    assert.match(vs[2].error, /NSFW/);
    // Only one approved version per photo.
    await t.json(`/api/versions/${vs[0].id}`, { method: 'PUT', body: { approved: true } });
    await t.json(`/api/versions/${vs[1].id}`, { method: 'PUT', body: { approved: true } });
    const after = (await t.json('/api/state')).listings[0].photos[0].versions;
    assert.deepEqual(after.map((v) => v.approved), [false, true, false]);
    // A failed version can't be approved.
    assert.equal((await t.call(`/api/versions/${vs[2].id}`, { method: 'PUT', body: { approved: true } })).status, 400);
  } finally { await t.close(); await svc.close(); }
});

test('settings turn down bad input', async () => {
  const t = await start();
  try {
    for (const body of [{ provider: 'midjourney' }, { keys: { openai: 'has spaces in it' } }, { models: { fal: 'bad model!' } }, { monthlyLimit: -1 }, { labelText: '   ' }, { replicateInput: 'Image Input' }]) {
      const r = await t.call('/api/settings', { method: 'PUT', body });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
  } finally { await t.close(); }
});

test('a restart marks unfinished work as failed, and removing a listing removes its files', async () => {
  const dataDir = tmpDir();
  let t = await start({}, { dataDir });
  const { listing, photo: p } = await listingWithPhoto(t);
  const s = t.server.store;
  s.addVersion(p.id, { provider: 'openai', model: '' });
  await t.close();
  t = await start({}, { dataDir });
  try {
    const v = (await t.json('/api/state')).listings[0].photos[0].versions[0];
    assert.equal(v.status, 'failed');
    assert.match(v.error, /restarted/);
    assert.ok(fs.existsSync(path.join(dataDir, 'photos', `${p.id}.jpg`)));
    await t.json(`/api/listings/${listing.id}`, { method: 'DELETE' });
    assert.ok(!fs.existsSync(path.join(dataDir, 'photos', `${p.id}.jpg`)));
  } finally { await t.close(); }
});

test('only the site folders are served', () => {
  assert.ok(staticFile('/app/'));
  assert.equal(staticFile('/../server.mjs'), null);
  assert.equal(staticFile('/data/config.json'), null);
  assert.equal(staticFile('/app/%2e%2e/%2e%2e/server.mjs'), null);
});
