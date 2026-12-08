import { parseArgs } from "node:util";
import { loadConfig } from "concordium-testnet-agent-core/config";
import { loadAccountKeys } from "concordium-testnet-agent-core/keys";
import { createBuyer } from "concordium-testnet-agent-core/payments";
import { createFileReceiptStore, createReceiptLog } from "concordium-testnet-agent-core/receipts";
import { AppError } from "../../../shared/runtime.js";
import { crawlError, readPaidPages } from "./crawl.js";
import { startCrawlerMcp } from "./mcp.js";

const usage = "PageReceipt crawler\n\ncrawl --site <url> --badge <badge> --max-per-page <atomic units> --pages <n>\ncrawl mcp";

function createPorts(): Parameters<typeof readPaidPages>[1] {
  const config = loadConfig();
  const store = createFileReceiptStore(process.env.CCD_RECEIPT_FILE ?? "./agent.receipts.jsonl");
  return {
    chainId: config.chainId,
    expectedFeePayer: process.env.CRAWLER_EXPECTED_FEE_PAYER,
    fetch,
    buyer: async (ports) => createBuyer(config, await loadAccountKeys(), ports),
    receipts: createReceiptLog(config, store)
  };
}

async function main(argv: string[]) {
  if (argv[0] === "mcp" && argv.length === 1) {
    await startCrawlerMcp(createPorts());
    return;
  }
  if (argv.length === 0 || (argv.length === 1 && argv[0] === "--help")) {
    console.info(usage);
    return;
  }
  const { values } = parseArgs({
    args: argv,
    options: {
      site: { type: "string" },
      badge: { type: "string" },
      "max-per-page": { type: "string" },
      pages: { type: "string" }
    }
  });
  const { site, badge, "max-per-page": maxPerPage, pages } = values;
  if (!site || !badge || !maxPerPage || !pages || !/^[1-9][0-9]{0,3}$/.test(pages)) {
    throw new AppError("INVALID_CRAWL_INPUT");
  }
  for await (const page of readPaidPages({ site, badge, maxPerPage, pages: Number(pages) }, createPorts())) {
    console.info(JSON.stringify(page));
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(JSON.stringify(crawlError(error)));
  process.exitCode = error instanceof AppError && error.code === "INVALID_CRAWL_INPUT" ? 2 : 1;
});
