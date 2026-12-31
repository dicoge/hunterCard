import {recommend} from './matcher.js';

// One-shot worker. Only the reference digest is used for the same-origin GET.
// Never include query pixels, identities, device data or any credentials.
self.onmessage = async ({data}) => {
  let result = null;
  try {
    const {image,key,digest} = data;
    if (!/^[0-9a-f]{64}$/.test(digest)) throw Error('bad reference key');
    const response = await fetch('/printing-v1/' + digest + '.json', {
      method:'GET', credentials:'omit', redirect:'error', mode:'same-origin', cache:'force-cache',
    });
    if (!response.ok || response.status !== 200 ||
        !response.headers.get('content-type')?.includes('application/json') ||
        Number(response.headers.get('content-length')) > 100000) throw Error('missing reference');
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > 100000) throw Error('oversized reference');
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    const actual = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2,'0')).join('');
    if (actual === digest) result = recommend(image, JSON.parse(new TextDecoder().decode(bytes)), key);
  } catch { /* Always keep the original candidate picker. */ }
  self.postMessage(result);
};
