// Dual-rail x402 v2 paywall — USDC on Base (EVM) *and* USDC on Solana (SVM).
//
// Identical in shape across every repo in the x402 Suite. One middleware,
// `paywall(routePrices)`, that:
//
//   1. Answers an unpaid request with `402`: the x402 v2 `PaymentRequired`
//      object goes out base64 in the `PAYMENT-REQUIRED` header and as the JSON
//      body. Its `accepts` array holds BOTH rails (CAIP-2 network ids), so the
//      client picks whichever wallet it has.
//   2. On a retry carrying `PAYMENT-SIGNATURE`, matches the rail the client
//      accepted and verifies the payment with the facilitator.
//   3. Settles it, and sets `PAYMENT-RESPONSE` (base64 settlement: tx hash /
//      signature, network, payer). When depends on the route:
//        - default: after the route handler answers, and only if it answered
//          below 400, so a buyer is never charged for an error (the x402 v2
//          "verify, run, settle" flow);
//        - `settleFirst: true`: before the handler runs, for routes whose
//          handler acts irreversibly and must know the money moved first.
//
// The protocol layer (headers, CAIP-2 networks, USDC asset addresses, the
// Solana fee payer, the Bazaar discovery extension) lives in `./x402.ts`, on the
// official `@x402/*` packages. One facilitator settles both rails.
//
// If a rail is misconfigured (no payTo) or the facilitator does not settle it,
// it is omitted from `accepts` and logged, rather than crashing the server.

import type { NextFunction, Request, RequestHandler, Response } from "express";
import * as x402 from "./x402.js";

/** Suite default receive addresses. Override with env to get paid yourself. */
export { DEFAULT_EVM_PAY_TO, DEFAULT_SOLANA_PAY_TO } from "./x402.js";

export interface PaywallOptions {
  /** Human name of this service, used in the 402 `resource`. */
  service: string;
  /** Absolute base URL used to build the `resource.url` field. */
  baseUrl?: string;
  /** Per-route human description shown in the 402 challenge, keyed like `routePrices`. */
  descriptions?: Record<string, string>;
}

/** Payment receipt attached to the request once the payment is verified. */
export interface PaymentReceipt {
  success: true;
  rail: "evm" | "solana";
  /** CAIP-2 network id, e.g. `eip155:84532` or `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`. */
  network: string;
  /**
   * Base tx hash or Solana transaction signature. `null` while the handler
   * runs on a route that settles after it answers: the hash is then in the
   * `PAYMENT-RESPONSE` header. Set on `settleFirst` routes.
   */
  transaction: string | null;
  payer: string | null;
  /** Amount charged, in USDC atomic units (6 decimals). */
  amount: string;
  /** USDC contract address (Base) or SPL mint (Solana). */
  asset: string;
  resource: string;
}

/** Read the payment receipt for the current request inside a paid handler. */
export function paymentReceipt(res: Response): PaymentReceipt | null {
  return (res.locals?.x402 as PaymentReceipt | undefined) ?? null;
}

export interface RailInfo {
  rail: "evm" | "solana";
  /** CAIP-2 network id. */
  network: string;
  payTo: string;
  facilitator: string;
}

/**
 * What one paid route costs — and, for an agent that has never read the OpenAPI
 * document, how to call it and what it gets back.
 */
export interface RouteSpec {
  /** Price like `"$0.002"`, quoted in USD and charged in USDC. */
  price: string;
  /** Human description shown in the 402 challenge and the payer's wallet. */
  description?: string;
  /**
   * Route schema `{ input, output }`, published in the 402 as the x402 v2
   * Bazaar discovery extension (`extensions.bazaar`), so the 402 alone is
   * enough to invoke the route. Supplied from `ROUTE_SCHEMAS` in
   * `./schemas.js`, generated from openapi.json.
   */
  outputSchema?: Record<string, unknown>;
  /**
   * Settle the payment before the handler runs instead of after it answers.
   * Only for routes whose handler does something irreversible that costs the
   * operator money or cannot be taken back (buying a label, mailing a letter,
   * sending a message): settling after the handler would let a payment that
   * verifies but never settles, or one signed payment replayed on parallel
   * requests, get that done for free. The price of this: a request the handler
   * then rejects has already been charged.
   */
  settleFirst?: boolean;
}

/**
 * `"GET /products"` → `"$0.002"`, or a full {@link RouteSpec} when the route
 * also publishes a schema. Keys are `<METHOD> <path>`; the path may use
 * `:param` for a single segment, `*` for a single segment, or a trailing `**`
 * for the rest — so `"GET /receipt/:txHash"` prices every receipt lookup.
 */
export type RoutePrices = Record<string, string | RouteSpec>;

/** Widen the `"$0.002"` shorthand to a full {@link RouteSpec}. */
export function normalizeRouteSpec(spec: string | RouteSpec): RouteSpec {
  return typeof spec === "string" ? { price: spec } : spec;
}

/**
 * Match a `<METHOD> <path>` route key against a live request.
 * `:param` and `*` each match exactly one segment; `**` matches the remainder.
 */
export function routeMatches(pattern: string, method: string, path: string): boolean {
  const [patternMethod, ...rest] = pattern.trim().split(/\s+/);
  if (patternMethod !== "*" && patternMethod.toUpperCase() !== method.toUpperCase()) return false;
  const want = (rest.join(" ") || "/").split("/").filter(Boolean);
  const got = path.split("/").filter(Boolean);
  for (let i = 0; i < want.length; i++) {
    const segment = want[i];
    if (segment === "**") return true;
    if (i >= got.length) return false;
    if (segment === "*" || segment.startsWith(":")) continue;
    if (segment !== got[i]) return false;
  }
  return want.length === got.length;
}

/**
 * Which rails this process advertises: configured, and (once the facilitator's
 * `/supported` list has been read) settled by the facilitator. Used for the
 * startup banner and `/health`.
 */
export function activeRails(): RailInfo[] {
  return x402.rails().map((r) => ({
    rail: r.rail,
    network: r.network,
    payTo: r.payTo,
    facilitator: x402.facilitatorUrl(),
  }));
}

/** True when either rail still pays the suite's default address. */
export function usingSuiteDefaultPayTo(): boolean {
  return x402
    .configuredRailList()
    .some((r) => r.payTo === (r.rail === "evm" ? x402.DEFAULT_EVM_PAY_TO : x402.DEFAULT_SOLANA_PAY_TO));
}

function resourceUrl(req: Request, baseUrl?: string): string {
  if (baseUrl) return `${baseUrl.replace(/\/+$/, "")}${req.path}`;
  const proto = (req.headers["x-forwarded-proto"] as string) ?? req.protocol ?? "http";
  return `${proto}://${req.headers.host ?? "localhost"}${req.path}`;
}

/**
 * `outputSchema` (this repo's `{ input, output }` shape, generated from
 * openapi.json) → the Bazaar discovery extension. The generated schemas name
 * required fields `bodyRequired` / `queryRequired`.
 */
function discoveryExtension(outputSchema?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!outputSchema) return undefined;
  const input = (outputSchema.input ?? {}) as Record<string, unknown>;
  const ext = x402.bazaarExtension({
    input: {
      ...input,
      ...(input.bodyRequired ? { bodyFieldsRequired: input.bodyRequired } : {}),
      ...(input.queryRequired ? { queryParamsRequired: input.queryRequired } : {}),
    },
    output: outputSchema.output as Record<string, unknown> | undefined,
  });
  return ext ? { ...ext } : undefined;
}

/** Let browser clients read the x402 v2 headers. */
function exposePaymentHeaders(res: Response): void {
  res.setHeader("Access-Control-Expose-Headers", x402.X402_CORS.exposeHeaders.join(", "));
}

/**
 * Express middleware. Routes absent from `routePrices` stay free.
 *
 *   app.use(paywall({ "GET /products": "$0.002" }, { service: "x402-grocery" }));
 */
export function paywall(routePrices: RoutePrices, opts: PaywallOptions): RequestHandler {
  const specs: Record<string, RouteSpec> = {};
  const descriptions: Record<string, string> = {};
  const extensions: Record<string, Record<string, unknown> | undefined> = {};
  for (const [key, value] of Object.entries(routePrices)) {
    const spec = normalizeRouteSpec(value);
    specs[key] = spec;
    descriptions[key] = opts.descriptions?.[key] ?? spec.description ?? `${opts.service} — ${key}`;
    extensions[key] = discoveryExtension(spec.outputSchema);
  }

  const patterns = Object.keys(routePrices);

  return async function paywallMiddleware(req: Request, res: Response, next: NextFunction) {
    const key = patterns.find((pattern) => routeMatches(pattern, req.method, req.path));
    if (!key) return next(); // free route
    const spec = specs[key];
    exposePaymentHeaders(res);

    const resource = resourceUrl(req, opts.baseUrl ?? process.env.PUBLIC_BASE_URL);

    let accepts: x402.PaymentRequirements[];
    try {
      // Default timeout (120 s), the same one `/.well-known/x402` advertises.
      accepts = await x402.buildAccepts({ price: spec.price });
    } catch (err) {
      res.status(502).json({
        error: "facilitator_unreachable",
        message: `could not load the facilitator's supported networks: ${(err as Error).message}`,
      });
      return;
    }

    if (accepts.length === 0) {
      res.status(500).json({
        error: "no_payment_rail",
        message:
          "No payment rail is configured. Set PAY_TO_ADDRESS and/or SOLANA_PAY_TO_ADDRESS, and a FACILITATOR_URL that settles their networks.",
      });
      return;
    }

    const challenge = async (error: string): Promise<void> => {
      const required = await x402.paymentRequired(
        accepts,
        { url: resource, description: descriptions[key], mimeType: "application/json", serviceName: opts.service },
        error,
        extensions[key],
      );
      x402.sendPaymentRequired(res, required);
    };

    // ---- Read the payment payload ----
    const payment = x402.readPayment(req);
    if (payment.status === "none") return challenge("PAYMENT-SIGNATURE header is required");
    if (payment.status === "invalid") return challenge(payment.error);
    const payload = payment.payload;

    // ---- Pick the requirement matching the rail the client chose ----
    const requirement = x402.matchRequirement(accepts, payload);
    if (!requirement) {
      return challenge(
        `unsupported rail: this endpoint does not accept ${payload.accepted.scheme} on ${payload.accepted.network} at this price; see accepts[]`,
      );
    }

    // ---- Verify ----
    let verification: x402.VerifyResponse;
    try {
      verification = await x402.verifyPayment(payload, requirement);
    } catch (err) {
      res.status(502).json({
        error: "facilitator_unreachable",
        message: `could not verify payment: ${(err as Error).message}`,
      });
      return;
    }
    if (!verification.isValid) {
      return challenge(`payment rejected: ${verification.invalidReason ?? "unknown reason"}`);
    }

    const receipt: PaymentReceipt = {
      success: true,
      rail: x402.isSolana(requirement.network) ? "solana" : "evm",
      network: requirement.network,
      transaction: null,
      payer: verification.payer ?? null,
      amount: requirement.amount,
      asset: requirement.asset,
      resource,
    };

    if (spec.settleFirst) {
      // ---- Settle, then hand off to the route so it can act on a paid request ----
      let settlement: x402.SettleResponse;
      try {
        settlement = await x402.settlePayment(payload, requirement);
      } catch (err) {
        res.status(502).json({
          error: "settlement_error",
          message: `could not settle payment: ${(err as Error).message}`,
        });
        return;
      }
      if (!settlement.success) {
        x402.setPaymentResponse(res, settlement);
        return challenge(`settlement failed: ${settlement.errorReason ?? "unknown reason"}`);
      }
      receipt.transaction = settlement.transaction;
      receipt.payer = settlement.payer ?? receipt.payer;
      x402.setPaymentResponse(res, settlement);
      // Route handlers read this via `paymentReceipt(res)` to embed the
      // settlement (tx hash / signature + rail) in the artifact they return.
      res.locals.x402 = receipt;
      return next();
    }

    // ---- Run the route; settle only if it answers below 400 ----
    res.locals.x402 = receipt;
    x402.settleOnSuccess(res, payload, requirement, {
      onSettled: (s) => {
        receipt.transaction = s.transaction;
        receipt.payer = s.payer ?? receipt.payer;
      },
    });
    next();
  };
}

/**
 * Mount the Solana checkout helpers at `/api/x402-checkout`.
 *
 * Phantom can only sign *serialized transactions*, so something has to build the
 * SPL transfer the buyer signs. These two actions do that:
 *
 *   POST /api/x402-checkout?action=prepare  → unsigned tx (base64) for the accept
 *   POST /api/x402-checkout?action=encode   → wraps the signed tx into a payment header
 *
 * EVM clients never need this — they sign EIP-3009 typed data locally. Agent
 * clients on either rail use `@x402/fetch` with the official EVM / SVM schemes.
 *
 * This is a *checkout* helper, not a verification path: it only builds and wraps
 * a transaction the buyer signs, and it can never move funds. Verification and
 * settlement for BOTH rails go through the facilitator in `paywall()` above.
 *
 * Provided by `@three-ws/x402-payment-modal/server/express`. If that package or
 * its optional `@solana/web3.js` peer is unavailable, the mount is skipped with a
 * log line and the Solana rail simply degrades to "bring your own transaction".
 */
export async function mountSolanaCheckout(app: {
  use: (path: string, handler: RequestHandler) => unknown;
}): Promise<boolean> {
  try {
    // Non-literal specifier: the import stays optional at type-check time too,
    // so the repo compiles even without the (JS-only) package installed.
    const specifier = "@three-ws/x402-payment-modal/server/express";
    const mod = (await import(specifier)) as {
      x402CheckoutRouter: (opts: Record<string, unknown>) => RequestHandler;
    };
    app.use(
      "/api/x402-checkout",
      mod.x402CheckoutRouter({
        rpcUrl: process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com",
        devnetRpcUrl: process.env.SOLANA_DEVNET_RPC_URL ?? "https://api.devnet.solana.com",
      }),
    );
    return true;
  } catch (err) {
    console.warn(`[x402] Solana checkout helper not mounted: ${(err as Error).message}`);
    return false;
  }
}
