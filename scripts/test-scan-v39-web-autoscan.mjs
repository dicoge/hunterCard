#!/usr/bin/env node
/**
 * Web auto-scan after a service failure (v39 PM review 2026-10-16), on the REAL web
 * ScanScreen. Web auto-scan is on by default and fires on every stable frame; after a
 * provider failure the scan ends (busy = false) and, without a pause, the loop captured a
 * NEW photo and uploaded again by itself — behind the manual-retry panel, replacing the
 * photo the user was offered to retry.
 *
 * Seams only: WebCamera → a fixture with a readable <video> that counts captures,
 * autoScanService → every frame stable, webOcr → reads nothing, fetch → the REAL
 * recognize-card handler with the provider and catalog mocked. No browser camera, no
 * network, no provider call.
 */
import assert from 'node:assert/strict';
const localFirst = process.argv.includes('local-first');
process.env.EXPO_PUBLIC_LOCAL_FIRST_SCAN = localFirst ? 'true' : 'false';
import fs from 'node:fs';
import { register } from 'node:module';
import { JSDOM } from 'jsdom';
import { frame,sceneWithCard } from './lib/web-scan-pixels.mjs';

register(
  'data:text/javascript,' + encodeURIComponent(`
    const ART = ${JSON.stringify(new URL('../src/services/localArtwork.web.ts',import.meta.url).href)};
    const CAM = ${JSON.stringify(new URL('./fixtures/web-camera-fixture.mjs', import.meta.url).href)};
    const AUTO = ${JSON.stringify(new URL('./fixtures/auto-scan-stable-fixture.mjs', import.meta.url).href)};
    const OCR = ${JSON.stringify(new URL('./fixtures/web-ocr-empty-fixture.mjs', import.meta.url).href)};
    export async function resolve(specifier, context, next) {
      if (${localFirst} && specifier.endsWith('/services/localArtwork')) return {url:ART, shortCircuit:true};
      if (['./scanShortlist.web','./printingDetail.web'].includes(specifier))return next(specifier+'.ts',context);
      if (specifier.endsWith('/components/WebCamera')) return { url: CAM, shortCircuit: true };
      if (${!localFirst} && specifier.endsWith('/services/autoScanService')) return { url: AUTO, shortCircuit: true };
      if (specifier.endsWith('/webOcr') || specifier === './webOcr') return { url: OCR, shortCircuit: true };
      return next(specifier, context);
    }
  `),
  import.meta.url,
);

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://holohunter.dicoge.com/', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
for (const key of Object.getOwnPropertyNames(dom.window)) {
  if (key in globalThis) continue;
  try { globalThis[key] = dom.window[key]; } catch {}
}
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
Object.defineProperty(dom.window.navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getTracks: () => [] }) }, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// jsdom never decodes images: fail fast so imagePreprocessor takes its own documented
// fallback (send the original) instead of its 10 s timeout.
globalThis.Image = class { set src(_) { setTimeout(() => this.onerror?.(new Error('no decoder')), 0); } };
class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
globalThis.ResizeObserver = NoopResizeObserver;
dom.window.ResizeObserver = NoopResizeObserver;
Object.defineProperty(dom.window, 'innerWidth', { value: 390, configurable: true });
Object.defineProperty(dom.window, 'innerHeight', { value: 844, configurable: true });
if (!dom.window.matchMedia) {
  dom.window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  globalThis.matchMedia = dom.window.matchMedia;
}

// New default scenario exercises the REAL frame detector (actual publisher image
// pixels through a bounded canvas readback seam). Legacy fixture remains isolated.
if(localFirst){
  const sources=JSON.parse(fs.readFileSync(new URL('./fixtures/local-artwork-hbp10-066.json',import.meta.url),'utf8'));
  const positives=sources.map(source=>sceneWithCard(source));
  const exposure=sceneWithCard(sources[1],{contrast:.82});
  const negatives=[
    frame((x,y)=>[110+50*Math.sin(y*.6+x*.055),66+40*Math.sin(y*.6+x*.055),36+20*Math.sin(y*.6+x*.055)]),
    frame((x,y)=>x%10>1&&x%10<8&&y%10>1&&y%10<8?95+(x*y)%40:24),
    frame((x,y)=>x>10&&x<37&&y>2&&y<61?((x>13&&x<34&&y>6&&y<58)?85+90*Math.sin(y*.3+x*.2)**2:9):50)
  ];
  const absence=frame(()=>128);
  dom.window.HTMLCanvasElement.prototype.getContext=function(){
    return {drawImage(){},getImageData(){return {data:globalThis.__frameNegative!==undefined?negatives[globalThis.__frameNegative]:globalThis.__frameStable===false?absence:globalThis.__frameExposure===true?exposure:positives[globalThis.__frameArt??1]}}};
  };
}

// A legible JPEG (SOF0 640×800) as a data URL — what a web capture uploads.
globalThis.__webCameraPhoto = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x03, 0x20, 0x02, 0x80]), Buffer.alloc(2000, 7)]).toString('base64')}`;

const DB = JSON.parse(fs.readFileSync(new URL('../public/data/database.json', import.meta.url), 'utf8'));
const handler = (await import('../api/recognize-card.ts')).default;
process.env.GEMINI_API_KEY = 'test-key-never-sent';
let providerDown = true;
let mockChoices=null;
const bodies = [];
globalThis.fetch = async (url, init = {}) => {
  const href = String(url);
  if (href.endsWith('/data/database.json')) return Response.json(DB);
  if (href.includes('generativelanguage.googleapis.com')) {
    if (providerDown) return new Response('down', { status: 500 });
    return Response.json({ candidates: [{ content: { parts: [{ text: 'CARD_NUMBER: hBP01-010\nCHARACTER: 天音かなた' }] } }] });
  }
  if (href.includes('/api/recognize-card')) {
    bodies.push(JSON.parse(init.body));
    if(mockChoices)return Response.json({success:false,match:{status:'no_match',reason:'low_evidence',printingResolved:false,alternatives:mockChoices}});
    const res = await handler(new Request('https://holohunter.dicoge.com/api/recognize-card', { method: 'POST', body: init.body, headers: { 'Content-Type': 'application/json' } }));
    const text = await res.text();
    return new Response(text, { status: res.status, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response('{}', { status: 404 });
};

const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { default: ScanScreen } = await import('../src/screens/ScanScreen.tsx');
const { usePhotoUploadConsentStore } = await import('../src/store/photoUploadConsentStore.ts');
const { PHOTO_UPLOAD_DISCLOSURE_VERSION } = await import('../src/services/photoUploadDisclosure.ts');
const { useScanQuotaStore } = await import('../src/store/scanQuotaStore.ts');
const { useScanSessionStore } = await import('../src/stores/scanSessionStore.ts');

let passed = 0;
async function test(label, fn) {
  try { await fn(); passed += 1; console.log(`  ✓ ${label}`); }
  catch (err) { process.exitCode = 1; console.error(`  ✗ ${label} — ${err.message}`); }
}
const tick = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const byTestId = (id) => document.querySelector(`[data-testid="${id}"]`);
const click = async (el) => {
  assert.ok(el, 'element exists');
  await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })); await Promise.resolve(); });
};
const waitFor = async (cond, ms = 3000) => { for (let t = 0; t < ms && !cond(); t += 20) await tick(20); return cond(); };

usePhotoUploadConsentStore.setState({ acceptedVersion: PHOTO_UPLOAD_DISCLOSURE_VERSION });
useScanQuotaStore.getState().resetQuota();
useScanSessionStore.getState().clearSession();
const navigation = { navigate() {}, goBack() {}, openDrawer() {}, isFocused: () => true, addListener: () => () => {} };
const host = document.createElement('div');
document.body.appendChild(host);
const root = createRoot(host);
await act(async () => root.render(React.createElement(ScanScreen, { navigation })));
await tick(20);

try {
  if (localFirst) {
    await test('local-first: auto scan with no OCR result and no remaining cloud quota never uploads automatically', async () => {
      useScanQuotaStore.setState({ scanCount: 50 });
      globalThis.__frameNegative=0;
      await click(byTestId('scan-permission-allow'));
      for(let i=0;i<3;i++){
        globalThis.__frameNegative=i;
        await tick(750);
        assert.equal(globalThis.__webCameraTakes??0,0,'static table / keyboard / phone should not trigger '+i);
      }
      globalThis.__frameNegative=undefined;
      assert.ok(await waitFor(() => byTestId('scan-match-none'), 6000), 'local no-match sheet displayed');
      assert.equal(bodies.length, 0);
      assert.ok(byTestId('scan-match-cloud'));
      await click(byTestId('scan-match-cloud'));
      assert.equal(bodies.length, 0, 'quota exhausted blocks cloud fallback only');
      await click(byTestId('scan-match-cancel'));
      const counts = new Map();
      for (const row of Object.values(DB.cards)) counts.set(row.cardNumber, (counts.get(row.cardNumber) ?? 0) + 1);
      globalThis.__localOcrNumber = [...counts].find(([key,n]) => n === 1 && key !== 'hBP01-010' && /^hBP\d+-\d+$/.test(key))[0];
      globalThis.__frameStable = false;
      await tick(320);
      globalThis.__frameStable = true;
      assert.ok(await waitFor(() => byTestId('scan-match-best'), 6000), 'exact local card preview');
      await click(byTestId('scan-match-add'));
      assert.equal(useScanSessionStore.getState().cardCount, 1);
      assert.equal(useScanQuotaStore.getState().scanCount, 50, 'local add is free even at cap');
      assert.equal(bodies.length, 0);
    });
    await test('local-first: actual result sheet prioritizes art candidates, local adds display no charge', async () => {
      const Sheet = (await import('../src/components/ScanMatchSheet.tsx')).default;
      const candidateCard = { id: 'hBP10-066_R', cardNumber: 'hBP10-066', rarity: 'R', name: '鷹嶺琉衣' };
      const sheetHost = document.createElement('div');
      document.body.appendChild(sheetHost);
      const sheetRoot = createRoot(sheetHost);
      let corrections = 0, additions = 0;
      const props = { onCorrect: () => { corrections++; }, onAdd: () => { additions++; }, onRetake(){}, onPickPrinting(){}, onManualSearch(){}, onCloudFallback(){} };
      try {
        await act(async () => sheetRoot.render(React.createElement(Sheet,{...props,presentation:{kind:'none',reason:'no_card_number',suggestions:[{card:candidateCard,confidence:0}],source:'local_ocr'}})));
        assert.ok(sheetHost.textContent.includes('找到可能的卡牌，請確認版本'));
        assert.ok(!sheetHost.textContent.includes('辨識失敗'));
        const buttons = [...sheetHost.querySelectorAll('[role="button"]')];
        assert.equal(buttons[0]?.getAttribute('data-testid'),'scan-match-suggestions');
        await click(buttons[0]);
        assert.equal(corrections,1);
        assert.equal(additions,0);
        await act(async () => sheetRoot.render(React.createElement(Sheet,{...props,presentation:{kind:'best',card:candidateCard,evidence:[],alternatives:[],source:'local_ocr'}})));
        assert.ok(sheetHost.textContent.includes('本機辨識免費'));
      } finally { await act(async()=>sheetRoot.unmount());sheetHost.remove(); }
    });
    await test('local-first: explicit cloud retry uses held photo and charges once only on confirmation', async () => {
      globalThis.__frameStable = false; // no auto capture while initiating manual retry
      await tick(5500);
      await act(async () => useScanQuotaStore.getState().resetQuota());
      globalThis.__localOcrNumber = undefined;
      await click(byTestId('scan-mode-manual'));
      const manualBefore=globalThis.__webCameraTakes;
      await click(byTestId('scan-primary-action'));
      assert.ok(await waitFor(()=>globalThis.__webCameraTakes===manualBefore+1,250),'manual shutter begins capture immediately at the mocked camera boundary');
      assert.ok(await waitFor(() => byTestId('scan-match-none'),6000),'new local miss');
      providerDown = false;
      const captures=globalThis.__webCameraTakes;
      assert.equal(bodies.length,0,'still no auto-upload');
      await act(async()=>usePhotoUploadConsentStore.setState({acceptedVersion:null}));
      dom.window.confirm=()=>false;
      await click(byTestId('scan-match-cloud'));
      assert.equal(bodies.length,0,'declined disclosure does not upload');
      assert.ok(byTestId('scan-match-none'),'declined disclosure preserves local sheet');
      dom.window.confirm=()=>true;
      await click(byTestId('scan-match-cloud'));
      assert.ok(await waitFor(() => byTestId('scan-match-best'),6000),'cloud preview');
      assert.equal(bodies.length,1);
      assert.equal(globalThis.__webCameraTakes,captures);
      assert.equal(useScanQuotaStore.getState().scanCount,0);
      await click(byTestId('scan-match-add'));
      assert.equal(useScanQuotaStore.getState().scanCount,1);
    });
    await test('local-first: five sequential cards auto-captured without OCR, held card never repeats, no hidden cloud',async()=>{
      globalThis.__frameStable=false;
      await tick(5500);
      await click(byTestId('scan-mode-auto'));
      const initial=globalThis.__webCameraTakes;
      const uploads=bodies.length;
      for(let i=0;i<5;i++){
        globalThis.__frameStable=false;
        await tick(360);
        globalThis.__frameStable=true;
        assert.ok(await waitFor(()=>byTestId('scan-match-none'),4000),'auto capture '+i);
        assert.equal(globalThis.__webCameraTakes,initial+i+1);
        await click(byTestId('scan-match-cancel'));
        await tick(900);
        assert.equal(globalThis.__webCameraTakes,initial+i+1,'held card did not repeat '+i);
      }
      globalThis.__frameExposure=true;
      await tick(1200);
      assert.equal(globalThis.__webCameraTakes,initial+5,'same held card at changed exposure must not trigger');
      globalThis.__frameExposure=false;
      await tick(750);
      assert.equal(globalThis.__webCameraTakes,initial+5,'same held card returning to original exposure must not trigger');
      globalThis.__frameArt=0; // directly replace the held SR with the source-backed R, no blank gap.
      assert.ok(await waitFor(()=>byTestId('scan-match-none'),4000),'distinct art re-arms without blank gap');
      assert.equal(globalThis.__webCameraTakes,initial+6);
      await click(byTestId('scan-match-cancel'));
      await tick(900);
      assert.equal(globalThis.__webCameraTakes,initial+6,'replacement held, no repeat');
      assert.equal(bodies.length,uploads);
    });
    await test('five options: preview by art locally and after cloud fallback, correct without double add or charge', async () => {
      globalThis.__frameStable=false;
      await click(byTestId('scan-mode-manual'));
      await tick(3250);
      const previousImage=globalThis.Image, previousContext=dom.window.HTMLCanvasElement.prototype.getContext;
      const number='hBP03-029';
      const rows=Object.values(DB.cards).filter(c=>c.cardNumber===number&&!c.id.includes('_ent07')).map(c=>({...c,imageUrl:c.officialImage}));
      assert.equal(rows.length,5);
      const target=rows.find(c=>c.imageUrl.endsWith('_SR_02.png'));
      const entries=JSON.parse(fs.readFileSync(new URL('../data/local-art-robust-index.json',import.meta.url),'utf8')).entries;
      const grid=Buffer.from(entries.find(([n,id])=>n===number&&id==='official:'+target.imageUrl)[2],'base64');
      const w=300,h=420,pix=new Uint8ClampedArray(w*h*4);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const col=Math.floor(((x/w-.5)/(.72*.92)+.5)*12),row=Math.floor(((y/h-.5)/(.72*.92)+.5)*16);
        const inside=col>=0&&row>=0&&col<12&&row<16;
        for(let c=0;c<3;c++)pix[(y*w+x)*4+c]=inside?grid[3*(row*12+col)+c]:44;
        pix[(y*w+x)*4+3]=255;
      }
      const before=useScanSessionStore.getState().cardCount,quota=useScanQuotaStore.getState().scanCount,posts=bodies.length;
      try{
        // Simulated canvas decoder; use the shipped web crop reader and live index.
        globalThis.Image=class { naturalWidth=w;naturalHeight=h;set src(v){queueMicrotask(()=>v===globalThis.__webCameraPhoto?this.onload?.():this.onerror?.());} };
        dom.window.HTMLCanvasElement.prototype.getContext=function(...args){
          if(this.width===w&&this.height===h)return {drawImage(){},getImageData:()=>({data:pix})};
          return previousContext.apply(this,args);
        };
        globalThis.__localOcrNumber=number;
        await click(byTestId('scan-primary-action'));
        assert.ok(await waitFor(()=>byTestId('scan-match-best'),8000),'local preview '+host.textContent.slice(-220));
        assert.ok(byTestId('scan-match-best').textContent.includes(number+' · SR'));
        assert.ok(byTestId('scan-match-cloud'),'optional cloud fallback still present');
        assert.equal(bodies.length,posts);
        assert.equal(useScanSessionStore.getState().cardCount,before);
        const captures=globalThis.__webCameraTakes;
        mockChoices=rows.slice().reverse();
        await click(byTestId('scan-match-cloud'));
        assert.ok(await waitFor(()=>byTestId('scan-match-best')&&!byTestId('scan-match-cloud'),6000),'cloud preview');
        assert.equal(bodies.length,posts+1);
        assert.equal(globalThis.__webCameraTakes,captures);
        assert.ok(byTestId('scan-match-best').textContent.includes(number+' · SR'));
        assert.ok(!/[¥￥]/.test(byTestId('scan-match-best').textContent));
        await click(byTestId('scan-match-correct'));
        const options=[...document.querySelectorAll('[data-testid="scan-candidate-meta"]')];
        assert.equal(options.length,5,'no choices lost');
        assert.ok(options[0].textContent.includes(' · SR'));
        assert.equal(useScanSessionStore.getState().cardCount,before);
        assert.equal(useScanQuotaStore.getState().scanCount,quota);
        const other=options.find(o=>o.textContent.includes(' · P'));
        await click(other.closest('[role=button]')||other.parentElement.parentElement);
        assert.equal(useScanSessionStore.getState().cardCount,before+1);
        assert.equal(useScanQuotaStore.getState().scanCount,quota+1);
        assert.equal(bodies.length,posts+1);
      }finally{
        mockChoices=null;globalThis.__localOcrNumber=undefined;globalThis.Image=previousImage;
        dom.window.HTMLCanvasElement.prototype.getContext=previousContext;
      }
    });
  } else {
  await test('the harness runs the real web auto-scan: camera allowed → a stable frame captures and uploads by itself', async () => {
    await click(byTestId('scan-permission-allow'));
    assert.ok(await waitFor(() => byTestId('scan-service-failure')), 'first auto-scan ended in a service failure');
    assert.equal(globalThis.__webCameraTakes, 1);
    assert.equal(bodies.length, 1, 'ONE remote request for the failed scan — the fallback is local only');
    assert.equal(bodies[0].images[0], globalThis.__webCameraPhoto);
  });
  await test('while the service-failure panel is up, auto-scan stays paused past its 3 s cooldown: no new capture, no new upload, photo kept for retry', async () => {
    const uploads = bodies.length;
    await tick(3600);
    assert.equal(globalThis.__webCameraTakes, 1, 'no new photo captured behind the panel');
    assert.equal(bodies.length, uploads, 'nothing uploaded by itself');
    assert.ok(byTestId('scan-service-retry'), 'the held photo is still offered for retry');
    assert.ok(!host.textContent.includes('找不到'), 'never shown as not found');
  });
  await test('the explicit retry resends the held photo (no capture) and shows the result; nothing added or charged', async () => {
    providerDown = false;
    const uploads = bodies.length;
    const remaining = useScanQuotaStore.getState().getRemaining();
    await click(byTestId('scan-service-retry'));
    assert.ok(await waitFor(() => byTestId('scan-match-best')), 'retried result previewed');
    assert.equal(bodies.length, uploads + 1, 'ONE remote request for the manual retry');
    assert.equal(globalThis.__webCameraTakes, 1, 'retry used the held photo');
    assert.equal(bodies[uploads].images[0], globalThis.__webCameraPhoto);
    assert.equal(useScanSessionStore.getState().cardCount, 0);
    assert.equal(useScanQuotaStore.getState().getRemaining(), remaining);
  });
  await test('v41: the same card left still in the frame after a round is NOT captured again; moving it re-arms', async () => {
    await click(byTestId('scan-match-retake'));
    const takes = globalThis.__webCameraTakes, uploads = bodies.length;
    await tick(3600);
    assert.equal(globalThis.__webCameraTakes, takes, 'still frame: no second capture of the same card');
    assert.equal(bodies.length, uploads);
    providerDown = true;
    globalThis.__frameStable = false;   // the card is moved / swapped
    await tick(320);
    globalThis.__frameStable = true;
    assert.ok(await waitFor(() => globalThis.__webCameraTakes === takes + 1, 5000), 'motion re-arms: one new capture');
    assert.ok(await waitFor(() => byTestId('scan-service-failure')), 'that round ends in the service panel (provider down)');
    await click(byTestId('scan-service-cancel'));
    providerDown = false;
  });
  await test('CR 717c3fe P2 #1: local OCR THROWS after a service failure → typed failure kept, panel + same-photo retry, auto-scan paused: one capture, one upload past the cooldown', async () => {
    providerDown = true;
    globalThis.__webOcrThrows = true;
    const takes = globalThis.__webCameraTakes, uploads = bodies.length;
    globalThis.__frameStable = false;   // a new card is brought in → re-armed
    await tick(320);
    globalThis.__frameStable = true;
    assert.ok(await waitFor(() => byTestId('scan-service-failure')), 'service panel shown although OCR threw');
    await tick(3600);
    assert.equal(globalThis.__webCameraTakes, takes + 1, 'exactly one capture');
    assert.equal(bodies.length, uploads + 1, 'exactly one remote request');
    assert.ok(byTestId('scan-service-retry'), 'same-photo retry offered');
    assert.ok(byTestId('scan-service-failure').textContent.includes('辨識服務暫時無法使用'));
    assert.ok(!host.textContent.includes('找不到'));
    globalThis.__webOcrThrows = false;
  });
  }
} finally {
  await act(async () => root.unmount());
  host.remove();
}

if ((process.exitCode ?? 0) === 0) console.log(`\n✅ scan-v39-web-autoscan: ${passed} checks passed`);
else console.error('\n❌ scan-v39-web-autoscan failed');
process.exit();
