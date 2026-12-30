import { z } from "zod";
import type { Account, Json } from "concordium-testnet-agent-core/config";
import type { Buyer, BuyerPorts, Purchase } from "concordium-testnet-agent-core/payments";
import type { ReceiptLog } from "concordium-testnet-agent-core/receipts";
import {
  atomicAmount, BADGE_HEADER, badgeSchema, POLICY_PATH, policySchema, siteOrigin, slugSchema
} from "../../../shared/policy.js";
import { AppError, hasCode, publicHash } from "../../../shared/runtime.js";

const MAX_BODY_BYTES = 64 * 1024;
// A catalogue can contain 1,000 long slugs and their full paths.
const MAX_POLICY_BYTES = 512 * 1024;

export const crawlInput = z.object({
  site: z.string().max(2048),
  badge: badgeSchema,
  maxPerPage: atomicAmount
});

type CrawlInput = z.infer<typeof crawlInput> & { pages: number; slug?: string };
type CrawlerPorts = {
  chainId: string;
  expectedFeePayer?: Account;
  fetch: NonNullable<BuyerPorts["fetch"]>;
  buyer: (ports: Pick<BuyerPorts, "fetch">) => Buyer | Promise<Buyer>;
  receipts: Pick<ReceiptLog, "append">;
};

export type PaidPage = {
  url: string;
  slug: string;
  badge: string;
  body: string;
  status: number;
  payment: Purchase["payment"];
  explorerUrl: string;
};

async function readBody(response: Response, maxBytes = MAX_BODY_BYTES): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      size += chunk.value.byteLength;
      if (size > maxBytes) throw new AppError("BODY_TOO_LARGE");
      text += decoder.decode(chunk.value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

const purchaseErrors = [
  "INVALID_PURCHASE", "BADGE_REJECTED", "PAYMENT_REQUIRED", "INVALID_QUOTE",
  "PAY_TO_MISMATCH", "PAYMENT_SIGN_FAILED", "PAYMENT_REQUEST_FAILED",
  "PAYMENT_REJECTED", "PAYMENT_OUTCOME_UNKNOWN", "KEYS_PATH_REQUIRED",
  "KEYS_READ_FAILED", "INVALID_KEYS_FILE"
];

export function crawlError(error: unknown): Record<string, Json> {
  const code = error instanceof AppError ? error.code : "CRAWL_FAILED";
  const txHash = publicHash(error);
  return { code, ...(txHash ? { txHash } : {}) };
}

export async function* readPaidPages(input: CrawlInput, deps: CrawlerPorts): AsyncGenerator<PaidPage> {
  const values = crawlInput.safeParse(input);
  if (!values.success || !Number.isSafeInteger(input.pages) || input.pages < 1 || input.pages > 1000 ||
      (input.slug !== undefined && (input.pages !== 1 || !slugSchema.safeParse(input.slug).success))) {
    throw new AppError("INVALID_CRAWL_INPUT");
  }
  let site: string;
  try {
    site = siteOrigin(values.data.site);
  } catch {
    throw new AppError("INVALID_SITE");
  }
  const { badge, maxPerPage } = values.data;
  let raw: unknown;
  try {
    const response = await deps.fetch(new URL(POLICY_PATH, site).href, {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { accept: "application/json" }
    });
    if (response.status !== 200) throw new Error();
    raw = JSON.parse(await readBody(response, MAX_POLICY_BYTES));
  } catch {
    throw new AppError("POLICY_UNAVAILABLE");
  }
  const parsed = policySchema.safeParse(raw);
  if (!parsed.success || parsed.data.network !== deps.chainId) throw new AppError("INVALID_POLICY");

  const policy = parsed.data;
  const targets = input.slug === undefined
    ? policy.articles.slice(0, input.pages)
    : policy.articles.filter((article) => article.slug === input.slug);
  if (targets.length !== input.pages) throw new AppError("PAGES_UNAVAILABLE");
  if (targets.some(({ amount }) => BigInt(amount) > BigInt(maxPerPage))) {
    throw new AppError("PRICE_ABOVE_CAP");
  }
  const allowedUrls = new Set(targets.map(({ path }) => new URL(path, site).href));

  // The core's badge identifies the payee. The HTTP header independently identifies the crawler.
  const fetchWithBadge: typeof fetch = async (resource, init) => {
    const request = new Request(resource, init);
    if (request.method !== "GET" || !allowedUrls.has(request.url)) {
      throw new AppError("UNEXPECTED_BUYER_REQUEST");
    }
    const headers = new Headers(request.headers);
    headers.set(BADGE_HEADER, badge);
    return deps.fetch(request, { headers, redirect: "error" });
  };
  let buyer: Buyer;
  try {
    buyer = await deps.buyer({ fetch: fetchWithBadge });
  } catch (error) {
    throw new AppError(purchaseErrors.find((code) => hasCode(error, code)) ?? "BUYER_SETUP_FAILED");
  }

  for (const { slug, path, amount } of targets) {
    const url = new URL(path, site).href;
    let purchase: Purchase;
    try {
      purchase = await buyer.payAndFetch({
        url, badge: policy.publisherBadge, asset: policy.asset, maxAmount: amount,
        ...(deps.expectedFeePayer ? { expectedFeePayer: deps.expectedFeePayer } : {})
      });
    } catch (error) {
      throw new AppError(
        purchaseErrors.find((code) => hasCode(error, code)) ?? "PAYMENT_OUTCOME_UNKNOWN",
        publicHash(error)
      );
    }
    const { payment, explorerUrl, response } = purchase;
    try {
      await deps.receipts.append({ kind: "payment", data: {
        slug, url, badge, publisherBadge: policy.publisherBadge, ...payment
      } });
    } catch {
      await response.body?.cancel().catch(() => {});
      throw new AppError("RECEIPT_STORE_FAILED", payment.txHash);
    }
    let body: string;
    try {
      // A purchase can create a receipt (201), and a proxy can transform a full article (203).
      const jsonReceipt = response.status === 201 &&
        /^application\/(?:[^;\s/]+\+)?json\s*(?:;|$)/i.test(response.headers.get("content-type") ?? "");
      if (jsonReceipt || (response.status !== 200 && response.status !== 201 && response.status !== 203)) {
        void response.body?.cancel().catch(() => {});
        throw new Error();
      }
      body = await readBody(response);
      if (!body.trim()) throw new Error();
    } catch {
      throw new AppError("RESOURCE_READ_FAILED", payment.txHash);
    }
    yield { url, slug, badge, body, status: response.status, payment, explorerUrl };
  }
}
