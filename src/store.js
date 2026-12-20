// Dollhouse's data, kept in the data folder:
//   config.json     image service keys and settings (readable by its owner only)
//   dollhouse.json  listings, photos, staged versions and this month's usage
//   photos/         each original photo, as a JPEG, and its preview
//   staged/         each staged version, without the label, and its preview
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PROVIDERS } from './providers.js';
import { ROOMS, STYLES } from './prompt.js';

export class InputError extends Error {}
const id = () => crypto.randomBytes(6).toString('hex');
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function writeJson(file, data, mode) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}

export class Store {
  constructor(dir, { now = () => Date.now() } = {}) {
    this.dir = dir;
    this.now = now;
    for (const d of ['photos', 'staged']) fs.mkdirSync(path.join(dir, d), { recursive: true });
    this.configFile = path.join(dir, 'config.json');
    this.dataFile = path.join(dir, 'dollhouse.json');
    const c = readJson(this.configFile, {});
    this.config = { provider: 'openai', keys: {}, models: {}, replicateInput: 'input_image', monthlyLimit: 100, label: true, labelText: 'Virtually staged', ...c, keys: { ...c.keys }, models: { fal: PROVIDERS.fal.example, replicate: PROVIDERS.replicate.example, ...c.models } };
    const d = readJson(this.dataFile, {});
    this.listings = d.listings ?? [];
    this.usage = d.usage ?? { month: '', count: 0 };
    // Anything that was being staged when the server stopped didn't finish.
    for (const v of this.versions()) if (v.status === 'queued' || v.status === 'working') { v.status = 'failed'; v.error = 'Dollhouse restarted before this finished. Try again.'; }
  }
  iso() { return new Date(this.now()).toISOString(); }
  saveConfig() { writeJson(this.configFile, this.config, 0o600); }
  save() { writeJson(this.dataFile, { listings: this.listings, usage: this.usage }); }

  // ----- settings and usage -----
  imagesLeft() {
    const month = this.iso().slice(0, 7);
    if (this.usage.month !== month) this.usage = { month, count: 0 };
    return Math.max(0, this.config.monthlyLimit - this.usage.count);
  }
  spend() {
    if (this.imagesLeft() <= 0) throw new InputError(`You've staged this month's ${this.config.monthlyLimit} photos. Raise the limit in Settings, or wait for next month.`);
    this.usage.count++;
    this.save();
  }
  setSettings(input = {}) {
    const c = this.config;
    if (input.provider !== undefined) { if (!PROVIDERS[input.provider]) throw new InputError('Choose OpenAI, fal or Replicate.'); c.provider = input.provider; }
    for (const [p, k] of Object.entries(input.keys ?? {})) {
      if (!PROVIDERS[p]) continue;
      if (k === null) delete c.keys[p];
      else if (typeof k === 'string' && k.trim()) { if (/\s/.test(k.trim()) || k.length > 300) throw new InputError('That doesn\'t look like an API key.'); c.keys[p] = k.trim(); }
    }
    for (const [p, m] of Object.entries(input.models ?? {})) {
      if (!PROVIDERS[p]) continue;
      const v = text(m, 120);
      if (v && !/^[\w.@:/-]+$/.test(v)) throw new InputError('A model name has letters, numbers, dots, dashes and slashes only.');
      c.models[p] = v;
    }
    if (input.replicateInput !== undefined) { const v = text(input.replicateInput, 40); if (!/^[a-z_]{1,40}$/.test(v)) throw new InputError('The photo input name should be a word like input_image.'); c.replicateInput = v; }
    if (input.monthlyLimit !== undefined) { const n = Number(input.monthlyLimit); if (!(Number.isInteger(n) && n >= 0 && n <= 100000)) throw new InputError('The monthly limit should be a whole number.'); c.monthlyLimit = n; }
    if (input.label !== undefined) c.label = Boolean(input.label);
    if (input.labelText !== undefined) { const v = text(input.labelText, 40); if (!v) throw new InputError('The label needs some words, like Virtually staged.'); c.labelText = v; }
    this.saveConfig();
  }

  // ----- listings -----
  listing(lid) { return this.listings.find((l) => l.id === lid) ?? null; }
  addListing(input) {
    const name = text(input.name, 120);
    if (!name) throw new InputError('Give the listing a name, like its address.');
    const l = { id: id(), name, createdAt: this.iso(), photos: [] };
    this.listings.unshift(l);
    this.save();
    return l;
  }
  renameListing(lid, name) { const l = this.listing(lid); if (!l) return null; const n = text(name, 120); if (!n) throw new InputError('Give the listing a name.'); l.name = n; this.save(); return l; }
  removeListing(lid) {
    const l = this.listing(lid);
    if (!l) return false;
    for (const p of l.photos) this.dropPhotoFiles(p);
    this.listings = this.listings.filter((x) => x !== l);
    this.save();
    return true;
  }

  // ----- photos -----
  findPhoto(pid) { for (const l of this.listings) { const p = l.photos.find((x) => x.id === pid); if (p) return { listing: l, photo: p }; } return null; }
  photoFile(pid, kind = '') { return path.join(this.dir, 'photos', `${pid}${kind ? `.${kind}` : ''}.jpg`); }
  addPhoto(lid, { name, data, thumb, width, height }) {
    const l = this.listing(lid);
    if (!l) return null;
    if (l.photos.length >= 60) throw new InputError('A listing holds up to 60 photos.');
    const p = { id: id(), name: text(name, 120) || 'Photo', room: 'living', style: 'modern', notes: '', width, height, uploadedAt: this.iso(), versions: [] };
    fs.writeFileSync(this.photoFile(p.id), data);
    fs.writeFileSync(this.photoFile(p.id, 'thumb'), thumb);
    l.photos.push(p);
    this.save();
    return p;
  }
  setPhoto(pid, input) {
    const f = this.findPhoto(pid);
    if (!f) return null;
    if (input.room !== undefined) { if (!ROOMS[input.room]) throw new InputError('Choose a room type.'); f.photo.room = input.room; }
    if (input.style !== undefined) { if (!STYLES[input.style]) throw new InputError('Choose a style.'); f.photo.style = input.style; }
    if (input.notes !== undefined) f.photo.notes = text(input.notes, 300);
    this.save();
    return f.photo;
  }
  dropPhotoFiles(p) {
    for (const f of [this.photoFile(p.id), this.photoFile(p.id, 'thumb')]) fs.rmSync(f, { force: true });
    for (const v of p.versions) this.dropVersionFiles(v);
  }
  removePhoto(pid) {
    const f = this.findPhoto(pid);
    if (!f) return false;
    this.dropPhotoFiles(f.photo);
    f.listing.photos = f.listing.photos.filter((x) => x !== f.photo);
    this.save();
    return true;
  }

  // ----- staged versions -----
  versions() { return this.listings.flatMap((l) => l.photos.flatMap((p) => p.versions)); }
  findVersion(vid) { for (const l of this.listings) for (const p of l.photos) { const v = p.versions.find((x) => x.id === vid); if (v) return { listing: l, photo: p, version: v }; } return null; }
  stagedFile(vid, kind = '') { return path.join(this.dir, 'staged', `${vid}${kind ? `.${kind}` : ''}.jpg`); }
  addVersion(pid, { provider, model }) {
    const f = this.findPhoto(pid);
    if (!f) return null;
    if (f.photo.versions.length >= 12) throw new InputError('Remove some versions of this photo first: Dollhouse keeps up to 12.');
    const v = { id: id(), status: 'queued', room: f.photo.room, style: f.photo.style, notes: f.photo.notes, provider, model, createdAt: this.iso(), approved: false };
    f.photo.versions.push(v);
    this.save();
    return v;
  }
  dropVersionFiles(v) { for (const f of [this.stagedFile(v.id), this.stagedFile(v.id, 'thumb')]) fs.rmSync(f, { force: true }); }
  removeVersion(vid) {
    const f = this.findVersion(vid);
    if (!f) return false;
    if (f.version.status === 'working') throw new InputError('Wait until this version has finished.');
    this.dropVersionFiles(f.version);
    f.photo.versions = f.photo.versions.filter((x) => x !== f.version);
    this.save();
    return true;
  }
  approve(vid, approved) {
    const f = this.findVersion(vid);
    if (!f) return null;
    if (f.version.status !== 'done') throw new InputError('Only a finished version can be approved.');
    // One approved version per photo.
    for (const v of f.photo.versions) v.approved = false;
    f.version.approved = Boolean(approved);
    f.version.approvedAt = approved ? this.iso() : null;
    this.save();
    return f.version;
  }
}
