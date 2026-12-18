# Raw 402 → pay → 200 walkthrough (curl)

Start the server:

```bash
npm run dev
```

## 1. Attest — $0.001 → dual-rail 402

```bash
curl -s -i -X POST http://localhost:4024/attest \
  -H 'content-type: application/json' \
  -d '{"merchantId":"osteria-fiorentina.example","outcome":"fulfilled",
       "payment":{"network":"solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1","transaction":"5Kq7xJ2mN","amount":"$0.75"},
       "attestor":"WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
       "note":"Table was held, seated on time."}'
```

```http
HTTP/1.1 402 Payment Required
Content-Type: application/json
PAYMENT-REQUIRED: eyJ4NDAyVmVyc2lvbiI6Miwi…
```

The `PAYMENT-REQUIRED` header is the base64 of the same object the body carries
(x402 v2), with **two** entries in `accepts`:

```json
{
  "x402Version": 2,
  "error": "PAYMENT-SIGNATURE header is required",
  "resource": {
    "url": "http://localhost:4024/attest",
    "description": "Record a signed fulfillment attestation",
    "mimeType": "application/json",
    "serviceName": "x402-reputation"
  },
  "accepts": [
    {
      "scheme": "exact",
      "network": "eip155:84532",
      "amount": "1000",
      "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402",
      "maxTimeoutSeconds": 120,
      "extra": { "name": "USDC", "version": "2" }
    },
    {
      "scheme": "exact",
      "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
      "amount": "1000",
      "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
      "maxTimeoutSeconds": 120,
      "extra": { "feePayer": "<the facilitator's fee payer>" }
    }
  ],
  "extensions": { "bazaar": { "info": { "input": { … }, "output": { … } }, "schema": { … } } }
}
```

Networks are CAIP-2 ids: `eip155:84532` is Base Sepolia and
`solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` is Solana Devnet (the defaults). With
`NETWORK=base` they are `eip155:8453` and `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`.

`amount` is in USDC atomic units (6 decimals): `1000` = $0.001.

## 2. Pay and retry

```bash
PRIVATE_KEY=0x... npm run client
```

The `201` body is the signed attestation record — that is the artifact you
bought — and `PAYMENT-RESPONSE` carries the facilitator's settlement result
(`{ success, transaction, network, payer }`). The payment is settled only after
the route answered below 400.

## 3. Buy the score

```bash
# unpaid → 402 (same two rails, $0.001)
curl -s -i http://localhost:4024/score/osteria-fiorentina.example
```

The paid `200` body is the signed reliability report: `score`, `grade`,
`fulfillmentRate`, `refundRate`, `outcomes`, `attestorsByRail`, `confidence`,
the `method` used to compute it, and a `sample` of recent attestations.

## 4. Free routes, and failures that cost nothing

```bash
# a merchant nobody has attested to → 404, and the payment is not settled
# (list /merchants below before buying a report)
# a duplicate attestation → 409, not settled either
# (same attestor, same payment.transaction, same merchant)

# the index, one attestation, and signature checks
curl -s http://localhost:4024/merchants | jq
curl -s http://localhost:4024/attestations/att_YOUR_ID | jq
curl -s -X POST http://localhost:4024/verify \
  -H 'content-type: application/json' -d @report.json | jq
```
