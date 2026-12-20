// Sends a photo and instructions to an image service with your own key, and brings
// back the staged photo.
//
//   openai      OpenAI's image edits. Leave the model empty to use OpenAI's default.
//   fal         Any image-editing model on fal.ai, by its model id.
//   replicate   Any image-editing model on Replicate, as owner/name.

export const PROVIDERS = {
  openai: { name: 'OpenAI', keyHelp: 'An OpenAI API key that can use image editing.', modelHelp: 'Optional. Leave empty for OpenAI\'s default image model.', example: '' },
  fal: { name: 'fal', keyHelp: 'A fal.ai API key.', modelHelp: 'The model id of an image-editing model on fal.', example: 'fal-ai/flux-pro/kontext' },
  replicate: { name: 'Replicate', keyHelp: 'A Replicate API token.', modelHelp: 'An image-editing model on Replicate, as owner/name.', example: 'black-forest-labs/flux-kontext-pro' },
};

export class ProviderError extends Error {}

async function readError(res) {
  const text = await res.text().catch(() => '');
  try {
    const j = JSON.parse(text);
    const msg = j.error?.message ?? j.error ?? j.detail?.[0]?.msg ?? j.detail ?? j.message ?? text;
    return typeof msg === 'string' ? msg : JSON.stringify(msg);
  } catch { return text.slice(0, 300) || `HTTP ${res.status}`; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dataUrl = (image) => `data:${image.type};base64,${Buffer.from(image.data).toString('base64')}`;

/**
 * A client for one service. stage({image: {data, type}, prompt, model, inputName})
 * resolves to {data, type}: the staged photo. base overrides the service's address
 * (for the tests); pollMs and maxWaitMs set how it waits for slow services.
 */
export function makeProvider(name, { key, fetch: doFetch = fetch, base, pollMs = 3000, maxWaitMs = 6 * 60e3 } = {}) {
  const p = PROVIDERS[name];
  if (!p) throw new ProviderError(`Dollhouse doesn't know the image service "${name}".`);
  if (!key) throw new ProviderError(`Add your ${p.name} key in Settings first.`);
  const allowHttp = Boolean(base);
  const call = async (url, init = {}, timeout = 120e3) => {
    let res;
    try { res = await doFetch(url, { ...init, signal: AbortSignal.timeout(timeout) }); } catch (e) { throw new ProviderError(`Couldn't reach ${p.name}: ${e.message}`); }
    if (!res.ok) {
      const msg = await readError(res);
      if (res.status === 401 || res.status === 403) throw new ProviderError(`${p.name} turned down the key: ${msg}`);
      if (res.status === 429) throw new ProviderError(`${p.name} says you've hit a rate or spending limit: ${msg}`);
      if (res.status === 400 && /safety|moderation|policy/i.test(msg)) throw new ProviderError(`${p.name} refused this photo: ${msg}`);
      throw new ProviderError(`${p.name} said: ${msg}`);
    }
    return res;
  };
  const checkUrl = (url) => {
    let u;
    try { u = new URL(url); } catch { throw new ProviderError(`${p.name} sent back an address that isn't valid.`); }
    if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) throw new ProviderError(`${p.name} sent back an address that isn't https.`);
    return u.href;
  };
  const fetchImage = async (url) => {
    const res = await call(checkUrl(url), {}, 120e3);
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > 40 * 1048576) throw new ProviderError('The staged photo is too big.');
    return { data, type: res.headers.get('content-type') || 'image/jpeg' };
  };
  const wait = async (fn) => {
    const until = Date.now() + maxWaitMs;
    for (;;) {
      const r = await fn();
      if (r) return r;
      if (Date.now() > until) throw new ProviderError(`${p.name} took too long. Try again later.`);
      await sleep(pollMs);
    }
  };

  if (name === 'openai') {
    return {
      async stage({ image, prompt, model }) {
        const body = { prompt, images: [{ image_url: dataUrl(image) }], size: 'auto', quality: 'high', output_format: 'jpeg', n: 1 };
        if (model) body.model = model;
        const j = await (await call(`${base ?? 'https://api.openai.com'}/v1/images/edits`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, 6 * 60e3)).json();
        const b64 = j.data?.[0]?.b64_json;
        if (!b64) throw new ProviderError('OpenAI sent back no photo.');
        return { data: Buffer.from(b64, 'base64'), type: 'image/jpeg' };
      },
    };
  }

  if (name === 'fal') {
    const auth = { Authorization: `Key ${key}` };
    return {
      async stage({ image, prompt, model }) {
        if (!/^[a-z0-9][\w.-]*\/[\w./-]+$/i.test(model ?? '')) throw new ProviderError('Give the fal model id, like fal-ai/flux-pro/kontext.');
        const j = await (await call(`${base ?? 'https://queue.fal.run'}/${model}`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, image_url: dataUrl(image) }) })).json();
        if (!j.status_url || !j.response_url) throw new ProviderError('fal didn\'t start the job.');
        const statusUrl = checkUrl(j.status_url);
        const responseUrl = checkUrl(j.response_url);
        await wait(async () => ((await (await call(statusUrl, { headers: auth })).json()).status === 'COMPLETED' ? true : null));
        const out = await (await call(responseUrl, { headers: auth })).json();
        const url = out.images?.[0]?.url ?? out.image?.url;
        if (!url) throw new ProviderError('fal finished, but sent back no photo.');
        return fetchImage(url);
      },
    };
  }

  // replicate
  const root = `${base ?? 'https://api.replicate.com'}/v1`;
  const auth = { Authorization: `Bearer ${key}` };
  return {
    async stage({ image, prompt, model, inputName = 'input_image' }) {
      if (!/^[\w.-]+\/[\w.-]+$/.test(model ?? '')) throw new ProviderError('Give the Replicate model as owner/name, like black-forest-labs/flux-kontext-pro.');
      if (!/^[a-z_]{1,40}$/.test(inputName)) throw new ProviderError('The photo input name should be a word like input_image.');
      const j = await (await call(`${root}/models/${model}/predictions`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ input: { prompt, [inputName]: dataUrl(image), output_format: 'jpg' } }) })).json();
      if (!j.id) throw new ProviderError('Replicate didn\'t start the job.');
      const done = await wait(async () => {
        const s = await (await call(`${root}/predictions/${encodeURIComponent(j.id)}`, { headers: auth })).json();
        if (s.status === 'failed' || s.status === 'canceled') throw new ProviderError(String(s.error ?? 'Replicate couldn\'t stage this photo.'));
        return s.status === 'succeeded' ? s : null;
      });
      const url = Array.isArray(done.output) ? done.output[0] : done.output;
      if (typeof url !== 'string') throw new ProviderError('Replicate finished, but sent back no photo.');
      return fetchImage(url);
    },
  };
}
