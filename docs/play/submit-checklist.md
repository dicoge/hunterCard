# Play Console submit checklist

Use the current Play Console and EAS build records as the source of truth. The account setup and original closed-testing procedure below are historical; completing them does not prove a particular production release is published.

## Release update gate (Google Play requirements, February 15, 2027)

- [ ] Start from the reviewed source SHA that includes the prior shipped scanner/search fixes; do not regress a previously accepted release by building from an older branch. Check the remote versionCode and Play App Bundle Explorer before assigning the next versionCode.
- [ ] `npm ci`, TypeScript, CI, `npm run test:release-apk-prebuild-effective`, `npm run test:play-manifest`, and `npm run test:privacy-disclosure` pass. The prebuild gate verifies that the store AAB has R8/minification and resource shrinking enabled, uses `proguard-android-optimize.txt`, retains all Play ABIs, and removes the Android portrait lock. Do not use a DEBUG-ONLY APK as release evidence.
- [ ] Build a signed release AAB with the production profile **without automatic submission**. Verify SHA, package, signer, target SDK, 16 KB support, merged permissions and manifest; keep the R8 mapping file with the release.
- [ ] Run Android tooling's `android analyze <bundle>.aab` and compare to Play Console App Bundle Explorer. For an app with over 10 MB uncompressed DEX, verify each applicable optimization, shrinking and obfuscation score is at least 25%. An Expo property or smaller APK alone is not proof of this. Do not weaken valuable native-module keep rules without testing the release artifact.
- [ ] Release-build real-device QA: Google login, logout, account deletion, manual shutter, held-card auto scan (no double upload), gallery import, search and re-search, collection/deck, cold start and background/foreground transitions. Test Android 15/16 gesture and three-button navigation, cutouts, tablets/foldables, short landscape and resized windows, including camera overlay and image-crop mapping. Check both MainActivity and the merged ML Kit barcode activity on the signed artifact.
- [ ] Review Android Vitals rolling P90 RSS/swap and bitmap metrics by RAM tier; profile repeated image captures and backgrounding on a real device until there is sufficient telemetry. Missing metrics are unknown, not a pass. Review remaining deprecated API warnings in the actual bundle; SDK-managed native modules can require a separate tested Expo upgrade.
- [ ] Only after these gates, the owner's explicit release decision, and any applicable review approval, submit/promote the exact tested AAB. Never withdraw an existing review or release a replacement merely to clear a warning.

References: [December 9, 2026 Google Play announcement](https://support.google.com/googleplay/android-developer/answer/19029379), [DEX optimization](https://developer.android.com/google/play/vitals/code-optimization), [memory thresholds](https://support.google.com/googleplay/android-developer/answer/18852573), [Android 16 adaptive layouts](https://developer.android.com/about/versions/16/behavior-changes-16).

## Original first-upload checklist

## A. Account prerequisites — OWNER ONLY

None of these can be completed or verified from this repo. All of them block the first
upload.

- [ ] Google Play Developer account active, registration fee paid.
- [ ] **Identity verification complete** (personal accounts: government ID; organisation
      accounts: D-U-N-S number and organisation verification). Play blocks publishing
      until this clears, and it can take days.
- [ ] Developer account **account type and creation date** recorded — this decides whether
      the 12-tester / 14-day closed testing requirement applies. See `testing-plan.md`.
- [ ] Public **developer name**, and the contact email, website and physical address that
      Play displays on the store listing.
- [ ] Payments profile — required even for a free app if you ever intend to monetise.
      Not required to ship a free app with no billing, which is this app's current state.
- [ ] 2-Step Verification enabled on the developer Google account.
- [ ] Play Console app record created with package name `com.dicoge.holohunter`.
      **This is irreversible** — the package name cannot be changed afterwards.
- [ ] Play App Signing enrolment decision made. Use EAS-managed release signing with Play
      App Signing; do not generate a second keystore.

## B. Build the artifact

Blocked until DIC-1245 (PR #162) merges to `main`. Building from anything else reships the
old API origin that got build 6 rejected.

- [ ] PR #162 merged to `main`.
- [ ] Branch is `main` at the merge commit; working tree clean.
- [ ] `npm ci`
- [ ] `npm run test:play-manifest` passes.
- [ ] `npm run test:privacy-disclosure` passes.
- [ ] Build: `npx eas build --platform android --profile production`
      — `eas.json` resolves this to `buildType: app-bundle`, `distribution: store`,
      `credentialsSource: remote`, `autoIncrement: true`.
- [ ] Confirm the build finished and produced a `.aab`.

The first-upload checklist originally recorded versionCode 6; that value is historical. Use the current Play/EAS records and a new versionCode greater than every uploaded build.

## C. Verify the artifact before uploading

Static verification, all runnable locally:

- [ ] `scripts/ci/play-artifact-permissions-verify.sh --profile store-mvp path/to/app.aab`
      passes. Requires `bundletool` for an `.aab` (`brew install bundletool`). The Play AAB
      is the store-mvp profile; the same script accepts `--profile full` for internal APKs.
- [ ] Package name is `com.dicoge.holohunter`.
- [ ] versionCode greater than every prior uploaded build; confirm the intended versionName.
- [ ] targetSdk 36, minSdk 24.
- [ ] Signed with the EAS-managed **release** key, not a debug key.
- [ ] No occurrence of the old `holocard-hunter.vercel.app` origin on any executable path
      — this is DIC-1245's acceptance criterion; use the regression gate that ships with
      that PR.
- [ ] API base points at `holohunter.dicoge.com`.

Record and keep: the AAB SHA-256, and the signer certificate SHA-256.

## D. App content declarations

Answers in `app-content.md`. Complete every section — Play will not let you roll out with
any of them outstanding.

- [ ] Privacy policy URL set and publicly reachable.
- [ ] Ads: No.
- [ ] App access: restricted, with reviewer instructions **and working test credentials**.
- [ ] Content rating questionnaire submitted, IARC rating issued.
- [ ] Target audience: 13+, not appealing to children, not opted into Families.
- [ ] News app: No. Financial features: No. Government app: No. Health: No.
- [ ] Advertising ID: not used.
- [ ] Data deletion: in-app path plus contact email declared.
- [ ] Data safety form completed from `data-safety.md`. Photos = **collected** (uploaded to our
      backend → Google Gemini since 2026-10-14). Owner decisions, verified against the live
      Gemini API terms for the project's billing tier: Photos shared vs service-provider
      exception, ephemeral processing; plus whether the Expo Push Service transfer counts as
      service-provider processing. Not self-certified by the dev change.
- [ ] Public privacy page (holohunter.dicoge.com/privacy.html) actually deployed with the
      2026-10-14 photo-upload text BEFORE the build that uploads is submitted.

## E. Store listing

Copy and assets in `store-listing.md`; graphics in `store-listing/`.

- [ ] App name, short description, full description.
- [ ] 512×512 icon, 1024×500 feature graphic, at least two phone screenshots.
- [ ] Category, contact email, website.
- [ ] Countries and regions selected.

## F. Release to Closed testing

- [ ] Closed testing track created; tester list or Google Group attached.
- [ ] AAB uploaded, release notes added.
- [ ] Reviewed and rolled out **to Closed testing only**.
- [ ] Opt-in URL distributed; every tester confirmed opted in.
- [ ] Date the twelfth tester opted in recorded — the 14-day clock starts there.

This section is for closed testing only. Production rollout is a separate, explicit decision after the release update gate above.

## Automated submission

`eas.json` has a `submit` section pointing at `./google-service-account.json`, which does
not exist in this repo and must never be committed. Automated submission additionally
requires the Play Console app record to already exist and the account prerequisites in
part A to be complete, so **the first submission has to be manual regardless**.

To enable `eas submit` later: create a service account in Google Cloud for the Play
Console project, grant it release permissions in Play Console → Users and permissions,
download the JSON key, store it as an EAS secret rather than a file in the repo, and point
`serviceAccountKeyPath` or the equivalent secret at it. The current production submit profile targets `production` and `completed`; do not invoke it as a test.

The iOS `submit.production` block still contains placeholder values
(`YOUR_APPLE_ID@example.com`, `YOUR_ASC_APP_ID`, `YOUR_APPLE_TEAM_ID`). Out of scope here;
noted so it is not mistaken for a working configuration.

## Honest status

This document is a runbook, not a release-status record. The live Play Console, EAS build records and release-specific QA evidence determine the actual status.
