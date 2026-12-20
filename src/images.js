// Photos, through ffmpeg: read what a picture is, make a JPEG of a sensible size,
// stamp the "Virtually staged" label and make small previews.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
const join = path.join;

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_FONT = path.join(here, '..', 'assets', 'fonts', 'Epilogue-Bold.ttf');

function run(args, input, { timeoutMs = 60e3, bin = 'ffmpeg' } = {}) {
  return new Promise((resolve, reject) => {
    let p;
    try { p = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { return reject(e); }
    const out = [];
    let err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err = (err + d).slice(-1500); });
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve({ out: Buffer.concat(out), err }) : reject(new Error(err.trim().split('\n').at(-1) || 'ffmpeg couldn\'t read that picture.')); });
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}

let ok;
export async function hasFfmpeg() {
  if (ok !== undefined) return ok;
  try { await run(['-hide_banner', '-version'], Buffer.alloc(0), { timeoutMs: 10e3 }); ok = true; } catch { ok = false; }
  return ok;
}

/** What kind of picture the bytes are, by their first bytes. */
export function sniff(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length > 12 && buf.toString('latin1', 4, 8) === 'ftyp' && /hei[cx]|mif1/.test(buf.toString('latin1', 8, 12))) return 'image/heic';
  return null;
}

/** Width and height, read with ffmpeg. */
export async function size(data) {
  const { err } = await run(['-hide_banner', '-i', 'pipe:0', '-frames:v', '1', '-f', 'null', '-'], data).catch((e) => ({ err: e.message }));
  const m = /Video:.*?(\d{2,5})x(\d{2,5})/.exec(err);
  if (!m) throw new Error('Dollhouse couldn\'t read that photo. Try saving it as a JPEG.');
  return { width: Number(m[1]), height: Number(m[2]) };
}

/** A JPEG no bigger than maxSide on its longest side, upright, with no extra data kept. */
export async function normalise(data, maxSide = 2048) {
  const vf = `scale='if(gt(iw,ih),min(${maxSide},iw),-2)':'if(gt(iw,ih),-2,min(${maxSide},ih))'`;
  const { out } = await run(['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-frames:v', '1', '-vf', vf, '-map_metadata', '-1', '-q:v', '3', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'], data);
  if (out.length < 100) throw new Error('Dollhouse couldn\'t read that photo.');
  return out;
}

/** The photo resized to match the original's width and height, so the two compare side by side. */
export async function matchSize(data, width, height) {
  const vf = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`;
  const { out } = await run(['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-frames:v', '1', '-vf', vf, '-map_metadata', '-1', '-q:v', '3', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'], data);
  return out;
}

const escPath = (s) => s.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");

/** Stamps a label in the bottom left corner, sized to the photo. The text goes in a file, so no character in it can change the filter. */
export async function stamp(data, { text = 'Virtually staged', font = DEFAULT_FONT, width } = {}) {
  const w = width ?? (await size(data)).width;
  const fs = Math.max(14, Math.round(w * 0.026));
  const pad = Math.round(fs * 0.55);
  const dir = await mkdtemp(join(tmpdir(), 'dollhouse-'));
  const file = join(dir, 'label.txt');
  try {
    await writeFile(file, String(text).replace(/[\r\n]+/g, ' ').slice(0, 80));
    const vf = `drawtext=fontfile='${escPath(font)}':textfile='${escPath(file)}':expansion=none:fontsize=${fs}:fontcolor=white:box=1:boxcolor=0x22302A@0.78:boxborderw=${pad}:x=${pad * 2}:y=h-text_h-${pad * 2}`;
    const { out } = await run(['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-frames:v', '1', '-vf', vf, '-q:v', '3', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'], data);
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A small preview, 480 pixels wide. */
export async function thumb(data) {
  const { out } = await run(['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '5', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'], data);
  return out;
}
