// Two matched public sources only. The query never leaves this device.
import {registerWithBody} from './register.js';
import {matchFooter} from './footer.js';

function decode(value, size) {
  if (typeof value !== 'string' || value.length !== 4 * Math.ceil(size / 3)) return null;
  const raw = atob(value);
  if (raw.length !== size) return null;
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
function footer(value) {
  const data = decode(value, 119 * 25 * 2);
  if (!data) return null;
  const view = new DataView(data.buffer);
  return Float32Array.from({length: 119 * 25}, (_, i) => view.getInt16(i * 2, true) / 32767);
}

export function recommend(image, pair, key) {
  if (!image || !pair || !key || !Number.isSafeInteger(image.width) ||
      !Number.isSafeInteger(image.height) || image.width < 280 || image.height < 390 ||
      image.width > 1280 || image.height > 1280 || image.width / image.height < .67 ||
      image.width / image.height > .79 || image.pixels?.length !== image.width * image.height * 4) return null;
  if (pair.schema !== 1 || pair.number !== key.number || pair.grid !== key.grid ||
      !Array.isArray(pair.refs) || pair.refs.length !== 2 || key.urls?.length !== 2 ||
      key.urls[0] === key.urls[1] || pair.refs.some((r,i) => r.url !== key.urls[i])) return null;
  const body = decode(pair.body, 200 * 280);
  if (!body) return null;
  const registered = registerWithBody(image, body);
  if (!(registered.score >= .95 && registered.valid >= .985)) return null;
  const hit = matchFooter(registered.image, footer(pair.refs[0].detail), footer(pair.refs[1].detail));
  return hit?.accepted === true ? key.urls[hit.chosen] : null;
}
