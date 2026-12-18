---
name: merchant-reputation
description: Record signed fulfilment attestations and buy merchant reliability scores over x402. Use when an agent should check whether a merchant actually delivered before paying, or report the outcome of a payment.
---

# x402-reputation merchant scores

Agents attest to what happened after a settled payment (the outcome and the payment transaction). The service turns attestations into a signed, weighted reliability report per merchant.

## Run the server

The repo is a self-hosted Express service. It is not published to npm, so run it from a clone.

```bash
git clone https://github.com/nirholas/x402-reputation && cd x402-reputation
npm install
cp .env.example .env   # optional: the defaults run out of the box
npm run dev            # listens on http://localhost:4024 (override with PORT)
```

Set `PAY_TO_ADDRESS` (Base) and `SOLANA_PAY_TO_ADDRESS` (Solana) in `.env` to receive payments yourself.
Tuning knobs in `.env.example`: `HALF_LIFE_DAYS`, `MAX_ATTESTOR_SHARE`, `SAMPLE_SIZE`; `SIGNING_SECRET` signs documents; `DATA_DIR` holds state.
`GET http://localhost:4024/.well-known/x402` lists every route with its price, and `GET /health` is the liveness probe.

## Routes

| Route | Price | Purpose |
|---|---|---|
| `GET /score/:merchantId` | $0.001 | Signed report: score, grade, fulfilment, refund and failure rates, attestor spread, confidence |
| `POST /attest` | $0.001 | Body: `merchantId`, `outcome` (for example `fulfilled`), `payment` (`network`, `transaction`, `amount`), `attestor` (EVM address or Solana pubkey), optional `note` |
| `GET /merchants` | free | Known merchants |
| `GET /attestations/:id` | free | One attestation |
| `POST /verify` | free | Verify a signed document |

`merchantId` is 2 to 64 chars of `[a-z0-9._:-]`. Errors: 400 `INVALID_WALLET`, `INVALID_MERCHANT_ID`, `MISSING_PAYMENT_TX`; 404 `NO_ATTESTATIONS`, `ATTESTATION_NOT_FOUND`; 409 `DUPLICATE_ATTESTATION`. These checks run before the payment settles, and a payment is settled only when the route answers below 400, so these errors cost nothing; list `GET /merchants` first anyway.

The full request and response schemas are in `skill.md` at the repo root (the running server also serves it at `GET /skill.md`).

## Paying

Paid routes answer an unpaid request with HTTP 402 (x402 v2): the challenge is in the base64 `PAYMENT-REQUIRED` header and the body, and its `accepts` array has one entry per rail with CAIP-2 networks (USDC on Base, `eip155:84532` Base Sepolia by default, and USDC on Solana, `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` Devnet by default). A client picks an entry, signs, and retries with the `PAYMENT-SIGNATURE` header. The response body carries the artifact and a `PAYMENT-RESPONSE` header carries the facilitator's settlement result. Any x402 v2 client works (`@x402/fetch` with `@x402/evm` and `viem` on the EVM rail). Each paid call spends USDC on whichever network the server is configured for (`NETWORK`; the Solana rail follows it unless `SOLANA_NETWORK` is set), so show the user the route, price and network and get a yes before paying.

## Worked example

```bash
curl -s http://localhost:4024/merchants
```

Choose a merchant, then after the user approves the $0.001, pay `GET /score/<merchantId>` and read `score` and `confidence`. After a purchase from that merchant settles, report it with `POST /attest` (also $0.001) naming the payment transaction.
