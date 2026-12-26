#!/usr/bin/env node
// Import a minimal, manually verified public Bushi-Navi result transcription.
// No network against Bushi-Navi, no authentication, no profile IDs, no private data.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const isoDate = /^\d{4}-\d{2}-\d{2}$/;
const codePattern = /^[A-Z0-9]{4,10}$/;
export function buildBushiSource(input, existing = null) {
  const { eventId, date, name, region, format, entrants, rows } = input;
  if (!/^\d+$/.test(String(eventId)) || !isoDate.test(date) ||
    Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date ||
    typeof name !== 'string' || !name.trim() || !Array.isArray(rows) || rows.length === 0 ||
    (entrants != null && (!Number.isSafeInteger(entrants) || entrants < 1))) throw Error('Invalid event metadata');
  const url = `https://www.bushi-navi.com/event/result/${eventId}`;
  if (input.sourceUrl !== url) throw Error('Official result URL must match event ID');
  const prior = new Map((existing?.events?.[0]?.decks || []).map(d => [d.rank, d]));
  const seen = new Set();
  const decks = rows.map(row => {
    const rank = row.rank;
    if (!Number.isSafeInteger(rank) || rank < 1 || (entrants != null && rank > entrants) || seen.has(rank)) throw Error('Invalid or repeated placement');
    seen.add(rank);
    const old = prior.get(rank);
    const code = row.decklogCode ? String(row.decklogCode).toUpperCase() : null;
    if (code && !codePattern.test(code)) throw Error('Invalid Deck Log code');
    if (old && old.decklogCode && code && old.decklogCode !== code) throw Error('Changed previously verified Deck Log code; review manually');
    if (old && old.oshi !== (row.oshi || null)) throw Error('Changed previously observed oshi; review manually');
    const selectedCode = code || old?.decklogCode || null;
    // Input may not supply card arrays or archetype/rarity claims; these must come from verification.
    return { decklogCode: selectedCode, rank, rankLabel: `${rank}位`, playerName: row.playerName || null, oshi: row.oshi || null,
      archetypeId: null, archetypeLabel: null, colors: [],
      cards: old?.decklogCode === selectedCode ? old.cards || [] : [],
      ...(old?.cardsVerified && old.decklogCode === selectedCode ? { cardsVerified: true, fetchedAt: old.fetchedAt } : {}) };
  });
  // A partial re-transcription may not delete old observed placements.
  for (const old of prior.values()) if (!seen.has(old.rank)) decks.push(old);
  decks.sort((a,b) => a.rank-b.rank);
  const codeCount = decks.filter(d => d.decklogCode).length;
  return { schemaVersion: 1, month: date.slice(0,7), publishedDate: date, liveDecklog: true,
    source: { name: 'ブシナビ — 大会結果発表', url: 'https://www.bushi-navi.com/event/result/list', disclaimer: '官方公開賽果擷取樣本，不是全部賽事或完整牌組。' },
    events: [{ eventId: `bushi-navi-${eventId}`, name, nameZh: input.nameZh || null, date, region: region || null, format: format || null, entrants: entrants ?? null, sourceUrl: url, sourceType: 'bushi-navi',
      coverageNote: `官方公開結果已收錄 ${decks.length} 筆名次、${codeCount} 個牌組碼；未觀測名次與卡表均未知，不推算完整母體。`, decks }] };
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const file = process.argv[2];
  if (!file) throw Error('Usage: node scripts/intake-bushi-navi-event.mjs verified-result.json [--dry-run]');
  const input = JSON.parse(fs.readFileSync(file,'utf8'));
  const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data/tournaments/sources');
  const source = buildBushiSource(input);
  const out = path.join(outDir, `${source.month}-bushi-navi-${input.eventId}.json`);
  const result = buildBushiSource(input, fs.existsSync(out) ? JSON.parse(fs.readFileSync(out,'utf8')) : null);
  if (process.argv.includes('--dry-run')) console.log(JSON.stringify(result,null,2));
  else { fs.writeFileSync(out, JSON.stringify(result,null,2)+'\n'); console.log(out); }
}
