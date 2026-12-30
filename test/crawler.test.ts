import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it, vi } from "vitest";
import type { Buyer, BuyerPorts, PurchaseInput } from "concordium-testnet-agent-core/payments";
import { readPaidPages } from "../apps/crawler-agent/src/crawl.js";
import { makeReadPaidPage, startCrawlerMcp } from "../apps/crawler-agent/src/mcp.js";
import { articlePath, BADGE_HEADER, POLICY_PATH, policySchema } from "../shared/policy.js";
import { CRAWLER_BADGE, memoryLog, NETWORK, OFFER, PAY_TO, POLICY, PUBLISHER_BADGE, SECOND_OFFER, SITE, SPONSOR, TX } from "./fixtures.js";

const BASE_INPUT = { badge: CRAWLER_BADGE, site: SITE, maxPerPage: "20000", pages: 1 };

function setup(rawPolicy: unknown = POLICY) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, options) => {
    const req = new Request(input, options);
    if (req.url === SITE + POLICY_PATH) return Response.json(rawPolicy);
    return req.headers.has("payment-signature")
      ? new Response("<h1>Sample paid page</h1>") : new Response(null, { status: 402 });
  });
  let buyerFetch: BuyerPorts["fetch"];
  const payAndFetch = vi.fn<Buyer["payAndFetch"]>(async ({ url }: PurchaseInput) => {
    await buyerFetch!(url, { method: "GET", redirect: "error" });
    const response = await buyerFetch!(url, { method: "GET", headers: { "payment-signature": "test-fixture" } });
    return {
      response, payment: { txHash: TX, payTo: PAY_TO, feePayer: SPONSOR, asset: "CCD", amount: OFFER.amount },
      explorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX}`
    };
  });
  const buyer = vi.fn((ports: Pick<BuyerPorts, "fetch">) => {
    buyerFetch = ports.fetch;
    return { payAndFetch };
  });
  const receipts = memoryLog();
  const deps = { chainId: NETWORK, expectedFeePayer: SPONSOR, fetch, buyer, receipts };
  return { deps, payAndFetch, fetch, buyer, receipts };
}

async function collect(input: Parameters<typeof readPaidPages>[0], deps: Parameters<typeof readPaidPages>[1]) {
  const output = [];
  for await (const page of readPaidPages(input, deps)) output.push(page);
  return output;
}

it("preflights the entire selected batch against the cap before creating a buyer", async () => {
  const { deps, buyer } = setup();
  await expect(collect({ ...BASE_INPUT, maxPerPage: OFFER.amount, pages: 2 }, deps))
    .rejects.toMatchObject({ code: "PRICE_ABOVE_CAP" });
  expect(buyer).not.toHaveBeenCalled();
});

it("reads a maximum-size catalogue before buying its selected page", async () => {
  const articles = Array.from({ length: 1000 }, (_, index) => {
    const slug = `article-${"x".repeat(78)}-${String(index).padStart(3, "0")}`;
    return { slug, path: articlePath(slug), amount: OFFER.amount };
  });
  const policy = { ...POLICY, articles };
  expect(policySchema.safeParse(policy).success).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(policy))).toBeGreaterThan(64 * 1024);
  const { deps, payAndFetch } = setup(policy);
  const selected = articles[articles.length - 1];

  await expect(collect({ ...BASE_INPUT, slug: selected.slug }, deps)).resolves.toEqual([
    expect.objectContaining({ slug: selected.slug, url: SITE + selected.path })
  ]);
  expect(payAndFetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    url: SITE + selected.path, maxAmount: selected.amount
  }));
});

it("binds the publisher badge to the quote and sends the crawler badge on both article GETs", async () => {
  const { deps, fetch, payAndFetch, receipts } = setup();
  const [page] = await collect(BASE_INPUT, deps);
  expect(payAndFetch).toHaveBeenCalledExactlyOnceWith({
    url: SITE + OFFER.path, badge: PUBLISHER_BADGE, asset: "CCD",
    maxAmount: OFFER.amount, expectedFeePayer: SPONSOR
  });
  const calls = fetch.mock.calls.map(([input, options]) => new Request(input, options));
  expect(calls[0].url).toBe(SITE + POLICY_PATH);
  expect(calls[0].headers.get(BADGE_HEADER)).toBeNull();
  expect(calls.slice(1).map((req) => [req.headers.get(BADGE_HEADER), req.redirect, req.method]))
    .toEqual([[CRAWLER_BADGE, "error", "GET"], [CRAWLER_BADGE, "error", "GET"]]);
  expect(calls[2].headers.get("payment-signature")).toBe("test-fixture");
  expect(receipts.append).toHaveBeenCalledExactlyOnceWith({ kind: "payment", data: {
    slug: OFFER.slug, url: SITE + OFFER.path, badge: CRAWLER_BADGE, publisherBadge: PUBLISHER_BADGE,
    txHash: TX, payTo: PAY_TO, feePayer: SPONSOR, asset: "CCD", amount: OFFER.amount
  } });
  expect(page).toMatchObject({ slug: OFFER.slug, body: "<h1>Sample paid page</h1>",
    explorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX}` });
});

it("rejects a policy that tries to send the badge to a different origin", async () => {
  const { deps, buyer } = setup({
    ...POLICY,
    articles: [{ ...OFFER, path: "//elsewhere.example/articles/the-quiet-draft" }]
  });
  await expect(collect(BASE_INPUT, deps)).rejects.toMatchObject({ code: "INVALID_POLICY" });
  expect(buyer).not.toHaveBeenCalled();
});

it("appends the receipt before reading the body and returns a hash for a failed post-payment write", async () => {
  const { deps, receipts, payAndFetch } = setup();
  const response = new Response("This body should be discarded");
  const bodyRead = vi.spyOn(response.body!, "getReader");
  payAndFetch.mockResolvedValueOnce({
    response, payment: { txHash: TX, payTo: PAY_TO, feePayer: SPONSOR, asset: "CCD", amount: OFFER.amount },
    explorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX}`
  });
  receipts.append.mockRejectedValueOnce(new Error("private disk diagnostics"));
  await expect(collect(BASE_INPUT, deps)).rejects.toMatchObject({ code: "RECEIPT_STORE_FAILED", txHash: TX });
  expect(bodyRead).not.toHaveBeenCalled();
});

it("returns the selected one-page result through the MCP tool", async () => {
  const { deps, payAndFetch } = setup();
  const tool = makeReadPaidPage(deps);
  const result = await tool({ ...BASE_INPUT, slug: SECOND_OFFER.slug });
  expect(result.structuredContent).toMatchObject({ slug: SECOND_OFFER.slug, status: 200,
    payment: { txHash: TX } });
  expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  expect(payAndFetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    url: SITE + SECOND_OFFER.path, maxAmount: SECOND_OFFER.amount
  }));
});

it("returns the full article when the paid retry creates a purchase receipt", async () => {
  const { deps, fetch, receipts } = setup();
  const body = "<h1>購入した記事</h1><p>記事の本文です。</p>";
  fetch.mockResolvedValueOnce(Response.json(POLICY))
    .mockResolvedValueOnce(new Response(null, { status: 402 }))
    .mockResolvedValueOnce(new Response(body, {
      status: 201, headers: { "content-type": "text/html", location: "/purchases/" + TX }
    }));

  const result = await makeReadPaidPage(deps)({ ...BASE_INPUT, slug: OFFER.slug });
  expect(result.structuredContent).toMatchObject({ status: 201, body, payment: { txHash: TX } });
  expect(receipts.append).toHaveBeenCalledOnce();
});

it("saves the receipt and stops the batch if HTTP 201 only returns JSON", async () => {
  const { deps, fetch, receipts, payAndFetch } = setup();
  fetch.mockResolvedValueOnce(Response.json(POLICY))
    .mockResolvedValueOnce(new Response(null, { status: 402 }))
    .mockResolvedValueOnce(Response.json({ txHash: TX }, { status: 201 }));

  await expect(collect({ ...BASE_INPUT, pages: 2 }, deps))
    .rejects.toMatchObject({ code: "RESOURCE_READ_FAILED", txHash: TX });
  expect(receipts.append).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    data: expect.objectContaining({ slug: OFFER.slug, txHash: TX })
  }));
  expect(payAndFetch).toHaveBeenCalledOnce();
});

it.each<[number, string | null]>([
  [204, null],
  [206, "<h1>Only part of the article</h1>"],
  [200, ""]
])("reports an incomplete paid article (HTTP %s) with its saved receipt", async (status, body) => {
  const { deps, receipts, payAndFetch } = setup();
  payAndFetch.mockResolvedValueOnce({
    response: new Response(body, { status }),
    payment: { txHash: TX, payTo: PAY_TO, feePayer: SPONSOR, asset: "CCD", amount: OFFER.amount },
    explorerUrl: `https://ccdexplorer.io/testnet/transaction/${TX}`
  });

  await expect(collect(BASE_INPUT, deps)).rejects.toMatchObject({ code: "RESOURCE_READ_FAILED", txHash: TX });
  expect(receipts.append).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    kind: "payment", data: expect.objectContaining({ txHash: TX })
  }));
  expect(payAndFetch).toHaveBeenCalledOnce();
});

it("reads a complete paid article served by a transforming proxy", async () => {
  const { deps, fetch } = setup();
  const body = "<h1>今日の記事</h1>";
  fetch.mockResolvedValueOnce(Response.json(POLICY))
    .mockResolvedValueOnce(new Response(null, { status: 402 }))
    .mockResolvedValueOnce(new Response(body, { status: 203, headers: { "content-type": "text/html" } }));

  const [page] = await collect(BASE_INPUT, deps);
  expect(page).toMatchObject({ status: 203, body, payment: { txHash: TX } });
});

it("refuses an unknown MCP argument before paying", async () => {
  const { deps, payAndFetch } = setup();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = await startCrawlerMcp(deps, serverTransport);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientTransport);
  const { pages: _pages, ...base } = BASE_INPUT;
  const input = { ...base, slug: SECOND_OFFER.slug };
  try {
    const result = await client.callTool({ name: "read_paid_page", arguments: { ...input, max_per_page: "1" } });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("max_per_page");
    expect(payAndFetch).not.toHaveBeenCalled();
  } finally {
    await client.close();
    await server.close();
  }
});
