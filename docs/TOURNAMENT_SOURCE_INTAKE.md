# HoloHunter tournament reporting: official-source intake and coverage

## Verified snapshot (2026-12-26)

Partial observed sample, not a complete metagame database. No competitor data was copied. No win rate is computed.

- [Dec 24 Shiga Bloom Cup](https://www.bushi-navi.com/event/result/1862663), 9 actual entrants, ranks 1–8. Official visible Deck Log links for ranks 1–3: 1VKAME, 231SNC, 1H1NDA. Other five ranks are metadata-only.
- [Dec 24 Osaka Bloom Cup](https://www.bushi-navi.com/event/result/1852659), 24 actual entrants, ranks 1–8, metadata-only.
- [Dec 23 Hamamatsu Bloom Cup](https://www.bushi-navi.com/event/result/1845470), 16 actual entrants, ranks 1–8, metadata-only.
- [WGP26-27 Tokyo official column vol.18](https://hololive-official-cardgame.com/news/post/deck-showcase_vol-18/), November 23 competition; Dec 4 publication. Individual and trio results are separate event records. QTS6U, 1ZP888 (individual); 1D6JF2, 13QKA8, BEBEC (trio). Exact placements and per-format entrant counts are not published in article. About 3,400 aggregate people are mentioned across both formats and not allocated to either event.
- All eight newly inspected public Deck Log card tables reconcile to 1 oshi / 50 main / 20 yell and official catalog membership. When the same card appears in distinct verified artworks with differing rarity, card-number count is consolidated and rarity left null, never mapped to a collectible print.

Overall corpus: 10 event records, 38 observed decks/placement rows, 17 full card tables, 29 ranked observations. December: 3 events, 24 published ranked observations, 3 distinct codes/verified tables. The three December events do not represent all tournaments. Observed rank share uses published placement rows, while verified adoption uses deduplicated full deck tables. Metadata-only rows do not enter the full-table adoption denominator.

## Maintaining the data without an unreliable or unauthorized API

The [public official results list](https://www.bushi-navi.com/event/result/list?game_title_id[]=10&limit=10&offset=0) was accessible without sign-in. The direct API host result list and detail both returned HTTP 404 during verification. This release does not ship a purportedly working automated bulk crawler. Use the normal public pages, only observable published metadata/links; avoid credentials, profile IDs, CAPTCHA bypass, hidden data, or personal details beyond published player display alias. Review current source terms before introducing an unattended crawler.

1. Select hololive OFFICIAL CARD GAME in the public results search. Open the official result detail. Record canonical numeric event ID/URL, actual date, official name, region, format, actual entrants or null, and published placements. For each visible rank optionally open Deck Log via result modal; copy only a code that appears in the public link. Leave missing code/oshi null.
2. Transcribe JSON using the example below. Run dry-run then intake. Validates exact source URL/date/placement/code, rejects conflicting observations and retains previous verified cards and omitted old placements. It does not accept prefilled card lists.

    {"eventId":"1862663","sourceUrl":"https://www.bushi-navi.com/event/result/1862663","date":"2026-12-24","name":"ブルームカップ「白銀ノエル」 / CREATIVE STYLE","region":"滋賀","format":"Standard","entrants":9,"rows":[{"rank":1,"oshi":"常闇トワ","decklogCode":"1VKAME","playerName":"だだ"}]}

    node scripts/intake-bushi-navi-event.mjs verified-result.json --dry-run
    node scripts/intake-bushi-navi-event.mjs verified-result.json
    npm run collect:tournaments -- --live --skip-discovery
    npm run analyze:tournaments

3. Existing bounded, paced public Deck Log collector validates exact catalog membership and 1/50/20 composition. New full lists only marked verified on valid schema/totals; missing/invalid data stays explicit. HTTP/auth/rate-limit errors do not bypass access controls. Review collector alerts and git changes; run tournament tests and verify the actual site before publishing. No competitor scraping or unattended publishing from intake.
4. Existing WordPress official-column freshness probe continues to flag uncurated newer content for review independently of Bushi-Navi dates. Explicitly reviewed noncompetition vol.17/19 and Dec producer letter are excluded. New posts require checking whether actual tournament results were published; product recipes are not tournament evidence.
5. Repeat for recent events, prioritize attaching publicly visible Deck Log codes to existing verified ranked observations. Complete coverage requires dependable authorized bulk data source, not merely seeding more records. A failed network check or missing record must never be reported as daily refresh success.

## Verification

- node --experimental-strip-types --import ./scripts/register-ts.mjs scripts/test-tournament-explore.mjs: source standings, exact dates/counts/codes, unique placements, source filtering, separate denominators, intake rejects unsupported source or conflicting rank, mixed-art proof.
- npm run test:tournament-pen-parity: real committed data via native-web renderer, recent source filter, observed share AZKi 3/24, actual 71-card deck drill-down, champion filter 3 ranked / 1 verified. Integration preview/production release remains a separate end-to-end gate.
