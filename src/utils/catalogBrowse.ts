import { normalizeCardIdentity, resolveCardColorsWithNestedFallback } from './cardNormalization';
import type { CardRecord, DatabaseSchema } from './canonicalCardRecord';
import people from '../../data/yt-members.json';

/** Search is local, using the same committed catalog and translation as CardDetail. */
const normalize = (value: unknown) => typeof value === 'string'
  ? value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
  : '';
const compact = (value: string) => value.replace(/[\s・·･.]/g, '');
const memberAliases = new Map<string, string[]>();
for (const person of people.members) {
  const names = [person.name, person.nameJp, person.nameZh].filter((value): value is string => !!value);
  for (const name of names) memberAliases.set(compact(normalize(name)), names);
}
const COLOR_NAMES: Record<string, string[]> = {
  white: ['白', '白色'], blue: ['藍', '藍色', '青', '青色'], green: ['綠', '綠色', '緑'],
  red: ['紅', '紅色', '赤'], purple: ['紫', '紫色'], yellow: ['黃', '黄色', '黃色', '黄'],
  colorless: ['無色', '◇'],
};
const CATEGORY_NAMES: Record<string, string[]> = {
  oshi: ['主推', '主推卡', '推し', '推しホロメン'], holomen: ['成員', '成員卡', 'ホロメン'],
  support: ['支援', '支援卡', 'サポート'], mascot: ['吉祥物', 'マスコット'],
  yell: ['聲援', '應援', '能量', 'エール', 'energy'],
};

const supportPatterns = [
  ['item', /item|アイテム|道具/i], ['event', /event|イベント|事件/i],
  ['tool', /tool|ツール|工具/i], ['mascot', /mascot|マスコット|吉祥物/i],
  ['fan', /fan|ファン|粉絲/i], ['staff', /staff|スタッフ|工作人員/i],
] as const;
const SUPPORT_NAMES: Record<string, string[]> = {
  item: ['道具', 'アイテム'], event: ['事件', 'イベント'], tool: ['工具', 'ツール'],
  mascot: ['吉祥物', 'マスコット'], fan: ['粉絲', 'ファン'], staff: ['工作人員', 'スタッフ'],
  limited: ['LIMITED', '限量'],
};

export const facetKeys = ['colors', 'series', 'rarities', 'categories', 'stages', 'supportTypes', 'effectTypes'] as const;
export type FacetKey = typeof facetKeys[number];
export type CatalogBrowseFilters = Partial<Record<FacetKey, ReadonlySet<string>>> & { srPlus?: boolean };
export type CatalogFacetOptions = Record<FacetKey, string[]>;
const SR_PLUS_RARITIES = new Set(['SR', 'OSR', 'UR', 'OUR', 'SEC', 'SY', 'SP', 'P']);

type BrowseRow = { row: CardRecord; facets: CatalogFacetOptions; text: string; names: string[] };
const indexes = new WeakMap<DatabaseSchema, BrowseRow[]>();
function stringLeaves(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringLeaves);
  if (value && typeof value === 'object') return Object.values(value).flatMap(stringLeaves);
  return [];
}
function rowIndex(row: CardRecord): BrowseRow {
  const identity = normalizeCardIdentity(row);
  const sourceTypes = [row.type, row.skillsJp?.cardType, row.skillsZh?.cardType].filter(Boolean).join(' ');
  const supportTypes: string[] = supportPatterns.filter(([, re]) => re.test(sourceTypes)).map(([key]) => key);
  if (/limited/i.test(sourceTypes)) supportTypes.push('limited');
  // Only actual structured effect sections are facets. The card merely
  // mentioning an effect in its rules text does not acquire that effect.
  const skillSources = [row.skillsJp, row.skillsZh].filter(Boolean);
  const effectTypes = ['stageSkill', 'oshiSkill', 'spOshiSkill', 'arts', 'keywords', 'abilityText'].filter((key) =>
    skillSources.some((skills) => {
      const value = skills[key];
      return Array.isArray(value) ? value.length > 0 : !!value;
    }));
  const colors = resolveCardColorsWithNestedFallback(row);
  const facets: CatalogFacetOptions = {
    colors, series: [...new Set([row.sourceProduct, row.series].filter((s): s is string => !!s))],
    rarities: row.rarity ? [row.rarity.toUpperCase()] : [],
    categories: identity.category === 'mascot' ? ['support', 'mascot'] : identity.category ? [identity.category] : [], stages: identity.stage ? [identity.stage] : [],
    supportTypes, effectTypes,
  };
  const names = [row.name, row.nameZh, row.skillsJp?.name, row.skillsZh?.name, row.artwork?.characterJp, row.artwork?.characterZh, row.artwork?.characterEn]
    .filter((name): name is string => typeof name === 'string' && !!name);
  const expandedNames = [...new Set(names.flatMap((name) => [name, ...(memberAliases.get(compact(normalize(name))) ?? [])]))];
  const nameFields = expandedNames.flatMap((name) => [normalize(name), compact(normalize(name))]);
  const text = [
    row.cardNumber || row.id, row.series, row.sourceProduct, row.type, row.rarity, row.color,
    identity.stageLabel, ...facets.categories.flatMap((key) => [key, ...(CATEGORY_NAMES[key] ?? [])]),
    ...colors.flatMap((key) => [key, ...(COLOR_NAMES[key] ?? [])]),
    ...supportTypes.flatMap((key) => [key, ...(SUPPORT_NAMES[key] ?? [])]),
    ...stringLeaves(row.skillsJp), ...stringLeaves(row.skillsZh), ...stringLeaves(row.effects),
    row.arts, row.artwork?.series, row.artwork?.campaignJp, row.artwork?.campaignZh, ...nameFields,
  ].map(normalize).filter(Boolean).join('\n');
  return { row, facets, text, names: nameFields };
}
function getIndex(database: DatabaseSchema) {
  let index = indexes.get(database);
  if (!index) {
    index = Object.values(database.cards ?? {}).map(rowIndex);
    indexes.set(database, index);
  }
  return index;
}

function matchesQuery(entry: BrowseRow, raw: string) {
  const query = normalize(raw);
  if (!query) return true;
  const number = normalize(entry.row.cardNumber || entry.row.id);
  // Whole card-number input is an exact identity, not a substring of an
  // ability that merely references another card.
  const cardNumber = query.match(/^([a-z]+\d+)[\s-]?(\d{3})$/);
  if (cardNumber) return number.replace(/-/g, '') === cardNumber[1] + cardNumber[2];
  if (/^h[a-z]{1,12}\d+[a-z0-9]*$|^hpr$/i.test(query)) {
    return entry.facets.series.some((series) => normalize(series) === query) || number.startsWith(query + '-');
  }
  const compactQuery = compact(query);
  if (entry.text.includes(query) || (compactQuery && entry.names.some((name) => name.includes(compactQuery)))) return true;
  return query.split(/\s+/).every((token) => entry.text.includes(token));
}

// A member-name query should show that member first, then other cards whose
// effects mention that name. This doesn't discard useful cross-card matches.
export function catalogNameRank(row: CardRecord, raw: string): number {
  const query = compact(normalize(raw));
  if (!query) return 1;
  const names = [row.name, row.nameZh, row.skillsJp?.name, row.skillsZh?.name, row.artwork?.characterJp, row.artwork?.characterZh, row.artwork?.characterEn]
    .filter((name): name is string => typeof name === 'string' && !!name);
  const aliases = names.flatMap((name) => [name, ...(memberAliases.get(compact(normalize(name))) ?? [])])
    .map((name) => compact(normalize(name)));
  if (aliases.includes(query)) return 0;
  return aliases.some((name) => name.includes(query)) ? 1 : 2;
}

export function matchedCatalogRows(database: DatabaseSchema, query: string, filters: CatalogBrowseFilters = {}): CardRecord[] {
  return getIndex(database).filter((entry) => matchesQuery(entry, query)
    && (!filters.srPlus || entry.facets.rarities.some((r) => SR_PLUS_RARITIES.has(r)))
    && facetKeys.every((key) => !filters[key]?.size || entry.facets[key].some((value) => filters[key]!.has(value))))
    .map(({ row }) => row);
}

export function catalogFacetOptions(database: DatabaseSchema, query: string): CatalogFacetOptions {
  const options = Object.fromEntries(facetKeys.map((key) => [key, new Set<string>()])) as Record<FacetKey, Set<string>>;
  for (const entry of getIndex(database)) {
    if (!matchesQuery(entry, query)) continue;
    for (const key of facetKeys) for (const value of entry.facets[key]) options[key].add(value);
  }
  return Object.fromEntries(facetKeys.map((key) => [key, [...options[key]].sort()])) as CatalogFacetOptions;
}
