import { z } from "zod";

export const POLICY_PATH = "/.well-known/ai-crawl-policy.json";
export const BADGE_HEADER = "X-Agent-Badge";

const MAX_U64 = 18_446_744_073_709_551_615n;
export const atomicAmount = z.string()
  .refine((value) => /^[1-9][0-9]{0,19}$/.test(value) && BigInt(value) <= MAX_U64,
    "Use a whole number of atomic units as a string, without a decimal point or currency")
  .describe("Whole number of atomic units, as a string. For CCD, 10000 is 0.01 CCD.");
export const slugSchema = z.string().max(90).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const badgeSchema = z.string().min(1).max(256).regex(/^[a-zA-Z0-9:/-]+$/);
export const assetSchema = z.string().regex(/^[A-Za-z0-9.%-]{1,128}$/);
export const txHashSchema = z.string().regex(/^[a-f0-9]{64}$/);

export function isLoopbackHost(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
}

export function siteOrigin(input: string): string {
  const url = new URL(input);
  if (
    !(url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname))) ||
    url.username || url.password || url.href !== url.origin + "/"
  ) {
    throw new Error("INVALID_SITE");
  }
  return url.origin;
}

export const articlePath = (slug: string) => `/articles/${slug}`;

export const policySchema = z.object({
  version: z.literal(1),
  x402Version: z.literal(2),
  scheme: z.literal("exact"),
  network: z.string().regex(/^ccd:[a-f0-9]{32}$/),
  asset: assetSchema,
  requiredBadge: z.literal(true),
  badgeHeader: z.literal(BADGE_HEADER),
  publisherBadge: badgeSchema,
  facilitatorUrl: z.string().url(),
  terms: z.string().min(1).max(2000),
  articles: z.array(z.object({
    slug: slugSchema,
    path: z.string(),
    amount: atomicAmount
  })).min(1).max(1000)
}).superRefine(({ articles }, ctx) => {
  const seen = new Set<string>();
  for (const { slug, path } of articles) {
    if (path !== articlePath(slug) || seen.has(slug)) {
      ctx.addIssue({ code: "custom", message: "Invalid article listing" });
      return;
    }
    seen.add(slug);
  }
});

export type CrawlPolicy = z.infer<typeof policySchema>;
