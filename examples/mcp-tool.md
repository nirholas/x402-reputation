# Expose x402-reputation as an MCP tool

Give Claude (Desktop, Code, or any MCP client) direct access to this service.
The agent pays per call over x402 — on the Base rail with an EVM key, or on the
Solana rail with a Solana keypair.

## 1. A minimal MCP server

```ts
// mcp-x402-reputation.ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { privateKeyToAccount } from "viem/accounts";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";

const BASE = process.env.REPUTATION_URL ?? "http://localhost:4024";
/** Most this tool will sign for in one call, in USDC atomic units: $0.01. */
const MAX_PER_CALL = 10000n;

const client = new x402Client().register(
  "eip155:*",
  new ExactEvmScheme(privateKeyToAccount(process.env.PRIVATE_KEY as `0x${string}`)),
);
// The price is in the 402; refuse to sign anything above the cap.
client.onBeforePaymentCreation(async ({ selectedRequirements }) => {
  if (BigInt(selectedRequirements.amount) > MAX_PER_CALL) {
    return { abort: true, reason: `price ${selectedRequirements.amount} is above the per-call cap` };
  }
});
const payFetch = wrapFetchWithPayment(fetch, client);

const server = new McpServer({ name: "x402-reputation", version: "0.1.0" });

server.tool(
  "check_merchant_reliability",
  "Buy a merchant's signed reliability report ($0.001). Returns score, rates, sample attestations and confidence.",
  { merchantId: z.string().describe("Domain, payTo address, or service slug") },
  async ({ merchantId }) => {
    const res = await payFetch(`${BASE}/score/${encodeURIComponent(merchantId)}`);
    return { content: [{ type: "text", text: JSON.stringify(await res.json(), null, 2) }] };
  },
);

server.tool(
  "attest_fulfillment",
  "Record what happened after a payment settled ($0.001). Returns the signed attestation record.",
  {
    merchantId: z.string(),
    outcome: z.enum(["fulfilled", "partial", "failed", "refunded"]),
    network: z.string().describe("CAIP-2 id of the payment, e.g. eip155:84532 or solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"),
    transaction: z.string().describe("Settlement tx hash / signature"),
    amount: z.string().optional(),
    attestor: z.string().describe("Your wallet: EVM address or Solana pubkey"),
    note: z.string().optional(),
  },
  async ({ merchantId, outcome, network, transaction, amount, attestor, note }) => {
    const res = await payFetch(`${BASE}/attest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ merchantId, outcome, payment: { network, transaction, amount }, attestor, note }),
    });
    return { content: [{ type: "text", text: JSON.stringify(await res.json(), null, 2) }] };
  },
);

await server.connect(new StdioServerTransport());
```

```bash
npm i @modelcontextprotocol/sdk zod viem @x402/fetch @x402/evm
```

## 2. Register it with Claude Desktop

`claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "x402-reputation": {
      "command": "npx",
      "args": ["-y", "tsx", "/absolute/path/to/mcp-x402-reputation.ts"],
      "env": {
        "PRIVATE_KEY": "0xYourFundedBaseSepoliaKey",
        "REPUTATION_URL": "http://localhost:4024"
      }
    }
  }
}
```

For Claude Code: `claude mcp add x402-reputation -- npx -y tsx /absolute/path/to/mcp-x402-reputation.ts`

## 3. Paying on Solana instead

The client above only has an EVM signer, so it pays the Base entry. Register the
official SVM scheme (`ExactSvmScheme` from `@x402/svm/exact/client`, with a
Solana keypair signer) on `"solana:*"` and the client can pay the Solana entry
(`solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` on Devnet) instead. That entry's
`extra.feePayer` comes from the same facilitator that settles both rails, so the
key needs USDC but no SOL. The tool definitions above do not change — only the
client setup does.

## 4. Spending guardrails

Give the MCP server its own funded key with a small balance. The price is quoted
in the 402 before anything is signed, and the `onBeforePaymentCreation` hook
above refuses any call above `MAX_PER_CALL` (x402 v2 receipts carry no amount,
so check the requirement before signing, not the receipt after).

Full endpoint reference: [skill.md](https://github.com/nirholas/x402-reputation/blob/main/skill.md).
