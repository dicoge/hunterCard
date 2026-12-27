#!/usr/bin/env node
/**
 * Actual exported mobile Web UI: guest portable import -> finalize. Source
 * proven card IDs and exact printing identities, 1/50/20; no external traffic.
 * Tests are deliberately distinct from device camera acceptance.
 */
import fs from 'node:fs';import assert from 'node:assert/strict';
import path from 'node:path';import http from 'node:http';import {fileURLToPath} from 'node:url';import {createRequire} from 'node:module';
const puppeteer=createRequire(import.meta.url)('puppeteer');
const __dirname=path.dirname(fileURLToPath(import.meta.url));
import {adaptDatabase} from '../src/utils/deckCardData.ts';
import {eligibleZone,validateDeck,deckStats,ownershipKey,computeGap} from '../src/utils/deckRules.ts';
import {encodePortableDeck} from '../src/utils/deckTransfer.ts';
const db=adaptDatabase(Object.values(JSON.parse(fs.readFileSync('public/data/database.json','utf8')).cards));
const variants=(n)=>db.cards.filter(c=>c.cardNumber===n&&!c.unresolvedPrinting&&eligibleZone(c)==='main');
const irys=variants('hBP01-030'),zeta=variants('hBP01-024'),kobo=variants('hBP01-082');
const pick=(a)=>[a[0],a.find(c=>c.printing!==a[0].printing)];const [i1,i2]=pick(irys),[z1,z2]=pick(zeta),[k1,k2]=pick(kobo);
assert.ok(i1&&i2&&z1&&z2&&k1&&k2);
const slot=(card,qty)=>({card,qty}); const unique=new Map();
for(const c of db.cards){if(eligibleZone(c)==='main'&&!c.unresolvedPrinting&&!['hBP01-030','hBP01-024','hBP01-082','hBP07-101','hBP02-085'].includes(c.cardNumber)&&!unique.has(c.cardNumber))unique.set(c.cardNumber,c)}
const fill=[...unique.values()];assert.ok(fill.length>50);
const oshi=[slot(db.cards.find(c=>eligibleZone(c)==='oshi'&&!c.unresolvedPrinting),1)],yell=[slot(db.cards.find(c=>eligibleZone(c)==='yell'&&!c.unresolvedPrinting),20)];
const create=(name,main)=>({id:name,name,updatedAt:'',oshi,main,yell});
const legal=create('QA legal five-copy deck',[slot(z1,3),slot(z2,2),slot(k1,4),slot(k2,1),slot(i1,1),...fill.slice(0,39).map(c=>slot(c,1))]);
const illegal=create('QA restricted two-print deck',[slot(i1,1),slot(i2,1),...fill.slice(0,48).map(c=>slot(c,1))]);
const support=variants('hBP02-085')[0];const ordinary=create('QA ordinary support five-copy deck',[slot(support,5),...fill.slice(0,45).map(c=>slot(c,1))]);
const sample=[legal,illegal,ordinary];
for(const d of sample)assert.equal(deckStats(d).main,50);
assert.deepEqual(validateDeck(legal).filter(x=>x.level==='error'),[]);
assert.deepEqual(validateDeck(illegal).filter(x=>x.level==='error').map(x=>x.code+':'+x.cardNumber),['ERR_RESTRICTED:hBP01-030']);
assert.deepEqual(validateDeck(ordinary).filter(x=>x.level==='error').map(x=>x.code+':'+x.cardNumber),['ERR_CARD_LIMIT:hBP02-085']);
const key1=ownershipKey(i1.cardNumber,i1.printing),key2=ownershipKey(i2.cardNumber,i2.printing);assert.notEqual(key1,key2);
const gap=computeGap(illegal,{[key1]:1},db.priceRecords);assert.equal(gap.rows.find(r=>r.cardNumber===i2.cardNumber&&r.version===i2.printing).owned,0);
const fixtures=sample.map(d=>({name:d.name,text:encodePortableDeck(d)}));

const ROOT=path.resolve(__dirname,'../dist');
const mime={'.html':'text/html','.js':'text/javascript','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2','.css':'text/css'};
const server=http.createServer((req,res)=>{let p=path.resolve(ROOT,'.'+decodeURIComponent(req.url.split('?')[0]));if(!p.startsWith(ROOT+'/')&&p!==ROOT){res.writeHead(403).end();return}if(!fs.existsSync(p)||fs.statSync(p).isDirectory())p=path.join(ROOT,'index.html');res.writeHead(200,{'content-type':mime[path.extname(p)]||'application/octet-stream'});fs.createReadStream(p).pipe(res)});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
const browser=await puppeteer.launch({headless:'shell',args:['--no-sandbox','--disable-dev-shm-usage']});const page=await browser.newPage();
try{
 await page.setViewport({width:390,height:844,deviceScaleFactor:1,isMobile:true,hasTouch:true});
 await page.setRequestInterception(true);page.on('request',r=>{if(r.url().startsWith(origin)||r.url().startsWith('blob:')||r.url().startsWith('data:'))r.continue();else r.abort()});
 await page.goto(origin,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>document.body.innerText.includes('以訪客登入'),{timeout:30000});
 await page.evaluate(()=>[...document.querySelectorAll('[role=button],button')].find(e=>e.textContent.trim()==='以訪客登入').click());
 await page.waitForFunction(()=>document.body.innerText.includes('牌組編輯器'),{timeout:30000});
 await page.evaluate(()=>[...document.querySelectorAll('[role=button],button')].find(e=>e.textContent.includes('牌組編輯器')).click());
 for(let i=0;i<fixtures.length;i++){
  const f=fixtures[i];
  await page.waitForSelector('[data-testid="deck-transfer-open-import"]',{timeout:30000});
  await page.click('[data-testid="deck-transfer-open-import"]');
  const input=await page.waitForSelector('[data-testid="deck-transfer-input"]');await input.click();
  await input.type(f.text,{delay:0});
  await page.click('[data-testid="deck-transfer-preview"]');
  await page.waitForSelector('[data-testid="deck-transfer-result"]',{timeout:20000});
  const preview=await page.$eval('[data-testid="deck-transfer-result"]',e=>e.innerText);
  assert.match(preview,/1\/1\s*·\s*50\/50\s*·\s*20\/20/); if(i<2){assert.ok(preview.includes('hBP01-030'));if(i===0){assert.equal((preview.match(/^\d+ × hBP01-024 /gm)||[]).length,2);assert.equal((preview.match(/^\d+ × hBP01-082 /gm)||[]).length,2)}else assert.equal((preview.match(/^\d+ × hBP01-030 /gm)||[]).length,2)}
  await page.click('[data-testid="deck-transfer-confirm"]');
  await page.waitForSelector('[data-testid="deck-mobile-appbar-validate"]',{timeout:20000});
  const status=await page.$eval('[data-testid="deck-mobile-status-banner"]',e=>e.innerText);
  const val=await page.$('[data-testid="deck-mobile-appbar-validate"]');await val.click();
  await page.waitForSelector('[data-testid="deck-finalize-sheet"]',{timeout:10000});
  const details=await page.$eval('[data-testid="deck-finalize-sheet"]',e=>e.innerText);
  console.log(f.name,status,details.replace(/\n/g,' | '));
  if(i===0)assert.match(details,/組牌完成/);
  if(i===1){assert.match(details,/尚未完成/);assert.match(details,/官方限制卡/);assert.match(details,/hBP01-030/);}
  if(i===2){assert.match(details,/尚未完成/);assert.match(details,/hBP02-085/);assert.doesNotMatch(details,/官方限制卡/);}
  await page.click('[data-testid="deck-finalize-close"]');
  await page.click('[data-testid="deck-mobile-appbar-back"]');
 }
 console.log('PASS guest portable imports, 50-card main counted, exact versions and finalize UI');
}catch(e){console.error(e);console.error((await page.evaluate(()=>document.body.innerText)).slice(-6000));process.exitCode=1}finally{await browser.close();server.close()}
})()
