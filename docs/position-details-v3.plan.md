---
name: Position Details v3
overview: Align the position detail page content with the list card and keep only collect fee and close actions on the detail screen.
todos:
  - id: align-detail-fields
    content: Align detail fields with the list card (meta + stats from syncSnapshot).
    status: pending
  - id: remove-detail-actions
    content: Remove sync/rebalance buttons and keep collect/close; clean up unused handlers.
    status: pending
  - id: i18n-and-validation
    content: Verify i18n keys and run lint/TypeScript checks for updated files.
    status: pending
isProject: false
---

# Position Detail Enhancements

## Goal
Make the detail screen after drilling into a position as informative as the list card: show `v3`, status (`Active/...`), network (`Base`), token pair, `fee`, `Position`, `Uncollected fees`, and `Min/Max`. Simplify actions by removing `sync` and `rebalance`, leaving only `collect fee` and `close`.

## Scope of Changes
- Extract/reuse the display field preparation logic from the positions list for detail:
  - parse `automation.syncSnapshot`;
  - resolve tokens and build the `token0/token1` pair;
  - format `fee` (`3000 -> 0.3%`);
  - format amounts for `Position` and `Uncollected fees`;
  - calculate `Min/Max` from `tickLower/tickUpper`.
- Update the top detail information block so it contains the same semantic fields as the list card.
- Remove `sync` and `rebalance` buttons from the detail screen and keep only `collect` and `close`.
- Validate localizations for used detail/list keys and align wording where needed.

## Files and Change Points
- Main detail screen: [apps/web/src/pages/PositionDetailPage.tsx](apps/web/src/pages/PositionDetailPage.tsx)
  - enhance rendering of metadata and stats blocks;
  - remove `enqueueSync`/`rebalancePosition` from UI and related handlers if no longer used.
- Source of current card format (used as the field reference): [apps/web/src/pages/PositionsListPage.tsx](apps/web/src/pages/PositionsListPage.tsx)
  - port/reuse helper formatting logic.
- Localizations:
  - [apps/web/src/i18n/locales/en.json](apps/web/src/i18n/locales/en.json)
  - [apps/web/src/i18n/locales/ru.json](apps/web/src/i18n/locales/ru.json)

## Detail Data Flow
```mermaid
flowchart LR
positionApi[PositionDetail API response] --> automation[automation.syncSnapshot]
automation --> tokenData[token0 token1 fee ticks amounts]
tokenData --> displayMeta[v3 status chain pair fee]
tokenData --> displayStats[Position fees Min Max]
```

## Validation After Changes
- Open `/positions/:id` and verify the following are displayed:
  - `v3`, `Active/...`, `Base`, `WETH / USDC`, `fee 0.3%`;
  - `Position`, `Uncollected fees`, `Min`, `Max`.
- Confirm only 2 action buttons remain on detail: `collect fee` and `close`.
- Ensure there are no TypeScript/lint errors in updated files.
