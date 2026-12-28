#!/usr/bin/env node
// Catalogue discovery companion: official news sometimes advertises exact
// promotional printings before or separately from the card-list selector.
// Record only publisher sample filenames, never manufacture card rules, prices
// or an identity when the card list hasn't yet produced a unique match.
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'https://hololive-official-cardgame.com';
export function campaignLinks(html) {
  const links = [...String(html).matchAll(/href=["']([^"']+)["']/gi)].flatMap((m) => {
    try { const u = new URL(m[1],BASE); const slug=u.pathname.match(/^\/(?:news\/post|news_detail)\/([a-z0-9_-]+)\/$/i)?.[1]; return u.origin===BASE && slug ? [BASE+'/news_detail/'+slug+'/'] : []; } catch { return []; }
  });
  return [...new Set(links)].slice(0, 6);
}
export function campaignSamples(html, articleUrl) {
  const result = new Map();
  for (const m of String(html).matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
    let u; try { u = new URL(m[1], articleUrl); } catch { continue; }
    if (u.origin !== BASE || !/^\/images\/news_detail\/[a-z0-9_-]+\/[a-z0-9_.-]+$/i.test(u.pathname)) continue;
    const filename = u.pathname.split('/').at(-1);
    const match=filename.match(/^(h[A-Za-z0-9]+-\d{3})_([A-Z]+)(_[A-Za-z0-9]+)*_sample\.png$/i);
    if (!match) continue;
    const basename=filename.replace(/_sample\.png$/i,'.png');
    result.set(u.href,{number:match[1],rarity:match[2].toUpperCase(),sampleUrl:u.href,basename,articleUrl});
  }
  return [...result.values()];
}
export function reconcileCampaignSamples(samples, rows) {
  return samples.map((sample) => {
    const matches = rows.filter(r => r.cardNumber?.toLowerCase()===sample.number.toLowerCase() &&
      r.rarity?.toUpperCase()===sample.rarity && r.imageUrl?.split('/').at(-1)?.toLowerCase()===sample.basename.toLowerCase());
    const unique=[...new Set(matches.map(r=>r.imageUrl))];
    return {...sample, officialImage:unique.length===1?unique[0]:null,status:unique.length===1?'catalogued':unique.length?'ambiguous':'not-yet-catalogued'};
  }).sort((a,b)=>a.sampleUrl.localeCompare(b.sampleUrl));
}
async function fetchHtml(url, redirects=0) {
  if(new URL(url).origin!==BASE || redirects>2)throw Error('untrusted official campaign redirect');
  return new Promise((resolve,reject)=>{
    const req=https.get(url,{headers:{'User-Agent':'HoloHunterCatalog/1.0 (+https://holohunter.dicoge.com/)','Accept':'text/html','Connection':'close'}},res=>{
      if(res.statusCode>=300&&res.statusCode<400&&res.headers.location){
        res.resume();resolve(fetchHtml(new URL(res.headers.location,url).href,redirects+1));return;
      }
      if(res.statusCode!==200){res.resume();reject(Error(`official campaign source refused: ${res.statusCode}`));return;}
      let body='';res.setEncoding('utf8');res.on('data',c=>{body+=c;if(body.length>2000000)req.destroy(Error('oversized campaign response'))});
      res.on('end',()=>resolve({html:body,url}));res.on('error',reject);
    });
    req.setTimeout(15000,()=>req.destroy(Error('campaign timeout')));req.on('error',e=>reject(Error(`official campaign fetch ${url}: ${e.code||e.message}`)));
  });
}
async function main(){
  const articles=campaignLinks((await fetchHtml(BASE+'/cat_news/campaign/')).html);
  if(!articles.length)throw Error('official campaign index returned no articles');
  const samples=[];
  for(const article of articles){const page=await fetchHtml(article);samples.push(...campaignSamples(page.html,page.url));await new Promise(r=>setTimeout(r,150));}
  const rows=JSON.parse(fs.readFileSync(path.join(ROOT,'data/official/all-cards.json'),'utf8'));
  const results=reconcileCampaignSamples(samples,rows);
  const report={schemaVersion:1,articles,results};
  const out=path.join(ROOT,'docs/audits/official-campaign-discovery.json');
  fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n');
  console.log(`official campaign samples: ${results.length}, catalogued ${results.filter(r=>r.status==='catalogued').length}, pending source review ${results.filter(r=>r.status!=='catalogued').length}`);
  for(const r of results.filter(r=>r.status!=='catalogued')) console.warn(`::warning::Official announcement ${r.number} ${r.rarity} requires source verification: ${r.articleUrl}`);
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{console.error(e.message);process.exitCode=1;});
