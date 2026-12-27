// Run the production Latin OCR in a real browser with all public model assets
// served from the application's own origin. No external requests or OCR mocks.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {buildSync}=require('esbuild');
const puppeteer=require('puppeteer');
const dist=path.resolve(process.env.HH_OCR_DIST||path.resolve(__dirname,'../dist'));
const bundle=buildSync({entryPoints:[path.resolve(__dirname,'../src/services/webOcr.ts')],bundle:true,format:'iife',globalName:'HHWebOcr',platform:'browser',write:false}).outputFiles[0].contents;
const server=http.createServer((req,res)=>{
 if(req.url==='/'){res.setHeader('Content-Type','text/html');return res.end('<script src="/ocr-test.js"></script>')}
 if(req.url==='/ocr-test.js'){res.setHeader('Content-Type','text/javascript');return res.end(bundle)}
 if(!req.url.startsWith('/ocr-latin-v7/')){res.writeHead(404);return res.end()}
 const f=path.resolve(dist,'.'+req.url);
 if(!f.startsWith(dist+'/ocr-latin-v7/')||!fs.existsSync(f)){res.writeHead(404);return res.end()}
 res.setHeader('Content-Type',f.endsWith('.js')?'text/javascript':f.endsWith('.wasm')?'application/wasm':'application/octet-stream');
 fs.createReadStream(f).pipe(res);
});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+server.address().port;
 const browser=await puppeteer.launch({...(process.env.PUPPETEER_EXECUTABLE_PATH?{executablePath:process.env.PUPPETEER_EXECUTABLE_PATH}:{}),headless:'shell',args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
 const page=await browser.newPage();
 const requests=[];server.on('request',r=>requests.push(r.url));
 await page.setRequestInterception(true);page.on('request',r=>r.url().startsWith(origin)||r.url().startsWith('data:')||r.url().startsWith('blob:')?r.continue():r.abort());
 await page.goto(origin);
 const outcomes=await page.evaluate(async()=>{
  const canvas=document.createElement('canvas');canvas.width=600;canvas.height=840;const ctx=canvas.getContext('2d');
  const result=[];
  for(const number of ['hBP07-072','hBP10-066','hBP10-062']){
   ctx.fillStyle='white';ctx.fillRect(0,0,600,840);ctx.fillStyle='black';ctx.font='bold 36px monospace';const offset=number==='hBP10-062';ctx.fillText(number,offset?235:290,offset?575:800);
   const start=performance.now();
   const read=await HHWebOcr.recognizeCardNumber(canvas.toDataURL('image/png'),'eng',undefined,offset?{x:.12,y:.04,width:.7,height:.68}:undefined);
   result.push({expected:number.toLowerCase(),actual:read.cardId,raw:read.rawText,ms:Math.round(performance.now()-start)});
  }
  return result;
 });
 console.log(outcomes);
 assert.ok(outcomes.every(o=>o.actual===o.expected),'cold and warm real browser OCR must return exact different numbers');
 assert.ok(requests.includes('/ocr-latin-v7/worker.min.js'));
 assert.ok(requests.includes('/ocr-latin-v7/eng.traineddata.gz'));
 assert.ok(requests.some(r=>r.startsWith('/ocr-latin-v7/tesseract-core-')&&r.endsWith('.wasm.js')));
 console.log('PASS actual cold/warm OCR, same-origin worker, model and WASM; no external network dependency');
 }finally{await browser.close();server.close()}
})().catch(e=>{console.error(e);process.exitCode=1;server.close()});
