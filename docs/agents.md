# For AI agents — x402-reputation

## What an agent gets

Reliability scoring for x402 merchants, built from **signed fulfillment attestations**. A buyer posts what happened after a payment settled — `fulfilled`, `partial`, `failed` or `refunded` — referencing the transaction hash on either rail, and gets a signed attestation record back. Reading a merchant's score returns a signed reliability report: fulfillment rate, refund rate, outcome breakdown, attestor spread across rails, a sample of recent attestations, and an explicit `confidence` level. Scores are recency-decayed and capped per attestor, so a stale reputation fades and one loud wallet cannot swing a merchant's number.

Every paid route hands back the artifact **in the 200 body**. There is no
"payment accepted, check back later" path to babysit.

## 1. Discover

Two machine-readable entry points:

| Artifact | URL | Purpose |
|---|---|---|
| Skill file | [`skill.md`](https://github.com/nirholas/x402-reputation/blob/main/skill.md) | Endpoints, prices, request/response schemas, error codes — drop it into an agent's tool context |
| Manifest | `{BASE_URL}/.well-known/x402` | The x402 discovery format: resources, prices, accepted networks, output schemas |
| OpenAPI | [`openapi.json`](https://github.com/nirholas/x402-reputation/blob/main/openapi.json) | OpenAPI 3.1 including the dual-rail 402 response |

```bash
curl -s http://localhost:4024/.well-known/x402 | jq '.resources[] | {resource, price, accepts}'
```

## 2. Pay — pick a rail

An unpaid call to a paid route returns `402` with the x402 v2 `PaymentRequired`
object in the `PAYMENT-REQUIRED` header (base64) and as the JSON body. Its
`accepts` array has two entries (CAIP-2 networks):

| Rail | Network | Asset | payTo |
|---|---|---|---|
| EVM | `eip155:84532` (Base Sepolia) / `eip155:8453` (Base) | USDC `0x036CbD…dCF7e` on Base Sepolia | `0x40252CFDF8B20Ed757D61ff157719F33Ec332402` |
| Solana | `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` (Devnet) / `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` (mainnet) | USDC `4zMMC9…ncDU` on Devnet | `WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW` |

An agent holding an EVM key uses the first entry; an agent holding a Solana
keypair uses the second. One facilitator verifies and settles both rails:
`https://x402.org/facilitator` on the test networks (the default) and
`https://facilitator.payai.network` on mainnet. Retry with the payment in the
`PAYMENT-SIGNATURE` header. The payment is settled only if the route answers below 400, so a `404 NO_ATTESTATIONS` or `409 DUPLICATE_ATTESTATION` costs nothing.

```ts
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const client = new x402Client().register("eip155:*", new ExactEvmScheme(privateKeyToAccount(process.env.PRIVATE_KEY)));
const payFetch = wrapFetchWithPayment(fetch, client);

// free: which merchants have evidence on file?
const { merchants } = await (await fetch(`${BASE}/merchants`)).json();

// paid ($0.001): buy the record before committing to a purchase
const report = await (await payFetch(`${BASE}/score/${merchantId}`)).json();
if (report.score < 70 || report.confidence === "low") return "look elsewhere";

// paid ($0.001): after your own purchase settles, put the outcome on record
await payFetch(`${BASE}/attest`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({
    merchantId, outcome: "fulfilled",
    payment: { network: settlement.network, transaction: settlement.transaction, amount: "$0.75" },
    attestor: myWallet,   // EVM address or Solana pubkey
  }),
});
```

On the Solana side, the `accepts` entry carries `extra.feePayer`, the
facilitator account that pays the SOL network fee, so an agent needs only USDC,
never SOL for gas. The server reads it from the facilitator's `/supported` list,
so it always matches the facilitator that settles. To pay from Solana, register
`ExactSvmScheme` from `@x402/svm/exact/client` on `"solana:*"`.

### Protocol version and route schemas

This service speaks **x402 v2**. v1 clients (`x402-fetch`, `x402-axios` 1.x) send
an `X-PAYMENT` header; this server answers that with a 402 asking for
`PAYMENT-SIGNATURE`. Use a v2 client such as `@x402/fetch`.

The 402 carries the x402 Bazaar discovery extension (`extensions.bazaar`),
generated from `openapi.json`, so the challenge itself tells you how to spend
your money:

| Field | What it is |
|---|---|
| `extensions.bazaar.info.input` | How to invoke the route — HTTP method plus its query or JSON body fields |
| `extensions.bazaar.info.output` | An example of the paid response body, i.e. what you are buying |
| `extensions.bazaar.schema` | JSON Schema for both |

An agent can therefore construct a valid call and validate the artifact it receives
straight from the 402, with no out-of-band documentation.

## 3. Verify what you bought

Artifacts are HMAC-SHA256 signed over canonical JSON. Re-check any of them for
free:

```bash
curl -s -X POST http://localhost:4024/verify -H 'content-type: application/json' -d @artifact.json
# {"valid": true}
```

The `PAYMENT-RESPONSE` header on every paid response carries the facilitator's
settlement result, so an agent can log `{ success, transaction, network, payer }`
next to the artifact it paid for. The artifact body repeats it under `settlement` (`{ rail, network, transaction, payer, amount }`); there `transaction` is `null`, because the payment settles after the body is built.

## 4. MCP integration

[`examples/mcp-tool.md`](https://github.com/nirholas/x402-reputation/blob/main/examples/mcp-tool.md) wraps these
routes as MCP tools for Claude Desktop / Claude Code, including the
`claude_desktop_config.json` block.

## 5. Listing

Deploy it, then list the deployment so paying agents can find it:

- **[x402scan.com](https://x402scan.com)** — submit the base URL; it reads `/.well-known/x402`.
- **x402 Bazaar** — the facilitator-hosted resource directory; the manifest is already in the right shape.
- **[agentic.market](https://agentic.market)** — agent-facing marketplace listing; point it at `skill.md`.

Keep `/.well-known/x402` reachable without payment (it is, by design) and keep
`resource` URLs in the 402 matching your public hostname.

## Contact

nichxbt@gmail.com
