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
4. Existing WordPress official-column freshness probe continues to flag uncurated newer content for review independently of Bushi-Navi dates. Verified noncompetition vol.13/14/19 and Sep/Dec producer letters are excluded. Vol.17 showcases actual Bloom Cup winners but should not be treated as standalone event(s) until each actual result date and organizer are independently verified; it stays an explicit manual-source backlog item. New posts require checking whether actual tournament results were published; product recipes are not tournament evidence.
5. Repeat for recent events, prioritize attaching publicly visible Deck Log codes to existing verified ranked observations. Complete coverage requires dependable authorized bulk data source, not merely seeding more records. A failed network check or missing record must never be reported as daily refresh success.

## Verification

- node --experimental-strip-types --import ./scripts/register-ts.mjs scripts/test-tournament-explore.mjs: source standings, exact dates/counts/codes, unique placements, source filtering, separate denominators, intake rejects unsupported source or conflicting rank, mixed-art proof.
- npm run test:tournament-pen-parity: real committed data via native-web renderer, recent source filter, observed share AZKi 3/24, actual 71-card deck drill-down, champion filter 3 ranked / 1 verified. Integration preview/production release remains a separate end-to-end gate.

## 2026-12-26 primary-source expansion

The competitor is a discovery lead only. Its displayed 93 events/744 places for a rolling 30-day window counts Japanese official events with at least 16 players; it is **not** our dataset, not imported, and not a denominator for our results.

Independent public original sources:

| Source | Facts collected |
|---|---|
| https://hololive-official-cardgame.com/news/post/42/ | WGP25-26 Aichi Feb 8: six individual champion links, five champion-team member links |
| https://hololive-official-cardgame.com/news/post/56/ and https://hololive-official-cardgame.com/news/post/59/ | WGP25-26 Fukuoka May 10: ten winner decks plus three original showcased decks (one runner-up); same event IDs, two formats |
| https://hololive-official-cardgame.com/news_detail/deck-showcase_vol-12/ | Grand Stage Osaka Aug 29–30: three featured decks, two formats, exact per-format event date not established |
| https://hololive-official-cardgame.com/news_detail/deck-showcase_vol-16/ | Hiroshima Oct 31: official 280 teams/840 players and six final-round decks; no invented placements |
| https://hololive-official-cardgame.com/news_detail/report_wgp26-27_tokyo/ | Tokyo Nov 23: six individual champions, nine winning-team member decks; one matches existing code 13QKA8, no duplicate |
| https://www.bushi-navi.com/event/result/1848697 | Dec 26 Iwate, 22 entrants, eight published ranks; public winner link QQZXJ |
| https://www.bushi-navi.com/event/result/1854877 | Dec 26 Aichi, 28 entrants, eight ranks |
| https://www.bushi-navi.com/event/result/1850366 | Dec 26 Kyoto, 21 entrants, eight ranks |
| https://www.bushi-navi.com/event/result/1847144 | Dec 26 Osaka, 33 entrants, eight ranks |

21 event records (distinct event/format), 117 published deck/placement records, 99 ranked deck observations, 65 unique exact verified 1/50/20 deck lists. December 7 store events / 56 placements / 4 verified full deck lists; six events have ≥16 entrants, yielding 48 rank observations. The original set of 10 event records and 17 full verified lists remains included. Team-member decks are records within one team-format event, not separate events. These are partial observed samples, not overall meta usage or true match win rate.

Each new public deck reference was directly validated in Deck Log, never taken from a competitor collection. The adapter derives a missing Oshi name only from the public Oshi zone of a fully verified deck. Unknown card lists remain unknown. Duplicate same-event source posts merge before monthly replacement (regression-tested). No member/profile ID was ingested.

Future source route: the daily collector checks the publisher's official news freshness and existing public deck references, regenerates analytics on success, and stops the source batch on terminal auth/limit denial. First-party event result pages can be reviewed in the browser for their factual metadata and public code links, or imported through the existing validated intake. [Bushi Navi terms](https://www.bushi-navi.com/tos), Articles 7–8, restrict unapproved use and tools. A bulk automatic collector for its standings needs an expressly authorized data feed/reuse path; do not guess its API, reverse engineer, scrape competitor files, or claim coverage is complete. Before enabling such a source, obtain explicit source permission or a supported feed. Direct links/limited factual references are not a substitute for bulk permission. The ongoing source review should look for missing dates and the actual upstream records rather than waiting for the next major tournament column.

Actual official WordPress feed check 2026-12-26: 10 published entries accessible; vol.12/15/16/18 already mapped, vol.13/14/19 were product/pre-event sample lists, and both producer letters contain no individual event placements. Vol.17 (https://hololive-official-cardgame.com/news_detail/deck-showcase_vol-17/) identifies Bloom Cup winners but not individual store event dates/IDs; review it against actual official results, and never make up an event or double count a winner. These exact entries are reviewed exclusions from automated stub generation, not general exclusion of future tournament reports.

## Follow-up same-day recent-season backfill

Six directly reviewed Bushi Navi public shop results for Dec 20–22: all 16+ actual contestants and eight published positions each. No public member IDs or competitor records stored.

- https://www.bushi-navi.com/event/result/1870829 — Dec22 Tokyo Akihabara, 32 entrants; champion code 12JRMJ.
- https://www.bushi-navi.com/event/result/1845409 — Dec22 Sapporo, 24 entrants; champion 1V89H2.
- https://www.bushi-navi.com/event/result/1858004 — Dec21 Kashiwa, 19 entrants; champion 2A0K1S.
- https://www.bushi-navi.com/event/result/1854947 — Dec21 Ebina, 24 entrants; champion 15CQ5N.
- https://www.bushi-navi.com/event/result/1844278 — Dec21 Kyoto, 22 entrants; champion USW9N.
- https://www.bushi-navi.com/event/result/1852286 — Dec20 Mito, 18 entrants; no independently opened Deck Log code retained, so card table remains unknown.

The five codes above were independently fetched and validated from the public Deck Log, each 1/50/20. After this increment: 27 event/format records, 165 observed records, 147 published ranks, 70 unique complete deck lists. December: 13 store events, 104 ranks, 9 complete decks; 12 events are 16+ entrants with 96 published ranks and six known complete card tables. These are still partial source coverage; no wholesale data scraping.
