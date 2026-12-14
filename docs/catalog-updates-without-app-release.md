# New cards without an App release

**Product requirement (owner, 2026-12-01):** when new cards come out, users must see them without updating the App. A new App version may only bring a newer *preloaded* catalog so the first load is faster. It must never be the way new cards reach users.

This applies to the website and to every installed Android/iOS build from v52 (1.0.0, versionCode 52) onward. It covers the card list, series names, search, card images and prices.

## How data reaches users

| Surface | Source of card data | Needs an App release? |
| --- | --- | --- |
| Web (`holohunter.dicoge.com`) | Fetched at runtime from `/data/database.json` and `/data/series-names.json` (`src/utils/staticData.web.ts`) | No |
| Native App | Bundled snapshot at start. On launch and on returning to the foreground it reads `/data/catalog/manifest.json` and, when the publish `sequence` is newer, downloads the two content-addressed assets, verifies bytes, SHA-256, schema and forbidden fields, then switches atomically (`src/services/catalog/catalogRepository.ts`, `catalogContract.ts`). Checks run at most once per 30 minutes, with exponential backoff from 2 minutes after a failure. | No |
| Card images | `officialImage` (absolute official-site URL) first, `localImage` second. The URL travels with the catalog, so a new card's image needs no release. | No |
| Prices | `sellPrice` / `prices[]` travel inside the same catalog asset. | No |

The native client keeps the previous good revision on disk. If the network or a download fails, if the bytes or hash do not match, if the schema is too new or a forbidden field is present, it keeps showing the last good catalog (or the bundled one). It never shows a partial catalog.

A new App version only replaces the bundled snapshot (`public/data/database.json`, `data/series-names.json`), which makes the very first launch, and offline launches before the first refresh, start from newer data.

## Rules for changes

- Do not move card, series, image or price data behind a code path that only a new build can update.
- `CLIENT_CATALOG_SCHEMA` / `minClientSchema` may only be raised together with a publisher that still serves the previous schema to existing installs. Otherwise every installed App freezes on its last good catalog.
- Keep new required fields optional in `validateCatalogDatabase` until all supported builds understand them. A field a released client rejects stops updates for that client.
- `scripts/fix-html.js` must keep publishing the manifest on every web deploy (`test:remote-catalog`, `test:native-guest-data`).

## Daily data pipeline

The daily data job (Hermes cron `80ada2c5a8c9`, 20:00 Asia/Taipei, retry slot at 22:00; launchd `com.dicoge.holohunter.data-only` as a backup trigger) runs `~/.hermes/huntercard-data/worker.py`. That runtime is deliberately outside `~/Documents`: iCloud "Desktop & Documents" evicts files there, and a background job cannot open an evicted file (`OSError [Errno 11]`). That broke every run from 2026-11-13 to 2026-11-29.

It runs these steps in order:
1. Official catalog → effects → official merge.
2. yuyu-tei sell prices: ordinary HTTP only; stops on denial or truncation, no bypass.
3. Buy prices: Torecolo public SEC buy list, then Fullahead (browser start retried up to 3 times). Both are ordinary access with an honest client; a failed source keeps its last verified values.
4. Exact-printing last-known retention; buy-history preservation.
5. Gates: official completeness, buy history, price regression, native parity, price-coverage reconciliation, series pages, native guest data, deployment freshness.
6. Commit data paths only → `bot/scrape/YYYY-MM-DD` PR.
7. Normal merge only after every required check passes on that exact head (never `--admin`).
8. Read back `dataObservedAt` from the production manifest.

Runs are mutually exclusive (one lock), retried at most three times a day, and logged under `~/.hermes/huntercard-data/runs/<day>/runtime.json` plus `state/history.jsonl`.

## Verifying a change

- Released build, not a new one: install the published v52 payload, start from its bundled catalog, then confirm it switches to the production catalog without a reinstall. The new cards must show in search, with image and price, and stay after a cold start with networking off.
- Web: the home page series list and search must show the new cards after the production deploy.
- Never put test cards on production, and never hand-write real prices.


### Brand-new cards awaiting Traditional Chinese review

The official sync checks authoritative printing identity, source image and original
effects before shipping. A missing reviewed Traditional Chinese field does not
stop the verified printing from appearing by card number. It gets visible
pending text and a matching per-printing marker in both web and native assets.
The workflow prints the affected card numbers for review; do not put pending
text into the translation inputs or invent a price. Reviewed entries in
`data/character-names-zh.json` and `data/effects-zh.json` replace the matching
pending fields on the next normal data publish. A bad source, missing official
printing or unmarked empty field still fails validation.

Official-sync recovery reports an old or unreachable production comparison
without blocking preparation of its replacement. Post-publish verification
must still check the public manifest and an already-installed app.
