import { AccountAddress } from "@concordium/web-sdk";
import { CONCORDIUM_TESTNET_CAIP2 } from "@x402/concordium";
import type { Network } from "@x402/core/types";
import type { BadgeVerdict } from "concordium-testnet-agent-core/registry";
import type { Receipt, ReceiptInput } from "concordium-testnet-agent-core/receipts";
import { vi } from "vitest";
import { articles } from "../apps/crawl-gate/src/articles.js";
import prices from "../apps/crawl-gate/src/prices.json" with { type: "json" };
import { articlePath, BADGE_HEADER, type CrawlPolicy } from "../shared/policy.js";

export const NETWORK = CONCORDIUM_TESTNET_CAIP2;
export const SITE = "http://127.0.0.1:8787";
// Deterministic address bytes for in-memory tests. No account keys are generated.
const account = (byte: number) => AccountAddress.toBase58(
  AccountAddress.fromBuffer(new Uint8Array(32).fill(byte).buffer)
);
export const OWNER = account(1);
export const WALLET = account(2);
export const PAY_TO = account(3);
export const SPONSOR = account(4);
export const CRAWLER_BADGE = "ExampleCrawlerBadge";
export const PUBLISHER_BADGE = "ExamplePublisherBadge";
export const TX = "a".repeat(64);
export const ANCHOR_TX = "b".repeat(64);
export const BROWSER = "Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/128.0";
export const [OFFER, SECOND_OFFER] = articles.map(({ slug }) => ({
  slug, path: articlePath(slug), amount: prices.prices[slug]
}));

export const POLICY: CrawlPolicy = {
  version: 1, x402Version: 2, scheme: "exact", network: NETWORK,
  asset: "CCD", requiredBadge: true, badgeHeader: BADGE_HEADER, publisherBadge: PUBLISHER_BADGE,
  facilitatorUrl: "http://127.0.0.1:4022", terms: prices.terms,
  articles: articles.map(({ slug }) => ({ slug, path: articlePath(slug), amount: prices.prices[slug] }))
};

export function badgeVerdict(): BadgeVerdict {
  return { ok: true, badge: {
    short: CRAWLER_BADGE, caip19: `${NETWORK}/cis-2:${CRAWLER_BADGE}`, tokenIdHex: "0100000000000000"
  }, agent: {
    tokenIdHex: "0100000000000000", status: "Active", owner: OWNER, agentWallet: WALLET,
    cardUrl: "https://agent.example/card.json", cardHash: "d".repeat(64)
  }, via: "node" };
}

export function memoryLog(stored: Receipt[] = []) {
  return {
    append: vi.fn(async (input: ReceiptInput): Promise<Receipt> => {
      const record = {
        ...structuredClone(input), sequence: stored.length + 1, at: "2026-01-01T00:00:00.000Z",
        prevHash: stored.at(-1)?.hash ?? "0".repeat(64), hash: "c".repeat(64)
      };
      stored.push(record);
      return record;
    }),
    list: vi.fn(async ({ after = 0, limit = 100 } = {}) =>
      structuredClone(stored.slice(after, after + limit))),
    anchorBatch: vi.fn(async (range: { from: number; through: number }) => ({
      ...range, root: "e".repeat(64), txHash: ANCHOR_TX,
      explorerUrl: `https://ccdexplorer.io/testnet/transaction/${ANCHOR_TX}`
    }))
  };
}

export const PAYMENT_TERMS = {
  scheme: "exact", network: NETWORK as Network, asset: "CCD",
  amount: OFFER.amount, payTo: PAY_TO, maxTimeoutSeconds: 300,
  extra: { feePayer: SPONSOR }
};
