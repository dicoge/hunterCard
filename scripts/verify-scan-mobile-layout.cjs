// Loopback-only real Chromium/React Native Web camera layout regression.
// Run after npm run build && node scripts/copy-assets.js, optionally with
// PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium. Uses synthetic video, not a user photo.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const root = path.resolve(__dirname, '../dist');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.css': 'text/css', '.wasm': 'application/wasm', '.woff2': 'font/woff2' };
assert.ok(fs.existsSync(path.join(root, 'index.html')));
const server = http.createServer((req,res) => {
  let file = path.resolve(root, '.' + decodeURIComponent(req.url.split('?')[0]));
  if (file !== root && !file.startsWith(root + path.sep)) return res.writeHead(403).end();
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root,'index.html');
  res.writeHead(200, {'Content-Type': mime[path.extname(file)] || 'application/octet-stream'});
  fs.createReadStream(file).pipe(res);
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    browser = await puppeteer.launch({ headless:'shell', args:['--no-sandbox','--disable-dev-shm-usage','--autoplay-policy=no-user-gesture-required'] });
    await browser.defaultBrowserContext().overridePermissions(origin, ['camera']);
    const page = await browser.newPage();
    await page.setViewport({ width:390, height:844, deviceScaleFactor:1, isMobile:true, hasTouch:true });
    await page.evaluateOnNewDocument(() => {
      const canvas = document.createElement('canvas');
      canvas.width=780; canvas.height=1688;
      const ctx=canvas.getContext('2d', {alpha:false});
      const draw=()=>{ctx.fillStyle='#282828';ctx.fillRect(0,0,canvas.width,canvas.height);};
      setInterval(draw,70);
      navigator.mediaDevices.getUserMedia=async()=>{draw();return canvas.captureStream(15);};
      // Safari's expanded URL bar creates a shorter visual viewport than the
      // layout viewport. Chrome device emulation doesn't create the bar,
      // so simulate that difference and the actual resize event explicitly.
      const original = window.visualViewport;
      const synthetic = new EventTarget();
      let shorter;
      Object.defineProperties(synthetic, {
        width:{get:()=>original.width},
        height:{get:()=>shorter ?? original.height},
        scale:{get:()=>original.scale},
      });
      Object.defineProperty(window,'visualViewport',{configurable:true,value:synthetic});
      original.addEventListener('resize',()=>synthetic.dispatchEvent(new Event('resize')));
      window.__qaVisibleHeight = (height) => {shorter=height;synthetic.dispatchEvent(new Event('resize'));};
    });
    await page.setRequestInterception(true);
    page.on('request', req => req.url().startsWith(origin) || req.url().startsWith('blob:') || req.url().startsWith('data:') ? req.continue() : req.abort());
    await page.goto(origin, {waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>document.body.textContent.includes('以訪客登入'),{timeout:30000});
    await page.evaluate(()=>[...document.querySelectorAll('button,[role=button]')].find(e=>e.textContent.includes('以訪客登入')).click());
    await sleep(1000);
    await page.evaluate(()=>[...document.querySelectorAll('button,[role=button]')].find(e=>(e.getAttribute('aria-label')||e.textContent).includes('掃描卡牌')).click());
    await sleep(900);
    await page.evaluate(()=>{const b=[...document.querySelectorAll('[role=button],button,[data-testid]')].find(e=>e.textContent.trim()==='允許相機權限'&&(e.getAttribute('role')==='button'||e.tagName==='BUTTON'||e.getAttribute('data-testid')));if(b)b.click();});
    await page.waitForSelector('[data-testid=scan-frame]');
    await page.waitForFunction(()=>document.querySelector('video')?.videoWidth>0);
    const selector=id=>'[data-testid="'+id+'"]';
    const ids=['scan-primary-action','scan-gallery-action','scan-session-entry','scan-mode-auto','scan-mode-manual','scan-top-bar-close','scan-top-bar-flash'];
    for (const [width,height,visible] of [[390,844,844],[390,844,660],[320,568,568],[390,640,540],[844,390,390]]) {
      await page.setViewport({width,height,deviceScaleFactor:1,isMobile:true,hasTouch:true});
      await page.evaluate(h=>window.__qaVisibleHeight(h),visible);
      for (const mode of ['manual','auto']) {
        await page.click(selector('scan-mode-'+mode));
        await sleep(350);
        assert.equal(await page.$eval(selector("scan-mode-"+mode), e=>e.getAttribute("aria-selected")), "true", "mode must actually select");
        const geometry = await page.evaluate(ids=>{
          const rect=id=>document.querySelector('[data-testid="'+id+'"]').getBoundingClientRect().toJSON();
          return { controls:ids.map(id=>{const r=rect(id);const el=document.querySelector('[data-testid="'+id+'"]');return {id,...r,hit:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}}), frame:rect('scan-frame'), bottom:rect('scan-bottom-controls'), height:window.visualViewport.height,width:window.innerWidth };
        },ids);
        for(const r of geometry.controls){
          assert.ok(r.hit,'control is occluded: '+JSON.stringify(r));
          assert.ok(r.height>=44 && r.width>=44, 'touch target: '+JSON.stringify(r));
          assert.ok(r.left>=0 && r.right<=geometry.width+0.5 && r.top>=0 && r.bottom<=geometry.height+0.5, 'control clipped: '+JSON.stringify({r,width,height,visible,mode}));
        }
        const shutter=geometry.controls[0];
        assert.ok(shutter.height>=71 && shutter.width>=71,'no tiny shutter');
        assert.ok(shutter.bottom<=geometry.height-10,'shutter requires a bottom safety gutter');
        if(width<600)assert.ok(geometry.frame.bottom<=geometry.bottom.top+1,'frame/controls overlap '+JSON.stringify(geometry));
        assert.ok(geometry.frame.height>0 && Math.abs(geometry.frame.height/geometry.frame.width-88/63)<.04);
        if(width===390 && visible===844)assert.ok(geometry.frame.width>=300,'full-size portrait unnecessarily shrunk');
        if(width===844 && visible===390)assert.ok(geometry.frame.width>=180,'landscape preview must retain a usable card window');
        console.log('✓',width,height,'visible',visible,mode,'frame',Math.round(geometry.frame.width)+'×'+Math.round(geometry.frame.height),'shutter bottom',Math.round(shutter.bottom));
      }
    }
  } finally { if(browser)await browser.close();server.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
