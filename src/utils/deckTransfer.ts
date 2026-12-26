// Deck transfer format deliberately contains only deck name and slot identity.
// No account id, inventory, prices, session data or untrusted card images.
import { expandQrText } from './deckQr';
import { parseDeckLogCode, decklogUrl } from './deckLogCode';
export { parseDeckLogCode, decklogUrl } from './deckLogCode';
import type { DeckEntry, DeckCardRef, TournamentEvent } from '../types/tournament';
import { eligibleZone, normalizeVersion, type Deck, type DeckCard, type DeckZone, type PriceRecord } from './deckRules';
import {
  buildCatalogIndex, buildImportedDeck, evaluateImport,
  uniqueDeckName, UNRESOLVED_PRINTING, type ImportedDeckDraft,
} from './tournamentDeckImport';

const ZONES: DeckZone[] = ['oshi', 'main', 'yell'];
export const TRANSFER_SCHEMA = 'holohunter.deck.v1';
const MAX_INPUT = 32768;

export type DeckTransferErrorCode = 'INPUT' | 'DECKLOG' | 'CATALOG' | 'PRINTING' | 'ZONE' | 'DUPLICATE';
export class DeckTransferError extends Error {
  constructor(readonly code: DeckTransferErrorCode, message: string) { super(message); }
}

export interface DeckLogPayload {
  code: string;
  title: string;
  cards: DeckCardRef[];
}

// The backend supplies normalized public Deck Log card refs. Revalidate again
// against the user's current catalog before previewing, never trust prices or
// names from the network, and never claim a rarity grade proves a printing.
export function draftFromDeckLog(payload: DeckLogPayload, catalog: DeckCard[], prices: PriceRecord[], names: string[]): ImportedDeckDraft {
  const code = parseDeckLogCode(payload?.code);
  if (!code || code !== payload.code || !Array.isArray(payload.cards) || payload.cards.length > 100) {
    throw new DeckTransferError('DECKLOG', 'invalid decklog response');
  }
  const title = typeof payload.title === 'string' ? payload.title.trim().slice(0, 128) : '';
  const now = new Date().toISOString();
  const refs = payload.cards.map((c) => ({
    zone: c?.zone, cardNumber: c?.cardNumber, version: c?.version ?? null, count: c?.count,
    // Deliberately omit printingProven: Deck Log grades do not prove the exact
    // collectible printing used by the local price model.
  }));
  const deck: DeckEntry = {
    deckId: 'decklog:' + code, decklogCode: code, sourceUrl: decklogUrl(code),
    playerName: null, rank: null, rankLabel: null, archetypeId: null, archetypeLabel: null,
    oshi: null, colors: [], cards: refs, cardsVerified: true, coverage: 'partial', fetchedAt: now,
  };
  const event: TournamentEvent = {
    eventId: 'decklog:' + code, name: 'Deck Log', nameZh: null, date: null, region: null,
    entrants: null, format: null, sourceUrl: decklogUrl(code), sourceType: 'decklog',
    coverageNote: '', decks: [deck], fetchedAt: now,
  };
  const index = buildCatalogIndex(catalog);
  const gate = evaluateImport(deck, index);
  if (!gate.importable) throw new DeckTransferError('CATALOG', gate.reason);
  for (const ref of refs) {
    if (!index.get(ref.cardNumber)?.some((c) => eligibleZone(c) === ref.zone)) {
      throw new DeckTransferError('ZONE', ref.cardNumber);
    }
  }
  const draft = buildImportedDeck(event, deck, index, prices, names, now);
  if (!draft) throw new DeckTransferError('DECKLOG', 'could not build complete deck');
  return {
    ...draft,
    name: uniqueDeckName(title || 'Deck Log ' + code, names),
    origin: { ...draft.origin, kind: 'decklog' },
  };
}

export type PortableDraft = Omit<ImportedDeckDraft, 'origin'>;
interface PortableSlot {
  cardNumber: string;
  printing: string;
  qty: number;
  defaulted?: true;
  sourceVersion?: string;
}
interface PortableDeck {
  schema: typeof TRANSFER_SCHEMA;
  name: string;
  oshi: PortableSlot[];
  main: PortableSlot[];
  yell: PortableSlot[];
}
export function encodePortableDeck(deck: Deck): string {
  const slots = (zone: DeckZone): PortableSlot[] => deck[zone].map(({ card, qty }) => ({
    cardNumber: card.cardNumber, printing: card.unresolvedPrinting ? UNRESOLVED_PRINTING : card.printing,
    qty, ...(card.defaultedPrinting ? { defaulted: true as const } : {}),
    ...(card.sourceVersion ? { sourceVersion: card.sourceVersion } : {}),
  }));
  const portable: PortableDeck = {
    schema: TRANSFER_SCHEMA, name: deck.name,
    oshi: slots('oshi'), main: slots('main'), yell: slots('yell'),
  };
  return JSON.stringify(portable);
}

/** A portable deck may be an unfinished draft. Keep its exact quantities;
 * finalize/validation remains the editor's job, rather than hiding illegal
 * counts by silently truncating. Unreadable or unknown identities never create
 * partial decks. Rehydrate card metadata from the receiving device's catalog. */
export function decodePortableDeck(input: string, cards: DeckCard[], names: string[]): PortableDraft {
  let value: any;
  if (input.length > MAX_INPUT) throw new DeckTransferError('INPUT', 'too large');
  try { value = JSON.parse(expandQrText(input)); } catch { throw new DeckTransferError('INPUT', 'invalid json'); }
  if (!value || value.schema !== TRANSFER_SCHEMA || typeof value.name !== 'string'
      || !value.name.trim() || value.name.length > 128) {
    throw new DeckTransferError('INPUT', 'invalid deck format');
  }
  const index = buildCatalogIndex(cards);
  let defaultedPrintings = 0;
  let unresolvedPrintings = 0;
  const decoded = {} as Pick<PortableDraft, DeckZone>;
  for (const zone of ZONES) {
    const rows = value[zone];
    if (!Array.isArray(rows) || rows.length > 100) throw new DeckTransferError('INPUT', 'invalid slots');
    const seen = new Set<string>();
    decoded[zone] = rows.map((row: any) => {
      if (!row || typeof row.cardNumber !== 'string' || row.cardNumber.length > 40 || !row.cardNumber.trim()
          || typeof row.printing !== 'string' || !row.printing.trim() || row.printing.length > 128
          || !Number.isSafeInteger(row.qty) || row.qty < 1 || row.qty > 999
          || (row.defaulted !== undefined && row.defaulted !== true)
          || (row.sourceVersion !== undefined && (typeof row.sourceVersion !== 'string' || row.sourceVersion.length > 128))) {
        throw new DeckTransferError('INPUT', 'invalid slot');
      }
      const entries = index.get(row.cardNumber);
      if (!entries) throw new DeckTransferError('CATALOG', row.cardNumber);
      const eligible = entries.filter((c) => eligibleZone(c) === zone);
      if (!eligible.length) throw new DeckTransferError('ZONE', row.cardNumber);
      let card: DeckCard;
      if (row.printing === UNRESOLVED_PRINTING) {
        const rep = eligible.slice().sort((a, b) => a.id.localeCompare(b.id))[0]!;
        card = { ...rep, id: rep.cardNumber + '#' + UNRESOLVED_PRINTING, printing: UNRESOLVED_PRINTING,
          printingLabel: '', exactImageUrl: undefined, unresolvedPrinting: true };
        unresolvedPrintings++;
      } else {
        const exact = eligible.filter((c) => normalizeVersion(c.printing) === normalizeVersion(row.printing));
        if (exact.length !== 1) throw new DeckTransferError('PRINTING', row.cardNumber + ' · ' + row.printing);
        card = { ...exact[0]! };
        if (row.defaulted) { card.defaultedPrinting = true; defaultedPrintings++; }
      }
      if (row.sourceVersion) card.sourceVersion = row.sourceVersion;
      if (seen.has(card.id)) throw new DeckTransferError('DUPLICATE', card.cardNumber);
      seen.add(card.id);
      return { card, qty: row.qty };
    });
  }
  return { name: uniqueDeckName(value.name.trim(), names), ...decoded, defaultedPrintings, unresolvedPrintings };
}
