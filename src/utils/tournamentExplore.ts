import type { DeckEntry, MonthlyReport, TournamentEvent } from '../types/tournament';

export type PlacementFilter = 'all' | 'top8' | 'champion';
export interface TournamentFilters {
  query: string;
  source: string;
  placement: PlacementFilter;
}
export const NO_TOURNAMENT_FILTERS: TournamentFilters = { query: '', source: '', placement: 'all' };

export function filterTournamentReports(reports: MonthlyReport[], filters: TournamentFilters): MonthlyReport[] {
  const query = filters.query.trim().normalize('NFKC').toLowerCase();
  const includes = (...values: (string | null | undefined)[]) =>
    values.some((value) => value?.normalize('NFKC').toLowerCase().includes(query));
  return reports.map(report => ({
    ...report,
    events: report.events.flatMap(event => {
      if (filters.source && event.sourceType !== filters.source) return [];
      const eventMatches = !query || includes(event.name, event.nameZh, event.region, event.format, event.date);
      const decks = event.decks.filter(deck => {
        if (filters.placement === 'top8' && (deck.rank == null || deck.rank < 1 || deck.rank > 8)) return false;
        if (filters.placement === 'champion' && deck.rank !== 1) return false;
        return eventMatches || includes(deck.decklogCode, deck.playerName, deck.oshi, deck.archetypeLabel,
          ...deck.cards.map(card => card.cardNumber));
      });
      return decks.length ? [{ ...event, decks }] : [];
    }),
  }));
}

export function observedTournamentCoverage(events: readonly TournamentEvent[]) {
  const ranked = new Map<string, DeckEntry>();
  const verified = new Set<string>();
  const codes = new Set<string>();
  const sourceCounts = new Map<string, number>();
  let latestDate: string | null = null;
  const seenEvents = new Set<string>();
  for (const event of events) {
    if (!seenEvents.has(event.eventId)) {
      seenEvents.add(event.eventId);
      sourceCounts.set(event.sourceType, (sourceCounts.get(event.sourceType) || 0) + 1);
    }
    if (event.date && (!latestDate || event.date > latestDate)) latestDate = event.date;
    for (const deck of event.decks) {
      const code = deck.decklogCode?.toUpperCase();
      if (code) codes.add(code);
      if (deck.cardsVerified && deck.cards.length) verified.add(code || deck.deckId);
      if (deck.rank != null && deck.rank > 0) {
        ranked.set([event.eventId, deck.rank, deck.playerName || deck.deckId].join('|'), deck);
      }
    }
  }
  const byOshi = new Map<string | null, number>();
  for (const deck of ranked.values()) {
    byOshi.set(deck.oshi, (byOshi.get(deck.oshi) || 0) + 1);
  }
  return {
    latestDate, events: seenEvents.size, codes: codes.size, verified: verified.size, ranked: ranked.size,
    sources: [...sourceCounts.entries()],
    placementShare: [...byOshi.entries()].map(([oshi, count]) => ({
      oshi, count, share: ranked.size ? count / ranked.size : 0,
    })).sort((a,b) => b.count - a.count || (a.oshi || '').localeCompare(b.oshi || '')),
  };
}
