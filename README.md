# Concordium Crawl Gate

Five original sample articles demonstrate per-page payments for identified crawlers. A browser gets free access. A recognized crawler or a client that sends `X-Agent-Badge` enters the paid flow. A successful payment leaves a publisher receipt with the page, badge, registry owner, asset, amount, and transaction hash.

[Demo script](docs/DEMO_SCRIPT.md) · [Path to production](docs/PATH_TO_PRODUCTION.md)

## Build and test

Use Node 20.19+ and npm. Place the completed core at `packages/concordium-testnet-agent-core/` in this workspace. Its private package must export the `./config`, `./keys`, `./registry`, `./payments`, and `./receipts` subpaths with JavaScript and TypeScript declarations. Then run from this workspace root.

```sh
npm install
npm run build --workspace concordium-testnet-agent-core
npm run typecheck
npm run build
npm test
```

Without the core installed, `npm ci && npm test` runs the offline app tests using injected ports. Application builds and process startup require the core exports. Tests use ephemeral loopback HTTP for Express and in-memory responses for the crawler. They use the installed x402 scheme and middleware with fake chain, facilitator, and receipt dependencies.

## Testnet prerequisites

- Prepare an active publisher badge and an active crawler badge in the configured testnet Agent Registry. Serve each committed Agent Card over public HTTPS. The publisher receives funds at its badge's current agent wallet, or its owner if the wallet is unset. Restart the gate after changing the publisher's badge owner or wallet so the configured quote follows the new payee. [Agent Registry integration](https://docs.concordium.com/en/mainnet/how-to/integrations/agent-registry.html)
- Give the crawler signer enough test CCD for the selected pages. Its exact account address must be the crawler badge owner or agent wallet. Fund the separate facilitator sponsor and the batch anchor signer in test CCD for their network fees. [Testnet wallet and faucet](https://docs.concordium.com/en/mainnet/tutorials/setup-env.html#set-up-a-wallet) · [Sponsored fees](https://docs.concordium.com/en/mainnet/learn/transactions/sponsored-transactions.html)
- Store each signer separately outside the repo. The core's key file is a JSON object with `address` and `signingKeyHex` strings for a 1-of-1 account at credential and key index 0. Use permission mode 0600. Examples below use paths only.
- For a portable recording, use one persistent writable receipts directory outside the repo. Use one writer process per JSONL file, and keep the gate's file separate from the crawler's.

## Run from the workspace root

Terminal 1 starts the testnet sponsor. Leave its listener on loopback and start it before the gate.

```sh
CCD_NETWORK=testnet CCD_KEYS_FILE=/absolute/private/sponsor.json FACILITATOR_PORT=4022 \
  node dist/facilitator/src/main.js
```

Terminal 2 starts the publisher. Put the active publisher badge in `PUBLISHER_BADGE` in this terminal.

```sh
export PUBLISHER_BADGE='<publisher badge>'
CCD_NETWORK=testnet CCD_X402_FACILITATOR_URL=http://127.0.0.1:4022 \
  CCD_KEYS_FILE=/absolute/private/anchor.json GATE_PUBLISHER_BADGE="$PUBLISHER_BADGE" \
  GATE_HOST=127.0.0.1 GATE_PORT=8787 GATE_SITE_URL=http://127.0.0.1:8787 \
  GATE_RECEIPT_FILE=/absolute/private/publisher.receipts.jsonl \
  node dist/apps/crawl-gate/src/main.js
```

Terminal 3 buys two pages. Set `CRAWLER_BADGE` to the crawler's active token badge and `SPONSOR_ADDRESS` to the facilitator sponsor's public account address.

```sh
export CRAWLER_BADGE='<crawler badge>'
export SPONSOR_ADDRESS='<sponsor public account address>'
CCD_NETWORK=testnet CCD_KEYS_FILE=/absolute/private/buyer.json \
  CCD_RECEIPT_FILE=/absolute/private/agent.receipts.jsonl CRAWLER_EXPECTED_FEE_PAYER="$SPONSOR_ADDRESS" \
  npm run --silent --workspace @crawl-gate/crawler crawl -- \
    --site http://127.0.0.1:8787 --badge "$CRAWLER_BADGE" --max-per-page 12000 --pages 2
```

The workspace also exposes a `crawl` executable. The crawler checks the entire selection against the cap before creating a buyer, then checks each negotiated quote against the advertised per-page amount through the core. Successful lines include the body as JSON-escaped HTML, public payment fields, and `explorerUrl`. On a post-payment failure the diagnostic includes an available public hash. Reconcile an ambiguous settlement before running a new purchase.

Open `http://127.0.0.1:8787/dashboard`. To anchor newly recorded paid receipts, use its form or run:

```sh
curl -i -X POST http://127.0.0.1:8787/admin/anchor
```

The dashboard shows the local hash-chain verdict and links to finalized recorded batch anchors. Each anchor commits a Merkle root and sequence range using Concordium Register Data. The dashboard's hash-chain check is local. The chain transaction and committed root can be checked independently. [Register Data](https://docs.concordium.com/en/mainnet/learn/transactions/index.html#register-data)

### MCP

Configure the host to launch `node` with the arguments `/absolute/workspace/dist/apps/crawler-agent/src/main.js` and `mcp`, and the same buyer environment as terminal 3. The stdio server offers `read_paid_page` with `site`, `slug`, `badge`, and `maxPerPage` (a decimal atomic-unit string). Each successful call spends once and returns the article HTML and its receipt. [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

### Environment reference

| Scope | Variable | Setting |
| --- | --- | --- |
| All | `CCD_NETWORK` | Optional, defaults to `testnet`. |
| All | `CCD_GRPC_HOST`, `CCD_GRPC_PORT` | Optional TLS node override. Defaults to `grpc.testnet.concordium.com:20000`. |
| Gate, crawler | `CCD_REGISTRY_CONTRACT`, `CCD_CIS8_CONTRACT` | Optional `index,subindex` pairs. Default testnet values `12802,0` and `12801,0`. |
| Gate, crawler | `CCD_EXPLORER_URL` | Optional explorer base, defaults to `https://ccdexplorer.io/testnet`. |
| Facilitator | `CCD_KEYS_FILE` | Required path to sponsor signer file. |
| Facilitator | `FACILITATOR_PORT` | Optional, defaults to `4022` on `127.0.0.1`. |
| Gate | `CCD_X402_FACILITATOR_URL` | Required, use `http://127.0.0.1:4022` locally. |
| Gate | `GATE_PUBLISHER_BADGE` | Required active badge for the payee. |
| Gate | `CCD_KEYS_FILE` | Required for anchoring. The page and dashboard work without an anchor signer. |
| Gate | `GATE_HOST`, `GATE_PORT` | Optional listener, defaults to `127.0.0.1:8787`. |
| Gate | `GATE_SITE_URL` | Optional canonical origin for x402 resource URLs, defaults to `http://127.0.0.1:<GATE_PORT>`. Set the canonical HTTPS origin for a deployment. |
| Gate | `GATE_RECEIPT_FILE` | Optional, defaults to `./publisher.receipts.jsonl` relative to process working directory. |
| Crawler and MCP | `CCD_KEYS_FILE` | Required path to buyer signer file. |
| Crawler and MCP | `CCD_RECEIPT_FILE` | Optional, defaults to `./agent.receipts.jsonl` relative to process working directory. |
| Crawler and MCP | `CRAWLER_EXPECTED_FEE_PAYER` | Optional public account pin for the sponsor on the quote. |

The core also accepts optional `CCD_WALLET_PROXY_URL` and `CCD_REGISTRY_MCP_URL` overrides. The app flows use the node badge path and do not use those services directly. Change the asset, article prices and access terms in `apps/crawl-gate/src/prices.json`, then rebuild.

## SPEC GAPS

- The core `PurchaseInput.badge` identifies the payee for quote validation. The policy carries an additional `publisherBadge` field. The crawler uses that badge for `payAndFetch` and adds its crawler badge to both GETs through the documented `BuyerPorts.fetch` port.
- The core seller helper exposes no way to bind a request's verified badge to the facilitator's verified payer or await a receipt before releasing the body. The gate uses the same installed x402 Express and Concordium server APIs directly, with a request-scoped facilitator adapter. It checks the signed transaction sender and the verified payer before any settlement call.
- The core badge verdict resolves token status, account, and Agent Card. It exposes no issuer or human-identity assurance verdict. The testnet provider issues demonstration credentials without ID documents. [Badge verification](https://docs.concordium.com/en/mainnet/technical-reference/agent-registry/concordium-badge.html) · [Testnet credentials](https://docs.concordium.com/en/mainnet/tutorials/setup-env.html#set-up-a-wallet)
- The core receipt API exposes no transaction that atomically combines finalization and a local append. A failed post-settlement append returns the public hash. For anchors, the gate persists finalized anchors as action receipts and pauses further anchors in that process after an unresolved anchor or a failed marker append. Reconcile the reported hash and receipt range before retrying or restarting. An abrupt exit between finalization and the marker append needs the same reconciliation.
- The core MCP helper registers a fixed tool set, so the crawler uses the same documented SDK v1 stdio and structured result pattern to register `read_paid_page`. [MCP SDK v1](https://github.com/modelcontextprotocol/typescript-sdk/blob/v1.x/docs/server.md)
- The specification names the core subpath imports. The Job A handoff package manifest has no `exports` map. The completed core must expose the five subpaths listed above. This project depends on the private core workspace package and supplies no core runtime implementation.

## UNCONFIRMED

- Real badge onboarding and resolution with the two demo badges, the funded CCD payment on testnet, the Register Data anchor, and the integrated CCDExplorer views need a rehearsal with real testnet fixtures.
- An independent public facilitator returned HTTP 200 on 2026-12-06 and advertised x402 v2 Concordium testnet exact with a fee payer and an additional `prepare` URL. Settlement with this project's buyer and gate is unconfirmed. The commands above use the included facilitator, built on the pinned Concordium mechanism and the Foundation's endpoint pattern. [Public capability response](https://ccd-facilitator.fizzl.eu/supported) · [Operator's report](https://github.com/x402-foundation/x402/issues/4182) · [Foundation example](https://raw.githubusercontent.com/x402-foundation/x402/main/examples/typescript/facilitator/basic/index.ts) · [Concordium x402 2.28.0 manifest](https://registry.npmjs.org/@x402%2fconcordium/2.28.0)
- Mainnet performance, identity assurance policy, fee economics, and WordPress or edge deployment are pilot work described in the production plan.

## Discovery and classification

The policy path, badge header, and price schema are this project's opt-in protocol. The `llms.txt` link helps agents discover it. Browser detection is a best-effort rule based on client-supplied signals, including the User-Agent. It routes recognized AI crawlers and unidentified HTTP clients into the payment path. [llms.txt proposal](https://llmstxt.org/) · [OpenAI crawler identifiers](https://developers.openai.com/api/docs/bots) · [Anthropic crawler identifiers](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler) · [Common Crawl bot](https://commoncrawl.org/ccbot)
