#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverExpansionsFromHtml, parseCardsFromHtml } from './scrape-official-cards.js';
import { campaignLinks, campaignSamples, reconcileCampaignSamples } from './audit-official-campaign-cards.mjs';
import { applyOfficialArtworkLabels } from './lib/official-artwork-labels.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(__dirname, '..');

const selectFixture = `
<select class="saerchform-Select" name="expansion_name">
  <option value="">指定なし</option>
  <option value="selehGS26">【使用可能カード】hGS 2026 大阪 セレクションロード</option>
  <option value="hEB01">エクストラブースター サマー・ホログラム</option>
  <option value="hSS01">クリスマススペシャルセット2026</option>
  <option value="hFuture27">Future official product</option>
  <option value="hBP011">Hypothetical future booster</option>
  <option value="hBC001">Hypothetical future product</option>
  <option value="sele10">【使用可能カード】セレクションカップ</option>
  <option value="format2027">【使用可能カード】special format</option>
</select>`;

// DIC-1192: the official colourless icon is texticon/type_null.png (alt "◇"); it must map
// to 'colorless', never to the raw token 'null'.
{
  const colorlessFixture = `
<li class="ex-item"><a href="/cardlist/?id=138&expansion=hBP01&view=text">
<div class="img w100"><img src="/wp-content/images/cardlist/hBP01/hBP01-097_R.png" alt="不知火フレア"></div>
<p class="number">hBP01-097</p><p class="name">不知火フレア</p>
<div class="info"><dl><dt>カードタイプ</dt><dd>ホロメン</dd><dt>レアリティ</dt><dd>R</dd><dt>収録商品</dt><dd>ブースターパック「ブルーミングレディアンス」</dd></dl></div>
<div class="info_Detail"><dl class="info_Detail"><dt>色</dt><dd><img class="" src="/wp-content/images/texticon/type_null.png" alt="◇" /></dd><dt>HP</dt><dd>70</dd></dl></div>
</a></li>`;
  const [row] = parseCardsFromHtml(colorlessFixture, 'hBP01');
  assert.equal(row?.color, 'colorless', 'type_null.png (alt ◇) is the official colourless icon');
}

const discovered = discoverExpansionsFromHtml(selectFixture);
assert.deepStrictEqual(discovered.map((e) => e.code), ['hEB01','hSS01','hFuture27','hBP011','hBC001'], 'all official safe product options, including new prefixes, must be discovered while legality filters are not products');

assert.throws(()=>discoverExpansionsFromHtml('<select name="expansion_name"><option value="../unknown">Unexpected selector</option></select>'), /unrecognized official expansion/);
const yellFixture = '<li><a href="/cardlist/?id=3201&expansion=hPR&view=text"><img src="/wp-content/images/cardlist/hPR/hY05-015_P.png"><p class="number">hY05-015</p><p class="name">紫エール</p><dl><dt>カードタイプ</dt><dd>エール</dd><dt>レアリティ</dt><dd>P</dd><dt>収録商品</dt><dd>PRカード</dd></dl></a></li>';
assert.equal(parseCardsFromHtml(yellFixture,'hPR')[0].color,'purple','Yell exact official name supplies missing list color');
const campaignUrl='https://hololive-official-cardgame.com/news_detail/camp_cheer/';
assert.deepEqual(campaignLinks('<a href="/news/post/camp_cheer/">campaign</a><a href="https://evil.example/news/post/x/">no</a>'),[campaignUrl]);
const samples=campaignSamples('<img src="../../images/news_detail/camp_cheer/hY05-015_P_sample.png"><img src="https://evil.example/images/news_detail/camp_cheer/hY05-015_P_sample.png">', 'https://hololive-official-cardgame.com/news_detail/camp_cheer/');
assert.equal(samples.length,1);
assert.equal(reconcileCampaignSamples(samples,parseCardsFromHtml(yellFixture,'hPR'))[0].status,'catalogued');
assert.equal(reconcileCampaignSamples(samples,[])[0].status,'not-yet-catalogued');
const lazyPageFixture = `
<li class="ex-item"><a href="/cardlist/?id=2525&%2Fcardlist%2Fcardsearch_ex=&expansion=hEB01&view=text">
<div class="img w100"><img src="/wp-content/images/cardlist/hEB01/hBP01-081_RR_02.png" alt="星街すいせい"></div>
<p class="number">hBP01-081</p><p class="name">星街すいせい</p>
<div class="info"><dl><dt>カードタイプ</dt><dd>ホロメン</dd><dt>レアリティ</dt><dd>RR</dd><dt>収録商品</dt><dd>エクストラブースター サマー・ホログラム<br />【使用可能カード】hGS 2026 大阪 セレクションロード</dd></dl>
<dl class="info_Detail"><dt>色</dt><dd><img src="/wp-content/images/texticon/type_blue.png" alt="青" /></dd><dt>HP</dt><dd>120</dd><dt>Bloomレベル</dt><dd>1st</dd></dl></div>
</a></li>`;
const parsed = parseCardsFromHtml(lazyPageFixture, 'hEB01');
assert.strictEqual(parsed.length, 1, 'lazy cardsearch_ex hrefs must parse');
assert.strictEqual(parsed[0].sourceProduct, 'hEB01');
assert.strictEqual(parsed[0].color, 'blue');
assert.strictEqual(parsed[0].sellPrice, undefined, 'official parser must not invent prices');

const officialPath = path.join(repo, 'data/official/hEB01.json');
const dbPath = path.join(repo, 'data/database.json');
const nativePath = path.join(repo, 'public/data/database.json');
const auditPath = path.join(repo, 'docs/audits/official-catalog-audit.json');

const official = JSON.parse(fs.readFileSync(officialPath, 'utf8'));
assert.strictEqual(official.length, 214, 'hEB01 official file must contain the official 214 rows');
assert.ok(official.every((c) => c.sourceProduct === 'hEB01'), 'every hEB01 row must carry sourceProduct=hEB01');
assert.ok(!official.some((c) => c.sourceProduct === 'selehGS26'), 'selehGS26 must not become a sourceProduct/printing');
assert.ok(official.some((c) => c.cardNumber === 'hBP01-021' && c.rarity === 'C'));
assert.ok(official.some((c) => c.cardNumber === 'hBP01-021' && c.rarity === 'HR'), 'same card number distinct printings must be preserved');

const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
const hEB01Cards = Object.values(db.cards || {}).filter((c) => c.sourceProduct === 'hEB01' || c.series === 'hEB01');
assert.strictEqual(hEB01Cards.length, 214, 'database must contain 214 hEB01 printings');
const hBP07Cards = Object.values(db.cards || {}).filter((c) => c.sourceProduct === 'hBP07' || c.series === 'hBP07');
assert.strictEqual(hBP07Cards.length, 249, 'database must prune legacy cardList_* hBP07 extras and match official 249 rows');
const hEB01WithSellPayload = hEB01Cards.filter((c) => c.sellPrice != null || (Array.isArray(c.prices) && c.prices.length > 0));
assert.ok(hEB01WithSellPayload.every((c) => (
  Number.isFinite(c.sellPrice) &&
  c.sellPrice > 0 &&
  Array.isArray(c.prices) &&
  c.prices.length > 0 &&
  c.prices.every((p) => p && Number.isFinite(p.sellPrice) && p.sellPrice > 0 && p.rarity === c.rarity)
)), 'hEB01 retail sell payloads are allowed only when preserved as proven exact-print prices');
const unprovenHEB01Cards = hEB01Cards.filter((c) => c.sellPrice == null);
assert.ok(unprovenHEB01Cards.every((c) => Array.isArray(c.prices) && c.prices.length === 0), 'unproven hEB01 printings must keep unknown sell prices null/empty');

// The expected value is the committed FullAhead source price of that exact version
// (cardNumber-rarity), not a literal from one dated snapshot — the 2026-10-16 refresh
// moved hBP02-017 UR from 1500 to 1600 and the card must follow the source.
const fullahead = JSON.parse(fs.readFileSync(path.join(repo, 'data/buy-prices/fullahead-prices.json'), 'utf8'));
const sourceBuy = (key) => {
  const v = fullahead[key]?.buyPrice;
  assert.ok(Number.isFinite(v) && v > 0, `fixture source ${key} must carry a buy price`);
  return v;
};
const exactBuyExamples = new Map([
  ['hBP01-051_hEB01_UR_hBP01-051_UR_02', sourceBuy('hBP01-051-UR')],
  ['hBP02-017_hEB01_UR_hBP02-017_UR_02', sourceBuy('hBP02-017-UR')],
]);
for (const [id, expected] of exactBuyExamples) {
  assert.strictEqual(db.cards[id]?.buyPrice, expected, `${id} must keep current proven exact-version buyPrice`);
  assert.ok(Object.values(db.cards[id]?.buyPriceHistory || {}).includes(expected), `${id} buyPriceHistory must include current exact-version buyPrice`);
}
assert.strictEqual(db.cards['hBP01-021_hEB01_C_hBP01-021']?.buyPrice ?? null, null, 'unproven hEB01 printings must stay fail-closed null');

const native = JSON.parse(fs.readFileSync(nativePath, 'utf8'));
const nativeHEB01 = Object.values(native.cards || {}).filter((c) => c.sourceProduct === 'hEB01' || c.series === 'hEB01');
assert.strictEqual(nativeHEB01.length, 214, 'native/public database must contain hEB01');

const audit = JSON.parse(fs.readFileSync(auditPath, 'utf8'));
const auditHEB01 = audit.officialToNormalized?.find((s) => s.code === 'hEB01');
assert.ok(auditHEB01, 'audit must include hEB01');
assert.strictEqual(auditHEB01.expectedCount, 214);
assert.strictEqual(auditHEB01.ingestedCount, 214);
assert.strictEqual(auditHEB01.missingCount, 0);
{
  const { addDiscoveredOfficialSeriesNames } = await import('./sync-official-catalog-to-database.mjs');
  const result = addDiscoveredOfficialSeriesNames({ seriesStats: [
    { code: 'hBP99', name: 'ブースターパック 新パック' },
    { code: 'hSS01', name: 'クリスマススペシャルセット2026' },
    { code: 'hFuture27', name: 'Future set' },
    { code: 'hBP01', name: 'Do not overwrite' },
    { code: '__proto__', name: 'Not a product' },
  ] }, { hBP01: '原有名稱' });
  assert.deepEqual(result, { hBP01: '原有名稱', hBP99: '新パック', hSS01: 'クリスマススペシャルセット2026', hFuture27: 'Future set' });
}

const labels=JSON.parse(fs.readFileSync(path.join(repo,'data/official-artwork-labels.json'),'utf8'));
for(const [id,label] of Object.entries(labels)){
 const row=db.cards[id];
 assert.ok(row&&row.officialImage===label.officialImage&&row.artwork?.characterJp===label.characterJp,id);
 assert.equal(row.skillsJp.name,row.name,'art character must not rename gameplay rules');
}
const badArt={...db.cards['hY05-015_hPR_P_hY05-015_P'],officialImage:'https://hololive-official-cardgame.com/wp-content/images/cardlist/hPR/other.png'};
applyOfficialArtworkLabels({[badArt.id]:badArt},labels);
assert.equal(badArt.artwork,undefined,'must never attach character to a sibling or mismatched image');
const yellColors={白:'white',赤:'red',緑:'green',青:'blue',紫:'purple',黄:'yellow'};
for(const row of Object.values(db.cards).filter(r=>r.type==='Yell')){
 const color=yellColors[row.skillsJp?.color]; assert.ok(color&&row.color===color,row.id+' incorrectly colored');
}
const christmas=Object.values(db.cards).filter(r=>r.sourceProduct==='hSS01');
assert.deepEqual(christmas.map(r=>r.cardNumber).sort(),['hBP07-065','hBP09-079','hEB01-022']);
assert.ok(christmas.every(r=>r.rarity==='SR'&&r.officialImage.includes('/hSS01/')&&r.skillsZh&&r.nameZh));
const missingNameZh = Object.values(db.cards || {}).filter((c) => !c.nameZh);
assert.deepStrictEqual(missingNameZh.map((c) => `${c.id}:${c.name}`), [], 'database must fail closed instead of shipping empty Traditional-Chinese names');

const builder = fs.readFileSync(path.join(repo, 'scripts/build-database.js'), 'utf8');
// DIC-1204 replaced exact-id-only preservation with the strict-signature
// preservation contract in `scripts/lib/preserve-market-fields.js`. The
// original exact-id lookup missed rows whose printing IDs got renamed by
// DIC-1084 canonicalization, wiping sellPrice / priceHistory / ytStats.
// The new contract still keeps sell data across a yuyu outage; it also
// keeps it across a canonicalization rename.
assert.ok(
  builder.includes('buildPreservationIndex') && builder.includes('findPreservedMatch') && builder.includes('applyPreservedMarketFields'),
  'build-database must preserve prior sell data via signature-based preservation across a canonical ID rebuild (DIC-1204)',
);
assert.ok(
  builder.includes('pricingUnavailable ? null : getYuyuForCard(baseCardNum, official)') &&
    builder.includes('function yuyuEntryMatchesOfficial'),
  'build-database must not merge yuyu rows by cardNumber into every official printing',
);
assert.ok(
  builder.includes("!f.startsWith('cardList_')"),
  'build-database must ignore legacy cardList_* files once canonical expansion JSON exists',
);

const scraper = fs.readFileSync(path.join(repo, 'scripts/scrape-official-cards.js'), 'utf8');
assert.ok(scraper.includes('official-production-lag-state.json') && scraper.includes('firstMissingAt'), 'production lag alert must persist first-missing timestamp');

const workflow = fs.readFileSync(path.join(repo, '.github/workflows/official-catalog-sync.yml'), 'utf8');
assert.ok(workflow.includes('official-production-lag-state.json'), 'scheduled workflow must commit persistent production-lag state');

console.log('✓ official catalog sync invariants passed');