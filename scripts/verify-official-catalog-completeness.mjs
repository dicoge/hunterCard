#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyOfficialLocalizationStatus } from './lib/official-localization-status.mjs';
import { RULES_TEXT_FIELDS } from './lib/official-effects-enrichment.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRepo = path.resolve(__dirname, '..');

const REQUIRED_OFFICIAL_FIELDS = ['cardNumber', 'name', 'sourceProduct', 'sourceProductName', 'imageUrl'];
// DIC-1439: `skillsJp` is required on EVERY official row. Authoritative Japanese
// skill text is obtainable for every printing from the official cardlist
// (scripts/scrape-effects.js), so a row without it is always a real defect.
//
// A pending translation is valid only in a non-release ingestion candidate.
// Publication requires reviewed Traditional Chinese on every exact printing.
const REQUIRED_DB_FIELDS = ['id', 'cardNumber', 'name', 'sourceProduct', 'sourceProductName', 'officialImage', 'nameZh', 'skillsJp', 'skillsZh'];
const OFFICIAL_IMAGE_PREFIX = 'https://hololive-official-cardgame.com/wp-content/images/cardlist/';
const RETIRED_ZH_GAP_BASENAME = 'official-skills-zh-gap.json';

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function nonEmpty(value) {
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return value != null;
}

// Source-structure parity: non-empty translated text must cover every rule
// field and array element. A structural-only Yell remains valid; no invented
// skill is required. The gate cannot prove a translation's semantic quality.
const KANA = /[\u3041-\u3096\u30a1-\u30fa]/u;
function containsKana(value) {
  return typeof value === 'string' ? KANA.test(value) :
    !!value && typeof value === 'object' && Object.values(value).some(containsKana);
}
function ruleTranslationGaps(source, translated) {
  const gaps = [];
  const check = (jp, zh, location) => {
    if (typeof jp === 'string') {
      if (jp.trim() && (typeof zh !== 'string' || !zh.trim())) gaps.push(location);
    } else if (Array.isArray(jp) && jp.length) {
      if (!Array.isArray(zh) || jp.length !== zh.length) gaps.push(location);
      else jp.forEach((entry, index) => check(entry, zh[index], `${location}[${index}]`));
    } else if (jp && typeof jp === 'object' && !Array.isArray(jp)) {
      for (const key of ['name', 'label', 'effect']) check(jp[key], zh?.[key], `${location}.${key}`);
    }
  };
  for (const key of RULES_TEXT_FIELDS) check(source?.[key], translated?.[key], key);
  return gaps;
}

// A candidate can be handed to the existing translation worker without a
// model key in GitHub. Group by gameplay card number, retain each exact
// printing and source page; never treat the placeholder as a translation.
function translationWorklist(pending, officialBySignature) {
  const grouped = new Map();
  for (const row of pending) {
    const source = officialBySignature.get(signature(row));
    if (!grouped.has(row.cardNumber)) grouped.set(row.cardNumber, {
      cardNumber: row.cardNumber, nameJp: row.name, skillsJp: row.skillsJp,
      missingName: false, missingEffects: false, printings: [],
    });
    const work = grouped.get(row.cardNumber);
    work.missingName ||= row.localizationPending.name === true;
    work.missingEffects ||= row.localizationPending.effects === true;
    work.printings.push({ id: row.id, product: row.sourceProduct, rarity: row.rarity,
      officialId: source.id, officialUrl: `https://hololive-official-cardgame.com/cardlist/?id=${source.id}` });
  }
  return [...grouped.values()].sort((a, b) => a.cardNumber.localeCompare(b.cardNumber));
}

function imageSuffix(url = '') {
  const clean = String(url).split('?')[0].split('#')[0];
  return clean.slice(clean.lastIndexOf('/') + 1);
}

function signature(card) {
  return [
    card.cardNumber || '',
    card.sourceProduct || card.series || card.expansion || '',
    card.rarity || '',
    imageSuffix(card.officialImage || card.imageUrl || '') || card.id || '',
  ].join('|');
}

function failList(label, rows, limit = 20) {
  if (!rows.length) return;
  const sample = rows.slice(0, limit).map((r) => typeof r === 'string' ? r : JSON.stringify(r)).join('\n  ');
  assert.fail(`${label}: ${rows.length} failure(s)${rows.length > limit ? ` (showing ${limit})` : ''}\n  ${sample}`);
}

function productList(meta) {
  const fromStats = Array.isArray(meta.seriesStats) ? meta.seriesStats : [];
  if (fromStats.length) return fromStats.map((entry) => ({
    code: entry.code,
    expectedCount: entry.expectedCount,
  })).filter((entry) => entry.code);
  return (meta.series || meta.discoveredSeries || []).map((code) => ({ code, expectedCount: null }));
}

function verifyDatabase(label, db, officialBySignature, products) {
  assert.ok(db.cards && typeof db.cards === 'object', `${label} missing cards map`);
  const cards = Object.values(db.cards);
  const byProduct = new Map();
  const failures = [];
  for (const card of cards) {
    const sourceProduct = card?.sourceProduct || card?.series || '';
    if (!products.has(sourceProduct)) continue;
    if (!byProduct.has(sourceProduct)) byProduct.set(sourceProduct, []);
    byProduct.get(sourceProduct).push(card);

    // DIC-1167: every field — including nameZh AND skillsZh — is required per
    // printing, unconditionally. There is no cardNumber-level exemption path.
    for (const field of REQUIRED_DB_FIELDS) {
      if (!nonEmpty(card[field])) failures.push(`${label}:${sourceProduct}:${card.id || card.cardNumber}: missing ${field}`);
    }
    const localizationError = verifyOfficialLocalizationStatus(card);
    if (localizationError) failures.push(`${label}:${card.id || card.cardNumber}: ${localizationError}`);
    if (!card.localizationPending?.name && containsKana(card.nameZh)) failures.push(`${label}:${card.id}: nameZh contains Japanese kana`);
    if (!card.localizationPending?.effects) {
      if (containsKana(card.skillsZh)) failures.push(`${label}:${card.id}: skillsZh contains Japanese kana`);
      for (const field of ruleTranslationGaps(card.skillsJp, card.skillsZh)) {
        failures.push(`${label}:${card.id}: missing translated rule ${field}`);
      }
    }
    if (card.sourceProduct !== sourceProduct) failures.push(`${label}:${card.id || card.cardNumber}: sourceProduct must be explicit`);
    if (typeof card.officialImage !== 'string' || !card.officialImage.startsWith(OFFICIAL_IMAGE_PREFIX)) {
      failures.push(`${label}:${sourceProduct}:${card.id || card.cardNumber}: invalid officialImage ${card.officialImage || ''}`);
    }
    if (!officialBySignature.has(signature(card))) {
      failures.push(`${label}:${sourceProduct}:${card.id || card.cardNumber}: no matching official printing signature`);
    }
  }
  failList(`${label} official-row completeness`, failures);
  return byProduct;
}

/**
 * Run the full completeness gate against `repo`. Throws (assert.fail) on the
 * first failing check; returns a summary line on success. Exported so the
 * DIC-1167 regression suite can drive the REAL gate against fixture repos and
 * prove the retired exemption path cannot pass.
 */
export function runCompletenessGate(repo = defaultRepo, { allowPendingCandidate = false, onPending } = {}) {
  const officialDir = path.join(repo, 'data', 'official');
  const dbPath = path.join(repo, 'data', 'database.json');
  const publicDbPath = path.join(repo, 'public', 'data', 'database.json');

  // DIC-1167: the pinned translation-gap baseline is RETIRED. Its presence —
  // under data/ or anywhere a future refactor might load it from — would mean
  // someone reintroduced a cardNumber-level exemption for a per-printing
  // requirement, so the file existing at its historical path is a hard failure
  // before any row is examined.
  const retiredGapPath = path.join(repo, 'data', RETIRED_ZH_GAP_BASENAME);
  assert.ok(
    !fs.existsSync(retiredGapPath),
    `data/${RETIRED_ZH_GAP_BASENAME} is retired (DIC-1167): skillsZh is required per official printing with no baseline exemption — delete the file; it can never exempt anything again`,
  );

  const meta = readJson(path.join(officialDir, '_meta.json'));
  const products = productList(meta);
  assert.ok(products.length > 0, 'data/official/_meta.json must contain dynamic product discovery results');

  const productCodes = new Set(products.map((p) => p.code));
  if (Array.isArray(meta.discoveredSeries)) {
    assert.deepEqual([...new Set(meta.discoveredSeries)].sort(), [...productCodes].sort(), 'all discovered official series must be ingested before publication; partial --only snapshots cannot pass');
  }
  const officialBySignature = new Map();
  const officialFailures = [];
  let officialTotal = 0;
  for (const { code, expectedCount } of products) {
    const file = path.join(officialDir, `${code}.json`);
    assert.ok(fs.existsSync(file), `missing official product file ${path.relative(repo, file)}`);
    const rows = readJson(file);
    assert.ok(Array.isArray(rows), `${path.relative(repo, file)} must be an array`);
    if (Number.isInteger(expectedCount)) {
      assert.equal(rows.length, expectedCount, `${code} official row count must match dynamic expectedCount`);
    }
    officialTotal += rows.length;
    for (const row of rows) {
      for (const field of REQUIRED_OFFICIAL_FIELDS) {
        if (!nonEmpty(row[field])) officialFailures.push(`${code}:${row.id || row.cardNumber || '?'}: missing ${field}`);
      }
      if (row.sourceProduct !== code) officialFailures.push(`${code}:${row.id || row.cardNumber || '?'}: sourceProduct=${row.sourceProduct || ''}`);
      if (typeof row.imageUrl !== 'string' || !row.imageUrl.startsWith(OFFICIAL_IMAGE_PREFIX)) {
        officialFailures.push(`${code}:${row.id || row.cardNumber || '?'}: invalid imageUrl ${row.imageUrl || ''}`);
      }
      officialBySignature.set(signature(row), row);
    }
  }
  failList('official product file completeness', officialFailures);
  if (Number.isInteger(meta.totalCards)) assert.equal(officialTotal, meta.totalCards, 'official _meta totalCards must equal dynamic product row total');

  const dbByProduct = verifyDatabase('data/database.json', readJson(dbPath), officialBySignature, productCodes);
  const publicByProduct = verifyDatabase('public/data/database.json', readJson(publicDbPath), officialBySignature, productCodes);

  const countFailures = [];
  for (const { code, expectedCount } of products) {
    if (!Number.isInteger(expectedCount)) continue;
    const dbCount = dbByProduct.get(code)?.length || 0;
    const publicCount = publicByProduct.get(code)?.length || 0;
    if (dbCount !== expectedCount) countFailures.push(`${code}: data/database.json has ${dbCount}/${expectedCount}`);
    if (publicCount !== expectedCount) countFailures.push(`${code}: public/data/database.json has ${publicCount}/${expectedCount}`);
  }
  failList('database per-product official counts', countFailures);

  const pending = [...dbByProduct.values()].flat().filter((row) => row.localizationPending);
  const publicPending = [...publicByProduct.values()].flat().filter((row) => row.localizationPending);
  const pendingSignature = (rows) => rows.map((r) => `${signature(r)}:${!!r.localizationPending.name}:${!!r.localizationPending.effects}`).sort();
  assert.deepEqual(pendingSignature(publicPending), pendingSignature(pending), 'canonical and public pending localization must match');
  if (pending.length) {
    const work = translationWorklist(pending, officialBySignature);
    const ids = work.map((row) => row.cardNumber);
    if (!allowPendingCandidate) {
      assert.fail(`publication blocked: ${pending.length} official printings (${ids.length} card numbers) require reviewed Traditional Chinese: ${ids.join(', ')}`);
    }
    if (onPending) onPending(work);
    console.warn(`[official] CANDIDATE ONLY: ${pending.length} printings need reviewed Traditional Chinese: ${ids.join(', ')}`);
  }
  return `✓ official catalog ${allowPendingCandidate ? 'candidate' : 'completeness'} gate passed: ${products.length} products, ${officialTotal} official rows, skillsJp/skillsZh/nameZh/image display coverage verified per printing in canonical and public databases (no exemptions; ${pending.length} explicitly pending translations)`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--candidate')) throw new Error('unknown catalog gate argument');
  const allowPendingCandidate = args.includes('--candidate');
  console.log(runCompletenessGate(defaultRepo, {
    allowPendingCandidate,
    onPending: (work) => console.log(`OFFICIAL_TRANSLATION_WORKLIST=${JSON.stringify(work)}`),
  }));
}
