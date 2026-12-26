#!/usr/bin/env node
/**
 * Actual Chromium web-export scan pipeline through a deterministic synthetic
 * Canvas MediaStream. Only getUserMedia is replaced: real UI/video pixels,
 * automatic geometry detection, shutter/crop and local matcher all execute.
 * A recognizer POST is a failure. Does not represent physical-camera accuracy.
 * Build Store MVP then copy-assets; run with optional --manual.
 * Use the repository-pinned Puppeteer browser or PUPPETEER_EXECUTABLE_PATH.
 */
const fs=require('fs'), path=require('path'), http=require('http'), assert=require('assert/strict');
const puppeteer=require('puppeteer');
const {inflateSync}=require('node:zlib');
const {PNG}=require('pngjs');
const ROOT=path.resolve(__dirname,'../dist');
const fixture=(name)=>JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures',name),'utf8'));
const publicImages=new Map();
function register(file,f,rgbaZlib=f.rgbaZlib){
 const png=new PNG({width:f.width,height:f.height});
 const pixels=inflateSync(Buffer.from(rgbaZlib,'base64'));
 assert.equal(pixels.length,f.width*f.height*4);pixels.copy(png.data);
 publicImages.set(file,PNG.sync.write(png));
}
for(const f of fixture('local-art-promo-focus.json'))register(new URL(f.sourceUrl).pathname.split('/').pop(),f);
register('hBP10-001_OSR-official-fixture.png',fixture('local-art-dynamic-hbp10.json'));
const glare=fixture('local-art-marine-glare.json');
register('hEB01-014_SR-official-synthetic-glare.png',glare,glare.rgbaZlib[0]);
assert.ok(fs.existsSync(path.join(ROOT,'index.html')),'build exact local export first');
const mime={'.html':'text/html','.js':'text/javascript','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.wasm':'application/wasm','.woff2':'font/woff2','.css':'text/css'};
// Loopback-only test: the input files are official public card images. No
// actual user photos, cloud provider or physical camera are involved.
const server=http.createServer((req,res)=>{
 const pathname=decodeURIComponent(req.url.split('?')[0]);
 if(pathname.startsWith('/qa-card/')){
  const img=publicImages.get(pathname.slice(9));
  if(!img){res.writeHead(404).end();return;}
  res.writeHead(200,{'Content-Type':'image/png'}).end(img);return;
 }
 let f=path.resolve(ROOT,'.'+pathname);
 if(!f.startsWith(ROOT+'/')&&f!==ROOT){res.writeHead(403).end();return;}
 if(!fs.existsSync(f)||fs.statSync(f).isDirectory())f=path.join(ROOT,'index.html');
 res.writeHead(200,{'Content-Type':mime[path.extname(f)]||'application/octet-stream'});
 fs.createReadStream(f).pipe(res);
});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;const browser=await puppeteer.launch({...(process.env.PUPPETEER_EXECUTABLE_PATH?{executablePath:process.env.PUPPETEER_EXECUTABLE_PATH}:{}),headless:'shell',args:['--no-sandbox','--disable-dev-shm-usage','--autoplay-policy=no-user-gesture-required']});
let page;try{
 const viewportHeight=Number(process.env.QA_VIEWPORT_HEIGHT||844);
 await browser.defaultBrowserContext().overridePermissions(origin,['camera']);page=await browser.newPage();await page.setViewport({width:390,height:viewportHeight,deviceScaleFactor:1,isMobile:true,hasTouch:true});
 await page.evaluateOnNewDocument(()=>{
  const state={uri:null,img:null,box:null,stream:null,exposure:[1],step:0};window.__qaStreams=[];window.__qaDelay=0;
  const canvas=document.createElement('canvas');canvas.width=780;canvas.height=1688;
  const ctx=canvas.getContext('2d',{alpha:false});ctx.fillStyle='#282828';ctx.fillRect(0,0,canvas.width,canvas.height);
  function draw(){ctx.fillStyle='#282828';ctx.fillRect(0,0,canvas.width,canvas.height);if(state.img&&state.box){const {x,y,w,h}=state.box;const exposure=state.exposure[state.step++%state.exposure.length];ctx.save();ctx.filter='brightness('+exposure+')';ctx.fillStyle='#ddd';ctx.fillRect(x-2,y-2,w+4,h+4);ctx.drawImage(state.img,x,y,w,h);ctx.restore()}}
  navigator.mediaDevices.getUserMedia=async()=>{const delay=window.__qaDelay;window.__qaDelay=0;if(delay)await new Promise(r=>setTimeout(r,delay));draw();state.stream=canvas.captureStream(15);window.__qaStreams.push(state.stream);return state.stream};
  setInterval(draw,70);
  window.__hhQaCard=async(uri,options={})=>{if(!uri){state.img=null;draw();return null}const img=new Image();img.src=uri;await img.decode();const video=document.querySelector('video'),f=document.querySelector('[data-testid="scan-frame"]');if(!video||!f)throw Error('camera or frame missing');const v=video.getBoundingClientRect(),r=f.getBoundingClientRect(),scale=Math.max(v.width/canvas.width,v.height/canvas.height),offx=(v.width-canvas.width*scale)/2,offy=(v.height-canvas.height*scale)/2;const box={x:(r.left-v.left-offx)/scale,y:(r.top-v.top-offy)/scale,w:r.width/scale,h:r.height/scale};const w=box.w*(options.scale||.96),h=w*img.height/img.width;state.box={x:box.x+(box.w-w)/2+box.w*(options.dx||0),y:box.y+(box.h-h)/2+box.h*(options.dy||0),w,h};state.img=img;state.exposure=options.exposure||[1];state.step=0;draw();return{v:{x:v.x,y:v.y,w:v.width,h:v.height},r:{x:r.x,y:r.y,w:r.width,h:r.height},box:state.box}};
 });
 const sends=[];page.on('request',r=>{if(r.url().includes('/api/recognize-card'))sends.push(r.url())});await page.setRequestInterception(true);page.on('request',r=>{if(r.url().startsWith(origin)||r.url().startsWith('blob:')||r.url().startsWith('data:'))r.continue();else r.abort()});
 const clickText=async(text)=>page.evaluate(t=>{const b=[...document.querySelectorAll('button,[role="button"]')].find(e=>e.textContent.trim().replace(/\s+/g,' ').includes(t));if(!b)throw Error('no control '+t+' visible controls '+[...document.querySelectorAll('button,[role=button]')].slice(0,30).map(x=>x.textContent.trim()).join('|'));b.click()},text);
 await page.goto(origin,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>document.body.textContent.includes('以訪客登入'),{timeout:30000});await clickText('以訪客登入');await wait(1200);
 // Actual guest route, then visible scan tab through real app navigation.
 await page.evaluate(()=>{const el=[...document.querySelectorAll('[role="button"],button')].find(e=>(e.getAttribute('aria-label')||e.textContent).includes('掃描卡牌'));if(!el)throw Error('no scanner');el.click()});
 await wait(1300); console.log('scanner route',await page.evaluate(()=>document.body.innerText.slice(-800))); await page.evaluate(()=>{const b=[...document.querySelectorAll('[role=button],button,[data-testid]')].find(e=>e.textContent.trim()==='允許相機權限'&&(e.getAttribute('role')==='button'||e.tagName==='BUTTON'||e.getAttribute('data-testid')));if(b)b.click()});await page.waitForSelector('[data-testid="scan-frame"]',{timeout:18000});await page.waitForFunction(()=>document.querySelector('video')?.videoWidth>0,{timeout:20000});
 console.log('camera stream ready',await page.evaluate(()=>({frame:document.querySelector('[data-testid="scan-frame"]').getBoundingClientRect().toJSON(),video:document.querySelector('video').getBoundingClientRect().toJSON(),hint:document.querySelector('[data-testid="scan-hint"]')?.textContent})));
 if(process.argv.includes('--lifecycle')){
 const closed=async()=>{await page.click('[data-testid="scan-top-bar-close"]');await wait(650);assert.ok(await page.evaluate(()=>window.__qaStreams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))),'leaving scan releases every stream')};
 const enter=async()=>{await page.evaluate(()=>{const el=[...document.querySelectorAll('[data-testid="home-quick-scan"], [role=button],button')].find(e=>e.getAttribute('data-testid')==='home-quick-scan'||e.textContent.trim().replace(/\s+/g,' ').includes('掃描卡牌'));if(!el)throw Error('scan entry missing');el.click()});await page.waitForSelector('[data-testid="scan-permission-allow"]',{timeout:10000});};
 await closed();await enter();await page.click('[data-testid="scan-permission-allow"]');await page.waitForFunction(()=>document.querySelector('video')?.videoWidth>0,{timeout:15000});assert.equal(await page.evaluate(()=>window.__qaStreams.length),2);await closed();
 await enter();await page.evaluate(()=>{window.__qaDelay=1800});await page.click('[data-testid="scan-permission-allow"]');await wait(120);await page.click('[data-testid="scan-top-bar-close"]');await wait(2200);
 assert.equal(await page.evaluate(()=>window.__qaStreams.length),3);assert.ok(await page.evaluate(()=>window.__qaStreams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))),'late permission stream must be retired');
 assert.equal(sends.length,0);console.log('PASS close, reopen, late permission cancellation; all three streams ended and no recognition POST');
 } else if(process.argv.includes('--marine-exposure')){
 // Real browser pixels, same public reflected-art fixture for both modes.
 // Mimics a stationary card slightly down/right while auto exposure changes.
 // This is not the user's physical card or a physical phone camera test.
 const uri=origin+'/qa-card/hEB01-014_SR-official-synthetic-glare.png';
 const options={scale:.9,dx:.035,dy:.025,exposure:[.88,1,1.12]};
 const verifyShutter=async()=>{const r=await page.$eval('[data-testid="scan-primary-action"]',el=>{const b=el.getBoundingClientRect(),v=window.visualViewport;return {top:b.top,bottom:b.bottom,left:b.left,right:b.right,height:v?.height||window.innerHeight,width:v?.width||window.innerWidth}});assert.ok(r.top>=-1&&r.bottom<=r.height+1&&r.left>=-1&&r.right<=r.width+1,'shutter inside visible viewport '+JSON.stringify(r));console.log('shutter bounds',r)};
 const chooseMarine=async()=>page.evaluate(()=>{const meta=[...document.querySelectorAll('[data-testid="scan-candidate-meta"]')].find(e=>e.textContent.includes('#hEB01-014')&&e.textContent.includes(' · SR'));if(!meta)throw Error('Marine SR missing');(meta.closest('[role="button"]')||meta.parentElement.parentElement).click()});
 const waitMarine=async()=>{await page.waitForSelector('[data-testid="scan-match-suggestions"],[data-testid="scan-match-pick"]',{timeout:20000});const pick=await page.$('[data-testid="scan-match-suggestions"]')||await page.$('[data-testid="scan-match-pick"]');await pick.click();await page.waitForFunction(()=>document.body.innerText.includes('#hEB01-014'),{timeout:10000});const labels=await page.$$eval('[data-testid="scan-candidate-meta"]',es=>es.map(e=>e.textContent));assert.ok(labels.some(x=>x.includes('#hEB01-014')&&x.includes(' · SR')),'expected Marine SR candidate: '+labels.join('|'));};
 await page.click('[data-testid="scan-mode-manual"]');await wait(300);await verifyShutter();await page.evaluate((u,o)=>window.__hhQaCard(u,o),uri,options);await wait(600);assert.ok(!(await page.$('[data-testid="scan-match-suggestions"]')),'manual remains idle before shutter');const manualStart=Date.now();await page.click('[data-testid="scan-primary-action"]');await waitMarine();console.log('manual public Marine SR candidate',Date.now()-manualStart,'ms');await page.evaluate(()=>{let sheet=document.querySelector('[data-testid="scan-candidate-meta"]');let close;while(sheet&&!close){close=[...sheet.querySelectorAll('*')].find(el=>el.childElementCount===0&&el.textContent.trim()==='✕');if(!close)sheet=sheet.parentElement;}if(!close)throw Error('candidate close missing');close.click()});await page.waitForFunction(()=>!document.querySelector('[data-testid="scan-candidate-meta"]'),{timeout:5000});assert.match(await page.$eval('[data-testid="scan-session-entry"]',e=>e.textContent),/0/,'manual candidate cancelled without adding');
 await page.evaluate(()=>window.__hhQaCard(null));await wait(1100);await page.click('[data-testid="scan-mode-auto"]');await wait(300);await verifyShutter();const autoStart=Date.now();await page.evaluate((u,o)=>window.__hhQaCard(u,o),uri,options);await waitMarine();console.log('automatic public Marine SR candidate',Date.now()-autoStart,'ms');
 await chooseMarine();
 await page.waitForFunction(()=>document.body.innerText.includes('已掃描 1 張卡牌'),{timeout:10000});await wait(6000);assert.ok(!(await page.$('[data-testid="scan-match-suggestions"]')),'held same card with exposure change never triggers again');assert.ok((await page.evaluate(()=>document.body.innerText)).includes('已掃描 1 張卡牌'),'one verified automatic card only');assert.equal(sends.length,0,'no cloud request');console.log('PASS same displaced/reflected Marine SR manual and automatic, exposure change cannot duplicate, shutter inside viewport, no cloud POST');
 } else if(process.argv.includes('--detail')){
 await page.click('[data-testid="scan-mode-manual"]');await wait(300);
 await page.evaluate(uri=>window.__hhQaCard(uri),origin+'/qa-card/hSD06-005_P_02.png');
 await wait(500);await page.click('[data-testid="scan-primary-action"]');
 await page.waitForSelector('[data-testid="scan-match-suggestions"],[data-testid="scan-match-pick"]',{timeout:13000});
 await (await page.$('[data-testid="scan-match-suggestions"]')||await page.$('[data-testid="scan-match-pick"]')).click();
 await page.waitForFunction(()=>document.body.innerText.includes('#hSD06-005'),{timeout:10000});
 await page.evaluate(()=>{let meta=[...document.querySelectorAll('[data-testid="scan-candidate-meta"]')].find(e=>e.textContent.includes('#hSD06-005 · P')&&e.textContent.includes('尚無交易'));if(!meta)throw Error('new promo missing');(meta.closest('[role="button"]')||meta.parentElement.parentElement).click()});
 await page.waitForFunction(()=>document.body.innerText.includes('已掃描 1 張卡牌'),{timeout:10000});
 await page.evaluate(()=>window.__hhQaCard(null));
 await page.click('[data-testid="scan-session-entry"]');
 await page.waitForSelector('[data-testid="scan-session-open-0"]',{visible:true,timeout:10000});
 await page.$eval('[data-testid="scan-session-open-0"]',e=>e.click());
 await page.waitForSelector('[data-testid="card-detail-hero"]',{timeout:15000});
 assert.match(await page.evaluate(()=>document.body.innerText),/暫無資料/);
 await page.click('[data-testid="card-detail-seg-skills"]');
 await page.waitForSelector('[data-testid="card-detail-skill-language-zh"]',{timeout:10000});
 await page.waitForFunction(()=>document.body.innerText.includes('和風真出門'),{timeout:10000});
 assert.equal(sends.length,0);
 console.log('PASS actual manual scan→exact new promo detail, no sibling quote, translated canonical skill; zero recognition POST');
 } else if(process.argv.includes('--manual')){
 await page.click('[data-testid="scan-mode-manual"]');await wait(300);
 const uri=origin+'/qa-card/hBP10-036_P.png';
 console.log('prepared manual card',await page.evaluate(uri=>window.__hhQaCard(uri),uri));
 await wait(2500);console.log('manual before shutter',await page.evaluate(()=>({frame:document.querySelector('[data-testid="scan-frame"]').getBoundingClientRect().toJSON(),video:document.querySelector('video').getBoundingClientRect().toJSON(),hint:document.querySelector('[data-testid="scan-hint"]').textContent})));
 assert.ok(!(await page.$('[data-testid="scan-match-suggestions"]')),'manual does not automatically capture');
 const start=Date.now();
 await page.click('[data-testid="scan-primary-action"]');
 await page.waitForSelector('[data-testid="scan-match-suggestions"],[data-testid="scan-match-pick"]',{timeout:13000});
 console.log('manual shutter to safe candidate',Date.now()-start,'ms');
 await page.click('[data-testid="scan-match-cancel"]');
 await wait(800);
 assert.ok(!(await page.$('[data-testid="scan-match-suggestions"]')),'cancel closes candidate sheet');
 const entry=await page.$eval('[data-testid="scan-session-entry"]',e=>e.textContent);
 assert.ok(entry.includes('0'),'cancel must not add');
 console.log('manual cancellation verified session0 and no recognition POST');
 await page.click('[data-testid="scan-primary-action"]');
 await page.waitForSelector('[data-testid="scan-match-suggestions"]',{timeout:13000});
 await page.click('[data-testid="scan-match-suggestions"]');
 await page.waitForFunction(()=>document.body.innerText.includes('#hBP10-036'),{timeout:10000});
 await page.evaluate(()=>{let meta=[...document.querySelectorAll('[data-testid="scan-candidate-meta"]')].find(e=>e.textContent.includes('#hBP10-036 · P'));if(!meta)throw Error('promo missing');(meta.closest('[role="button"]')||meta.parentElement.parentElement).click()});
 await page.waitForFunction(()=>document.body.innerText.includes('已掃描 1 張卡牌'),{timeout:10000});
 assert.equal(sends.length,0,'no cloud photo request');
 console.log('PASS manual mode idle, shutter, cancel, retry, exactly one local card, quota',await page.$eval('[data-testid="scan-quota-pill"]',e=>e.textContent));
 } else {
 await page.click('[data-testid="scan-mode-auto"]');await wait(600);
 const cards=[['hBP10-036_P.png','hBP10-036',' · P'],['hSD06-005_P_02.png','hSD06-005',' · P 尚無交易'],['hBP10-001_OSR-official-fixture.png','hBP10-001',' · OSR'],['hSD06-005_P.png','hSD06-005','ベーシックPRパック'],['hEB01-014_SR-official-synthetic-glare.png','hEB01-014',' · SR']];
 for(let i=0;i<cards.length;i++){
  const [file,n,label]=cards[i];
  await page.evaluate(()=>window.__hhQaCard(null));await wait(1100);let started=Date.now();
  console.log('draw',i+1,n,await page.evaluate(uri=>window.__hhQaCard(uri),origin+'/qa-card/'+file));
  try{await page.waitForSelector('[data-testid="scan-match-suggestions"],[data-testid="scan-match-pick"],[data-testid="scan-match-add"],[data-testid="scan-match-none"],[data-testid="scan-service-failure"]',{timeout:13000});}
  catch(e){console.log('timeout page text',await page.evaluate(()=>document.body.innerText.slice(-1300)));throw e}
  let body=await page.evaluate(()=>document.body.innerText);
  console.log('candidate after',Date.now()-started,'ms',body.slice(-800));
  let pick=await page.$('[data-testid="scan-match-suggestions"]')||await page.$('[data-testid="scan-match-pick"]');
  assert.ok(pick,'safe candidate picker required');await pick.click();
  await page.waitForFunction(n=>document.body.innerText.includes('#'+n),{timeout:10000},n);
  await page.evaluate((n,label)=>{let metas=[...document.querySelectorAll('[data-testid="scan-candidate-meta"]')];let meta=metas.find(e=>e.textContent.includes(n)&&e.textContent.replace(/\s+/g,' ').includes(label));if(!meta)throw Error('candidate not found: '+metas.map(e=>e.textContent).join('|'));let target=meta.closest('[role="button"]')||meta.parentElement.parentElement;target.click()},n,label);
  await page.waitForFunction(count=>document.body.innerText.includes('已掃描 '+count+' 張卡牌'),{timeout:10000},i+1);
  console.log('added',i+1,n,'quota',await page.$eval('[data-testid="scan-quota-pill"]',e=>e.textContent));
  assert.equal(sends.length,0,'no cloud photo request');
  if(i===0){await wait(6000);assert.ok(!(await page.$('[data-testid="scan-match-suggestions"]')),'held card must not re-trigger');assert.ok((await page.evaluate(()=>document.body.innerText)).includes('已掃描 1 張卡牌'),'held card did not increase session count');console.log('held card 6s no retrigger')}
  await page.evaluate(()=>window.__hhQaCard(null));await wait(6000);
 }
 console.log('PASS 5 sequential automatic local captures, no recognition POST, held card suppression');
 }
}catch(e){console.error(e.stack);if(page){console.log(await page.evaluate(()=>document.body.innerText.slice(-2500)).catch(()=>''));}process.exitCode=1;}finally{await browser.close();server.close();}
})()
