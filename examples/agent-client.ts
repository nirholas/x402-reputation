/**
 * Full x402 v2 flow for x402-reputation (official `@x402/fetch` client):
 *   1. post a few signed attestations   ($0.001 each, paid)
 *   2. buy the merchant's score          ($0.001, paid)
 *   3. verify the report offline         (free)
 *
 * Attestors are dual-rail on purpose: the same merchant is attested to by an
 * EVM wallet and a Solana wallet, and the report's `attestorsByRail` shows the
 * split.
 *
 * Usage:
 *   PRIVATE_KEY=0x... BASE_URL=http://localhost:4024 npx tsx examples/agent-client.ts
 */
import { decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";

const BASE_URL = process.env.BASE_URL || "http://localhost:4024";
const PRIVATE_KEY = process.env.PRIVATE_KEY;
const MERCHANT = process.env.MERCHANT_ID || "osteria-fiorentina.example";
/** A second attestor on the other rail — a base58 Solana pubkey. */
const SOLANA_ATTESTOR = process.env.SOLANA_ATTESTOR || "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW";

type PayFetch = (input: string, init?: RequestInit) => Promise<Response>;

async function attest(
  payFetch: PayFetch,
  attestor: string,
  outcome: string,
  network: string,
  transaction: string,
  note: string,
): Promise<void> {
  const res = await payFetch(`${BASE_URL}/attest`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      merchantId: MERCHANT,
      outcome,
      payment: { network, transaction, amount: "$0.75" },
      attestor,
      note,
    }),
  });
  if (!res.ok) {
    console.error(`  attest(${outcome}) failed:`, res.status, await res.text());
    return;
  }
  const record = (await res.json()) as { attestationId: string; payment: { rail: string } };
  console.log(`  ${outcome} by ${attestor.slice(0, 10)}… → ${record.attestationId} (rail ${record.payment.rail})`);
  const header = res.headers.get("PAYMENT-RESPONSE");
  if (header) console.log("    settled:", decodePaymentResponseHeader(header));
}

async function main() {
  if (!PRIVATE_KEY) {
    console.error("Set PRIVATE_KEY to a funded Base Sepolia key (USDC; the facilitator pays the gas).");
    process.exit(1);
  }
  const account = privateKeyToAccount(PRIVATE_KEY as `0x${string}`);
  const client = new x402Client().register("eip155:*", new ExactEvmScheme(account));
  const payFetch: PayFetch = wrapFetchWithPayment(fetch, client);

  // 1. Build a little evidence — each attestation names the payment it is about.
  console.log(`Attesting to ${MERCHANT}:`);
  const stamp = Date.now();
  await attest(payFetch, account.address, "fulfilled", "eip155:84532", `0xdemo${stamp}a`, "Delivered as described.");
  await attest(payFetch, SOLANA_ATTESTOR, "fulfilled", "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", `sol_demo_${stamp}b`, "Table was held, seated on time.");
  await attest(payFetch, SOLANA_ATTESTOR, "refunded", "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", `sol_demo_${stamp}c`, "Cancelled, refunded same day.");

  // A duplicate is rejected with 409. The payment is signed and verified but
  // only settled when the route answers below 400, so this costs nothing.
  const dup = await payFetch(`${BASE_URL}/attest`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      merchantId: MERCHANT,
      outcome: "fulfilled",
      payment: { network: "eip155:84532", transaction: `0xdemo${stamp}a` },
      attestor: account.address,
    }),
  });
  console.log(
    `\nDuplicate attestation → ${dup.status} (settled: ${dup.headers.get("PAYMENT-RESPONSE") ? "yes" : "no, nothing charged"})`,
  );

  // 2. Buy the report — the artifact is the response body.
  const scoreRes = await payFetch(`${BASE_URL}/score/${encodeURIComponent(MERCHANT)}`);
  if (!scoreRes.ok) {
    console.error("Score failed:", scoreRes.status, await scoreRes.text());
    process.exit(1);
  }
  const report = await scoreRes.json();
  console.log("\nSigned reliability report (the purchased artifact):\n", JSON.stringify(report, null, 2));
  const header = scoreRes.headers.get("PAYMENT-RESPONSE");
  if (header) console.log("\nPAYMENT-RESPONSE (settlement):\n", decodePaymentResponseHeader(header));

  // 3. Verify the signature — free.
  const verified = await (
    await fetch(`${BASE_URL}/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // The `settlement` echo is excluded from verification server-side, so the
      // whole response body can go straight back in.
      body: JSON.stringify(report),
    })
  ).json();
  console.log("\nReport signature valid:", verified.valid);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

/* ---------------------------------------------------------------------------
 * Paying on the Solana rail instead
 * ---------------------------------------------------------------------------
 * Every paid route here answers with a DUAL-RAIL 402: `accepts` holds one
 * Base entry and one Solana entry (CAIP-2 networks). The client above only has
 * an EVM signer, so it picks the Base one. Register the official SVM scheme
 * next to (or instead of) it to pay from a Solana wallet; the facilitator's fee
 * payer (`extra.feePayer`) covers the SOL network fee, so you need only USDC:
 *
 *   import { ExactSvmScheme } from "@x402/svm/exact/client";
 *   import { createKeyPairSignerFromBytes } from "@solana/kit";
 *   import { base58 } from "@scure/base";
 *
 *   const signer = await createKeyPairSignerFromBytes(base58.decode(process.env.SOLANA_PRIVATE_KEY!));
 *   const client = new x402Client().register("solana:*", new ExactSvmScheme(signer));
 *   const payFetch = wrapFetchWithPayment(fetch, client);
 *
 * The raw dual-rail 402, for reference (the `PAYMENT-REQUIRED` header carries
 * the same object, base64-encoded):
 *
 *   $ curl -s -i http://localhost:4024/score/osteria-fiorentina.example
 *   HTTP/1.1 402 Payment Required
 *   PAYMENT-REQUIRED: eyJ4NDAyVmVyc2lvbiI6Mi…
 *   {
 *     "x402Version": 2,
 *     "error": "PAYMENT-SIGNATURE header is required",
 *     "resource": { "url": "http://localhost:4024/score/osteria-fiorentina.example", … },
 *     "accepts": [
 *       { "scheme": "exact", "network": "eip155:84532", "amount": "1000", "asset": "0x036CbD…dCF7e",
 *         "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402", "maxTimeoutSeconds": 120,
 *         "extra": { "name": "USDC", "version": "2" } },
 *       { "scheme": "exact", "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "amount": "1000",
 *         "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
 *         "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW", "maxTimeoutSeconds": 120,
 *         "extra": { "feePayer": "<the facilitator's fee payer>" } }
 *     ],
 *     "extensions": { "bazaar": { … } }
 *   }
 * ------------------------------------------------------------------------- */
