# Legal and compliance checklist (ARUS)

This document is **not legal advice**. Use it as an internal checklist before a **public launch with real funds** and private key import (PK) enabled.

## Recommended before wide public release

- [ ] Engage qualified counsel in your **jurisdiction** to review: terms of service, privacy policy, risk disclosures, and messaging around **custodial-style** key handling (even if keys are encrypted at rest).
- [ ] Confirm **Telegram Mini App** and **bot** usage comply with Telegram’s policies and your app’s data practices.
- [ ] Review **WalletConnect** and hosting providers’ (**Render**, **Postgres**, etc.) terms for your use case.
- [ ] Define **incident response**: key rotation (`PK_ENCRYPTION_KEY` / KMS), DB breach procedures, user communication.
- [ ] Decide whether **insurance**, **audits**, or **bug bounty** are required for your risk tolerance.

## Product copy (MVP)

- [ ] PK import screen includes **clear risk language** and an explicit **user confirmation** (implemented in the TMA UI).
- [ ] Provide **English** and **Russian** strings (or your target locales) and keep them aligned with counsel-approved wording when available.

## WalletConnect auto-rebalance delegation

- [ ] Disclose that enabling auto-rebalance with WalletConnect requires **on-chain approvals** to the ARUS delegate contract (scoped spend caps, NPM operator).
- [ ] Explain how to **revoke** (in-app disable + wallet revoke allowances / NPM operator).
- [ ] See threat model: [`docs/SECURITY.md`](SECURITY.md).

## Ongoing

- [ ] Revisit **KMS / key management** roadmap (`docs/PLAN.md` §5.2) before scaling volume or publicity.
- [ ] **Smart contract audit** for `ArusRebalanceDelegate` before wide mainnet use with delegation.
