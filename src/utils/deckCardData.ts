// Loads the card database for the deck editor and adapts it to the editor's
// DeckCard / PriceRecord shapes. Reads through the platform-split staticData
// loader HomeScreen uses (DIC-972): web fetches /data/database.json same-origin,
// native reads the pre-sanitized copy it ships in its own bundle. Kept out of
// the screen component so it can be reused and reasoned about independently.

import { officialPrintingImages } from './officialPrintingImages';
import type { DeckCard, PriceRecord } from './deckRules';
import { getCatalogRevision, loadDatabaseJson } from './staticData';
import { eligibleZone } from './deckRules';
import {
  BASE_PRINTING, buildSourcePrintings, printingFromLabel, type SourceListing, type SourcePrinting,
} from './printingIdentity';
import { openingClasses, type OpeningClass } from './openingHand';
import { buildFacetIndex, type CardFacets } from './cardCatalog';
import { officialDeckGroups } from './officialDeckPrintings';
import legacyOfficialDeckTokens from '../data/legacyOfficialDeckTokens.json';

// Frozen once to retain existing listing-based deck/ownership keys. Any new
// publisher version not listed here keeps a stable OFFICIAL token even when a
// shop later quotes it; no migration or loss of the user's holdings.
const LEGACY_OFFICIAL_TOKENS = new Set<string>(legacyOfficialDeckTokens.officialTokens);
const LEGACY_LISTING_KEYS = new Set<string>(legacyOfficialDeckTokens.listingKeys);

export interface RawPriceEntry extends SourceListing {
  /** merge-buy-prices.js provenance for the store's acquisition price. Retained
   * for the card-market display; never an input to a deck cost. */
  buyPriceVersion?: string;
  buyPriceSource?: string;
  buyPriceTimestamp?: string;
}

export interface RawCard {
  id: string;
  cardNumber: string;
  name?: string;
  nameZh?: string;
  type?: string;
  rarity?: string;
  series?: string;
  sourceProduct?: string;
  physicalPrinting?: string;
  yuyuImage?: string;
  yuyuName?: string;
  sellPrice?: number | null;
  timestamp?: string;
  officialImage?: string;
  localImage?: string;
  bloomLevel?: string;
  skillsJp?: { cardType?: string; color?: string; bloomLevel?: string };
  skillsZh?: { cardType?: string; color?: string; name?: string };
  prices?: RawPriceEntry[];
}

export interface AdaptedCards {
  cards: DeckCard[];
  priceRecords: PriceRecord[];
}

export interface CardDatabase extends AdaptedCards {
  /** cardNumber → the player-facing filter/search facets of the visual picker */
  facets: Map<string, CardFacets>;
  openingHandClasses?: Map<string, OpeningClass>;
}

export const PRICE_SOURCE = 'yuyu-tei.jp';
export const PRICE_CURRENCY = 'JPY';

// Keyed by catalog revision (remote native catalog, 2026-11-06); the tag is read
// before the load so an entry is never labelled newer than its data.
let cache: { revision: string; db: CardDatabase } | null = null;
let inflight: { revision: string; promise: Promise<CardDatabase> } | null = null;

function toDeckCard(rep: RawCard, printing: SourcePrinting): DeckCard {
  return {
    id: `${rep.cardNumber}#${printing.printing}`,
    cardNumber: rep.cardNumber,
    name: rep.nameZh || rep.name || rep.cardNumber,
    // Preserve both localized names verbatim for consumers that render per
    // preferred language (DIC-1142). Absent when the source did not publish it.
    nameZh: rep.nameZh || undefined,
    nameJa: rep.name || undefined,
    printing: printing.printing,
    printingLabel: printing.label,
    series: rep.series || '',
    type: rep.type || '',
    cardTypeJp: rep.skillsJp?.cardType || '',
    exactImageUrl: printing.imageUrl,
    imageUrl: printing.imageUrl || rep.officialImage || rep.localImage || undefined,
  };
}

const UNLISTED: SourcePrinting = {
  printing: BASE_PRINTING, label: '', sellPrice: null, buyPrice: null, ambiguous: false,
};

function isClassifiable(raw: RawCard): boolean {
  return eligibleZone(toDeckCard(raw, UNLISTED)) !== null;
}

// A card number is stored as one row per set it was printed in, and those rows
// carry the SAME listing set — the printing identity lives in the listings, not
// in the row. One row is elected to supply the display fields: a row the rules
// engine can place in a zone wins (some reprint rows ship an empty `type`), then
// the card number's own set, then the lowest id so the choice is deterministic.
export function pickRepresentative(rows: RawCard[]): RawCard {
  const ownSet = String(rows[0]?.cardNumber ?? '').split('-')[0].toLowerCase();
  return rows.slice().sort((a, b) => (
    Number(isClassifiable(b)) - Number(isClassifiable(a))
    || Number((b.series || '').toLowerCase() === ownSet) - Number((a.series || '').toLowerCase() === ownSet)
    || String(a.id).localeCompare(String(b.id))
  ))[0];
}

/**
 * Adapt every row of ONE card number into its printings and their prices.
 *
 * Only the player-facing SELL price becomes a PriceRecord. The store's buy
 * (acquisition) price is a different commercial quantity — what a shop pays the
 * player — so it can never stand in for what a missing card costs to acquire,
 * and is deliberately left out of this pipeline (DIC-1013 §5). It stays
 * available to the card-market display, which reads the raw listings directly.
 *
 * A printing whose sell price the source states ambiguously stays unpriced
 * rather than borrowing a sibling's price.
 */
export function adaptCardNumber(rows: RawCard[]): AdaptedCards {
  const rep = pickRepresentative(rows);
  const listings = rows.flatMap((row) => row.prices ?? []);
  const printings = buildSourcePrintings(listings);
  const officialArt = officialPrintingImages(rows);
  const hasUnlistedBase = rows.some((row) => (row.prices ?? []).length === 0 && isClassifiable(row));
  const hasListedBase = printings.some((printing) => printing.printing === BASE_PRINTING);
  const resolvedPrintings = hasUnlistedBase && !hasListedBase
    ? [UNLISTED, ...printings]
    : printings;
  // Price time provenance (v41): a record's timestamp is the OLDEST timestamp of the
  // rows that actually list THAT printing at THAT price — never the representative's
  // or a sibling printing's date (an August parallel price must not look current
  // because the base row was scraped today). Unknown provenance stays '' (not current).
  const priceTimestamp = (printing: string, price: number): string => {
    let oldest: string | null = null;
    let found = false;
    for (const row of rows) {
      const lists = (row.prices ?? []).some((l) => l
        && printingFromLabel((l.name ?? '').trim()) === printing
        && typeof l.sellPrice === 'number' && l.sellPrice === price);
      if (!lists) continue;
      found = true;
      const t = typeof row.timestamp === 'string' ? row.timestamp : '';
      if (!t || !Number.isFinite(Date.parse(t))) return '';
      if (oldest === null || Date.parse(t) < Date.parse(oldest)) oldest = t;
    }
    return found && oldest ? oldest : '';
  };

  // The shop listing model is not a catalogue of all official artwork. Keep
  // previously shipped listing tokens, but add every distinct official-only
  // printing. Exact publisher art + source product + rarity determines a stable
  // new ownership/deck key even before a shop quotes it.
  const officialGroups = officialDeckGroups(rows);
  const newOfficial = officialGroups.filter(g => !LEGACY_OFFICIAL_TOKENS.has(g.token));
  const exactUseCounts = new Map<string, number>();
  for (const g of officialGroups) for (const tok of g.exactTokens) exactUseCounts.set(tok, (exactUseCounts.get(tok) ?? 0) + 1);
  const transferredSourceTokens = new Set<string>();
  const officialCards: { card: DeckCard; listing?: SourcePrinting }[] = [];
  for (const group of newOfficial) {
    const matchedToken = group.exactTokens.length === 1 && exactUseCounts.get(group.exactTokens[0]) === 1 ? group.exactTokens[0] : undefined;
    // The frozen legacy listing keys must never be re-keyed due to an
    // ambiguous new shop label; an exact new official printing can only
    // acquire a newly named, uniquely associated listing.
    const exactListing = matchedToken && !LEGACY_LISTING_KEYS.has(`${rep.cardNumber}|${matchedToken}`)
      ? resolvedPrintings.find(p => p.printing === matchedToken) : undefined;
    if (exactListing) transferredSourceTokens.add(exactListing.printing);
    const row = group.primary;
    const file = row.officialImage?.split('/').pop() || row.id;
    const label = exactListing?.label || `${row.nameZh || row.name || rep.cardNumber} (${row.sourceProduct || row.series || '官方'}/${row.rarity || '?'} · ${file})`;
    const card = toDeckCard(rep, {printing: group.token, label, sellPrice: null, buyPrice: null, ambiguous: false, imageUrl: row.officialImage});
    card.officialSourceId = row.id;
    if (exactListing) card.marketPrinting = exactListing.printing;
    card.imageUrl = row.officialImage;
    card.series = row.series || rep.series || '';
    officialCards.push({card, listing: exactListing});
  }
  const cards: DeckCard[] = [];
  const priceRecords: PriceRecord[] = [];
  const allOfficialVersionsAreNew = officialGroups.length > 0 && newOfficial.length === officialGroups.length;
  const legacyPrintings = (resolvedPrintings.length > 0 ? resolvedPrintings : [UNLISTED]).filter(p=>!transferredSourceTokens.has(p.printing) && !(allOfficialVersionsAreNew && p===UNLISTED));
  for (const printing of legacyPrintings) {
    cards.push(toDeckCard(rep, { ...printing, imageUrl: officialArt[printing.printing] }));
    if (printing.sellPrice !== null) {
      priceRecords.push({
        cardNumber: rep.cardNumber,
        version: printing.printing,
        price: printing.sellPrice,
        currency: PRICE_CURRENCY,
        source: PRICE_SOURCE,
        timestamp: priceTimestamp(printing.printing, printing.sellPrice),
      });
    }
  }
  for (const {card, listing} of officialCards) {
    cards.push(card);
    if (listing?.sellPrice != null) priceRecords.push({cardNumber:card.cardNumber,version:card.printing,price:listing.sellPrice,currency:PRICE_CURRENCY,source:PRICE_SOURCE,timestamp:priceTimestamp(listing.printing,listing.sellPrice)});
  }
  return { cards, priceRecords };
}

// Same (cardNumber, printing) reached with conflicting prices → ambiguous, drop
// ALL of them rather than trust an arbitrary pick (fail closed). Kept as a
// database-level guard for rows that reach the adapter through another path.
export function dropConflictingPrices(records: PriceRecord[]): PriceRecord[] {
  const byKey = new Map<string, Set<number>>();
  for (const r of records) {
    const key = `${r.cardNumber}|${r.version}`;
    const set = byKey.get(key) ?? new Set();
    set.add(r.price);
    byKey.set(key, set);
  }
  return records.filter((r) => (byKey.get(`${r.cardNumber}|${r.version}`)?.size ?? 0) === 1);
}

// Pure raw-database → editor-shape adapter. Kept separate from the fetch/cache
// wrapper so the raw-database-to-PriceRecord boundary can be regression-tested
// directly against real ambiguous data (DIC-952).
export function adaptDatabase(rawCards: RawCard[]): CardDatabase {
  const byNumber = new Map<string, RawCard[]>();
  for (const raw of rawCards) {
    const list = byNumber.get(raw.cardNumber);
    if (list) list.push(raw);
    else byNumber.set(raw.cardNumber, [raw]);
  }
  const cards: DeckCard[] = [];
  const priceRecords: PriceRecord[] = [];
  for (const rows of byNumber.values()) {
    const adapted = adaptCardNumber(rows);
    cards.push(...adapted.cards);
    priceRecords.push(...adapted.priceRecords);
  }
  return {
    cards,
    priceRecords: dropConflictingPrices(priceRecords),
    facets: buildFacetIndex(rawCards),
    openingHandClasses: openingClasses(rawCards),
  };
}

// A root-relative fetch('/data/database.json') here is what left the packaged
// Android picker empty (DIC-1287): React Native has no page origin to resolve it
// against, so the request rejected and the editor fell back to an empty catalog.
// The loader is platform-split instead — see src/utils/staticData.ts.
export async function loadCardDatabase(): Promise<CardDatabase> {
  const revision = getCatalogRevision();
  if (cache?.revision === revision) return cache.db;
  if (inflight?.revision === revision) return inflight.promise;

  const promise = (async () => {
    const db = await loadDatabaseJson();
    const rawCards = Object.values(db.cards || {}) as RawCard[];
    const adapted = adaptDatabase(rawCards);
    cache = { revision, db: adapted };
    return adapted;
  })();
  inflight = { revision, promise };
  promise.catch(() => { if (inflight?.promise === promise) inflight = null; });

  return promise;
}
