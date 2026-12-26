import { buildPrintingVersions, provenanceFromRow } from './printingQuotes';
import { normalizePrinting, printingFromLabel, type SourceListing } from './printingIdentity';

/** Stable identity for a publisher's physical version, independent of whether
 * a merchant has priced it. Keep product and rarity so an unproven lookalike
 * in a different product never shares ownership or a price. Known aggregate
 * aliases are collapsed by the same proof used by the scan picker. */
export interface OfficialDeckRow {
  id: string; cardNumber: string; rarity?: string; series?: string;
  sourceProduct?: string; officialImage?: string; name?: string; nameZh?: string;
  yuyuImage?: string; yuyuName?: string; sellPrice?: number | null;
  prices?: SourceListing[]; physicalPrinting?: string;
}
const PUBLISHER_ART = /^https:\/\/hololive-official-cardgame\.com\/wp-content\/images\/cardlist\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.(?:png|jpe?g)$/i;
const PREMIUM = new Set(['P','S','SR','UR','SEC','OUR','SY','HR']);
export function officialDeckToken(row: OfficialDeckRow): string {
  const path = (row.officialImage || '').replace(/^https:\/\/hololive-official-cardgame\.com\/wp-content\/images\/cardlist\//i, '');
  const rarity = normalizePrinting(row.rarity || 'UNKNOWN');
  return normalizePrinting(`${PREMIUM.has(rarity) ? 'PARALLEL/' : ''}OFFICIAL/${row.sourceProduct || row.series || 'UNKNOWN'}/${rarity}/${path}/${row.id}`);
}
export function officialDeckGroups<R extends OfficialDeckRow>(rows: R[]) {
  const versions = buildPrintingVersions(rows.filter(r=>PUBLISHER_ART.test(r.officialImage || '')).map(row=>({
    ...row, cardNumber:row.cardNumber, artIdentity:row.officialImage, provenance:provenanceFromRow(row),
  })));
  return versions.map(v=>{
    const matches=v.members.flatMap(row=>(row.prices || []).filter(p=>!!row.yuyuImage && p.imageUrl===row.yuyuImage && p.name===row.yuyuName && typeof p.sellPrice==='number'&&p.sellPrice>0&&p.sellPrice===row.sellPrice));
    const exactTokens=[...new Set(matches.map(p=>printingFromLabel(p.name||'')))];
    return { primary:v.primary, members:v.members, token:officialDeckToken(v.primary), exactTokens, hasListing:v.members.some(r=>(r.prices?.length??0)>0), hasAnyQuote:v.members.some(r=> typeof r.sellPrice==='number'&&r.sellPrice>0 || r.prices?.some(p=>typeof p.sellPrice==='number'&&p.sellPrice>0)) };
  });
}
