import request from "supertest";
import { expect, it, vi } from "vitest";
import { verifyReceiptChain } from "concordium-testnet-agent-core/receipts";
import { createGate } from "../apps/crawl-gate/src/gate.js";
import { badgeVerdict, memoryLog, OFFER, PAY_TO, POLICY, SITE } from "./fixtures.js";

it("shows two blocked scrapers after two BADGE_REQUIRED responses", async () => {
  const app = createGate({ policy: POLICY, site: SITE, payTo: PAY_TO, stylesheet: "" }, {
    receipts: memoryLog(),
    verifyReceiptChain,
    verifyBadge: async () => badgeVerdict(),
    facilitator: {
      getSupported: async () => ({ kinds: [], extensions: [], signers: {} }),
      verify: vi.fn(),
      settle: vi.fn()
    },
    explorer: {
      account: (owner) => `https://ccdexplorer.io/testnet/account/${owner}`,
      token: (badge) => `https://ccdexplorer.io/testnet/token/${badge}`,
      transaction: (hash) => `https://ccdexplorer.io/testnet/transaction/${hash}`
    }
  });

  const before = await request(app).get("/dashboard").expect(200);
  expect(before.text).toContain("0 blocked");

  for (let count = 0; count < 2; count++) {
    const response = await request(app).get(OFFER.path).set("User-Agent", "GPTBot/1.3").expect(402);
    expect(response.body.code).toBe("BADGE_REQUIRED");
  }

  const dashboard = await request(app).get("/dashboard").expect(200);
  expect(dashboard.text).toContain("2 blocked");
});
