---
name: Full-wallet pre-mint swap (create position)
overview: "Fix create-position flow so users can deploy all token A + token B balances into a range with optional pre-swap, without conflicting manual amounts disabling swap."
todos:
  - id: domain-map-offsets
    content: "Map UI offsetDown/offsetUp to ticksBelow/ticksAbove for planRebalancePreMintSwap (same weights as rebalance heuristic)."
    status: completed
  - id: client-full-wallet-action
    content: "Add ‘Use all tokens’ (full-wallet) action on PositionNewPage — compute plan from balances + pool sqrt + ticks via @arus/domain; fill post-swap mint preview."
    status: completed
  - id: client-swap-submit-path
    content: "Wire full-wallet plan to existing submitSwap → refresh balances → user mints; handle zero swapIn / no swap needed."
    status: completed
  - id: api-exact-optional
    content: "Optional — expose exact pre-mint for create (reuse planExactPreMintSwap pattern from rebalanceCalls) if parity with rebalance ‘exact’ mode is required."
    status: pending
  - id: tests-domain-ui
    content: "Add domain/unit tests (e.g. 10+20 case, range needs rebalance) and UI edge cases (both fields ‘short’ must not block full-wallet mode)."
    status: cancelled
  - id: i18n-copy
    content: "Add en/ru strings for new button, errors, and optional quote/slippage hints."
    status: completed
isProject: false
---

# Plan: Full-wallet pre-mint swap when creating a position

This document addresses the problem discussed for **ARUS** create-position UX: users hold **two** tokens (e.g. 10 of token A and 20 USDC), want a **fair split for the chosen range** and to **use all holdings**, but today they can only lean on **one-sided MAX** or **typed targets**. Typing inconsistent targets (e.g. 30 USDC when only 20 USDC exist) makes **both** amount fields look “short” vs wallet, so `autoSwap` is disabled and no path uses **combined** balances.

---

## 1. Problem statement

### 1.1 User story

- Wallet: **10 A** and **20 USDC** (combined inventory is enough to LP after rebalancing).
- Goal: **equal / range-correct proportion** and **deploy everything** (or as much as the v3 curve allows for that range).
- Today: UI effectively pushes **either** max one side **or** manual “desired” amounts. If the user enters targets that imply **more USDC than held** (and the paired field syncs to demand more of the other token too), **both** sides show a deficit → `shortA` and `shortB` are both set → **`autoSwap` returns `null`** — swap CTA never appears.
- Root cause: auto-swap is driven by **`desired − balance` per field**, not by “take **actual** `balance0`/`balance1`, fix **surplus vs ideal mix** for this tick range, then mint using **all** post-swap residue.”

### 1.2 How the current create flow decides swap (summary)

| Piece | Behavior |
|-------|----------|
| `deficitLines` | Per-field shortfall vs typed `amount*Desired` |
| `autoSwap` | Only if **exactly one** leg is short; fraction of **seller’s full balance** from `offsetDown` / `offsetUp` symmetry; mint preview via local `computeCounterpartyWeiForRange` |
| Server `/positions/mint/prepare` | `prepareExactInSwapForMint` + QuoterV2; spendable = balance minus mint-leg reserve |

This is sound for “I typed targets and I’m one token short,” but not for “**use my whole wallet** without guessing numbers.”

---

## 2. Target behavior

### 2.1 Mode: **Use all tokens** / **Full wallet**

1. Read **`balance0`**, **`balance1`** from existing `/wallet/erc20-balances` (already on the page).
2. With current **`sqrtPriceX96`** and selected **`tickLower` / `tickUpper`**, detect whether the pair is **imbalanced** for LP in that range (same geometry as rebalance: surplus token vs ideal ratio).
3. If a pre-mint swap helps, plan it with **`planRebalancePreMintSwap`** from `@arus/domain`, using **`ticksBelow` / `ticksAbove`** derived from the same UI offsets used for the heuristic (`offsetDown` / `offsetUp` mapping — align with rebalance automation weights).
4. **Optional:** **`exact`** sizing via Quoter (reuse **`planExactPreMintSwap`** pattern in [`apps/api/src/services/uniswap/rebalanceCalls.ts`](../apps/api/src/services/uniswap/rebalanceCalls.ts)) for parity with position **auto-rebalance** settings.
5. After swap (or if no swap), mint targets should follow **`deriveMintAmountsForBalances(sqrtP, tickLower, tickUpper, balance0, balance1)`** on **post-swap** balances — that uses **all** of both tokens allowed by the v3 curve for the range (“deploy full wallet” in the correct proportion).

### 2.2 Contrast with current `autoSwap`

| Current | Target |
|---------|--------|
| Deficit = typed **desired − balance** per field | Source of truth = **balance pair** + range geometry |
| Swap only when **one** side is “short” vs typed amounts | Swap when there is **surplus** vs ideal mix (rebalance-style) |
| Easy to break with “30 USDC total” style mistakes | Dedicated action **independent** of misleading manual entry |

---

## 3. Implementation outline

### 3.1 Domain / mapping

- Implement a small helper: **UI offsets → `ticksBelow`, `ticksAbove`** (same semantics as [`planRebalancePreMintSwap`](../packages/domain/src/rebalancePreMintSwap.ts) params).
- From sorted **`(balance0, balance1)`** and **`sqrtPriceX96`**, call **`planRebalancePreMintSwap`**; if it returns a plan, map **`amount0Desired` / `amount1Desired`** back to token A/B for display.
- For **post-swap mint preview** without needing RPC: either trust heuristic amounts or after swap refresh balances and call **`deriveMintAmountsForBalances`** on refreshed wei.

### 3.2 UI ([`apps/web/src/pages/PositionNewPage.tsx`](../apps/web/src/pages/PositionNewPage.tsx))

- Add primary control: **“Use all tokens”** (or **“Full deposit”** toggle).
- On click: compute plan from **balances only** (plus pool state + ticks already loaded); show proposed **direction**, **`amountIn`**, and **planned mint A/B** after swap.
- Reuse **`submitSwap`** → **`refreshPairBalances`** → user runs **`submit`** mint as today (or document one-shot multicall later).

### 3.3 API

- **No change required** for MVP if heuristic + client-side preview is enough: **`prepareExactInSwapForMint`** already backs **`exact_in`** on [`POST /positions/mint/prepare`](../apps/api/src/server.ts).
- Add a **dedicated small endpoint** only if **exact** search must run server-side (multiple Quoter calls) — mirror **`planExactPreMintSwap`**.

### 3.4 Testing

- **Domain:** balances **10 + 20**, range requires rebalance → non-null swap plan; already-balanced → no swap; dust / integer division → explicit error or min swap.
- **Product:** manual fields both “short” → **full-wallet mode still available**.

### 3.5 i18n

- New keys for button, helper text, and errors (en + ru).

---

## 4. Related code

| Area | File |
|------|------|
| Create UI, `autoSwap`, `deficitLines` | [`apps/web/src/pages/PositionNewPage.tsx`](../apps/web/src/pages/PositionNewPage.tsx) |
| Heuristic pre-mint + `deriveMintAmountsForBalances` | [`packages/domain/src/rebalancePreMintSwap.ts`](../packages/domain/src/rebalancePreMintSwap.ts) |
| Exact pre-mint (binary search + Quoter) | [`apps/api/src/services/uniswap/rebalanceCalls.ts`](../apps/api/src/services/uniswap/rebalanceCalls.ts) |
| Swap calldata + Quoter quote | [`apps/api/src/services/uniswap/swapPrepare.ts`](../apps/api/src/services/uniswap/swapPrepare.ts), [`apps/api/src/server.ts`](../apps/api/src/server.ts) (`/positions/mint/prepare`) |

---

## 5. Flow (high level)

```mermaid
flowchart TD
  balances[Wallet balance0 balance1]
  geom[sqrtPrice + tickLower tickUpper]
  plan[planRebalancePreMintSwap or exact]
  swap[Optional approve + exactInputSingle]
  derive[deriveMintAmountsForBalances post-swap]
  mint[NPM mint]
  balances --> geom --> plan
  plan --> swap --> derive --> mint
```

---

## 6. Non-goals (this iteration)

- USD-denominated “total budget” slider (no external price APIs in MVP per main [`docs/PLAN.md`](PLAN.md)).
- Single atomic multicall swap+mint unless explicitly scheduled later.
