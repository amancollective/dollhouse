import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from '../server.mjs';

export const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dollhouse-test-'));
export const NOW = Date.parse('2027-03-10T12:00:00Z');
export const KEYS = { openai: 'sk-test-0123456789', fal: 'fal-test-key', replicate: 'r8_test_token' };

/** A made-up photo from ffmpeg: a plain colour with a test pattern, in the given format. */
export function photo({ width = 1200, height = 900, color = 'beige', format = 'mjpeg' } = {}) {
  return execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:size=${width}x${height}`, '-frames:v', '1', '-f', 'image2', '-c:v', format, 'pipe:1'], { maxBuffer: 50e6 });
}

/** Pretend OpenAI, fal and Replicate, all on one server. Each sends back a "staged" photo of a different size. */
export async function fakeServices() {
  const calls = [];
  const staged = photo({ width: 1024, height: 1024, color: 'olive' });
  let base = '';
  const state = { openaiFails: null, replicateStatus: 'succeeded', polls: 0 };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url, 'http://x');
    calls.push({ method: req.method, path: url.pathname, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
    const out = (status, o) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (url.pathname === '/image.jpg') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(staged); }
    // OpenAI
    if (url.pathname === '/openai/v1/images/edits') {
      if (req.headers.authorization !== `Bearer ${KEYS.openai}`) return out(401, { error: { message: 'Incorrect API key provided.' } });
      if (state.openaiFails) return out(400, { error: { message: state.openaiFails } });
      return out(200, { data: [{ b64_json: staged.toString('base64') }] });
    }
    // fal
    if (url.pathname.startsWith('/fal/')) {
      if (req.headers.authorization !== `Key ${KEYS.fal}`) return out(401, { detail: 'Unauthorized' });
      if (req.method === 'POST') return out(200, { request_id: 'r1', status_url: `${base}/fal/requests/r1/status`, response_url: `${base}/fal/requests/r1` });
      if (url.pathname.endsWith('/status')) { state.polls++; return out(200, { status: state.polls < 2 ? 'IN_PROGRESS' : 'COMPLETED' }); }
      return out(200, { images: [{ url: `${base}/image.jpg` }] });
    }
    // Replicate
    if (url.pathname.startsWith('/replicate/v1/')) {
      if (req.headers.authorization !== `Bearer ${KEYS.replicate}`) return out(401, { detail: 'Invalid token.' });
      if (req.method === 'POST') return out(201, { id: 'p1', status: 'starting' });
      return out(200, state.replicateStatus === 'failed' ? { id: 'p1', status: 'failed', error: 'NSFW content detected' } : { id: 'p1', status: 'succeeded', output: `${base}/image.jpg` });
    }
    out(404, { error: 'Not found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  return {
    calls, state, staged,
    env: { DOLLHOUSE_OPENAI_BASE: `${base}/openai`, DOLLHOUSE_FAL_BASE: `${base}/fal`, DOLLHOUSE_REPLICATE_BASE: `${base}/replicate` },
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  };
}

export async function start(env = {}, { dataDir = tmpDir(), clock = { t: NOW } } = {}) {
  const server = createServer({ env, dataDir, log: () => {}, now: () => clock.t, pollMs: 5 });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (p, { method = 'GET', body, raw, headers = {} } = {}) => {
    const h = { ...(method !== 'GET' ? { 'X-Dollhouse': '1' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers };
    const r = await fetch(base + p, { method, headers: h, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return r;
  };
  const json = async (p, o) => (await call(p, o)).json();
  const settle = async () => { for (let i = 0; i < 400 && !server.idle(); i++) await new Promise((r) => setTimeout(r, 10)); };
  return { server, base, call, json, settle, dataDir, clock, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
