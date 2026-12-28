import { createServer } from "node:http";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { TokenId } from "@concordium/web-sdk/plt";
import {
  decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader
} from "@x402/core/http";
import type { FacilitatorClient } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { classifyRequest, createGate } from "../apps/crawl-gate/src/gate.js";
import { readPaidPages } from "../apps/crawler-agent/src/crawl.js";
import { BADGE_HEADER, POLICY_PATH, policySchema } from "../shared/policy.js";
import {
  ANCHOR_TX, badgeVerdict, BROWSER, CRAWLER_BADGE, memoryLog, NETWORK, OFFER, OWNER,
  PAY_TO, POLICY, PUBLISHER_BADGE, SECOND_OFFER, SITE, SPONSOR, TX, WALLET
} from "./fixtures.js";

const EXPLORER = "https://ccdexplorer.io/testnet";

function setup(policy = POLICY) {
  const receipts = memoryLog();
  const verifyBadge = vi.fn(async () => badgeVerdict());
  const verifyReceiptChain = vi.fn<Parameters<typeof createGate>[1]["verifyReceiptChain"]>(() => ({ ok: true }));
  const facilitator = {
    getSupported: vi.fn<FacilitatorClient["getSupported"]>(async () => ({
      kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer: SPONSOR } }],
      extensions: [], signers: { "ccd:*": [SPONSOR] }
    })),
    verify: vi.fn<FacilitatorClient["verify"]>(async (payload) => ({
      isValid: true, payer: (payload.payload.signedTransaction as { header: { sender: string } }).header.sender
    })),
    settle: vi.fn<FacilitatorClient["settle"]>(async (payload) => ({
      success: true, network: NETWORK, transaction: TX,
      payer: (payload.payload.signedTransaction as { header: { sender: string } }).header.sender
    }))
  };
  const app = createGate({
    policy, site: SITE, payTo: PAY_TO, stylesheet: "body { margin: 0; }"
  }, {
    receipts, verifyBadge, verifyReceiptChain, facilitator,
    explorer: {
      account: (owner) => `${EXPLORER}/account/${owner}`,
      token: () => `${EXPLORER}/token/12802/0/0100000000000000`,
      transaction: (tx) => `${EXPLORER}/transaction/${tx}`
    }
  });
  return { app, receipts, verifyBadge, verifyReceiptChain, facilitator };
}

const onBadge = (app: ReturnType<typeof createGate>, path = OFFER.path) =>
  request(app).get(path).set(BADGE_HEADER, CRAWLER_BADGE).set("User-Agent", BROWSER);

function signature(sender: string, terms: PaymentRequirements): string {
  const payload: PaymentPayload = {
    x402Version: 2, accepted: terms, resource: { url: SITE + OFFER.path },
    payload: { signedTransaction: { version: 1, header: { sender } } }
  };
  return encodePaymentSignatureHeader(payload);
}

async function quote(app: ReturnType<typeof createGate>, path = OFFER.path) {
  const result = await onBadge(app, path).expect(402);
  return decodePaymentRequiredHeader(result.headers["payment-required"]);
}

describe("request classification", () => {
  it.each([
    [BROWSER, undefined, "human"],
    [`${BROWSER} GPTBot/1.3`, undefined, "crawler"],
    ["claude-searchbot/1.0", undefined, "crawler"],
    ["curl/8.0", undefined, "crawler"],
    [undefined, undefined, "crawler"],
    [BROWSER, CRAWLER_BADGE, "crawler"],
    [BROWSER, "", "crawler"]
  ])("classifies User-Agent %s and badge %s as %s", (ua, badge, expected) => {
    expect(classifyRequest(ua, badge)).toBe(expected);
  });
});

describe("publisher gate", () => {
  it("serves a normal browser for free without a badge check or receipt", async () => {
    const { app, receipts, verifyBadge } = setup();
    const response = await request(app).get(OFFER.path).set("User-Agent", BROWSER).expect(200);
    expect(response.text).toContain("On Thursday mornings");
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(verifyBadge).not.toHaveBeenCalled();
    expect(receipts.append).not.toHaveBeenCalled();
  });

  it("returns policy instructions and no article to an unbadged crawler", async () => {
    const { app, facilitator, verifyBadge } = setup();
    const response = await request(app).get(OFFER.path).set("User-Agent", "GPTBot/1.3")
      .expect("Content-Type", /json/).expect(402);
    expect(response.body).toMatchObject({ code: "BADGE_REQUIRED", badgeHeader: BADGE_HEADER, policy: POLICY_PATH });
    expect(response.body.message).toContain("Verified by Concordium");
    expect(response.text).not.toContain("On Thursday mornings");
    expect(response.headers["payment-required"]).toBeUndefined();
    expect(verifyBadge).not.toHaveBeenCalled();
    expect(facilitator.verify).not.toHaveBeenCalled();
  });

  it("returns a node badge rejection verdict without entering payment", async () => {
    const { app, verifyBadge, facilitator } = setup();
    verifyBadge.mockResolvedValueOnce({ ok: false, code: "AGENT_INACTIVE" });
    const response = await onBadge(app).expect(403);
    expect(response.body).toEqual({ code: "AGENT_INACTIVE" });
    expect(verifyBadge).toHaveBeenCalledWith({ badge: CRAWLER_BADGE, via: "node" });
    expect(facilitator.verify).not.toHaveBeenCalled();
  });

  it("serves the machine-readable policy and lists the same price as each x402 quote", async () => {
    const { app } = setup();
    const response = await request(app).get(POLICY_PATH).expect(200);
    expect(response.body).toEqual(POLICY);
    const llms = await request(app).get("/llms.txt").expect(200);
    expect(llms.text).toContain(SITE + POLICY_PATH);

    for (const item of POLICY.articles) {
      const payment = await quote(app, item.path);
      expect(payment.x402Version).toBe(2);
      expect(payment.resource?.url).toBe(SITE + item.path);
      expect(payment.accepts).toEqual([expect.objectContaining({
        scheme: "exact", network: NETWORK, asset: "CCD", payTo: PAY_TO,
        amount: item.amount, extra: expect.objectContaining({ feePayer: SPONSOR })
      })]);
    }
  });

  it("blocks a sender unrelated to the badge before verify or settlement", async () => {
    const { app, facilitator, receipts } = setup();
    const offer = await quote(app);
    const response = await onBadge(app).set("payment-signature", signature(PAY_TO, offer.accepts[0])).expect(403);
    expect(response.body).toEqual({ code: "PAYER_BADGE_MISMATCH" });
    expect(facilitator.verify).not.toHaveBeenCalled();
    expect(facilitator.settle).not.toHaveBeenCalled();
    expect(receipts.append).not.toHaveBeenCalled();
  });

  it("quotes and records a token ID containing a dot and percent sign", async () => {
    const asset = TokenId.fromString("Reader.Pass%").value;
    const policy = policySchema.parse({ ...POLICY, asset });
    const { app, receipts } = setup(policy);
    const discovery = await request(app).get(POLICY_PATH).expect(200);
    expect(discovery.body.asset).toBe(asset);
    const offer = await quote(app);
    expect(offer.accepts[0].asset).toBe(asset);

    await onBadge(app).set("payment-signature", signature(OWNER, offer.accepts[0])).expect(200);
    expect(receipts.append).toHaveBeenCalledExactlyOnceWith({
      kind: "payment", data: expect.objectContaining({ asset })
    });
  });

  it("never settles when the facilitator's verified payer differs from the signed sender", async () => {
    const { app, facilitator, receipts } = setup();
    const offer = await quote(app);
    facilitator.verify.mockResolvedValueOnce({ isValid: true, payer: WALLET });
    const result = await onBadge(app).set("payment-signature", signature(OWNER, offer.accepts[0])).expect(402);
    expect(result.text).not.toContain("On Thursday mornings");
    expect(facilitator.settle).not.toHaveBeenCalled();
    expect(receipts.append).not.toHaveBeenCalled();
  });

  it.each([OWNER, WALLET])("settles a bound payer %s and records the six public fields", async (payer) => {
    const { app, facilitator, receipts } = setup();
    const offer = await quote(app);
    expect(receipts.append).not.toHaveBeenCalled();
    const response = await onBadge(app).set("payment-signature", signature(payer, offer.accepts[0])).expect(200);
    expect(response.text).toContain("On Thursday mornings");
    expect(decodePaymentResponseHeader(response.headers["payment-response"]))
      .toMatchObject({ success: true, network: NETWORK, transaction: TX, payer });
    expect(facilitator.verify).toHaveBeenCalledOnce();
    expect(facilitator.settle).toHaveBeenCalledOnce();
    expect(receipts.append).toHaveBeenCalledExactlyOnceWith({ kind: "payment", data: {
      slug: OFFER.slug, badge: CRAWLER_BADGE, owner: OWNER, amount: OFFER.amount, asset: "CCD", txHash: TX
    } });
    expect(facilitator.settle.mock.invocationCallOrder[0]).toBeLessThan(receipts.append.mock.invocationCallOrder[0]);
  });

  it("withholds the article and returns the public hash after a receipt write failure", async () => {
    const { app, receipts } = setup();
    const offer = await quote(app);
    receipts.append.mockRejectedValueOnce(new Error("private disk details"));
    const rejected = await onBadge(app).set("payment-signature", signature(OWNER, offer.accepts[0])).expect(402);
    expect(rejected.body).toEqual({ code: "RECEIPT_STORE_FAILED", txHash: TX });
    expect(rejected.text).not.toMatch(/private disk details|On Thursday mornings/);
  });

  it("forwards an unknown settlement outcome from the facilitator even without a hash", async () => {
    const { app, facilitator, receipts } = setup();
    const offer = await quote(app);
    facilitator.settle.mockResolvedValueOnce({
      success: false, network: NETWORK, transaction: "", errorReason: "PAYMENT_OUTCOME_UNKNOWN"
    });
    const result = await onBadge(app)
      .set("payment-signature", signature(OWNER, offer.accepts[0])).expect(402);
    expect(result.body).toEqual({ code: "PAYMENT_OUTCOME_UNKNOWN" });
    expect(decodePaymentResponseHeader(result.headers["payment-response"])).toMatchObject({
      success: false, errorReason: "PAYMENT_OUTCOME_UNKNOWN"
    });
    expect(receipts.append).not.toHaveBeenCalled();
  });

  it("does not open an article when a different page's price is signed", async () => {
    const { app, facilitator } = setup();
    const other = await quote(app, SECOND_OFFER.path);
    await onBadge(app).set("payment-signature", signature(OWNER, other.accepts[0])).expect(402);
    expect(facilitator.settle).not.toHaveBeenCalled();
  });

  it("guards local operations, anchors new receipts once and links all public records", async () => {
    const { app, receipts, verifyReceiptChain } = setup();
    const offer = await quote(app);
    await onBadge(app).set("payment-signature", signature(OWNER, offer.accepts[0])).expect(200);
    await request(app).get("/dashboard").set("Host", "public.example").expect(403);
    await request(app).get("/dashboard").set("X-Forwarded-For", "127.0.0.1").expect(403);
    await request(app).post("/admin/anchor").set("Origin", "https://elsewhere.example").expect(403);
    expect(receipts.anchorBatch).not.toHaveBeenCalled();

    const anchor = await request(app).post("/admin/anchor").expect(201);
    expect(anchor.body).toMatchObject({ from: 1, through: 1, txHash: ANCHOR_TX });
    const second = await request(app).post("/admin/anchor").expect(200);
    expect(second.body).toEqual({ code: "NO_NEW_RECEIPTS" });
    expect(receipts.anchorBatch).toHaveBeenCalledExactlyOnceWith({ from: 1, through: 1 });

    const dashboard = await request(app).get("/dashboard").expect(200);
    for (const item of [
      "Receipt chain: Verified", CRAWLER_BADGE, OWNER, OFFER.slug, OFFER.amount,
      `${EXPLORER}/transaction/${TX}`, `${EXPLORER}/transaction/${ANCHOR_TX}`,
      `${EXPLORER}/token/12802/0/0100000000000000`
    ]) expect(dashboard.text).toContain(item);
    expect(verifyReceiptChain).toHaveBeenLastCalledWith(await receipts.list());
  });

  it("buys a page through policy discovery and saves matching crawler and publisher receipts", async () => {
    const { app, receipts } = setup();
    const crawlerReceipts = memoryLog();
    const localFetch: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      expect(url.origin).toBe(SITE);
      const response = await request(app).get(url.pathname).set(Object.fromEntries(req.headers));
      const headers = new Headers();
      for (const [name, value] of Object.entries(response.headers)) {
        if (typeof value === "string") headers.set(name, value);
      }
      return new Response(response.text, { status: response.status, headers });
    };
    const reader = readPaidPages({ site: SITE, badge: CRAWLER_BADGE, maxPerPage: OFFER.amount, pages: 1 }, {
      chainId: NETWORK, fetch: localFetch, receipts: crawlerReceipts,
      buyer: ({ fetch }) => ({
        async payAndFetch(input) {
          expect(input.badge).toBe(PUBLISHER_BADGE);
          const quote = await fetch!(input.url);
          expect(quote.status).toBe(402);
          const terms = decodePaymentRequiredHeader(quote.headers.get("payment-required")!).accepts[0];
          const response = await fetch!(input.url, {
            headers: { "payment-signature": signature(OWNER, terms) }
          });
          const settlement = decodePaymentResponseHeader(response.headers.get("payment-response")!);
          return { response, payment: {
            txHash: settlement.transaction, payTo: terms.payTo, feePayer: SPONSOR,
            amount: terms.amount, asset: terms.asset
          }, explorerUrl: `${EXPLORER}/transaction/${settlement.transaction}` };
        }
      })
    });
    const pages = [];
    for await (const page of reader) pages.push(page);
    expect(pages).toEqual([expect.objectContaining({
      body: expect.stringContaining("On Thursday mornings"), payment: expect.objectContaining({ txHash: TX })
    })]);
    expect((await receipts.list())[0].data).toMatchObject({ txHash: TX, badge: CRAWLER_BADGE });
    expect((await crawlerReceipts.list())[0].data).toMatchObject({ txHash: TX, badge: CRAWLER_BADGE });
  });

  it("does not anchor a later payment on a queued repeat of the anchor action", async () => {
    const { app, receipts, facilitator } = setup();
    const firstQuote = await quote(app);
    const secondQuote = await quote(app, SECOND_OFFER.path);
    await onBadge(app).set("payment-signature", signature(OWNER, firstQuote.accepts[0])).expect(200);

    let announceSubmission!: () => void;
    let finishFinalization!: () => void;
    const submitted = new Promise<void>((resolve) => { announceSubmission = resolve; });
    const finalization = new Promise<void>((resolve) => { finishFinalization = resolve; });
    const submit = receipts.anchorBatch.getMockImplementation()!;
    receipts.anchorBatch.mockImplementationOnce(async (range) => {
      announceSubmission();
      await finalization;
      return submit(range);
    });
    const first = request(app).post("/admin/anchor").then((response) => response);
    await submitted;

    let announceRepeat!: () => void;
    const repeated = new Promise<void>((resolve) => { announceRepeat = resolve; });
    const repeat = request(createServer((req, res) => {
      app(req, res);
      announceRepeat();
    })).post("/admin/anchor").then((response) => response);
    await repeated;

    let announcePayment!: () => void;
    const paymentStarted = new Promise<void>((resolve) => { announcePayment = resolve; });
    facilitator.settle.mockImplementationOnce(async () => {
      setImmediate(announcePayment);
      return { success: true, network: NETWORK, transaction: "c".repeat(64), payer: OWNER };
    });
    const payment = onBadge(app, SECOND_OFFER.path)
      .set("payment-signature", signature(OWNER, secondQuote.accepts[0])).then((response) => response);
    await paymentStarted;
    finishFinalization();

    const [firstResult, repeatResult, paymentResult] = await Promise.all([first, repeat, payment]);
    expect(firstResult.status).toBe(201);
    expect(paymentResult.status).toBe(200);
    expect(repeatResult.status).toBe(200);
    expect(repeatResult.body).toEqual({ code: "NO_NEW_RECEIPTS" });
    expect(receipts.anchorBatch).toHaveBeenCalledExactlyOnceWith({ from: 1, through: 1 });
    const later = await request(app).post("/admin/anchor").expect(201);
    expect(later.body).toMatchObject({ from: 2 });
    expect(receipts.anchorBatch).toHaveBeenCalledTimes(2);
  });

  it("shows a broken chain without rendering accounting rows", async () => {
    const { app, verifyReceiptChain } = setup();
    verifyReceiptChain.mockReturnValue({ ok: false, code: "BROKEN_CHAIN", index: 0 });
    const dashboard = await request(app).get("/dashboard").expect(503);
    expect(dashboard.text).toContain("Receipt chain: Broken");
    expect(dashboard.text).not.toContain("<table>");
  });
});
