import { buildSourcePrintings, canonicalPrinting, normalizePrinting, printingFromLabel, type SourceListing } from './printingIdentity';

/** Only the publisher's known card-list assets count as official artwork. */
export function isOfficialCardImage(value: unknown): value is string {
  return typeof value === 'string' && /^https:\/\/hololive-official-cardgame\.com\/wp-content\/images\/cardlist\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.(?:png|jpe?g|webp)$/i.test(value);
}

type PrintingImageRow = {
  officialImage?: string;
  yuyuName?: string;
  yuyuImage?: string;
  sellPrice?: number | null;
  prices?: readonly SourceListing[];
};

/** Exact shop listing → its own publisher image. Never use rarity, card number,
 * representative art, or a sibling's price as proof. A shop's thumbnail stays
 * untouched in the price record: only the separate display projection changes.
 * Conflicting shop art or competing official images fail closed. */
export function officialPrintingImages(rows: readonly PrintingImageRow[]): Record<string, string> {
  const listings = rows.flatMap(row => row.prices ?? []);
  const result: Record<string, string> = Object.create(null);
  for (const printing of buildSourcePrintings(listings)) {
    if (printing.imageAmbiguous || !printing.imageUrl) continue;
    const relevant = listings.filter(p => p && printingFromLabel((p.name ?? '').trim()) === printing.printing && p.imageUrl);
    const images = new Set<string>();
    let unmatched = false;
    for (const listing of relevant) {
      const proven = rows.filter(row => isOfficialCardImage(row.officialImage)
        && !!row.yuyuImage && row.yuyuImage === listing.imageUrl
        && row.yuyuName === listing.name && row.sellPrice === listing.sellPrice
        && typeof listing.sellPrice === 'number' && listing.sellPrice > 0
        && row.prices?.some(p => p && p.imageUrl === listing.imageUrl && p.name === listing.name && p.sellPrice === listing.sellPrice));
      if (proven.length === 0) { unmatched = true; break; }
      for (const row of proven) images.add(row.officialImage!);
    }
    if (!unmatched && images.size === 1) result[printing.printing] = [...images][0];
  }
  return result;
}

/** Saved deck cards can contain old thumbnails or representative art. Resolve
 * display-only artwork against the current exact catalog identity, never the
 * saved card's generic image. Unknown or ambiguous identities show a placeholder. */
export type DeckArtworkCard = { cardNumber: string; printing: string; exactImageUrl?: string; unresolvedPrinting?: boolean };
export type DeckArtworkResolver = (card?: DeckArtworkCard) => string | undefined;
export function buildDeckArtworkResolver(cards: readonly DeckArtworkCard[] = []): DeckArtworkResolver {
  const key = (card: DeckArtworkCard) => `${card.cardNumber}|${canonicalPrinting(normalizePrinting(card.printing))}`;
  const index = new Map<string, string | undefined>();
  for (const card of cards) {
    const k = key(card);
    const art = !card.unresolvedPrinting && isOfficialCardImage(card.exactImageUrl) ? card.exactImageUrl : undefined;
    if (index.has(k) && index.get(k) !== art) index.set(k, undefined);
    else if (!index.has(k)) index.set(k, art);
  }
  return card => card && !card.unresolvedPrinting && card.printing ? index.get(key(card)) : undefined;
}
