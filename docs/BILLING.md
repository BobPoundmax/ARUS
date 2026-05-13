# Billing (NOWPayments)

## Merchant account (manual)

1. Sign up at [NOWPayments](https://nowpayments.io) and complete merchant onboarding (industry, description, any KYC they require).
2. In the dashboard, **enable payout wallet** and the **pay currencies** you want (e.g. USDT on BSC/TRON).
3. Under **Payment settings**, generate an **IPN secret** and set **IPN callback URL** to  
   `{API_PUBLIC_URL}/billing/nowpayments/ipn`  
   (same path the API uses when creating payments; must be **HTTPS** and publicly reachable).
4. Create an **API key** and store it only in server environment variables (never in the Mini App).

## API keys and public URL

| Variable | Purpose |
|----------|---------|
| `NOWPAYMENTS_API_KEY` | `x-api-key` for `POST https://api.nowpayments.io/v1/payment` |
| `NOWPAYMENTS_IPN_SECRET` | HMAC-SHA512 verification of `x-nowpayments-sig` on IPN requests |
| `API_PUBLIC_URL` | Base URL of this API (no trailing slash), e.g. `https://arus-api.example.com` — used to build `ipn_callback_url` |

Optional:

| Variable | Default | Purpose |
|----------|---------|---------|
| `NOWPAYMENTS_API_BASE` | `https://api.nowpayments.io/v1` | Override for testing |
| `NOWPAYMENTS_DEFAULT_PAY_CURRENCY` | `usdtbsc` | Default `pay_currency` when the client omits it |
| `NOWPAYMENTS_MIN_TOPUP_USD` | `1` | Minimum invoice amount in USD |
| `NOWPAYMENTS_MAX_TOPUP_USD` | `50000` | Maximum invoice amount in USD |

## Local development

NOWPayments cannot call `localhost`. Use a tunnel (ngrok, Cloudflare Tunnel, etc.) so `API_PUBLIC_URL` points to your tunneled HTTPS URL, then create a deposit from the Settings page.

## Credits model

- **USD_CREDIT** is an in-app ledger unit (not bank money).
- New Telegram users receive a **one-time $0.99** promo row (`promo_signup`) idempotent per `user_id`.
- Successful crypto payments append a `crypto_deposit` ledger row when IPN reports `payment_status === finished`, credited by the **expected** amount stored on `deposit_intents` at invoice creation.
