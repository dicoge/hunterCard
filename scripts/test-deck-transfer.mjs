#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://holohunter.dicoge.com/', pretendToBeVisual: true,
});
globalThis.window = dom.window;
globalThis.document = dom.window.document;
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (key in globalThis) continue;
  try { globalThis[key] = dom.window[key]; } catch {}
}
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
globalThis.ResizeObserver = NoopResizeObserver; dom.window.ResizeObserver = NoopResizeObserver;
Object.defineProperty(document.documentElement, 'clientWidth', { value: 390, configurable: true });
Object.defineProperty(document.documentElement, 'clientHeight', { value: 844, configurable: true });

const originalFetch = globalThis.fetch;
const fixture = JSON.parse(fs.readFileSync('scripts/fixtures/decklog-x9552-art-slots.json', 'utf8')).deck;
const rawDb = JSON.parse(fs.readFileSync('public/data/database.json', 'utf8'));
const raw = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) : { ...fixture, title: 'Public X9552' };
const { webHandler: endpoint } = await import('../api/_lib/decklog.ts');
const { default: nodeEndpoint } = await import('../api/search.ts');
const config=JSON.parse(fs.readFileSync('vercel.json','utf8'));
assert.ok(config.rewrites.some(r=>r.source==='/api/decklog'&&r.destination==='/api/search?__hh_public=decklog'));
const { parseDeckLogCode, draftFromDeckLog, encodePortableDeck, decodePortableDeck } = await import('../src/utils/deckTransfer.ts');
const { compactDeckText, createDeckQr, decodeDeckQrPixels } = await import('../src/utils/deckQr.ts');
const { PNG } = await import('pngjs');
const { adaptDatabase } = await import('../src/utils/deckCardData.ts');
const { deckStats, computeGap, ownershipKey } = await import('../src/utils/deckRules.ts');
const db = adaptDatabase(Object.values(rawDb.cards));
const route = (code) => new Request('https://holohunter.dicoge.com/api/decklog?code=' + encodeURIComponent(code));
let calls = 0;
const mockUpstream = (body, status = 200) => async (url, init) => {
  calls++;
  assert.equal(String(url), 'https://decklog.bushiroad.com/system/app/api/view/X9552');
  assert.equal(init.method, 'POST'); assert.equal(init.body, ''); assert.equal(init.redirect, 'error');
  assert.equal(init.headers.Origin, 'https://decklog.bushiroad.com');
  return Response.json(body, { status });
};
globalThis.fetch = mockUpstream({ ...raw, owner: { private: 'never returned' }, memo: 'never returned' });
for (const input of [null, {}, 12345, 'https://decklog.bushiroad.com.evil/view/X9552', 'http://decklog.bushiroad.com/view/X9552', 'https://decklog.bushiroad.com/view/X9552?x=1', 'X9552/other', 'https://evil.test/view/X9552']) {
  assert.equal(parseDeckLogCode(input), null);
}
assert.equal(parseDeckLogCode('x9552'), 'X9552');
assert.equal(parseDeckLogCode('https://decklog.bushiroad.com/view/X9552/'), 'X9552');
assert.equal((await endpoint(route('https://evil.test'))).status, 400);
assert.equal((await endpoint(new Request(route('X9552'), {method:'POST'}))).status, 405);
assert.equal(calls, 0);
const result = await endpoint(route('X9552'));
assert.equal(result.status, 200);
const payload = await result.json();
assert.deepEqual(Object.keys(payload).sort(), ['cards', 'code', 'title']);
assert.equal(payload.code, 'X9552');
assert.ok(!JSON.stringify(payload).includes('private'));
assert.ok(payload.cards.every((c) => Object.keys(c).sort().join(',') === 'cardNumber,count,version,zone'));
// Real Vercel Node adapter must write a complete response, not return an Edge
// response that Node drops. Only normalized public cards reach the client.
const nodeResponse={code:0,headers:{},body:null,status(n){this.code=n;return this;},setHeader(k,v){this.headers[k]=v;},send(b){this.body=b;},end(){}};
await nodeEndpoint({method:'GET',url:'/api/search?__hh_public=decklog&code=X9552',headers:{host:'holohunter.dicoge.com'}},nodeResponse);
assert.equal(nodeResponse.code,200);
assert.deepEqual(JSON.parse(nodeResponse.body.toString()),payload);

assert.throws(() => draftFromDeckLog(null, db.cards, db.priceRecords, []));
assert.throws(() => draftFromDeckLog({ ...payload, cards: payload.cards.slice(1) }, db.cards, db.priceRecords, []));
// Actual 1ZP888 fixture contains 3 C and 1 S of the same number, with distinct
// IDs/image paths; preserve four cards and source grade counts, NOT exact quotes.
const mixed = JSON.parse(fs.readFileSync('scripts/fixtures/decklog-1zp888-mixed-art.json','utf8')).deck;
globalThis.fetch=async()=>Response.json(mixed);
const mixedResponse=await endpoint(route('1ZP888')); assert.equal(mixedResponse.status,200);
const mixedPayload=await mixedResponse.json();
const mixedSlot=mixedPayload.cards.find(c=>c.cardNumber==='hBP09-079');
assert.equal(mixedSlot.count,4); assert.equal(mixedSlot.version,'C ×3 / S ×1');
const mixedDraft=draftFromDeckLog(mixedPayload,db.cards,db.priceRecords,[]);
const mixedCard=mixedDraft.main.find(s=>s.card.cardNumber==='hBP09-079');
assert.equal(mixedCard.qty,4); assert.ok(mixedCard.card.defaultedPrinting||mixedCard.card.unresolvedPrinting);
assert.equal(mixedCard.card.sourceVersion,'C ×3 / S ×1');
const mixedStats=deckStats({...mixedDraft,id:'mixed',updatedAt:''});
assert.deepEqual([mixedStats.oshi,mixedStats.main,mixedStats.yell],[1,50,20]);
const duplicate = structuredClone(mixed);
const rows=duplicate.list.filter(r=>r.card_number==='hBP09-079'); rows[1].id=rows[0].id;
globalThis.fetch=async()=>Response.json(duplicate);
assert.equal((await endpoint(route('1ZP888'))).status,422);
const draft = draftFromDeckLog(payload, db.cards, db.priceRecords, []);
assert.equal(draft.origin.kind, 'decklog'); assert.equal(draft.origin.sourceUrl, 'https://decklog.bushiroad.com/view/X9552');
const d = { ...draft, id: 'first', updatedAt: '2026-12-26T00:00:00Z' };
const s = deckStats(d); assert.deepEqual([s.oshi,s.main,s.yell],[1,50,20]);
assert.ok(draft.defaultedPrintings > 0);
const compact = compactDeckText({...d,name:'繁中・日本語 test'});
assert.ok(compact && compact.startsWith('HH1:'));
const qr = createDeckQr(compact);
assert.ok(qr);
const png = PNG.sync.read(Buffer.from(qr.uri.split(',')[1],'base64'));
assert.equal(decodeDeckQrPixels(new Uint8ClampedArray(png.data),png.width,png.height),compact);
const qrDecoded = decodePortableDeck(compact,db.cards,[]);
assert.equal(qrDecoded.name,'繁中・日本語 test');
assert.deepEqual(qrDecoded.main.map(x=>[x.card.id,x.qty]),d.main.map(x=>[x.card.id,x.qty]));
assert.equal(createDeckQr('a'.repeat(1601)),null);
assert.equal(compactDeckText({...d,main:Array(100).fill(d.main[0])}),null);
assert.throws(()=>decodePortableDeck('HH1:{"bad":true}',db.cards,[]));
assert.throws(()=>decodePortableDeck('HH1:'+('a'.repeat(1600)),db.cards,[]));
const portable = encodePortableDeck(d);
const decoded = decodePortableDeck(portable, db.cards, [d.name]);
assert.equal(decoded.name, d.name + ' (2)');
for (const zone of ['oshi','main','yell']) {
  assert.deepEqual(decoded[zone].map(x => [x.card.id,x.card.printing,x.qty]), d[zone].map(x => [x.card.id,x.card.printing,x.qty]));
}
assert.doesNotMatch(portable, /sourceUrl|updatedAt|account|collection|sellPrice|imageUrl/);
const broken = JSON.parse(portable); broken.oshi[0].printing = 'FAKE_VERSION';
assert.throws(() => decodePortableDeck(JSON.stringify(broken), db.cards, []));
const ownedSlot = d.main.find(slot => !slot.card.unresolvedPrinting);
assert.ok(ownedSlot);
const k = ownershipKey(ownedSlot.card.cardNumber, ownedSlot.card.printing);
const gap = computeGap(d, { [k]: 1 }, db.priceRecords);
assert.equal(gap.rows.find(r => ownershipKey(r.cardNumber,r.version)===k).owned, 1);
// A real alternate-art catalog identity must neither consume a base owned
// copy nor inherit a base listing when its own quote disappears.
const versions = db.cards.filter(c => c.cardNumber === 'hBP03-029');
const base = versions.find(c => c.printing === 'BASE');
const alt = versions.find(c => c.printing !== 'BASE' && db.priceRecords.some(p => p.cardNumber === c.cardNumber && p.version === c.printing));
assert.ok(base && alt, 'real base and priced alternate catalog entries');
const exactDraft = { ...d, oshi: [], main: [{card: alt,qty: 2}], yell: [] };
const baseOwned = {[ownershipKey(base.cardNumber, base.printing)]: 2};
const exact = computeGap(exactDraft, baseOwned, db.priceRecords).rows[0];
assert.equal(exact.owned,0); assert.equal(exact.missing,2);
assert.equal(exact.price.status,'ok'); assert.equal(exact.subtotal, 2 * exact.price.price);
const withoutAlt = db.priceRecords.filter(p => !(p.cardNumber === alt.cardNumber && p.version === alt.printing));
const unavailable = computeGap(exactDraft, baseOwned, withoutAlt).rows[0];
assert.equal(unavailable.price.status,'NO_EXACT_PRICE'); assert.equal(unavailable.subtotal,undefined);
assert.equal(decodePortableDeck(encodePortableDeck(exactDraft),db.cards,[]).main[0].card.id,alt.id);
for (const wrong of [{ ...raw, deck_id: 'WRONG' }, { ...raw, game_title_id: 1 }, { ...raw, p_list: [] }, { ...raw, list: [{card_number: 'x',num: 2}] }]) {
  globalThis.fetch = mockUpstream(wrong); assert.equal((await endpoint(route('X9552'))).status, 422);
}
globalThis.fetch = mockUpstream({},429); assert.equal((await endpoint(route('X9552'))).status,429);
console.log('✓ fixed-host API, verified public deck, roundtrip identity, owned gap and fail-closed errors');
globalThis.fetch = async (url) => {
  if (String(url).includes('/api/decklog?code=X9552')) return Response.json(payload);
  return Response.json(rawDb);
};
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const DeckEditorScreen = (await import('../src/screens/DeckEditorScreen.tsx')).default;
const { useDeckStore } = await import('../src/store/deckStore.ts');
useDeckStore.setState({ decks: [], activeDeckId: null, collection: { [k]: 1 } });
const container = document.createElement('div'); document.body.append(container);
const root = createRoot(container);
const flush = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });
const by = (id) => document.querySelector('[data-testid="' + id + '"]');
async function click(id) {
  const el = by(id); assert.ok(el, 'expected ' + id);
  await act(async () => el.dispatchEvent(new window.MouseEvent('click',{bubbles:true}))); await flush();
}
async function type(id, text) {
  const el = by(id); assert.ok(el, id);
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
  assert.ok(setter); await act(async () => { setter.call(el,text); el.dispatchEvent(new window.Event('input',{bubbles:true})); }); await flush();
}
try {
  await act(async () => root.render(React.createElement(DeckEditorScreen)));
  await flush();
  await click('deck-transfer-open-import');
  await type('deck-transfer-input','https://evil.test/view/X9552');
  await click('deck-transfer-preview');
  assert.ok(by('deck-transfer-error')); assert.ok(!by('deck-transfer-confirm'));
  assert.equal(useDeckStore.getState().decks.length, 0);
  await type('deck-transfer-input','X9552');
  await click('deck-transfer-preview');
  assert.ok(by('deck-transfer-result'));
  assert.equal(useDeckStore.getState().decks.length, 0, 'preview never writes');
  assert.match(by('deck-transfer-result').textContent,/1\/1 · 50\/50 · 20\/20/);
  await click('deck-transfer-confirm');
  assert.equal(useDeckStore.getState().decks.length, 1);
  let first = useDeckStore.getState().decks[0];
  assert.equal(first.origin.kind, 'decklog');
  await click('deck-mobile-panel-shortage');
  assert.match(by('gap-owned-' + k).textContent,/1/);
  assert.ok(by('deck-gap-planning-default-warning'),'imported ordinary planning defaults explicitly disclosed');
  assert.ok(by('deck-gap-totals'),'planning reference price is available in Store MVP');
  assert.ok(by('gap-price-' + k),'exact own printing gap price is shown');

  await click('deck-mobile-appbar-overflow');
  await click('deck-menu-share');
  const code = by('deck-transfer-share-code').value;
  assert.ok(code && JSON.parse(code).schema === 'holohunter.deck.v1');
  await click('deck-transfer-qr-toggle');
  assert.ok(by('deck-transfer-qr-result'));
  const generated = createDeckQr(compactDeckText(first));
  const actualImage=by('deck-transfer-qr-result').querySelector('img');
  assert.equal(actualImage?.getAttribute('src'),generated.uri);
  const image = PNG.sync.read(Buffer.from(actualImage.getAttribute('src').split(',')[1],'base64'));
  const captured = decodeDeckQrPixels(new Uint8ClampedArray(image.data),image.width,image.height);
  assert.equal(captured,compactDeckText(first));
  await click('deck-transfer-close');
  await click('deck-mobile-appbar-back');
  await click('deck-transfer-open-import');
  // Exercise the actual web scanner entry point with a generated image frame
  // instead of a physical camera. Decoder and screen callback are real.
  let stopped=false;
  Object.defineProperty(window.navigator,'mediaDevices',{configurable:true,value:{getUserMedia:async()=>({getTracks:()=>[{stop:()=>{stopped=true;}}]})}});
  Object.defineProperty(window.HTMLVideoElement.prototype,'videoWidth',{configurable:true,get:()=>image.width});
  Object.defineProperty(window.HTMLVideoElement.prototype,'videoHeight',{configurable:true,get:()=>image.height});
  window.HTMLVideoElement.prototype.play=async()=>{};
  window.HTMLCanvasElement.prototype.getContext=()=>({drawImage(){},getImageData(){return {data:new Uint8ClampedArray(image.data),width:image.width,height:image.height};}});
  await click('deck-transfer-scan-qr');
  await act(async()=>{await new Promise(r=>setTimeout(r,450));});
  assert.equal(by('deck-transfer-input').value,captured);
  assert.equal(stopped,true);
  assert.equal(useDeckStore.getState().decks.length,1);
  // Verify QR roundtrip; portable text path is also covered above.

  await click('deck-transfer-preview');
  assert.ok(by('deck-transfer-result'));
  await click('deck-transfer-confirm');
  assert.equal(useDeckStore.getState().decks.length, 2);
  let second = useDeckStore.getState().decks[1];
  assert.notEqual(first.id,second.id);
  for (const zone of ['oshi','main','yell']) assert.deepEqual(second[zone].map(x=>[x.card.id,x.qty]), first[zone].map(x=>[x.card.id,x.qty]));
  assert.equal(useDeckStore.getState().collection[k], 1);
  await click('deck-mobile-appbar-back');
  await click('deck-transfer-open-import');
  await type('deck-transfer-input',code);
  await click('deck-transfer-preview');
  await click('deck-transfer-confirm');
  assert.equal(useDeckStore.getState().decks.length,3);
  assert.equal(useDeckStore.getState().collection[k],1);
  console.log('✓ phone-width real DeckEditor import preview, confirmation, owned display, export, reimport separate draft');
} finally {
  await act(async () => root.unmount()); container.remove(); globalThis.fetch = originalFetch;
}
