/** Offline only. Generate content-addressed comparison data from already
 * verified official PNGs named by sha256. Never copy photos into the web app. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {PNG} from 'pngjs';
import {sharedBody} from '../public/printing-v1/register.js';
import {footerRef} from '../public/printing-v1/footer.js';
const sha = data => createHash('sha256').update(data).digest('hex');
const roots = process.argv.slice(2);
if (!roots.length) throw Error('Supply directories containing existing verified official PNGs');
const rows = JSON.parse(fs.readFileSync('data/official-art-grid-sample.json'));
const cards = Object.values(JSON.parse(fs.readFileSync('data/database.json')).cards);
const groups = new Map();
for (const r of rows) {
  if (!groups.has(r.number)) groups.set(r.number, []);
  groups.get(r.number).push(r);
}
const dest = 'public/printing-v1';
const manifestPath = 'src/services/printingEvidence.json';
const existing = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath)) : {};
const manifest = {};
for (const [number, refs] of [...groups].sort(([a],[b]) => a.localeCompare(b))) {
  if (refs.length !== 2 || refs[0].grid !== refs[1].grid || refs[0].sha256 === refs[1].sha256) continue;
  const siblings = cards.filter(c => c.cardNumber === number);
  if (siblings.length !== 2) continue; // A shared URL cannot prove the product.
  const official = new Set(siblings.map(c => c.officialImage));
  if (official.size !== 2 || refs.some(r => !official.has(r.source))) continue;
  refs.sort((a,b) => a.source < b.source ? -1 : a.source > b.source ? 1 : 0);
  const files = refs.map(r => roots.map(dir => path.join(dir,r.sha256+'.png')).find(file => fs.existsSync(file)));
  if (files.some(f => !f)) {
    const old = existing[number];
    if (old && /^[a-f0-9]{64}$/.test(old)) {
      const bytes = fs.readFileSync(path.join(dest, old+'.json'));
      const data = JSON.parse(bytes);
      if (sha(bytes) === old && data.schema === 1 && data.number === number && data.grid === refs[0].grid &&
          data.refs?.length === 2 && refs.every((r,i) => r.source === data.refs[i].url && r.sha256 === data.refs[i].sha256)) manifest[number] = old;
    }
    continue;
  }
  const images = files.map((file,i) => {
    const bytes = fs.readFileSync(file);
    if (sha(bytes) !== refs[i].sha256) throw Error('changed source: '+ number);
    const im = PNG.sync.read(bytes);
    if (im.width !== 400 || im.height !== 559) throw Error('unverified geometry: '+ number);
    return {width:im.width,height:im.height,pixels:im.data};
  });
  const entries = refs.map((r,i) => {
    const detail = footerRef(images[i]);
    const bytes = Buffer.alloc(detail.length * 2);
    detail.forEach((v,k) => bytes.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v))*32767),k*2));
    return {url:r.source,sha256:r.sha256,detail:bytes.toString('base64')};
  });
  if (entries[0].detail === entries[1].detail) continue;
  const data = JSON.stringify({schema:1,number,grid:refs[0].grid,body:Buffer.from(sharedBody(...images)).toString('base64'),refs:entries})+'\n';
  const digest = sha(data);
  fs.writeFileSync(path.join(dest,digest+'.json'),data);
  manifest[number] = digest;
}
fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2)+'\n');
console.log('Complete same-art pairs with verified detail:',Object.keys(manifest).length);
