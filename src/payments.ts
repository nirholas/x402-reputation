/**
 * Dual-rail x402 v2 paywall: USDC on Base (EVM) *and* USDC on Solana (SVM).
 *
 * Every paid route answers an unpaid request with a 402 whose `accepts` array
 * lists BOTH rails (CAIP-2 networks). The client picks whichever wallet it has:
 *
 *   accepts[0] → { network: "eip155:84532" | "eip155:8453",   payTo: <EVM address>  }
 *   accepts[1] → { network: "solana:EtWT…" | "solana:5eyk…",  payTo: <Solana pubkey> }
 *
 * The challenge goes out in the `PAYMENT-REQUIRED` header (base64) and as the
 * JSON body. When the client retries with a `PAYMENT-SIGNATURE` header we decode
 * the v2 payload, match it back to the requirement it was built for and verify
 * it with the facilitator. One facilitator settles both rails. Then, per route:
 *
 *  - default (`settleFirst` unset): run the handler and settle only if it
 *    answered below 400, so the buyer is never charged for an error. Handlers
 *    can register an undo step with `onPaymentNotSettled()` for anything they
 *    stored before the payment settled.
 *  - `settleFirst: true`: settle before the handler runs, for routes that must
 *    know the funds moved (and the transaction hash) before they act.
 *
 * The receipt goes back in `PAYMENT-RESPONSE`. A rail whose config is missing,
 * or that the facilitator cannot settle, is left out of `accepts` (logged once)
 * rather than crashing the server.
 *
 * The protocol details (headers, CAIP-2, asset addresses, Solana fee payer,
 * Bazaar extension) live in `./x402.ts`, built on the official `@x402/*` packages.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";
import * as x402 from "./x402.js";

export { DEFAULT_EVM_PAY_TO, DEFAULT_SOLANA_PAY_TO, facilitatorUrl, rails } from "./x402.js";

// ---------------------------------------------------------------------------
// Route pricing
// ---------------------------------------------------------------------------

export interface PriceSpec {
  /** Dollar string, e.g. "$0.005". */
  price: string;
  description: string;
  mimeType?: string;
  /**
   * Route schema `{ input, output }`, published as the x402 v2 Bazaar
   * discovery extension (`extensions.bazaar`).
   */
  outputSchema?: Record<string, unknown>;
  /**
   * Settle the payment before the handler runs instead of after it succeeds.
   * Only for routes that must know the funds moved before acting; the route
   * declaring it says why.
   */
  settleFirst?: boolean;
}

/**
 * A route entry is either a fixed price or a resolver. A resolver returning
 * `null` means "don't charge for this request" — used so unknown ids get a free
 * 404 instead of a paid one.
 */
export type RouteEntry = PriceSpec | ((req: Request) => PriceSpec | null);

export type RoutePrices = Record<string, RouteEntry>;

export interface PaywallOptions {
  /** Service name shown to the payer in the 402 `resource`. */
  service?: string;
}

interface CompiledRoute {
  method: string;
  pattern: RegExp;
  entry: RouteEntry;
}

/** "POST /execute/:id" → { method: "POST", pattern: /^\/execute\/[^/]+$/ } */
function compile(key: string): { method: string; pattern: RegExp } {
  const [rawMethod, rawPath] = key.includes(" ") ? key.split(/\s+/, 2) : ["*", key];
  const source = rawPath
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/:[A-Za-z0-9_]+/g, "[^/]+")
    .replace(/\*/g, ".*");
  return { method: rawMethod.toUpperCase(), pattern: new RegExp(`^${source}/?$`) };
}

// ---------------------------------------------------------------------------
// 402 challenge construction
// ---------------------------------------------------------------------------

function resourceUrl(req: Request): string {
  const host = req.get("host") || `localhost:${process.env.PORT || 4021}`;
  const proto = (req.get("x-forwarded-proto") || req.protocol || "http").split(",")[0];
  return `${proto}://${host}${req.originalUrl.split("?")[0]}`;
}

/** Both rails for one price, ready to drop into a 402 `accepts` array. */
export function buildAccepts(spec: Pick<PriceSpec, "price">): Promise<x402.PaymentRequirements[]> {
  return x402.buildAccepts({ price: spec.price });
}

// ---------------------------------------------------------------------------
// The middleware
// ---------------------------------------------------------------------------

/** Settlement details attached to the request after a successful payment. */
export interface PaymentContext {
  rail: "evm" | "solana";
  /** CAIP-2 network id, e.g. `eip155:84532`. */
  network: string;
  /**
   * Settlement transaction hash. `null` while the request is being handled on
   * a route that settles after it succeeds; the hash is then in the
   * `PAYMENT-RESPONSE` header.
   */
  transaction: string | null;
  payer: string | null;
  /** USDC atomic units (6 decimals). */
  amount: string;
}

type Undo = () => void | Promise<void>;
type PaidRequest = Request & { x402?: PaymentContext; x402Undo?: Undo[] };

/**
 * Register a step that undoes what the handler stored for this request if the
 * payment does not settle after the handler ran (settle-after routes only).
 */
export function onPaymentNotSettled(req: Request, undo: Undo): void {
  (req as PaidRequest).x402Undo?.push(undo);
}

/**
 * Dual-rail paywall. Mount once, before the routes:
 *
 *   app.use(paywall({ "POST /cases": { price: "$0.01", description: "…" } }));
 */
export function paywall(routes: RoutePrices, opts: PaywallOptions = {}): RequestHandler {
  const compiled: CompiledRoute[] = Object.entries(routes).map(([key, entry]) => {
    const { method, pattern } = compile(key);
    return { method, pattern, entry };
  });

  return async (req: Request, res: Response, next: NextFunction) => {
    const match = compiled.find(
      (r) => (r.method === "*" || r.method === req.method.toUpperCase()) && r.pattern.test(req.path),
    );
    if (!match) return next();

    const spec = typeof match.entry === "function" ? match.entry(req) : match.entry;
    if (!spec) return next(); // resolver declined to charge

    let accepts: x402.PaymentRequirements[];
    try {
      accepts = await buildAccepts(spec);
    } catch (err) {
      return res.status(503).json({
        error: "FACILITATOR_UNAVAILABLE",
        message: `Could not reach the x402 facilitator: ${(err as Error).message}`,
      });
    }
    if (accepts.length === 0) {
      return res.status(500).json({
        error: "NO_PAYMENT_RAIL",
        message: "No payment rail could be configured for this route.",
      });
    }

    // Browsers (and the drop-in checkout modal) need to read the challenge and receipt.
    res.setHeader("Access-Control-Expose-Headers", x402.X402_CORS.exposeHeaders.join(", "));

    const resource: x402.ResourceDescription = {
      url: resourceUrl(req),
      description: spec.description,
      mimeType: spec.mimeType || "application/json",
      ...(opts.service ? { serviceName: opts.service } : {}),
    };
    const extensions = x402.bazaarExtension(
      spec.outputSchema as Parameters<typeof x402.bazaarExtension>[0],
    );
    const challenge = async (error: string) =>
      x402.sendPaymentRequired(res, await x402.paymentRequired(accepts, resource, error, extensions));

    // 1. Decode the v2 payload (a v1 X-PAYMENT header gets an upgrade error).
    const payment = x402.readPayment(req);
    if (payment.status === "none") return challenge("PAYMENT-SIGNATURE header is required");
    if (payment.status === "invalid") return challenge(payment.error);

    // 2. Match it to the requirement it was built for.
    const selected = x402.matchRequirement(accepts, payment.payload);
    if (!selected) {
      return challenge(
        `No accepted requirement matches this payment (network "${payment.payload.accepted.network}"); see accepts[]`,
      );
    }

    // 3. Verify with the facilitator, then settle before or after the handler.
    try {
      const verification = await x402.verifyPayment(payment.payload, selected);
      if (!verification.isValid) {
        return challenge(verification.invalidReason || "Payment verification failed");
      }

      const ctx: PaymentContext = {
        rail: x402.isSolana(selected.network) ? "solana" : "evm",
        network: selected.network,
        transaction: null,
        payer: verification.payer ?? null,
        amount: selected.amount,
      };

      if (spec.settleFirst) {
        const settlement = await x402.settlePayment(payment.payload, selected);
        if (!settlement.success) {
          x402.setPaymentResponse(res, settlement);
          return challenge(settlement.errorReason || "Payment settlement failed");
        }
        x402.setPaymentResponse(res, settlement);
        ctx.transaction = settlement.transaction;
        ctx.payer = settlement.payer ?? ctx.payer;
      } else {
        const undo: Undo[] = [];
        (req as PaidRequest).x402Undo = undo;
        x402.settleOnSuccess(res, payment.payload, selected, {
          onSettled: (s) => {
            ctx.transaction = s.transaction;
            ctx.payer = s.payer ?? ctx.payer;
          },
          onNotSettled: async (reason) => {
            for (const step of undo.reverse()) {
              try {
                await step();
              } catch (err) {
                console.error(`[x402] undo after unsettled payment (${reason}) failed:`, err);
              }
            }
          },
        });
      }

      (req as PaidRequest).x402 = ctx;
      res.locals.x402 = ctx;
      return next();
    } catch (err) {
      return challenge(`Facilitator error (${x402.facilitatorUrl()}): ${(err as Error).message}`);
    }
  };
}

export function paymentOf(req: Request): PaymentContext | undefined {
  return (req as PaidRequest).x402;
}

/**
 * Echo the payment into a paid response alongside the artifact.
 *
 * It goes under `settlement` — a key `verify()` in sign.ts deliberately
 * excludes — so the response body can be handed straight to `POST /verify`
 * and still check out. The copy is added *after* signing; it is a convenience
 * copy, not signed content. On routes that settle after the handler succeeds
 * its `transaction` is `null`: the hash is in the `PAYMENT-RESPONSE` header.
 */
export function withSettlement<T extends object>(
  artifact: T,
  req: Request,
): T & { settlement: PaymentContext | null } {
  const ctx = paymentOf(req);
  return { ...artifact, settlement: ctx ? { ...ctx } : null };
}

/** Lines for the startup banner. */
export function payToBanner(): string[] {
  const lines = x402
    .configuredRailList()
    .map(
      (r, i) =>
        `  rail ${i + 1}  ${r.rail === "evm" ? "EVM   " : "Solana"}  ${r.network.padEnd(40)} payTo=${r.payTo}`,
    );
  lines.push(`  facilitator: ${x402.facilitatorUrl()} (settles both rails)`);
  if (x402.usingDefaultPayTo()) {
    lines.push(
      "  note: using suite default payTo — set PAY_TO_ADDRESS/SOLANA_PAY_TO_ADDRESS to receive funds yourself",
    );
  }
  return lines;
}
