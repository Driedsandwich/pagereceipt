import { AsyncLocalStorage } from "node:async_hooks";
import express, { type Request, type Response } from "express";
import { ExactConcordiumScheme } from "@x402/concordium/exact/server";
import type { ExactConcordiumPayloadV2 } from "@x402/concordium";
import { paymentMiddleware } from "@x402/express";
import { decodePaymentSignatureHeader } from "@x402/core/http";
import { x402ResourceServer, type FacilitatorClient, type RoutesConfig } from "@x402/core/server";
import type { Network, PaymentPayload, PaymentRequirements, SettleResponse } from "@x402/core/types";
import type { Account } from "concordium-testnet-agent-core/config";
import type { BadgeVerdict, Registry } from "concordium-testnet-agent-core/registry";
import type { ReceiptLog, verifyReceiptChain } from "concordium-testnet-agent-core/receipts";
import {
  articlePath, BADGE_HEADER, badgeSchema, isLoopbackHost, POLICY_PATH, txHashSchema,
  type CrawlPolicy
} from "../../../shared/policy.js";
import { hasCode, publicHash } from "../../../shared/runtime.js";
import { articles } from "./articles.js";
import { articleHtml, dashboardHtml } from "./html.js";
import { createJournal } from "./journal.js";

const CRAWLER_UA = /(?:^|[^\w-])(?:GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-SearchBot|Claude-User|Claude-Agent|PerplexityBot|Perplexity-User|CCBot|Meta-ExternalAgent|Meta-ExternalFetcher|Amazonbot)(?=$|[^\w-])/i;
const BROWSER_UA = /^Mozilla\/5\.0\s.*\b(?:Firefox|Chrome|Safari|Edg|OPR|FxiOS|CriOS)\//i;

export function classifyRequest(userAgent: string | undefined, badge: string | undefined): "crawler" | "human" {
  return badge !== undefined || !userAgent || CRAWLER_UA.test(userAgent) || !BROWSER_UA.test(userAgent)
    ? "crawler" : "human";
}

type VerifiedBadge = Extract<BadgeVerdict, { ok: true }>;
type ArticleOffer = CrawlPolicy["articles"][number];
type PaidRequest = {
  badge: VerifiedBadge;
  offer: ArticleOffer;
  verifiedPayer?: string;
};
type GateSettings = {
  policy: CrawlPolicy;
  site: string;
  payTo: Account;
  stylesheet: string;
};
type GatePorts = {
  verifyBadge: Registry["verifyBadge"];
  receipts: ReceiptLog;
  verifyReceiptChain: typeof verifyReceiptChain;
  facilitator: FacilitatorClient;
  explorer: Parameters<typeof dashboardHtml>[1];
};

function matchesBadge(payer: string | undefined, { agent }: VerifiedBadge): boolean {
  return payer !== undefined && (payer === agent.owner || payer === agent.agentWallet);
}

function signedSender(payload: PaymentPayload): string | undefined {
  const tx = (payload.payload as Partial<ExactConcordiumPayloadV2>)?.signedTransaction;
  const sender = tx?.header?.sender;
  return payload.x402Version === 2 && tx?.version === 1 && typeof sender === "string"
    ? sender : undefined;
}

function localRequest(req: Request): boolean {
  const address = req.socket.remoteAddress;
  if (address !== "127.0.0.1" && address !== "::1" && address !== "::ffff:127.0.0.1") return false;
  if (Object.keys(req.headers).some((name) => name === "forwarded" || name.startsWith("x-forwarded-"))) return false;
  try {
    const host = req.get("host");
    if (!host || !isLoopbackHost(new URL(`http://${host}`).hostname)) return false;
    const origin = req.get("origin");
    return req.get("sec-fetch-site") !== "cross-site" &&
      (origin === undefined || origin === `${req.protocol}://${host}`);
  } catch {
    return false;
  }
}

export function createGate(settings: GateSettings, deps: GatePorts) {
  const { policy, site, payTo, stylesheet } = settings;
  const journal = createJournal(deps.receipts, deps.verifyReceiptChain);
  const context = new AsyncLocalStorage<PaidRequest>();
  let blockedRequests = 0;
  const quoteMatches = (quote: PaymentRequirements, offer: ArticleOffer) =>
    quote.network === policy.network && quote.scheme === policy.scheme &&
    quote.asset === policy.asset && quote.amount === offer.amount && quote.payTo === payTo;
  const failure = (errorReason: string, transaction = ""): SettleResponse => ({
    success: false, errorReason, network: policy.network as Network, transaction
  });

  // Both x402 callbacks run inside the same Express request context. The transaction
  // header is only an early rejection check. The facilitator verifies the sender signature.
  const facilitator: FacilitatorClient = {
    async getSupported() {
      try {
        return await deps.facilitator.getSupported();
      } catch {
        throw new Error("FACILITATOR_UNAVAILABLE");
      }
    },
    async verify(payload, quote) {
      const current = context.getStore();
      if (!current || !quoteMatches(quote, current.offer) ||
          !matchesBadge(signedSender(payload), current.badge)) {
        return { isValid: false, invalidReason: "PAYER_BADGE_MISMATCH" };
      }
      try {
        const verified = await deps.facilitator.verify(payload, quote);
        if (verified.isValid && verified.payer === signedSender(payload)) {
          current.verifiedPayer = verified.payer;
          return { isValid: true, payer: verified.payer };
        }
        return { isValid: false, invalidReason: "PAYMENT_VERIFICATION_FAILED" };
      } catch {
        return { isValid: false, invalidReason: "FACILITATOR_UNAVAILABLE" };
      }
    },
    async settle(payload, quote) {
      const current = context.getStore();
      if (!current?.verifiedPayer || current.verifiedPayer !== signedSender(payload) ||
          !quoteMatches(quote, current.offer)) {
        return failure("PAYER_BADGE_MISMATCH");
      }
      let result: SettleResponse;
      try {
        result = await deps.facilitator.settle(payload, quote);
      } catch (error) {
        return failure("PAYMENT_OUTCOME_UNKNOWN", publicHash(error));
      }
      const txHash = txHashSchema.safeParse(result.transaction);
      if (!result.success || !txHash.success || result.payer !== current.verifiedPayer ||
          result.network !== policy.network) {
        return txHash.success || result.success || result.errorReason === "PAYMENT_OUTCOME_UNKNOWN"
          ? failure("PAYMENT_OUTCOME_UNKNOWN", txHash.success ? txHash.data : undefined)
          : failure("PAYMENT_REJECTED");
      }

      try {
        await journal.record({
          slug: current.offer.slug,
          badge: current.badge.badge.short,
          owner: current.badge.agent.owner,
          amount: quote.amount,
          asset: quote.asset,
          txHash: txHash.data
        });
      } catch (error) {
        return failure(hasCode(error, "PAYMENT_ALREADY_RECORDED")
          ? "PAYMENT_ALREADY_RECORDED" : "RECEIPT_STORE_FAILED", txHash.data);
      }
      return { success: true, network: quote.network, transaction: txHash.data, payer: current.verifiedPayer };
    }
  };

  const routes: RoutesConfig = {};
  for (const offer of policy.articles) {
    routes[`GET ${offer.path}`] = {
      accepts: { scheme: "exact", network: policy.network as Network, payTo,
        price: { asset: policy.asset, amount: offer.amount } },
      resource: new URL(offer.path, site).href,
      description: `Read ${offer.slug}`,
      mimeType: "text/html",
      unpaidResponseBody: () => ({
        contentType: "application/json",
        body: { code: "PAYMENT_REQUIRED", policy: POLICY_PATH }
      }),
      settlementFailedResponseBody: (_context, result) => ({
        contentType: "application/json",
        body: { code: result.errorReason, ...(result.transaction ? { txHash: result.transaction } : {}) }
      })
    };
  }
  const payment = paymentMiddleware(routes,
    new x402ResourceServer(facilitator).register(policy.network as Network, new ExactConcordiumScheme()));

  const app = express();
  app.disable("x-powered-by");
  app.disable("etag");
  app.enable("strict routing");
  app.enable("case sensitive routing");

  app.get(POLICY_PATH, (_req, res) => {
    res.set("Cache-Control", "no-store").json(policy);
  });
  app.get("/llms.txt", (_req, res) => {
    res.type("text/plain").send(`# Independent Writing Samples\n\n> Sample articles with paid crawler access.\n\n## Access\n\n- [AI crawl policy](${new URL(POLICY_PATH, site).href}): article prices, badges and terms.\n`);
  });

  for (const article of articles) {
    const path = articlePath(article.slug);
    const offer = policy.articles.find((item) => item.path === path);
    if (!offer) throw new Error("MISSING_ARTICLE_PRICE");
    const html = articleHtml(article);
    app.get(path, async (req, res, next) => {
      res.set("Cache-Control", "private, no-store").vary(BADGE_HEADER).vary("User-Agent");
      const header = req.get(BADGE_HEADER);
      if (classifyRequest(req.get("user-agent"), header) === "human") {
        res.type("html").send(html);
        return;
      }
      if (req.method !== "GET") {
        res.set("Allow", "GET").status(405).end();
        return;
      }
      if (header === undefined) {
        blockedRequests++;
        res.status(402).json({
          code: "BADGE_REQUIRED",
          policy: POLICY_PATH,
          badgeHeader: BADGE_HEADER,
          message: "Get a Verified by Concordium badge and send it with a Concordium x402 payment. See the crawl policy."
        });
        return;
      }

      const parsed = badgeSchema.safeParse(header);
      if (!parsed.success) {
        res.status(403).json({ code: "INVALID_BADGE" });
        return;
      }
      const badge = await deps.verifyBadge({ badge: parsed.data, via: "node" });
      if (!badge.ok) {
        res.status(403).json({ code: badge.code });
        return;
      }
      const signature = req.get("payment-signature");
      if (signature !== undefined || req.get("x-payment") !== undefined) {
        let payload: PaymentPayload;
        try {
          if (!signature || req.get("x-payment") !== undefined) throw new Error();
          payload = decodePaymentSignatureHeader(signature);
          if (!signedSender(payload)) throw new Error();
        } catch {
          res.status(400).json({ code: "INVALID_PAYMENT_SIGNATURE" });
          return;
        }
        if (!matchesBadge(signedSender(payload), badge)) {
          res.status(403).json({ code: "PAYER_BADGE_MISMATCH" });
          return;
        }
      }

      const current: PaidRequest = { badge, offer };
      await context.run(current, () => payment(req, res, (error?: unknown) => {
        if (error) next(error);
        else if (current.verifiedPayer) res.type("html").send(html);
        else res.status(402).json({ code: "PAYMENT_REQUIRED", policy: POLICY_PATH });
      }));
    });
  }

  function requireLocal(req: Request, res: Response, next: express.NextFunction) {
    res.set("Cache-Control", "no-store");
    if (localRequest(req)) next();
    else res.status(403).json({ code: "LOOPBACK_REQUIRED" });
  }

  app.get("/dashboard.css", requireLocal, (_req, res) => res.type("css").send(stylesheet));
  app.get("/dashboard", requireLocal, async (_req, res) => {
    try {
      const snapshot = await journal.snapshot();
      res.type("html").send(dashboardHtml(snapshot, deps.explorer, "Verified", { policy, blocked: blockedRequests }));
    } catch (error) {
      const broken = hasCode(error, "BROKEN_CHAIN");
      res.status(503).type("html").send(dashboardHtml(undefined, deps.explorer,
        broken ? "Broken" : "Unavailable", { policy, blocked: blockedRequests }));
    }
  });
  app.post("/admin/anchor", requireLocal, async (req, res) => {
    try {
      const anchor = await journal.anchor();
      if (req.accepts(["json", "html"]) === "html") {
        res.redirect(303, "/dashboard");
      } else if (anchor) {
        res.status(201).json(anchor);
      } else {
        res.json({ code: "NO_NEW_RECEIPTS" });
      }
    } catch (error) {
      const codes = ["ANCHOR_NOT_CONFIGURED", "ANCHOR_OUTCOME_UNKNOWN", "ANCHOR_RECORD_FAILED", "BROKEN_CHAIN"];
      const code = codes.find((allowed) => hasCode(error, allowed)) ?? "ANCHOR_FAILED";
      const txHash = publicHash(error);
      res.status(503).json({ code, ...(txHash ? { txHash } : {}) });
    }
  });
  app.use((_req, res) => res.status(404).json({ code: "NOT_FOUND" }));
  const handleError: express.ErrorRequestHandler = (_error, _req, res, _next) => {
    if (res.headersSent) {
      res.end();
      return;
    }
    res.status(503).json({ code: "GATE_UNAVAILABLE" });
  };
  app.use(handleError);
  return app;
}
