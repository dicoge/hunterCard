# Local recognition reference updates

- The app still recognizes on-device using a bundled reference gallery when offline. A photo is never included in the artwork index request.
- The optional `assets.artworkIndex` entry in `/data/catalog/manifest.json` names an immutable `/data/catalog/v1/art-index.<sha256>.json` asset. It contains only 12×16 publisher-derived RGB grids, card numbers and public reference identifiers. It contains no prices, user photos, account identifiers, or executable code.
- The publisher verifies canonical card/official image identity. Removed sources are omitted; invalid optional index data never prevents the ordinary canonical database publication. Existing clients ignore this optional manifest field.
- A new client refreshes the public reference asset in the background on scan entry, at most every 30 minutes, or when the canonical catalogue revision changes. SHA-256, byte size, fixed origin/path, schema, and minimum coverage are checked before replacing a previous gallery. Native keeps a verified app-private public-data cache for offline use. Failed downloads, malformed/older references, and explicit access denials leave previous or bundled recognition intact.
- The daily official sync prepares at most 12 canonical image references per pass, two requests at a time. Newly discovered exact printings (including variants of existing card numbers) are queued; unfinished refs survive catalog publication so the next bounded batch can continue. A source failure stops further requests in that run, backs off the failed reference, and still lets ordinary card/effect publication proceed. No raw images or user photos are committed.
- A reference is number evidence, not a printing confirmation. Multiple variants still require a user selection; an absent, same-art or unverified source does not inherit a sibling quote.

## Acceptance

`test-artwork-index-refresh.mjs` verifies publication compatibility, immutable hash/size, fixed GET-only public data fetch, tamper/old/cache/failure handling, and an actual publisher hBP10-001 OSR fixture that the previous index misses but a verified remote index makes readable in the same running matcher without reinstall. `test-artwork-refresh-selection.py` verifies bounded new/queued exact source selection, stale-source exclusion, retry backoff and queue survival. The source fixture is downsampled official art, not a user's photo.

The current bundled reference gallery is still incomplete. Missing or ambiguous art remains eligible for number OCR, manual selection or explicitly consented cloud fallback. Visual coverage improves independently via bounded daily publication rather than forcing an APK replacement.
