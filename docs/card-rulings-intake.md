# Card-linked rulings (HoloHunter)

The browse panel is available from 規則教學 and the 技能與效果 pane of every card, regardless of printing or market quote. A single canonical card number links a ruling to parallel-art printings; card rule facts are separate from prices and catalog identity. It is available offline for reviewed summaries; official links require internet. Initial coverage is a selected set of 17 rulings, including recent hBP10 cases, **not the publisher's whole Q&A library**. The official links remain available even when no local entry exists.

## Reviewing additions and corrections

1. Start at the [publisher rules and Q&A](https://hololive-official-cardgame.com/rules/) or a specific official card detail. Never use competing sites' translations as data. Verify the official Q identifier, posted date, question and answer together. The original source may be revised: review the current answer before adding or correcting the local fact.
2. Record `id`, `date`, `verifiedOn`, `topic`, an independently written Traditional Chinese factual situation/answer summary and exact related card numbers **as stated in the publisher's related-card list** in `src/data/cardRulings.ts`. Use card names from the verified catalog or existing alias glossary. No borrowed competitor text, full original questions/answers, unlicensed bulk translation, inferred rules, placeholders disguised as answers, or unsupported associations.
3. Record the original publisher card-detail URL (or demonstrated official Q&A query that includes the ruling) in `source`. Check the specific Q identifier is present there. Existing summary IDs are unique. If a published answer changes, update its date if applicable and `verifiedOn` only after rechecking the source. Remove unsupported summaries rather than guessing.
4. Add focused regression assertions for tricky distinctions (e.g. exact 20 cards vs 19; combined number of Yell colors vs separate required colors; timing at which a delayed ability checks its condition). The single test command below checks schema, source domain, exact canonically existing card-number associations, known rule boundaries, mobile-width Tutorial and CardDetail route interactions, source-link dispatch, related-card navigation, and truthful missing state. It runs in CI. Structural tests do not prove a new translation against changing external sources: human/source review remains mandatory.

```sh
npm run test:card-rulings-user-flow
npm run test:tutorial-pen-parity
npm run test:detail-pen-parity
```

The bundled summaries do not automatically update from the catalog sync. Until a lawful and verified source-intake mechanism is established, do not pretend to cover every new Q&A; continue exposing the live official search for all cards. This feature adds no service cost, access tokens, cloud automation, or database changes.
