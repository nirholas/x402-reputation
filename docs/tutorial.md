# Tutorial — x402-reputation

A complete walkthrough: install, run the server, trigger a real 402, pay it on
either rail, and read the artifact you bought.

## 1. Install

```bash
git clone https://github.com/nirholas/x402-reputation
cd x402-reputation
npm install
```

Node 18 or newer.

## 2. Configure

```bash
cp .env.example .env
```

Everything already has a working default, so you can skip straight to step 3.
The variables that matter:

| Variable | Default | What it does |
|---|---|---|
| `PAY_TO_ADDRESS` | `0x40252CFDF8B20Ed757D61ff157719F33Ec332402` | EVM address paid on the Base rail |
| `SOLANA_PAY_TO_ADDRESS` | `WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW` | Solana pubkey paid on the Solana rail |
| `NETWORK` | `base-sepolia` | `base` for EVM mainnet (or a CAIP-2 id such as `eip155:8453`) |
| `SOLANA_NETWORK` | follows `NETWORK` | Devnet with `base-sepolia`, mainnet with `base`; set `devnet` / `mainnet-beta` to override |
| `FACILITATOR_URL` | `https://x402.org/facilitator` on testnets, `https://facilitator.payai.network` on mainnet | Verifies + settles **both** rails |
| `SIGNING_SECRET` | `dev-secret-change-me` | HMAC key for signed artifacts — change it |
| `PORT` | `4024` | HTTP port |

> The two `payTo` values above are the suite's own public receive addresses.
> **Set your own** if you want to be paid.

## 3. Run the server

```bash
npm run dev
```

The banner prints both rails:

```
x402-reputation listening on http://localhost:4024
  Pay in USDC on Base or Solana — your client picks the rail.
  rail 1  EVM     eip155:84532                             payTo=0x40252CFDF8B20Ed757D61ff157719F33Ec332402
  rail 2  Solana  solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1  payTo=WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW
  facilitator: https://x402.org/facilitator (settles both rails)
```

## 4. Your first 402

There is nothing to score until something has been attested (scoring an
unknown merchant gets a 404, which is not charged). So start with the write
side. Call the paid attest route with no payment:

```bash
curl -s -i -X POST http://localhost:4024/attest \
  -H 'content-type: application/json' \
  -d '{"merchantId":"osteria-fiorentina.example","outcome":"fulfilled",
       "payment":{"network":"solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1","transaction":"5Kq7xJ2mN","amount":"$0.75"},
       "attestor":"WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW"}'
```

You get `HTTP/1.1 402 Payment Required` with the x402 v2 challenge in the
`PAYMENT-REQUIRED` header (base64) and the same object as the body. Its
`accepts` array holds **two** entries, one per rail, with CAIP-2 networks
(`eip155:84532` is Base Sepolia, `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` is
Solana Devnet). `amount` is in USDC atomic units (6 decimals), so `1000` = $0.001.

## 5. Pay it

### EVM rail (`@x402/fetch`)

```bash
PRIVATE_KEY=0xYourFundedBaseSepoliaKey npm run client
```

`@x402/fetch` reads the `PAYMENT-REQUIRED` header, picks the `eip155:84532`
entry, signs an EIP-3009 `transferWithAuthorization` for exactly `amount`, and
retries with the `PAYMENT-SIGNATURE` header. The payment is settled only if the route answers below 400. Get testnet USDC from the
[Circle faucet](https://faucet.circle.com/).

### Solana rail

Point any x402 v2 client with a Solana signer (`@x402/fetch` with
`ExactSvmScheme` from `@x402/svm`) at the same URL — it picks the
`solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` entry instead. Browser wallets (Phantom) go through the drop-in
[`@three-ws/x402-payment-modal`](https://www.npmjs.com/package/@three-ws/x402-payment-modal),
which reads the same 402 and handles the prepare/sign/encode round trip.

One facilitator settles **both** rails: `https://x402.org/facilitator` on the
test networks, `https://facilitator.payai.network` on mainnet (or whatever
`FACILITATOR_URL` names). At startup the server reads the facilitator's
`/supported` list, leaves out any rail it cannot settle, and takes the Solana
`feePayer` from it. To check what a facilitator handles, ask it:

```bash
curl -s https://x402.org/facilitator/supported | jq '.kinds[] | {x402Version, network}'
```

## 6. Read the artifact

The `200` body **is** the thing you bought — reliability report (fulfillment rate, refund rate, sample attestations).
No callbacks, no polling for a later delivery.

The response also carries `PAYMENT-RESPONSE`, the facilitator's settlement
result as base64 JSON:

```json
{ "success": true, "transaction": "0x…", "network": "eip155:84532", "payer": "0x…" }
```

Every artifact is signed with HMAC-SHA256 over its canonical JSON. Check one:

```bash
curl -s -X POST http://localhost:4024/verify \
  -H 'content-type: application/json' -d @artifact.json
# {"valid":true}
```

## 7. Going to mainnet

```bash
NETWORK=base \
PAY_TO_ADDRESS=0xYourRealAddress \
SOLANA_PAY_TO_ADDRESS=YourRealSolanaPubkey \
SIGNING_SECRET=$(openssl rand -hex 32) \
npm run build && npm start
```

With `NETWORK=base` the Solana rail moves to mainnet too and the facilitator
defaults to PayAI (`https://facilitator.payai.network`), which settles Base and
Solana mainnet; `x402.org/facilitator` settles only Base Sepolia and Solana
Devnet. Mainnet USDC is real money: set a real `SIGNING_SECRET`, put the service behind TLS so the
`resource` URL in the 402 challenge matches what clients actually call. The
Solana fee payer comes from the facilitator's `/supported` list, so there is
nothing to pin.

## 8. How the score is actually computed

For each attestation:

```
credit(outcome) = fulfilled 1.0 | partial 0.5 | refunded 0.25 | failed 0.0
weight(age)     = 0.5 ^ (ageDays / HALF_LIFE_DAYS)
```

Weights and credits are summed **per attestor**, then each attestor is scaled
down so no single wallet exceeds `MAX_ATTESTOR_SHARE` of the total weight:

```
score = 100 * Σ(scaled credit) / Σ(scaled weight)
```

The report carries these parameters in `method`, so a consumer can see exactly
what produced the number instead of trusting an opaque rating. `confidence`
comes from sample size and attestor spread:

| Attestations | Distinct attestors | Confidence |
|---|---|---|
| 0 | — | `none` — the route 404s (not charged; check `GET /merchants` first) |
| 1-2, or only 1 attestor | — | `low` |
| 3-9, or 2-3 attestors | — | `medium` |
| 10+ and 4+ attestors | — | `high` |

A `low`-confidence 95 is not better than a `high`-confidence 80, and the report
says so rather than hiding it.

## 9. Attestors on both rails

`attestor` accepts **either** rail:

| Input | Parsed as |
|---|---|
| `0x40252CFDF8B20Ed757D61ff157719F33Ec332402` | `{ rail: "evm", address: "0x40252c…2402" }` |
| `WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW` | `{ rail: "solana", address: "Wwwu…T3WwW" }` |

The report's `attestorsByRail` shows how the evidence splits, and
`payment.rail` is inferred from the network you name — so a merchant that only
ever gets attested by one rail's users is visible as such.

## 10. Duplicates cost nothing

One attestor may attest to one payment once. A repeat gets `409
DUPLICATE_ATTESTATION`, and because the paywall settles only after the route
answers below 400, the payment you signed for it is never settled. Same for
scoring a merchant nobody has attested to: the `404` is not charged. Check the
free `GET /merchants` first anyway, it saves a round trip.


## Next

- [API reference](api.md) — every route, schema and error
- [For AI agents](agents.md) — discovery, MCP, listing
- [skill.md](https://github.com/nirholas/x402-reputation/blob/main/skill.md) — the agent-facing contract
