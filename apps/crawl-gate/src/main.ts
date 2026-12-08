import { readFile } from "node:fs/promises";
import { tokenAddressFromBase58 } from "@concordium/web-sdk";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { loadConfig } from "concordium-testnet-agent-core/config";
import { loadAccountKeys } from "concordium-testnet-agent-core/keys";
import { createRegistry } from "concordium-testnet-agent-core/registry";
import {
  accountExplorerUrl, createFileReceiptStore, createReceiptAnchor, createReceiptLog,
  transactionExplorerUrl, verifyReceiptChain
} from "concordium-testnet-agent-core/receipts";
import { articlePath, policySchema, siteOrigin } from "../../../shared/policy.js";
import { AppError, port, required } from "../../../shared/runtime.js";
import { articles } from "./articles.js";
import { createGate } from "./gate.js";
import prices from "./prices.json" with { type: "json" };

async function main() {
  const config = loadConfig();
  const facilitatorUrl = required(config.facilitatorUrl, "FACILITATOR_URL_REQUIRED");
  const listenPort = port(process.env.GATE_PORT, 8787);
  const host = process.env.GATE_HOST ?? "127.0.0.1";
  const site = siteOrigin(process.env.GATE_SITE_URL ?? `http://127.0.0.1:${listenPort}`);
  const registry = createRegistry(config);
  const publisher = await registry.verifyBadge({
    badge: required(process.env.GATE_PUBLISHER_BADGE, "PUBLISHER_BADGE_REQUIRED"),
    via: "node"
  });
  if (!publisher.ok) throw new AppError(`PUBLISHER_${publisher.code}`);

  const policy = policySchema.parse({
    version: 1,
    x402Version: 2,
    scheme: "exact",
    network: config.chainId,
    asset: prices.asset,
    requiredBadge: true,
    badgeHeader: "X-Agent-Badge",
    publisherBadge: publisher.badge.short,
    facilitatorUrl,
    terms: prices.terms,
    articles: articles.map(({ slug }) => ({ slug, path: articlePath(slug), amount: prices.prices[slug] }))
  });
  const store = createFileReceiptStore(process.env.GATE_RECEIPT_FILE ?? "./publisher.receipts.jsonl");
  const submitAnchor = process.env.CCD_KEYS_FILE === undefined
    ? undefined : createReceiptAnchor(config, await loadAccountKeys());
  const app = createGate({
    policy,
    site,
    payTo: publisher.agent.agentWallet ?? publisher.agent.owner,
    stylesheet: await readFile(
      new URL("../../../../apps/crawl-gate/public/dashboard.css", import.meta.url), "utf8"
    )
  }, {
    verifyBadge: (input) => registry.verifyBadge(input),
    receipts: createReceiptLog(config, store, { submitAnchor }),
    verifyReceiptChain,
    facilitator: new HTTPFacilitatorClient({ url: facilitatorUrl }),
    explorer: {
      account: (owner) => accountExplorerUrl(config, owner),
      transaction: (txHash) => transactionExplorerUrl(config, txHash),
      token: (badge) => {
        const { contract, id } = tokenAddressFromBase58(badge);
        return `${config.explorerUrl}/token/${contract.index}/${contract.subindex}/${id}`;
      }
    }
  });
  const server = app.listen(listenPort, host, () => console.info(`Publisher listening for ${site}`));
  server.on("error", () => {
    console.error("GATE_LISTEN_FAILED");
    process.exitCode = 1;
  });
}

main().catch((error: unknown) => {
  console.error(error instanceof AppError ? error.code : "GATE_START_FAILED");
  process.exitCode = 1;
});
