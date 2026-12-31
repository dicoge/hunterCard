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
const catalogRows=Object.values(JSON.parse(fs.readFileSync(path.resolve(__dirname,'../data/database.json'),'utf8')).cards);
const officialRefs=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../data/local-art-robust-index.json'),'utf8')).entries;
const hsdSources=new Set(catalogRows.filter(c=>c.cardNumber==='hSD06-005').map(c=>c.officialImage));
const hsdComplete=hsdSources.size===5&&[...hsdSources].every(url=>officialRefs.some(([n,id])=>n==='hSD06-005'&&id==='official:'+url));
const hsdAltArt='/wp-content/images/cardlist/hPR/hSD06-005_P_02.png';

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
register('hBP10-066_SR-diagonal.png',fixture('local-art-hbp10-066-sr-diagonal.json'));
const glare=fixture('local-art-marine-glare.json');
register('hEB01-014_SR-official-synthetic-glare.png',glare,glare.rgbaZlib[0]);
const laplus=fixture('local-art-laplus-public.json');
register('hBP07-072_SR-official-clean.png',laplus);
const laplusPng=new PNG({width:laplus.width,height:laplus.height});
const laplusPixels=inflateSync(Buffer.from(laplus.rgbaZlib,'base64'));
assert.equal(laplusPixels.length,laplus.width*laplus.height*4);
const strength=.35;
for(let k=0;k<laplusPixels.length;k++){
 if(k%4===3){laplusPng.data[k]=laplusPixels[k];continue}
 const x=(k>>2)%laplus.width,y=Math.floor((k>>2)/laplus.width);
 const alpha=Math.min(.95,strength*.25+Math.max(0,strength*(1-Math.abs(x+y*.7-143)/18))*Math.max(0,y-60)/80);
 laplusPng.data[k]=Math.round(laplusPixels[k]*(1-alpha)+255*alpha);
}
publicImages.set('hBP07-072_SR-official-synthetic-glare.png',PNG.sync.write(laplusPng));
const upperOccluded=new PNG({width:100,height:140});
for(let y=0;y<140;y++)for(let x=0;x<100;x++){
 const sx=Math.floor((x-50)/.9+50),sy=Math.floor(y/.84),j=(y*100+x)*4;
 for(let c=0;c<3;c++)upperOccluded.data[j+c]=sx<0||sx>=100||sy<0||sy>=140||y>=112?35:Math.round(laplusPixels[(sy*100+sx)*4+c]*.8+42);
 upperOccluded.data[j+3]=255;
}
publicImages.set('upper-occluded.png',PNG.sync.write(upperOccluded));
const blank=new PNG({width:100,height:140});for(let i=0;i<blank.data.length;i+=4){blank.data[i]=190;blank.data[i+1]=25;blank.data[i+2]=25;blank.data[i+3]=255;}
publicImages.set('blank-red.png',PNG.sync.write(blank));

if (process.argv.includes('--printing-pairs') || process.argv.includes('--session-layout')) {
  for (const f of [...fixture('local-printing-public-pairs.json'),...fixture('local-printing-additional-pair.json')]) {
    const name = new URL(f.source).pathname.split('/').pop();
    register(name,f);
    const pixels = inflateSync(Buffer.from(f.rgbaZlib,'base64'));
    for (let i = 525 * f.width * 4; i < pixels.length; i += 4) {
      pixels[i] = pixels[i+1] = pixels[i+2] = 90;
    }
    const blank = new PNG({width:f.width,height:f.height});
    pixels.copy(blank.data);
    publicImages.set('masked-'+name, PNG.sync.write(blank));
  }
}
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
  const state={uri:null,img:null,box:null,stream:null,exposure:[1],step:0,background:'#282828',noBorder:false};window.__qaStreams=[];window.__qaDelay=0;
  const canvas=document.createElement('canvas');canvas.width=780;canvas.height=1688;
  const ctx=canvas.getContext('2d',{alpha:false});ctx.fillStyle='#282828';ctx.fillRect(0,0,canvas.width,canvas.height);
  function draw(){ctx.fillStyle=state.background;ctx.fillRect(0,0,canvas.width,canvas.height);if(state.img&&state.box){const {x,y,w,h}=state.box;const exposure=state.exposure[state.step++%state.exposure.length];ctx.save();ctx.filter='brightness('+exposure+')';if(!state.noBorder){ctx.fillStyle='#ddd';ctx.fillRect(x-2,y-2,w+4,h+4);}ctx.drawImage(state.img,x,y,w,h);ctx.restore()}}
  navigator.mediaDevices.getUserMedia=async()=>{const delay=window.__qaDelay;window.__qaDelay=0;if(delay)await new Promise(r=>setTimeout(r,delay));draw();state.stream=canvas.captureStream(15);window.__qaStreams.push(state.stream);return state.stream};
  setInterval(draw,70);
  window.__hhQaCard=async(uri,options={})=>{if(!uri){state.img=null;draw();return null}const img=new Image();img.src=uri;await img.decode();const video=document.querySelector('video'),f=document.querySelector('[data-testid="scan-frame"]');if(!video||!f)throw Error('camera or frame missing');const v=video.getBoundingClientRect(),r=f.getBoundingClientRect(),scale=Math.max(v.width/canvas.width,v.height/canvas.height),offx=(v.width-canvas.width*scale)/2,offy=(v.height-canvas.height*scale)/2;const box={x:(r.left-v.left-offx)/scale,y:(r.top-v.top-offy)/scale,w:r.width/scale,h:r.height/scale};const w=box.w*(options.scale||.96),h=w*img.height/img.width;state.box={x:box.x+(box.w-w)/2+box.w*(options.dx||0),y:box.y+(box.h-h)/2+box.h*(options.dy||0),w,h};state.img=img;state.exposure=options.exposure||[1];state.background=options.background||'#282828';state.noBorder=!!options.noBorder;state.step=0;draw();return{v:{x:v.x,y:v.y,w:v.width,h:v.height},r:{x:r.x,y:r.y,w:r.width,h:r.height},box:state.box}};
 });
 const sends=[],scanMessages=[],cloudBodies=[],artRequests=[];page.on('console',m=>{if(m.text().includes('stable local artwork preview triggered capture'))scanMessages.push(m.text())});page.on('request',r=>{if(r.url().includes('/api/recognize-card'))sends.push(r.url());try{
 const u=new URL(r.url()),p=u.origin==='https://hololive-official-cardgame.com'?u.pathname:u.origin===origin&&u.pathname==='/api/image'?u.searchParams.get('officialPath'):null;
 if(p?.startsWith('/wp-content/images/cardlist/'))artRequests.push(p);
 }catch{/* no reference request */}});await page.setRequestInterception(true);page.on('request',r=>{if(process.argv.includes('--cloud-snapshot')&&r.url().includes('/api/recognize-card')){
  cloudBodies.push(JSON.parse(r.postData()));r.respond({status:404,contentType:'application/json',body:JSON.stringify({success:false,match:{status:'no_match',printingResolved:false,reason:'no_evidence',evidence:[],alternatives:[]}})});
 }else if(r.url().startsWith(origin)||r.url().startsWith('blob:')||r.url().startsWith('data:'))r.continue();else r.abort()});
 const clickText=async(text)=>page.evaluate(t=>{const b=[...document.querySelectorAll('button,[role="button"]')].find(e=>e.textContent.trim().replace(/\s+/g,' ').includes(t));if(!b)throw Error('no control '+t+' visible controls '+[...document.querySelectorAll('button,[role=button]')].slice(0,30).map(x=>x.textContent.trim()).join('|'));b.click()},text);
 await page.goto(origin,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>document.body.textContent.includes('以訪客登入'),{timeout:30000});await clickText('以訪客登入');await wait(1200);
 // Actual guest route, then visible scan tab through real app navigation.
 await page.evaluate(()=>{const el=[...document.querySelectorAll('[role="button"],button')].find(e=>(e.getAttribute('aria-label')||e.textContent).includes('掃描卡牌'));if(!el)throw Error('no scanner');el.click()});
 await wait(1300); console.log('scanner route',await page.evaluate(()=>document.body.innerText.slice(-800))); await page.evaluate(()=>{const b=[...document.querySelectorAll('[role=button],button,[data-testid]')].find(e=>e.textContent.trim()==='允許相機權限'&&(e.getAttribute('role')==='button'||e.tagName==='BUTTON'||e.getAttribute('data-testid')));if(b)b.click()});await page.waitForSelector('[data-testid="scan-frame"]',{timeout:18000});await page.waitForFunction(()=>document.querySelector('video')?.videoWidth>0,{timeout:20000});
 console.log('camera stream ready',await page.evaluate(()=>({frame:document.querySelector('[data-testid="scan-frame"]').getBoundingClientRect().toJSON(),video:document.querySelector('video').getBoundingClientRect().toJSON(),hint:document.querySelector('[data-testid="scan-hint"]')?.textContent})));
 // A collapsed session deliberately has ONLY the existing camera entry badge,
 // not the old full-width bottom layer. Use the actual badge/count everywhere.
 const badgeCount=()=>page.$eval('[data-testid="scan-session-entry"]',e=>Number(e.textContent.trim().match(/^\d+/)?.[0]));
 const waitCount=count=>page.waitForFunction(n=>Number(document.querySelector('[data-testid="scan-session-entry"]')?.textContent.trim().match(/^\d+/)?.[0])===n,{timeout:10000},count);
 // An exact, source-backed suggested version may be previewed directly, but
 // incomplete/same-art printing groups must retain the explicit picker.
 const resultSelector='[data-testid="scan-match-best"],[data-testid="scan-match-suggestions"],[data-testid="scan-match-pick"]';
 const verifyResult=async(n,label,{mustPick=false,expectedArtPath,requestStart=0}={})=>{
   await page.waitForSelector(resultSelector,{timeout:20000});
   const best=await page.$('[data-testid="scan-match-best"]');
   if(best){
     assert.ok(!mustPick,'ambiguous exact printing must retain picker: '+n);
     assert.ok(label.startsWith(' · ')&&(!label.includes('尚無交易')||expectedArtPath),'direct preview cannot prove special edition label '+label);
     const t=await page.$eval('[data-testid="scan-match-best"]',e=>e.textContent.replace(/\s+/g,' '));
     const identityLabel=expectedArtPath?label.replace(' 尚無交易',''):label;
     assert.ok(t.includes(n+identityLabel),'wrong suggested printing: '+t);
     if(expectedArtPath){
       // The two P promo versions have the same card number/rarity. Verify
       // the actual reference requested by the direct preview, not only its label.
       await wait(400);
       const urls=artRequests.slice(requestStart);
       assert.ok(urls.includes(expectedArtPath),'direct preview must use exact official P_02 art: '+urls.join('|'));
       assert.ok(!urls.some(u=>u.includes('/hSD06-005')&&u!==expectedArtPath),'direct preview requested a sibling instead of P_02: '+urls.join('|'));
     }
     assert.ok(await page.$('[data-testid="scan-suggested-art"]'),'suggested exact picture required');
     assert.ok(t.includes('建議版本')&&!t.includes('尚無交易')&&!/[¥￥]/.test(t),'suggested print must be labelled and not quoted: '+t);
     return 'direct';
   }
   const pick=await page.$('[data-testid="scan-match-suggestions"]')||await page.$('[data-testid="scan-match-pick"]');
   assert.ok(pick,'safe result required');await pick.click();
   await page.waitForFunction(n=>document.body.innerText.includes('#'+n),{timeout:10000},n);
   const labels=await page.$$eval('[data-testid="scan-candidate-meta"]',es=>es.map(e=>e.textContent.replace(/\s+/g,' ')));
   assert.ok(labels[0]?.includes('#'+n),'first candidate must have correct card number: '+labels.join('|'));
   assert.ok(labels.some(x=>x.includes('#'+n)&&x.includes(label)),'expected specific candidate '+n+label+': '+labels.join('|'));
   return 'picker';
 };
 const confirmResult=async(kind,n,label)=>{
   if(kind==='direct')await page.click('[data-testid="scan-match-add"]');
   else await page.evaluate((n,label)=>{const m=[...document.querySelectorAll('[data-testid="scan-candidate-meta"]')].find(e=>e.textContent.includes('#'+n)&&e.textContent.replace(/\s+/g,' ').includes(label));if(!m)throw Error('missing exact card '+n+label);(m.closest('[role="button"]')||m.parentElement.parentElement).click()},n,label);
 };
 const cancelResult=async(kind)=>{
   if(kind==='direct')await page.click('[data-testid="scan-match-retake"]');
   else await page.evaluate(()=>{let sheet=document.querySelector('[data-testid="scan-candidate-meta"]');let close;while(sheet&&!close){close=[...sheet.querySelectorAll('*')].find(el=>el.childElementCount===0&&el.textContent.trim()==='✕');if(!close)sheet=sheet.parentElement;}if(!close)throw Error('candidate close missing');close.click()});
   await page.waitForFunction(()=>!document.querySelector('[data-testid="scan-candidate-meta"],[data-testid="scan-match-best"]'),{timeout:5000});
 };
 const hit=async(id)=>{
   const g=await page.$eval('[data-testid="'+id+'"]',el=>{
     const r=el.getBoundingClientRect(), v=window.visualViewport;
     const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
     return {hit:el.contains(hit),width:r.width,height:r.height,left:r.left,top:r.top,right:r.right,bottom:r.bottom,visibleWidth:v?.width||window.innerWidth,visibleHeight:v?.height||window.innerHeight};
   });
   assert.ok(g.hit&&g.width>=44&&g.height>=44&&g.left>=0&&g.top>=0&&g.right<=g.visibleWidth+.5&&g.bottom<=g.visibleHeight+.5,'covered or clipped '+id+' '+JSON.stringify(g));
   return g;
 };
 const verifyCollapsed=async(count)=>{
   await waitCount(count);
   assert.equal(await page.$('[data-testid="scan-session-panel"]'),null,'collapsed session cannot have an overlay');
   for(const id of ['scan-primary-action','scan-gallery-action','scan-session-entry','scan-mode-auto','scan-mode-manual'])await hit(id);
 };
 const touch=async(id)=>{
   const g=await hit(id);
   // CDP touch input at the measured center; no selector auto-scroll or mouse.
   await page.touchscreen.tap(g.left+g.width/2,g.top+g.height/2);
 };
 const verifyExpanded=async(count,viaHeader=false,viaTouch=false)=>{
   if(viaTouch)await touch('scan-session-entry');
   else await page.click('[data-testid="scan-session-entry"]');
   await page.waitForSelector('[data-testid="scan-session-panel"]');
   assert.equal(await page.$('[data-testid="scan-result-card-overlay"]'),null,'opening session immediately dismisses the transient result overlay');
   assert.equal((await page.$$('[data-testid^="scan-session-item-"]')).length,count,'real stored cards appear in the explicit session list');
   for(const id of ['scan-session-header','scan-session-continue',...(count?['scan-session-clear']:[])])await hit(id);
   const closeId=viaHeader?'scan-session-header':'scan-session-continue';
   if(viaTouch)await touch(closeId);
   else await page.click('[data-testid="'+closeId+'"]');
   await page.waitForFunction(()=>!document.querySelector('[data-testid="scan-session-panel"]'));
   await verifyCollapsed(count);
 };
 if (process.argv.includes('--printing-pairs') || process.argv.includes('--session-layout')) {
   // Public official cards only. Full export + canvas MediaStream + real
   // local matcher + version preview. A wrong direct result is never allowed.
   const seen = new Set();
   const hits = {manual:0,auto:0};
   const added = {manual:0,auto:0};
   for (const mode of ['manual','auto']) {
     for (const code of ['hBP03-101_S','hBP03-101_C','hBP10-102_S','hBP10-102_C','masked-hBP03-101_S','masked-hBP10-102_C','hBP10-064_U','hBP10-064_S','masked-hBP10-064_U']) {
       const masked = code.startsWith('masked-');
       const [number,version] = code.replace(/^masked-/,'').split('_');
       await page.evaluate(()=>window.__hhQaCard(null));
       await page.click('[data-testid="scan-mode-manual"]');
       await wait(1300);
       if (mode === 'auto') await page.click('[data-testid="scan-mode-auto"]');
       await wait(350);
       const start = Date.now();
       await page.evaluate(uri=>window.__hhQaCard(uri,{scale:.96,noBorder:true,background:'#282828'}),origin+'/qa-card/'+code+'.png');
       if (mode==='manual') {await wait(600);await page.click('[data-testid="scan-primary-action"]');}
       const kind = await verifyResult(number,' · '+version,{mustPick:masked});
       if (kind==='direct') {
         if (number==='hBP10-064') added[mode]++;
         else { hits[mode]++;seen.add(code); }
       }
       console.log('printing detail',mode,code,kind,Date.now()-start,'ms');
       await page.evaluate(()=>window.__hhQaCard(null));
       await cancelResult(kind);
       assert.equal(await badgeCount(),0,'no auto-add with uncertain printing');
       assert.equal(sends.length,0,'no cloud upload');
     }
   }
   assert.ok(hits.manual>0 && hits.auto>0,'both modes must improve over a neutral-only baseline');
   assert.ok(seen.size>=2,'demonstrate improvements on more than one source');
   console.log('PASS same-image results and masked negatives', hits);
   assert.ok(added.manual>0 && added.auto>0,'new printing references must work in both modes');
   console.log('PASS added printing pair and masked control', added);
   if (process.argv.includes('--printing-pairs')) return;
   await page.evaluate(()=>window.__hhQaCard(null));
   await page.click('[data-testid="scan-mode-manual"]');
   await wait(1200);
 }
 if(process.argv.includes('--upper-occlusion')){
  const uri=origin+'/qa-card/upper-occluded.png';
  await page.click('[data-testid="scan-mode-auto"]');const start=Date.now();await page.evaluate(u=>window.__hhQaCard(u),uri);
  assert.equal(await verifyResult('hBP07-072',' · SR'),'direct');assert.equal(await badgeCount(),0);await confirmResult('direct','hBP07-072',' · SR');await waitCount(1);await wait(4000);assert.equal(await badgeCount(),1);assert.equal(sends.length,0);console.log('PASS correct SR with upper-art alignment and hidden footer',Date.now()-start-4000,'ms');
 }else if(process.argv.includes('--cloud-snapshot')){
  await page.click('[data-testid="scan-mode-manual"]');await page.evaluate(u=>window.__hhQaCard(u),origin+'/qa-card/blank-red.png');await wait(500);await page.click('[data-testid="scan-primary-action"]');
  await page.waitForSelector('[data-testid="scan-match-cloud"]',{timeout:25000});assert.equal(sends.length,0,'local failure cannot upload without consent');
  // Move the live view away, then consent. Neither encoded image may use the now-black frame.
  await page.evaluate(()=>window.__hhQaCard(null));await wait(300);page.once('dialog',d=>d.accept());await page.click('[data-testid="scan-match-cloud"]');
  await page.waitForFunction(()=>!!document.querySelector('[data-testid="scan-match-none"]'),{timeout:20000});assert.equal(cloudBodies.length,1);const body=cloudBodies[0];assert.equal(body.images.length,2);assert.equal(body.image,body.images[0]);
  const pixels=await page.evaluate(async(images)=>Promise.all(images.map(async(uri)=>{const img=new Image();img.src=uri;await img.decode();const c=document.createElement('canvas');c.width=img.width;c.height=img.height;const ctx=c.getContext('2d');ctx.drawImage(img,0,0);let count=0;const pix=ctx.getImageData(0,0,c.width,c.height).data;for(let i=0;i<pix.length;i+=4)if(pix[i]>140&&pix[i+1]<70&&pix[i+2]<70)count++;return{w:img.width,h:img.height,red:count};})),body.images);
  assert.ok(pixels[0].h>pixels[1].h&&pixels.every(p=>p.red>1000),'whole and padded crop must both preserve the earlier red captured frame '+JSON.stringify(pixels));assert.equal(await badgeCount(),0);console.log('PASS actual consented cloud request sends frozen whole image + crop, no later frame or charge',pixels);
 }else if(process.argv.includes('--lifecycle')){
 const closed=async()=>{await page.click('[data-testid="scan-top-bar-close"]');await wait(650);assert.ok(await page.evaluate(()=>window.__qaStreams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))),'leaving scan releases every stream')};
 const enter=async()=>{await page.evaluate(()=>{const el=[...document.querySelectorAll('[data-testid="home-quick-scan"], [role=button],button')].find(e=>e.getAttribute('data-testid')==='home-quick-scan'||e.textContent.trim().replace(/\s+/g,' ').includes('掃描卡牌'));if(!el)throw Error('scan entry missing');el.click()});await page.waitForSelector('[data-testid="scan-permission-allow"]',{timeout:10000});};
 await closed();await enter();await page.click('[data-testid="scan-permission-allow"]');await page.waitForFunction(()=>document.querySelector('video')?.videoWidth>0,{timeout:15000});assert.equal(await page.evaluate(()=>window.__qaStreams.length),2);await closed();
 await enter();await page.evaluate(()=>{window.__qaDelay=1800});await page.click('[data-testid="scan-permission-allow"]');await wait(120);await page.click('[data-testid="scan-top-bar-close"]');await wait(2200);
 assert.equal(await page.evaluate(()=>window.__qaStreams.length),3);assert.ok(await page.evaluate(()=>window.__qaStreams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))),'late permission stream must be retired');
 assert.equal(sends.length,0);console.log('PASS close, reopen, late permission cancellation; all three streams ended and no recognition POST');
 } else if(process.argv.includes('--hbp10-sr-diagonal')){
 const n='hBP10-066',label=' · SR',uri=origin+'/qa-card/hBP10-066_SR-diagonal.png',options={scale:.96,noBorder:true,background:'#282828'};
 await page.click('[data-testid="scan-mode-manual"]');await wait(300);await page.evaluate((u,o)=>window.__hhQaCard(u,o),uri,options);await wait(600);await page.click('[data-testid="scan-primary-action"]');
 assert.equal(await verifyResult(n,label),'direct');await cancelResult('direct');await page.evaluate(()=>window.__hhQaCard(null));await wait(1600);
 await page.click('[data-testid="scan-mode-auto"]');await wait(300);await page.evaluate((u,o)=>window.__hhQaCard(u,o),uri,options);
 assert.equal(await verifyResult(n,label),'direct');assert.equal(await badgeCount(),0);await confirmResult('direct',n,label);await waitCount(1);await wait(5000);
 assert.equal(await badgeCount(),1);assert.equal(await page.$(resultSelector),null);assert.equal(sends.length,0);console.log('PASS both camera modes exact hBP10-066 SR under diagonal reflection, one add, no cloud');
 } else if(process.argv.includes('--marine-exposure')||process.argv.includes('--laplus-exposure')||process.argv.includes('--laplus-oversized')){
 // Real browser pixels, same public reflected-art fixture for both modes.
 // Mimics a stationary card slightly down/right while auto exposure changes.
 // This is not the user's physical card or a physical phone camera test.
 const oversized=process.argv.includes('--laplus-oversized');
 const isLaplus=process.argv.includes('--laplus-exposure')||oversized;
 const expectedNumber=isLaplus?'hBP07-072':'hEB01-014';
 const uri=origin+'/qa-card/'+expectedNumber+'_SR-official-synthetic-glare.png';
 const options=oversized?{scale:1.07,dx:0,dy:0,noBorder:true,exposure:[.92,1,1.06]}:{scale:.9,dx:.035,dy:.025,exposure:[.88,1,1.12]};
 const verifyShutter=async()=>{const r=await page.$eval('[data-testid="scan-primary-action"]',el=>{const b=el.getBoundingClientRect(),v=window.visualViewport;return {top:b.top,bottom:b.bottom,left:b.left,right:b.right,height:v?.height||window.innerHeight,width:v?.width||window.innerWidth}});assert.ok(r.top>=-1&&r.bottom<=r.height+1&&r.left>=-1&&r.right<=r.width+1,'shutter inside visible viewport '+JSON.stringify(r));console.log('shutter bounds',r)};
 await page.click('[data-testid="scan-mode-manual"]');await wait(300);await verifyShutter();await page.evaluate((u,o)=>window.__hhQaCard(u,o),uri,options);await wait(600);assert.equal(await page.$(resultSelector),null,'manual remains idle before shutter');
 const manualStart=Date.now();await page.click('[data-testid="scan-primary-action"]');const manualKind=await verifyResult(expectedNumber,' · SR');assert.equal(manualKind,'direct','strong reflected artwork must directly preview the correct SR');console.log('manual public '+expectedNumber+' SR '+manualKind,Date.now()-manualStart,'ms');await cancelResult(manualKind);assert.equal(await badgeCount(),0,'manual result cancelled without adding');
 await page.evaluate(()=>window.__hhQaCard(null));await wait(1100);await page.click('[data-testid="scan-mode-auto"]');await wait(300);await verifyShutter();const autoStart=Date.now();await page.evaluate((u,o)=>window.__hhQaCard(u,o),uri,options);const autoKind=await verifyResult(expectedNumber,' · SR');assert.equal(autoKind,'direct','strong reflected artwork must directly preview the correct SR');console.log('automatic public '+expectedNumber+' SR '+autoKind,Date.now()-autoStart,'ms');
 assert.equal(await badgeCount(),0,'nothing added before explicit confirmation');
 await confirmResult(autoKind,expectedNumber,' · SR');
 await waitCount(1);await wait(6000);assert.equal(await page.$(resultSelector),null,'held same card with exposure change never triggers again');assert.equal(await badgeCount(),1,'one verified automatic card only');assert.equal(sends.length,0,'no cloud request');console.log('PASS same displaced/reflected '+expectedNumber+' SR manual and automatic, exposure change cannot duplicate, shutter inside viewport, no cloud POST');
 } else if(process.argv.includes('--laplus-semantic')){
 // Font and animation timing change the measured guide by a few pixels
 // between Chromium releases. Select an actual borderless video scene where
 // the real outline detector abstains across that small guide variation,
 // BEFORE enabling auto. This is fixture selection, not a mock detector or
 // a relaxed assertion: the actual app must still emit its semantic trigger.
 const {execFileSync}=require('node:child_process');
 const cleanUri=origin+'/qa-card/hBP07-072_SR-official-clean.png';
 await page.click('[data-testid="scan-mode-manual"]');await wait(400);await verifyCollapsed(0);
 const candidates=[];
 for(const scale of [.89,.93,.96,1])for(const bg of [125,150,180,100,75]){
   const options={scale,noBorder:true,background:'#'+bg.toString(16).padStart(2,'0').repeat(3),exposure:[1]};
   await page.evaluate((u,o)=>window.__hhQaCard(u,o),cleanUri,options);await wait(160);
   // Read from the real decoded HTMLVideoElement, not the source fixture.
   const samples=await page.evaluate(()=>{
     const video=document.querySelector('video'),v=video.getBoundingClientRect(),r=document.querySelector('[data-testid="scan-frame"]').getBoundingClientRect();
     const sc=Math.max(v.width/video.videoWidth,v.height/video.videoHeight),ox=(video.videoWidth*sc-v.width)/2,oy=(video.videoHeight*sc-v.height)/2;
     function sample(variation,pad,w,h){
       const rw=r.width*variation,rh=r.height*variation;
       let x=Math.max(0,(r.left-v.left+ox+(r.width-rw)/2-rw*pad)/sc),y=Math.max(0,(r.top-v.top+oy+(r.height-rh)/2-rh*pad)/sc);
       const sw=Math.min(video.videoWidth-x,rw*(1+2*pad)/sc),sh=Math.min(video.videoHeight-y,rh*(1+2*pad)/sc);
       const c=document.createElement('canvas');c.width=w;c.height=h;const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(video,x,y,sw,sh,0,0,w,h);
       let bytes=ctx.getImageData(0,0,w,h).data;let raw='';for(let i=0;i<bytes.length;i++)raw+=String.fromCharCode(bytes[i]);return btoa(raw);
     }
     return {geometry:[.97,.985,1,1.015,1.03].map(x=>sample(x,.08,48,64)),art:[.985,1,1.015].map(x=>sample(x,0,100,140))};
   });
   candidates.push({options,...samples});
 }
 const chosen=JSON.parse(execFileSync(process.execPath,['--experimental-strip-types','--disable-warning=MODULE_TYPELESS_PACKAGE_JSON','--import','./scripts/register-ts.mjs','--input-type=module','-e',`
   import fs from 'node:fs';
   import {analyzePixels} from './src/services/autoScanService.ts';
   import {previewArtworkNumber} from './src/services/robustArtworkSuggestions.ts';
   const scenes=JSON.parse(fs.readFileSync(0,'utf8'));
   const bytes=b=>new Uint8ClampedArray(Buffer.from(b,'base64'));
   const valid=scenes.find(s=>s.geometry.every(b=>!analyzePixels(bytes(b)).hasCard)&&s.art.every(b=>previewArtworkNumber({width:100,height:140,pixels:bytes(b)})==='hBP07-072'));
   process.stdout.write(JSON.stringify(valid?.options??null));
 `],{cwd:path.resolve(__dirname,'..'),input:JSON.stringify(candidates),encoding:'utf8',maxBuffer:12*1024*1024,timeout:30000}));
 assert.ok(chosen,'a real video scene must have no valid geometric outline but the right local card artwork');
 console.log('selected real borderless fixture',chosen);
 await page.evaluate((u,o)=>window.__hhQaCard(u,o),cleanUri,chosen);
 await wait(400);assert.equal(await page.$(resultSelector),null,'manual preflight must never start recognition');
 await page.click('[data-testid="scan-mode-auto"]');
 const start=Date.now();
 const kind=await verifyResult('hBP07-072',' · SR');assert.equal(kind,'direct');
 assert.ok(scanMessages.length>0,'actual local artwork fallback must initiate the capture');
 assert.equal(await badgeCount(),0);await confirmResult(kind,'hBP07-072',' · SR');await waitCount(1);
 await wait(6000);assert.equal(await page.$(resultSelector),null);assert.equal(await badgeCount(),1);assert.equal(sends.length,0);
 console.log('PASS borderless actual semantic capture, exact SR preview, no duplicate or cloud request',Date.now()-start-6000,'ms');
 } else if(process.argv.includes('--session-layout')){
   const cards=[['hBP10-036_P.png','hBP10-036',' · P'],['hSD06-005_P_02.png','hSD06-005',' · P 尚無交易']];
   for(let i=0;i<cards.length;i++){
     await page.click('[data-testid="scan-mode-manual"]');
     await page.evaluate(()=>window.__hhQaCard(null));await wait(500);
     await verifyCollapsed(i);
     const [file,n,label]=cards[i];
     const requestStart=artRequests.length;
     await page.evaluate(u=>window.__hhQaCard(u),origin+'/qa-card/'+file);await wait(500);
     await hit('scan-primary-action');
     await page.click('[data-testid="scan-primary-action"]');
     const exactAlt=file==='hSD06-005_P_02.png'&&hsdComplete;
     const kind=await verifyResult(n,label,{mustPick:n==='hSD06-005'&&!exactAlt,expectedArtPath:exactAlt?hsdAltArt:undefined,requestStart});
     assert.equal(await badgeCount(),i,'nothing added before explicit confirmation');
     await confirmResult(kind,n,label);
     await page.evaluate(()=>window.__hhQaCard(null));await wait(400);
     await verifyCollapsed(i+1);
     await page.waitForSelector('[data-testid="scan-result-card-overlay"]',{timeout:2000});
     await verifyExpanded(i+1);
     await page.click('[data-testid="scan-mode-auto"]');await wait(350);
     await verifyCollapsed(i+1);
     await verifyExpanded(i+1,true);
     console.log('PASS actual populated session '+(i+1)+': manual and auto, header/continue collapse, real hit testing, count retained');
   }
   await page.setViewport({width:320,height:568,deviceScaleFactor:1,isMobile:true,hasTouch:true});await wait(400);
   await verifyCollapsed(2);await verifyExpanded(2);
   await page.setViewport({width:390,height:540,deviceScaleFactor:1,isMobile:true,hasTouch:true});await wait(400);
   await verifyCollapsed(2);await verifyExpanded(2,true,true);
   await touch('scan-mode-manual');await wait(350);
   await verifyCollapsed(2);
   // Two actual stored cards, short screen, manual mode after a finger-equivalent
   // list open/close. Inject a fresh public card; verify the physical coordinates
   // of the shutter work, not just its CSS bounds.
   await page.evaluate(()=>{window.__qaShutterTouch=false;document.addEventListener('touchstart',event=>{
     if(event.isTrusted&&event.target.closest('[data-testid="scan-primary-action"]'))window.__qaShutterTouch=true;
   },{capture:true,passive:true})});
   await page.evaluate(u=>window.__hhQaCard(u,{scale:.92}),origin+'/qa-card/hEB01-014_SR-official-synthetic-glare.png');await wait(600);
   assert.equal(await page.$(resultSelector),null,'manual mode must remain idle before tapping shutter');
   await touch('scan-primary-action');
   assert.equal(await page.evaluate(()=>window.__qaShutterTouch),true,'trusted touchscreen event must reach visible shutter');
   const freshKind=await verifyResult('hEB01-014',' · SR');
   await cancelResult(freshKind);
   await page.evaluate(()=>window.__hhQaCard(null));await wait(350);
   await verifyCollapsed(2);assert.equal(sends.length,0);
   console.log('PASS trusted touchscreen shutter after two cards at 390x540, fresh Marine SR candidate, cancel retains count 2, no cloud POST');
   await page.setViewport({width:390,height:640,deviceScaleFactor:1,isMobile:true,hasTouch:true});await wait(400);
   // Keep the real layout viewport tall while reproducing Safari's browser
   // chrome reducing only the visual viewport. Both sheet and shutter fit.
   await page.evaluate(()=>{const v=window.visualViewport;Object.defineProperty(v,'height',{configurable:true,get:()=>540});v.dispatchEvent(new Event('resize'));});
   await wait(400);await verifyCollapsed(2);await verifyExpanded(2);
   assert.equal(sends.length,0);console.log('PASS actual short-phone and simulated Safari visual viewport populated overlays/shutter hit testing, no cloud POST');
 } else if(process.argv.includes('--detail')){
 await page.click('[data-testid="scan-mode-manual"]');await wait(300);
 await page.evaluate(uri=>window.__hhQaCard(uri),origin+'/qa-card/hSD06-005_P_02.png');
 await wait(500);await page.click('[data-testid="scan-primary-action"]');
 const detailKind=await verifyResult('hSD06-005',' · P 尚無交易',{mustPick:true});
 await confirmResult(detailKind,'hSD06-005',' · P 尚無交易');
 await waitCount(1);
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
 assert.equal(await page.$(resultSelector),null,'manual does not automatically capture');
 const start=Date.now();
 await page.click('[data-testid="scan-primary-action"]');
 const first=await verifyResult('hBP10-036',' · P');
 console.log('manual shutter to verified result',Date.now()-start,'ms');
 await cancelResult(first);await wait(800);
 assert.equal(await page.$(resultSelector),null,'cancel closes result sheet');
 assert.equal(await badgeCount(),0,'cancel must not add');
 await page.click('[data-testid="scan-primary-action"]');
 const second=await verifyResult('hBP10-036',' · P');await confirmResult(second,'hBP10-036',' · P');
 await waitCount(1);
 assert.equal(sends.length,0,'no cloud photo request');
 console.log('PASS manual mode idle, shutter, cancel, retry, exactly one local card, quota',await page.$eval('[data-testid="scan-quota-pill"]',e=>e.textContent));
 } else {
 await page.click('[data-testid="scan-mode-auto"]');await wait(600);
 const cards=[['hBP10-036_P.png','hBP10-036',' · P'],['hSD06-005_P_02.png','hSD06-005',' · P 尚無交易'],['hBP10-001_OSR-official-fixture.png','hBP10-001',' · OSR'],['hSD06-005_P.png','hSD06-005','ベーシックPRパック'],['hEB01-014_SR-official-synthetic-glare.png','hEB01-014',' · SR']];
 for(let i=0;i<cards.length;i++){
  const [file,n,label]=cards[i];
  const requestStart=artRequests.length;
  await page.evaluate(()=>window.__hhQaCard(null));await wait(1100);let started=Date.now();
  console.log('draw',i+1,n,await page.evaluate(uri=>window.__hhQaCard(uri),origin+'/qa-card/'+file));
  try{await page.waitForSelector('[data-testid="scan-match-suggestions"],[data-testid="scan-match-pick"],[data-testid="scan-match-add"],[data-testid="scan-match-none"],[data-testid="scan-service-failure"]',{timeout:13000});}
  catch(e){console.log('timeout page text',await page.evaluate(()=>document.body.innerText.slice(-1300)));throw e}
  let body=await page.evaluate(()=>document.body.innerText);
  console.log('candidate after',Date.now()-started,'ms',body.slice(-800));
  const exactAlt=file==='hSD06-005_P_02.png'&&hsdComplete;
     const kind=await verifyResult(n,label,{mustPick:n==='hSD06-005'&&!exactAlt,expectedArtPath:exactAlt?hsdAltArt:undefined,requestStart});
  assert.equal(await badgeCount(),i,'nothing added before explicit confirmation');
  await confirmResult(kind,n,label);
  await waitCount(i+1);
  console.log('added',i+1,n,'quota',await page.$eval('[data-testid="scan-quota-pill"]',e=>e.textContent));
  assert.equal(sends.length,0,'no cloud photo request');
  if(i===0){await wait(6000);assert.equal(await page.$(resultSelector),null,'held card must not re-trigger');assert.ok((await badgeCount())===1,'held card did not increase session count');console.log('held card 6s no retrigger')}
  await page.evaluate(()=>window.__hhQaCard(null));await wait(6000);
 }
 console.log('PASS 5 sequential automatic local captures, no recognition POST, held card suppression');
 }
}catch(e){console.error(e.stack);if(page){console.log(await page.evaluate(()=>document.body.innerText.slice(-2500)).catch(()=>''));}process.exitCode=1;}finally{await browser.close();server.close();}
})()
