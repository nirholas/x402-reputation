import "dotenv/config";
import express from "express";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { onPaymentNotSettled, paywall, payToBanner, withSettlement } from "./payments.js";
import { ROUTE_SCHEMAS } from "./schemas.js";
import {
  createAttestation,
  getAttestation,
  merchantIndex,
  removeAttestation,
  ReputationError,
  scoreMerchant,
} from "./service.js";
import { verify } from "./sign.js";
import { liveManifest } from "./x402.js";
import { WalletError } from "./wallet.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT || 4024);

const app = express();
app.use(express.json({ limit: "64kb" }));

// ---- x402 paywall ----------------------------------------------------------
// Both routes are $0.001, and both quote that price unconditionally.
//
// The challenge comes first, always. An unpaid request is answered with 402 and
// the full `accepts` array before the merchant id is looked up and before the
// attestation body is inspected, so a discovery probe (or any agent) can read
// these routes' payment terms without naming a merchant that already has
// attestations on file. An unknown merchant (404) or a duplicate attestation
// (409) is the handler's business — list what is scoreable with the free
// `GET /merchants` first.
//
// Both routes use the x402 v2 default order: verify the payment, run the
// handler, and settle only if it answered below 400, so a 400/404/409 costs
// nothing. Neither handler needs the settlement transaction to act (the
// `settlement` copy in the body is a convenience; the hash is in the
// PAYMENT-RESPONSE header). `POST /attest` writes its record before the payment
// settles, so it registers an undo step: if settlement then fails, the
// attestation is removed and an unpaid write never counts toward a score.
app.use(
  paywall(
    {
      "GET /score/:merchantId": (req) => {
        const merchantId = decodeURIComponent(req.path.split("/")[2] || "");
        return {
          price: "$0.001",
          description: `Reliability report for merchant ${merchantId}`,
          outputSchema: ROUTE_SCHEMAS["GET /score/:merchantId"],
        };
      },
      "POST /attest": {
        price: "$0.001",
        description: "Record a signed fulfillment attestation",
        outputSchema: ROUTE_SCHEMAS["POST /attest"],
      },
    },
    { service: "x402-reputation" },
  ),
);

// ---- Free routes ------------------------------------------------------------
app.get("/health", (_req, res) => res.json({ ok: true, service: "x402-reputation" }));

app.get("/merchants", (_req, res) => res.json({ merchants: merchantIndex() }));

app.get("/attestations/:id", (req, res) => {
  const attestation = getAttestation(req.params.id);
  if (!attestation) {
    return res.status(404).json({ error: "ATTESTATION_NOT_FOUND", message: `No attestation ${req.params.id}` });
  }
  res.json(attestation);
});

app.post("/verify", (req, res) => {
  const artifact = req.body;
  if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) {
    return res.status(400).json({ error: "BAD_REQUEST", message: "POST a signed artifact as the JSON body" });
  }
  res.json({ valid: verify(artifact as Record<string, unknown>) });
});

// ---- Paid routes ------------------------------------------------------------
app.get("/score/:merchantId", (req, res) => {
  try {
    const report = scoreMerchant(req.params.merchantId);
    res.json(withSettlement(report, req));
  } catch (err) {
    return fail(res, err);
  }
});

app.post("/attest", (req, res) => {
  try {
    const attestation = createAttestation(req.body ?? {});
    onPaymentNotSettled(req, () => removeAttestation(attestation.attestationId));
    res.status(201).json(withSettlement(attestation, req));
  } catch (err) {
    return fail(res, err);
  }
});

function fail(res: express.Response, err: unknown): void {
  if (err instanceof WalletError || err instanceof ReputationError) {
    res.status(err.statusCode).json({ error: err.code, message: err.message });
    return;
  }
  throw err;
}

// ---- Static (includes /.well-known/x402) ------------------------------------
// Discovery manifest with the live rails (networks, payTo, facilitator).
const manifest = JSON.parse(readFileSync(path.join(ROOT, "public/.well-known/x402"), "utf8")) as Record<
  string,
  unknown
>;
app.get("/.well-known/x402", async (_req, res) => {
  const live = await liveManifest(manifest);
  // Free routes ("$0") take no payment: they list no accepts and no network.
  live.resources = (live.resources as Record<string, unknown>[]).map((r) => {
    if (r.price !== "$0") return r;
    const { accepts: _a, network: _n, networks: _ns, ...rest } = r;
    return { ...rest, accepts: [] };
  });
  res.type("application/json").send(JSON.stringify(live, null, 2));
});
app.get("/skill.md", (_req, res) => {
  res.type("text/markdown").send(readFileSync(path.join(ROOT, "skill.md"), "utf8"));
});
app.use(express.static(path.join(ROOT, "public")));

app.listen(PORT, () => {
  console.log(`x402-reputation listening on http://localhost:${PORT}`);
  console.log("  Pay in USDC on Base or Solana — your client picks the rail.");
  for (const line of payToBanner()) console.log(line);
  console.log("  Paid routes:");
  console.log("    GET  /score/:merchantId    $0.001 -> signed reliability report");
  console.log("    POST /attest               $0.001 -> signed attestation record");
  console.log("  Free routes:");
  console.log("    GET  /merchants            merchants with attestations on file");
  console.log("    GET  /attestations/:id     one signed attestation");
  console.log("    POST /verify               verify any signed artifact");
  console.log("    GET  /.well-known/x402     discovery manifest");
});
