// Read-only public Deck Log view proxy. The only outbound target is
// Bushiroad's existing view API; never proxy a caller-supplied URL or cookies.
import { cardsFromDecklog, decklogArtSlotGroups, provenArtSlotFailure, duplicateSlotsWithinZone, HOCG_DECKLOG_GAME_TITLE_ID, validateDeckTotals, type DecklogApiDeck } from '../src/utils/tournamentReport';
import { parseDeckLogCode, decklogUrl } from '../src/utils/deckLogCode';
import { toNodeHandler } from './_lib/node-adapter';

// Use the existing Node adapter for the upstream read-only POST. The Edge
// deployment returned UPSTREAM 502 for a public code that the direct origin
// returned with HTTP 200; Node also allows the explicit zero-length body.
export const config = { runtime: 'nodejs' };
const headers = { 'Cache-Control': 'no-store' };
const failure = (error: string, status: number) => Response.json({ error }, { status, headers });
const ORIGIN = 'https://decklog.bushiroad.com';

export async function webHandler(req: Request): Promise<Response> {
  if (req.method !== 'GET') return failure('METHOD', 405);
  const input = new URL(req.url).searchParams.get('code') ?? '';
  const code = parseDeckLogCode(input);
  if (!code || code !== input) return failure('INVALID_CODE', 400);
  try {
    const res = await fetch(ORIGIN + '/system/app/api/view/' + encodeURIComponent(code), {
      method: 'POST', body: '', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded',
        Origin: ORIGIN, Referer: decklogUrl(code), 'X-Requested-With': 'XMLHttpRequest' },
    });
    if (res.status === 429) return failure('RATE_LIMITED', 429);
    if (res.status === 404) return failure('NOT_FOUND', 404);
    if (!res.ok) { console.warn('[decklog] upstream HTTP', res.status); return failure('UPSTREAM', 502); }
    const length = Number(res.headers.get('content-length') ?? 0);
    if (length > 512000) return failure('INVALID_DECK', 422);
    const body = await res.text();
    if (body.length > 512000) return failure('INVALID_DECK', 422);
    const raw = JSON.parse(body) as DecklogApiDeck;
    if (!raw || raw.deck_id !== code || raw.game_title_id !== HOCG_DECKLOG_GAME_TITLE_ID ||
      !Array.isArray(raw.p_list) || !Array.isArray(raw.list) || !Array.isArray(raw.sub_list) ||
      raw.p_list.length + raw.list.length + raw.sub_list.length > 100) return failure('INVALID_DECK', 422);
    let cards;
    try { cards = cardsFromDecklog(raw, { allowMixedPublishedArtSlots: true }); } catch { return failure('INVALID_DECK', 422); }
    if (!validateDeckTotals(cards).ok || duplicateSlotsWithinZone(cards).length > 0 ||
      cards.some((c) => !/^[A-Za-z0-9]+-[A-Za-z0-9]+$/.test(c.cardNumber) || c.cardNumber.length > 40)) {
      return failure('INVALID_DECK', 422);
    }
    // Distinct published art IDs and matching art paths prove separate copies,
    // but local listing identities are not the Deck Log art IDs. Keep actual
    // grade quantities as provenance, never mark them as exact-priced printings.
    for (const group of decklogArtSlotGroups(raw)) {
      if (provenArtSlotFailure(group.cardNumber, group.rows, true) !== null) continue;
      const grades = new Map<string,number>();
      for (const row of group.rows) if (row.version) grades.set(row.version, (grades.get(row.version) ?? 0) + row.count);
      if (grades.size < 2) continue;
      const source = [...grades].map(([grade,count]) => grade + ' ×' + count).join(' / ');
      const ref = cards.find(c => c.zone === group.zone && c.cardNumber === group.cardNumber);
      if (ref && source.length <= 128) ref.version = source;
    }
    // Only the normalized public card refs and bounded title survive; never
    // forward upstream owner, memo, cookies or other private metadata.
    return Response.json({ code, title: (typeof raw.title === 'string' ? raw.title : '')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').slice(0, 128), cards },
    { headers: { 'Cache-Control': 'public, max-age=60, s-maxage=300' } });
  } catch (error) {
    console.warn('[decklog] upstream fetch/parse failed', error instanceof Error ? error.name : 'unknown');
    return failure('UPSTREAM', 502);
  }
}

export default toNodeHandler(webHandler);
