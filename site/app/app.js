// The Dollhouse app. It talks to the Dollhouse server, which keeps the photos and
// sends them to your image service. On GitHub Pages (or with #demo) it runs a demo
// with made-up rooms, where staging is pretend and nothing leaves the page.
const $ = (id) => document.getElementById(id);
const DEMO = location.hostname.endsWith('github.io') || location.protocol === 'file:' || location.hash === '#demo' || sessionStorage.getItem('dollhouse:demo') === '1';
if (location.hash === '#demo') { sessionStorage.setItem('dollhouse:demo', '1'); history.replaceState(null, '', '#listings'); }
const ROOM_FALLBACK = { living: 'living room', bedroom: 'bedroom', dining: 'dining room', office: 'home office', kitchen: 'kitchen', kids: 'child\'s bedroom', nursery: 'nursery', patio: 'patio or deck' };

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid);
  return e;
}
let toastTimer;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 5000); }
const showError = (id, msg) => { $(id).textContent = msg || ''; $(id).hidden = !msg; };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const day = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// ----- talking to the server -----
class ApiError extends Error { constructor(msg, status, body) { super(msg); this.status = status; this.body = body; } }
const server = {
  async call(path, { method = 'GET', body, raw, headers = {} } = {}) {
    let res;
    try {
      res = await fetch(path, { method, credentials: 'same-origin', headers: { ...(method !== 'GET' ? { 'X-Dollhouse': '1' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: raw ?? (body ? JSON.stringify(body) : undefined) });
    } catch { throw new ApiError('Dollhouse isn\'t answering. Is the server running?', 0, {}); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(j.error || `Something went wrong (${res.status}).`, res.status, j);
    return j;
  },
  state() { return this.call('../api/state'); },
  addListing(name) { return this.call('../api/listings', { method: 'POST', body: { name } }); },
  renameListing(id, name) { return this.call(`../api/listings/${id}`, { method: 'PUT', body: { name } }); },
  removeListing(id) { return this.call(`../api/listings/${id}`, { method: 'DELETE' }); },
  upload(lid, file) { return this.call(`../api/listings/${lid}/photos`, { method: 'POST', raw: file, headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) } }); },
  setPhoto(id, body) { return this.call(`../api/photos/${id}`, { method: 'PUT', body }); },
  removePhoto(id) { return this.call(`../api/photos/${id}`, { method: 'DELETE' }); },
  stage(id, body) { return this.call(`../api/photos/${id}/stage`, { method: 'POST', body }); },
  approve(id, approved) { return this.call(`../api/versions/${id}`, { method: 'PUT', body: { approved } }); },
  removeVersion(id) { return this.call(`../api/versions/${id}`, { method: 'DELETE' }); },
  saveSettings(body) { return this.call('../api/settings', { method: 'PUT', body }); },
  login(password) { return this.call('../api/login', { method: 'POST', body: { password } }); },
  photoUrl: (p, kind = 'original') => `../api/photos/${p.id}/${kind}`,
  versionUrl: (v, kind = 'image') => `../api/versions/${v.id}/${kind}`,
  downloadUrl: (l) => `../api/listings/${l.id}/download`,
  versionDownloadUrl: (v) => `../api/versions/${v.id}/image?download`,
};

// ----- the demo: the same calls, kept in this page -----
function demoBackend() {
  let n = 0;
  const id = () => `demo${String(++n).padStart(8, '0')}`;
  const now = () => new Date().toISOString();
  const s = {
    listings: [{ id: id(), name: '27 Larch Lane (example)', createdAt: now(), photos: [
      { id: id(), name: 'Living room', room: 'living', style: 'scandinavian', notes: '', width: 1200, height: 900, demo: 'living', versions: [] },
      { id: id(), name: 'Main bedroom', room: 'bedroom', style: 'modern', notes: '', width: 1200, height: 900, demo: 'bedroom', versions: [] },
    ] }],
    settings: { provider: 'openai', models: { openai: '', fal: 'fal-ai/flux-pro/kontext', replicate: 'black-forest-labs/flux-kontext-pro' }, replicateInput: 'input_image', monthlyLimit: 100, label: true, labelText: 'Virtually staged', imagesLeft: 99, keys: { openai: true, fal: false, replicate: false }, keysFromServer: { openai: false, fal: false, replicate: false } },
    providers: { openai: { name: 'OpenAI', keyHelp: 'An OpenAI API key that can use image editing.', modelHelp: 'Optional. Leave empty for OpenAI\'s default image model.', example: '' }, fal: { name: 'fal', keyHelp: 'A fal.ai API key.', modelHelp: 'The model id of an image-editing model on fal.', example: 'fal-ai/flux-pro/kontext' }, replicate: { name: 'Replicate', keyHelp: 'A Replicate API token.', modelHelp: 'An image-editing model on Replicate, as owner/name.', example: 'black-forest-labs/flux-kontext-pro' } },
    rooms: ROOM_FALLBACK,
    styles: { modern: 'modern', scandinavian: 'Scandinavian', traditional: 'traditional', midcentury: 'mid-century modern', coastal: 'coastal', industrial: 'industrial', farmhouse: 'modern farmhouse' },
    ffmpeg: true, setup: { passwordSet: false }, demo: true,
  };
  s.listings[0].photos[0].versions.push({ id: id(), status: 'done', room: 'living', style: 'scandinavian', provider: 'openai', createdAt: now(), approved: true });
  const photo = (pid) => s.listings.flatMap((l) => l.photos).find((p) => p.id === pid);
  const version = (vid) => { for (const l of s.listings) for (const p of l.photos) { const v = p.versions.find((x) => x.id === vid); if (v) return { p, v }; } return null; };
  const ok = (x = { ok: true }) => Promise.resolve(JSON.parse(JSON.stringify(x)));
  return {
    state: () => ok(s),
    addListing(name) { const l = { id: id(), name: name.trim() || 'Listing', createdAt: now(), photos: [] }; s.listings.unshift(l); return ok({ listing: l }); },
    renameListing(lid, name) { s.listings.find((l) => l.id === lid).name = name; return ok(); },
    removeListing(lid) { s.listings = s.listings.filter((l) => l.id !== lid); return ok(); },
    upload() { return Promise.reject(new ApiError('In the demo you can\'t add your own photos. Run your own Dollhouse to stage real ones.', 400, {})); },
    setPhoto(pid, body) { Object.assign(photo(pid), body); return ok(); },
    removePhoto(pid) { for (const l of s.listings) l.photos = l.photos.filter((p) => p.id !== pid); return ok(); },
    stage(pid, body) {
      if (s.settings.imagesLeft <= 0) return Promise.reject(new ApiError('You\'ve staged this month\'s photos.', 400, {}));
      const p = photo(pid);
      Object.assign(p, body);
      const v = { id: id(), status: 'working', room: p.room, style: p.style, provider: s.settings.provider, createdAt: now(), approved: false };
      p.versions.push(v);
      s.settings.imagesLeft--;
      setTimeout(() => { v.status = 'done'; }, 1800);
      return ok({ version: v });
    },
    approve(vid, approved) { const f = version(vid); for (const x of f.p.versions) x.approved = false; f.v.approved = approved; return ok(); },
    removeVersion(vid) { const f = version(vid); f.p.versions = f.p.versions.filter((x) => x !== f.v); return ok(); },
    saveSettings(body) {
      const c = s.settings;
      for (const k of ['provider', 'replicateInput', 'monthlyLimit', 'label', 'labelText']) if (body[k] !== undefined) c[k] = body[k];
      Object.assign(c.models, body.models);
      for (const [p, k] of Object.entries(body.keys ?? {})) c.keys[p] = k !== null;
      return ok();
    },
    login: () => ok(),
    photoUrl: (p) => `../demo/${p.demo ?? 'living'}-empty.svg`,
    versionUrl(v) { const f = version(v.id); return `../demo/${f?.p.demo ?? 'living'}-staged.svg`; },
    downloadUrl: () => '#',
    versionDownloadUrl: () => '#',
  };
}
const api = DEMO ? demoBackend() : server;

// ----- state -----
let S = null;
let selected = localStorage.getItem('dollhouse:selected') || '';
let pollTimer = null;
const listing = () => S?.listings.find((l) => l.id === selected) ?? S?.listings[0] ?? null;

async function refresh() {
  clearTimeout(pollTimer);
  try {
    S = await api.state();
  } catch (e) {
    if (e.status === 401) return showSignin(e.body?.passwordSet);
    $('offline').hidden = false;
    for (const t of TABS) $(t).hidden = true;
    return;
  }
  $('signin').hidden = true;
  $('offline').hidden = true;
  render();
  const busy = S.listings.some((l) => l.photos.some((p) => p.versions.some((v) => v.status === 'queued' || v.status === 'working')));
  if (busy) pollTimer = setTimeout(refresh, DEMO ? 600 : 2500);
}

function showSignin(passwordSet) {
  for (const t of TABS) $(t).hidden = true;
  $('signin').hidden = false;
  if (!passwordSet) showError('signin-error', 'Dollhouse only opens on the computer it runs on until a password is set. Set DOLLHOUSE_PASSWORD on the server to use it from here.');
}
$('signin-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api.login($('password').value); $('password').value = ''; showError('signin-error', ''); await refresh(); showTab(); } catch (err) { showError('signin-error', err.message); }
});
$('try-demo').addEventListener('click', () => { sessionStorage.setItem('dollhouse:demo', '1'); });
window.addEventListener('hashchange', () => { if (location.hash === '#demo') location.reload(); });

// ----- tabs -----
const TABS = ['listings', 'settings'];
function showTab() {
  if (!S) return;
  const tab = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'listings';
  for (const t of TABS) $(t).hidden = t !== tab;
  for (const a of document.querySelectorAll('#tabs a')) { if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
}
window.addEventListener('hashchange', showTab);

function render() {
  const st = S.settings;
  $('left').textContent = `${st.imagesLeft} of ${st.monthlyLimit} photos left this month`;
  renderListings();
  renderSettings();
  showTab();
}

// ----- listings -----
function renderListings() {
  const ul = $('listing-list');
  ul.replaceChildren();
  const cur = listing();
  $('no-listings').hidden = S.listings.length > 0;
  for (const l of S.listings) {
    const staged = l.photos.filter((p) => p.versions.some((v) => v.approved)).length;
    ul.append(el('li', {}, el('button', { type: 'button', 'aria-current': l === cur ? 'true' : 'false', onclick: () => { selected = l.id; localStorage.setItem('dollhouse:selected', l.id); renderListings(); } },
      l.name, el('small', { text: `${l.photos.length} photo${l.photos.length === 1 ? '' : 's'}, ${staged} approved` }))));
  }
  $('listing').hidden = !cur;
  if (!cur) return;
  $('listing-name').textContent = cur.name;
  $('listing-lead').textContent = cur.photos.length ? 'Choose the room and style for each photo, stage it, then compare and approve the version you like.' : 'Add photos of the empty rooms in this listing.';
  const box = $('photos');
  box.replaceChildren(...cur.photos.map(photoCard));
  const approved = cur.photos.filter((p) => p.versions.some((v) => v.approved && v.status === 'done')).length;
  $('download-lead').textContent = approved ? `${approved} approved photo${approved === 1 ? '' : 's'}. You get each staged photo${S.settings.label ? `, labelled "${S.settings.labelText}",` : ''} with its original beside it.` : 'Approve one staged version of each photo you want to use.';
  $('download').href = api.downloadUrl(cur);
  $('download').closest('.card').setAttribute('aria-disabled', approved ? 'false' : 'true');
}

function options(map, value) { return Object.entries(map).map(([k, v]) => el('option', { value: k, selected: k === value }, cap(v))); }

function photoCard(p) {
  const save = async (body) => { try { await api.setPhoto(p.id, body); Object.assign(p, body); } catch (e) { toast(e.message); } };
  const room = el('select', { onchange: (e) => save({ room: e.target.value }) }, options(S.rooms, p.room));
  const style = el('select', { onchange: (e) => save({ style: e.target.value }) }, options(S.styles, p.style));
  const notes = el('input', { value: p.notes ?? '', maxlength: '300', placeholder: 'Like: a desk by the window, no rug', onchange: (e) => save({ notes: e.target.value }) });
  const stageBtn = el('button', { class: 'btn primary', type: 'button', onclick: async () => {
    stageBtn.disabled = true;
    try { await api.stage(p.id, { room: room.value, style: style.value, notes: notes.value }); await refresh(); } catch (e) { toast(e.message); stageBtn.disabled = false; }
  } }, p.versions.length ? 'Stage another version' : 'Stage this room');
  const versions = el('div', { class: 'versions' }, p.versions.map((v) => versionTile(p, v)));
  return el('article', { class: 'card photo' },
    el('img', { class: 'orig', src: api.photoUrl(p, 'thumb'), alt: `${p.name}, as it is`, loading: 'lazy' }),
    el('div', {},
      el('div', { class: 'photo-head' }, el('h3', { text: p.name }), el('button', { class: 'btn small danger', type: 'button', onclick: async () => {
        if (!confirm(`Remove ${p.name} and its staged versions?`)) return;
        try { await api.removePhoto(p.id); await refresh(); } catch (e) { toast(e.message); }
      } }, 'Remove photo')),
      el('div', { class: 'fields' },
        el('label', {}, 'Room', room), el('label', {}, 'Style', style),
        el('label', { class: 'wide' }, el('span', {}, 'Anything else ', el('span', { class: 'hint', text: '(optional)' })), notes)),
      el('div', { class: 'row' }, stageBtn, el('span', { class: 'mute', text: 'Uses 1 of this month\'s photos.' })),
      p.versions.length ? versions : null));
}

function versionTile(p, v) {
  const label = `${cap(S.styles[v.style] ?? v.style)}, ${day(v.createdAt)}`;
  if (v.status === 'done') {
    return el('button', { class: `version${v.approved ? ' approved' : ''}`, type: 'button', title: 'Compare with the original', onclick: () => openCompare(p, v) },
      el('img', { src: DEMO ? api.versionUrl(v) : api.versionUrl(v, 'thumb'), alt: `${p.name}, staged ${label}` }),
      el('span', {}, label), v.approved ? el('b', { text: 'Approved' }) : null);
  }
  if (v.status === 'failed') {
    return el('div', { class: 'version' }, el('div', { class: 'ph bad', title: v.error, text: 'Didn\'t work' }),
      el('span', { text: v.error }),
      el('button', { class: 'btn small', type: 'button', onclick: async () => { try { await api.removeVersion(v.id); await refresh(); } catch (e) { toast(e.message); } } }, 'Remove'));
  }
  return el('div', { class: 'version' }, el('div', { class: 'ph working', text: v.status === 'queued' ? 'Waiting its turn' : 'Staging, usually under a minute' }), el('span', { text: label }));
}

// ----- compare and approve -----
let current = null;
function setSplit(x) {
  $('cmp-after-wrap').style.clipPath = `inset(0 0 0 ${x}%)`;
  $('cmp-handle').style.left = `${x}%`;
}
function openCompare(p, v) {
  current = { p, v };
  $('compare-title').textContent = `${p.name}: ${cap(S.styles[v.style] ?? v.style)} ${S.rooms[v.room] ?? ''}`;
  $('cmp-before').src = api.photoUrl(p, 'original');
  $('cmp-before').alt = `${p.name}, original`;
  $('cmp-after').src = api.versionUrl(v);
  $('cmp-after').alt = `${p.name}, virtually staged`;
  $('cmp-range').value = 50;
  setSplit(50);
  $('cmp-approve').textContent = v.approved ? 'Take back the approval' : 'Approve for the listing';
  $('cmp-download').href = api.versionDownloadUrl(v);
  $('compare').showModal();
}
$('cmp-range').addEventListener('input', (e) => setSplit(e.target.value));
$('slider').addEventListener('pointermove', (e) => {
  if (!e.buttons) return;
  const r = $('slider').getBoundingClientRect();
  const x = Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100));
  $('cmp-range').value = x;
  setSplit(x);
});
$('compare-close').addEventListener('click', () => $('compare').close());
$('cmp-approve').addEventListener('click', async () => {
  try { await api.approve(current.v.id, !current.v.approved); $('compare').close(); await refresh(); } catch (e) { toast(e.message); }
});
$('cmp-remove').addEventListener('click', async () => {
  if (!confirm('Remove this staged version?')) return;
  try { await api.removeVersion(current.v.id); $('compare').close(); await refresh(); } catch (e) { toast(e.message); }
});
$('cmp-download').addEventListener('click', (e) => { if (DEMO) { e.preventDefault(); toast('Downloads are off in the demo.'); } });
$('download').addEventListener('click', (e) => { if (DEMO) { e.preventDefault(); toast('Downloads are off in the demo. Your own Dollhouse gives you a zip of the staged photos and their originals.'); } });

// ----- adding listings and photos -----
$('new-listing').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('new-name').value.trim();
  if (!name) return;
  try { const { listing: l } = await api.addListing(name); selected = l.id; localStorage.setItem('dollhouse:selected', l.id); $('new-name').value = ''; await refresh(); } catch (err) { toast(err.message); }
});
$('rename').addEventListener('click', async () => {
  const l = listing();
  const name = prompt('New name for this listing', l.name);
  if (!name || !name.trim()) return;
  try { await api.renameListing(l.id, name.trim()); await refresh(); } catch (e) { toast(e.message); }
});
$('remove-listing').addEventListener('click', async () => {
  const l = listing();
  if (!confirm(`Remove ${l.name} and all its photos? This can't be undone.`)) return;
  try { await api.removeListing(l.id); selected = ''; await refresh(); } catch (e) { toast(e.message); }
});
async function uploadFiles(files) {
  const l = listing();
  if (!l || !files.length) return;
  const prog = $('upload-progress');
  prog.hidden = false;
  let done = 0;
  const problems = [];
  for (const f of files) {
    prog.textContent = `Adding ${f.name} (${done + 1} of ${files.length})`;
    try { await api.upload(l.id, f); } catch (e) { problems.push(`${f.name}: ${e.message}`); }
    done++;
  }
  prog.hidden = true;
  if (problems.length) toast(problems.join(' '));
  await refresh();
}
$('upload').addEventListener('change', (e) => { uploadFiles([...e.target.files]); e.target.value = ''; });
const drop = $('drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); uploadFiles([...e.dataTransfer.files]); });

// ----- settings -----
let shownProvider = null;
function renderSettings() {
  const st = S.settings;
  if (document.activeElement && $('settings-form').contains(document.activeElement)) return; // don't wipe what they're typing
  shownProvider = st.provider;
  $('providers').replaceChildren(...Object.entries(S.providers).map(([k, p]) => el('label', {}, el('input', { type: 'radio', name: 'provider', value: k, checked: k === st.provider, onchange: () => { shownProvider = k; providerFields(); } }), p.name)));
  providerFields();
  $('label').checked = st.label;
  $('label-text').value = st.labelText;
  $('label-warn').hidden = st.label;
  $('limit').value = st.monthlyLimit;
  $('limit-left').textContent = `${st.imagesLeft} left this month.`;
}
$('label').addEventListener('change', (e) => { $('label-warn').hidden = e.target.checked; });
function providerFields() {
  const st = S.settings;
  const k = shownProvider;
  const p = S.providers[k];
  const fromServer = st.keysFromServer[k];
  const key = el('input', { id: 'key', type: 'password', autocomplete: 'off', disabled: fromServer, placeholder: fromServer ? 'Set on the server' : st.keys[k] ? 'Saved. Type a new one to replace it.' : 'Paste your key' });
  const fields = [
    el('label', {}, el('span', {}, `${p.name} key `, st.keys[k] ? el('span', { class: 'saved', text: 'saved' }) : null), el('span', { class: 'hint', text: p.keyHelp }), key),
    st.keys[k] && !fromServer ? el('div', {}, el('button', { class: 'btn small', type: 'button', onclick: async () => { try { await api.saveSettings({ keys: { [k]: null } }); await refresh(); toast('Key removed.'); } catch (e) { toast(e.message); } } }, 'Remove this key')) : null,
    el('label', {}, 'Model', el('span', { class: 'hint', text: p.modelHelp }), el('input', { id: 'model', value: st.models[k] ?? '', placeholder: p.example || 'Leave empty' })),
    k === 'replicate' ? el('label', {}, 'Photo input name', el('span', { class: 'hint', text: 'What this model calls its photo input on its Replicate page, usually input_image or image.' }), el('input', { id: 'replicate-input', value: st.replicateInput })) : null,
  ];
  $('provider-fields').replaceChildren(...fields.filter(Boolean));
}
$('settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const k = shownProvider;
  const body = { provider: k, models: { [k]: $('model').value }, label: $('label').checked, labelText: $('label-text').value, monthlyLimit: Number($('limit').value) };
  if ($('key').value.trim()) body.keys = { [k]: $('key').value.trim() };
  if ($('replicate-input')) body.replicateInput = $('replicate-input').value;
  try { await api.saveSettings(body); showError('settings-error', ''); document.activeElement?.blur(); await refresh(); toast('Settings saved.'); } catch (err) { showError('settings-error', err.message); }
});

if (DEMO) $('demo-bar').hidden = false;
refresh();
