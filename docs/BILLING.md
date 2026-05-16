# Billing (NOWPayments)

## Merchant account (manual)

1. Sign up at [NOWPayments](https://nowpayments.io) and complete merchant onboarding (industry, description, any KYC they require).
2. In the dashboard, **enable payout wallet** and the **pay currencies** you want (e.g. USDT on BSC/TRON).
3. Under **Payment settings**, generate an **IPN secret** and set **IPN callback URL** to  
   `{API_PUBLIC_URL}/billing/nowpayments/ipn`  
   (same path the API uses when creating payments; must be **HTTPS** and publicly reachable).
4. Create an **API key** and store it only in server environment variables (never in the Mini App).

## Top-up flow (Mini App)

Entry point: **`/billing`** route in the Mini App (header balance or **+** button). Settings no longer loads payment options on every visit.

1. The app calls **`GET /billing/nowpayments/currency-options`** (authenticated) to load networks and coins. The client caches this in TanStack Query (~10 min `staleTime`, aligned with the API in-memory cache); use **`?refresh=1`** only when the user taps “Refresh payment options” or after an invalid pay currency error. Per-coin minimums use **`GET /billing/nowpayments/min-top-up-usd`** with the same client cache. The API reads **`GET /v1/full-currencies`** from NOWPayments (or falls back to **`GET /v1/currencies`** if needed), **filters currencies to ARUS-supported EVM chains** (same `chainId`s as the app registry: Ethereum, Base, Arbitrum One, BSC, Polygon, Monad, Unichain, OP Mainnet, X Layer, Gnosis), optionally intersects with **`NOWPAYMENTS_ALLOWED_PAY_CURRENCIES`**, then groups rows by `network`. **Response `networks` includes every enabled registry chain** (same as pool creation); chains with no matching NOWPayments pay currencies appear with an empty `coins` list so the billing UI can match the app’s network list. The JSON includes **`minTopUpUsd`** and **`maxTopUpUsd`** (from env) so the client can default the top-up field to the minimum. The **default network** in the top-up form follows **`profile.uiDefaultChainId`** (the header UI chain), not the NOWPayments env default alone; changing the header chain on `/billing` updates the network selector unless the user manually picked another network on that visit.
2. The user picks **network**, then **coin** (`pay_currency` code such as `usdterc20`), enters **USD amount**, then **`POST /billing/deposit-intents`** creates the invoice.
3. Prefer paying via **`invoice_url`**: primary action **“Pay in browser”** uses Telegram `openLink` when available; a normal link is kept as fallback. Embedding NOWPayments in an iframe often fails due to `X-Frame-Options`; use their **Payment widget** docs only if you confirm it works inside Telegram WebView.

## IPN (webhook) payload

Each status change triggers a **POST** to `ipn_callback_url` with header **`x-nowpayments-sig`** (HMAC-SHA512 over the JSON body with keys sorted — see [NOWPayments IPN setup](https://nowpayments.zendesk.com/hc/en-us/articles/21395546303389-IPN-and-how-to-setup)).

The JSON body is **similar to “get payment status”**. Typical fields (superset; actual payload may vary):

| Field | Meaning |
|--------|--------|
| `payment_id` | NOWPayments payment id (match to `deposit_intents.nowpayments_payment_id`) |
| `payment_status` | e.g. `waiting`, `confirming`, `confirmed`, `sending`, `finished`, `failed`, `expired`, `refunded` |
| `pay_address`, `pay_amount`, `pay_currency` | Where/how much the user pays |
| `price_amount`, `price_currency` | Invoice side (e.g. USD) |
| `actually_paid`, `actually_paid_at_fiat` | Settled amounts when applicable |
| `order_id`, `order_description` | Echo of your create request (rely on `payment_id` + DB if `order_id` is missing in samples) |
| `invoice_id`, `purchase_id` | Provider references |
| `outcome_amount`, `outcome_currency` | Payout-side amounts |
| `payin_extra_id`, `payment_extra_ids` | Memo/tag style fields on some networks |
| `fee` | Fee breakdown object |
| `parent_payment_id` | Present for some payment types |

Official **webhook examples** are in the same IPN article. ARUS credits **only** on **`payment_status === finished`**, idempotently.

## API keys and public URL

| Variable | Purpose |
|----------|---------|
| `NOWPAYMENTS_API_KEY` | `x-api-key` for `POST https://api.nowpayments.io/v1/payment` |
| `NOWPAYMENTS_IPN_SECRET` | HMAC-SHA512 verification of `x-nowpayments-sig` on IPN requests |
| `API_PUBLIC_URL` | Base URL only (no trailing slash), e.g. `https://arus-api.example.com`; do **not** include `/billing/nowpayments/ipn` (duplicate suffix removed on load). Used to build `ipn_callback_url` |

Optional:

| Variable | Default | Purpose |
|----------|---------|---------|
| `NOWPAYMENTS_API_BASE` | `https://api.nowpayments.io/v1` | Override for testing |
| `NOWPAYMENTS_DEFAULT_PAY_CURRENCY` | `usdtbsc` | Default selection in currency-options when that code exists **after** chain filtering (prefer an on-app-chain code, e.g. `usdterc20` or `usdtmatic`) |
| `NOWPAYMENTS_ALLOWED_PAY_CURRENCIES` | _(empty)_ | Comma-separated `pay_currency` codes to **further limit** the picker after the app’s chain filter (e.g. `usdterc20,usdtmatic`) |
| `NOWPAYMENTS_MIN_TOPUP_USD` | `1` | Minimum invoice amount in USD |
| `NOWPAYMENTS_MAX_TOPUP_USD` | `50000` | Maximum invoice amount in USD |

## Local development

NOWPayments cannot call `localhost`. Use a tunnel (ngrok, Cloudflare Tunnel, etc.) so `API_PUBLIC_URL` points to your tunneled HTTPS URL, then create a deposit from the **Billing** page (`/billing`).

## Credits model

- **USD_CREDIT** is an in-app ledger unit (not bank money).
- New Telegram users receive a **one-time $0.99999999** promo row (`promo_signup`) idempotent per `user_id`.
- Successful crypto payments append a `crypto_deposit` ledger row when IPN reports `payment_status === finished`, credited by the **expected** amount stored on `deposit_intents` at invoice creation.
