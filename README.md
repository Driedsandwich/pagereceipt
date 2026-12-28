# PageReceipt

PageReceipt lets independent writers charge AI crawlers with a Verified by Concordium badge per page while keeping browser access free. Crawlers pay with x402 on Concordium testnet, and writers can anchor batches of payment receipts on-chain. [gate.ts lines 185–220](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/gate.ts#L185-L220) · [gate.ts lines 134–170](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/gate.ts#L134-L170) · [receipts/index.ts lines 162–202](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/receipts/index.ts#L162-L202)

```mermaid
sequenceDiagram
    participant C as Crawler
    participant G as PageReceipt gate
    participant R as CIS-8004 Agent Registry
    participant F as Self-hosted x402 facilitator
    participant T as Concordium testnet
    actor W as Writer

    C->>G: GET article without badge
    G-->>C: HTTP 402 BADGE_REQUIRED
    C->>G: GET article with X-Agent-Badge
    G->>R: Check the badge and read the Agent Card commitment
    R-->>G: Active badge, owner, wallet, card URL and hash
    G->>G: Fetch Agent Card and verify hash and badge
    G-->>C: HTTP 402 with PAYMENT-REQUIRED quote
    C->>G: Retry with badge and signed x402 payment
    G->>F: Verify payment, then settle
    F->>T: Submit transfer with sponsor paying the network fee
    T-->>F: Finalized payment
    F-->>G: Return settlement and transaction hash
    G->>G: Record the publisher receipt
    G-->>C: HTTP 200 with article
    W->>G: Anchor new receipts from the dashboard
    G->>T: Register Data with batch Merkle root and sequence range
    T-->>G: Finalized anchor
```

[gate.ts lines 201–243](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/gate.ts#L201-L243) · [registry/index.ts lines 190–208](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/registry/index.ts#L190-L208) · [quote header test lines 59–62](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/test/gate.test.ts#L59-L62) · [settlement/receipt test lines 147–160](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/test/gate.test.ts#L147-L160) · [journal.ts lines 77–103](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/journal.ts#L77-L103)

## Concordium components used

- **Testnet identity and accounts.** The core's `identity bootstrap` command requests a demonstration identity from the Concordium testnet identity provider and deploys an account credential. For a paid read the crawler and facilitator load their configured account signers, and the gate uses the publisher's registered agent wallet or falls back to the badge owner's account. [cli/index.ts lines 62–69](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/cli/index.ts#L62-L69) · [identity/index.ts lines 24–47](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/identity/index.ts#L24-L47) · [identity/index.ts lines 135–156](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/identity/index.ts#L135-L156) · [identity/node.ts lines 60–96](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/identity/node.ts#L60-L96) · [crawler main.ts lines 12–21](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawler-agent/src/main.ts#L12-L21) · [facilitator main.ts lines 9–23](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/facilitator/src/main.ts#L9-L23) · [gate main.ts lines 43–57](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/main.ts#L43-L57)
- **CIS-8004 Agent Registry and Agent Cards.** The gate requires a Verified by Concordium badge in `X-Agent-Badge` for crawler requests. It resolves the badge through the testnet node, checks that the token is active, and compares the served Agent Card's SHA-256 with the on-chain commitment before checking the card's badge and owner fields. [gate.ts lines 190–220](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/gate.ts#L190-L220) · [registry/node.ts lines 17–35](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/registry/node.ts#L17-L35) · [registry/index.ts lines 115–125](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/registry/index.ts#L115-L125) · [registry/index.ts lines 89–100](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/registry/index.ts#L89-L100) · [registry/index.ts lines 167–175](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/registry/index.ts#L167-L175) · [registry/index.ts lines 190–208](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/registry/index.ts#L190-L208)
- **x402 exact on Concordium with sponsored transactions.** The gate quotes the page price using x402 v2 exact. The crawler signs the transfer to the publisher, and the self-hosted facilitator supplies the sponsor that pays the Concordium network fee and waits for finalization. The buyer checks the finalized transfer against the quoted amount, recipient and fee payer. [gate main.ts lines 30–41](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/main.ts#L30-L41) · [gate.ts lines 151–170](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/gate.ts#L151-L170) · [payments/index.ts lines 130–165](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/payments/index.ts#L130-L165) · [payments/buyer-node.ts lines 13–42](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/payments/buyer-node.ts#L13-L42) · [payments/buyer-node.ts lines 52–64](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/payments/buyer-node.ts#L52-L64) · [facilitator.ts lines 10–17](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/facilitator/src/facilitator.ts#L10-L17) · [facilitator.ts lines 35–42](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/facilitator/src/facilitator.ts#L35-L42) · [facilitator.ts lines 62–77](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/facilitator/src/facilitator.ts#L62-L77) · [Concordium fee handling](https://docs.concordium.com/en/mainnet/learn/transactions/sponsored-transactions.html#fee-handling)
- **Register Data anchoring.** The gate appends each successful payment to a local hash-chain journal. The writer can use the dashboard's **Anchor new receipts** button to commit the next batch's Merkle root and sequence range in a Register Data transaction. [gate.ts lines 120–147](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/gate.ts#L120-L147) · [dashboard form line 63](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/html.ts#L63) · [gate.ts lines 263–277](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/gate.ts#L263-L277) · [journal.ts lines 68–103](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/journal.ts#L68-L103) · [receipts/index.ts lines 148–155](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/receipts/index.ts#L148-L155) · [receipts/index.ts lines 162–181](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/receipts/index.ts#L162-L181) · [receipts/index.ts lines 187–214](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/receipts/index.ts#L187-L214)
- **MCP tool for agents.** The PageReceipt crawler's stdio server exposes `read_paid_page`. It takes a site, slug, badge and per-page price cap, runs the same single-page purchase flow as the CLI, and returns the article HTML and public payment receipt. [crawler mcp.ts lines 7–15](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawler-agent/src/mcp.ts#L7-L15) · [crawler mcp.ts lines 28–35](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawler-agent/src/mcp.ts#L28-L35) · [crawl.ts lines 12–16](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawler-agent/src/crawl.ts#L12-L16) · [crawl.ts lines 126–155](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawler-agent/src/crawl.ts#L126-L155) · [crawler main.ts lines 42–48](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawler-agent/src/main.ts#L42-L48)

## Live testnet run (2026-12-06)

- Crawler badge `12802/0/0d07000000000000`. The on-chain hash matches the served card. [Agent Cards](https://github.com/Driedsandwich/pagereceipt-agent-cards)
- Payment 1 was **0.01 CCD** for `the-quiet-draft`, with crawler network fee **0**. [Payment 1 on CCDExplorer](https://ccdexplorer.io/testnet/transaction/f6925a8a831392c872f6f067923abaa453ab1f1a85f9182796e45d6c84f18ad0)
- Payment 2 was **0.012 CCD**. [Payment 2 on CCDExplorer](https://ccdexplorer.io/testnet/transaction/3e44f106e509afdcf7a15e5c6065c67514af63fc040d5c87d7a9617b12699f5e)
- Receipts **1 to 2** were anchored by committing their Merkle root via Register Data. [Anchor on CCDExplorer](https://ccdexplorer.io/testnet/transaction/3851fa3e6dcb5c2ed414c32006e06e056757369ccf5262170ed603fbbd3eec6c)
- Both payments and the anchor were finalized with outcome `success`. An unbadged request returned HTTP 402 `BADGE_REQUIRED`. [gate.ts lines 201–208](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/gate.ts#L201-L208)
- Public crawler account `42ZBx79jYAstXaPmcgss1FxGzo2eMiNF6La1fgAQytT7YboFTN`.
- Public publisher account `4fTpfJNrcLuyA6nriJxMoNZNuKjuW4U4WeTnqajXVA8sB8gtR3`.

[Demo script](docs/DEMO_SCRIPT.md) · [Path to production](docs/PATH_TO_PRODUCTION.md)

## Build and test

Use Node 20.19 or later in the Node 20 series and npm. The core workspace is included in `packages/concordium-testnet-agent-core/`. Run these commands from the repository root. [root package.json lines 5–13](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/package.json#L5-L13) · [core package.json lines 5–14](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/package.json#L5-L14)

```sh
npm ci
npm run build --workspace concordium-testnet-agent-core
npm run typecheck
npm run build
npm test
```

The default test run uses injected dependencies. The live smoke test is opt-in with `LIVE_TESTNET=1` and requires funded testnet fixtures. [gate test setup lines 18–45](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/test/gate.test.ts#L18-L45) · [live/smoke.test.ts lines 11–30](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/test/live/smoke.test.ts#L11-L30)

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

The workspace also exposes a `crawl` executable. The crawler checks the entire selection against the cap before creating a buyer, then checks each negotiated quote against the advertised per-page amount through the core. Successful lines include the body as JSON-escaped HTML, public payment fields, and `explorerUrl`. After a confirmed purchase, the CLI and MCP tool accept a nonblank article body with HTTP 200, 201 when the purchase creates a receipt, or 203 from a transforming proxy. An incomplete response is reported as `RESOURCE_READ_FAILED` with the saved receipt's transaction hash. On a post-payment failure the diagnostic includes an available public hash. If the paid retry reports `PAYMENT_OUTCOME_UNKNOWN`, reconcile the settlement before making a new purchase, even when no transaction hash is available.

Open `http://127.0.0.1:8787/dashboard`. To anchor newly recorded paid receipts, use its form or run:

```sh
curl -i -X POST http://127.0.0.1:8787/admin/anchor
```

The dashboard shows the local hash-chain verdict and links to finalized recorded batch anchors. Each anchor commits a Merkle root and sequence range using Concordium Register Data. Paid reads and the dashboard remain available while an anchor waits for finalization. Payments recorded after the batch is selected are eligible for a later batch. The dashboard's hash-chain check is local. The chain transaction and committed root can be checked independently. [Register Data](https://docs.concordium.com/en/mainnet/learn/transactions/index.html#register-data)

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

The core also accepts optional `CCD_WALLET_PROXY_URL` and `CCD_REGISTRY_MCP_URL` overrides. The app flows use the node badge path and do not use those services directly. Change the asset, article prices and access terms in `apps/crawl-gate/src/prices.json`, then rebuild. The asset can be `CCD` or a case-sensitive Concordium PLT ID of 1 to 128 characters drawn from ASCII letters, digits, `-`, `.` and `%`. The crawler reserves all case variants of `CCD` and accepts only uppercase `CCD` for the native asset.

## Design notes

- A paid read uses two badges. The crawler sends its own badge in the quote request and again with the signed payment. It uses the publisher badge from the policy to check that the quote pays the correct account. [crawl.ts lines 109–133](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawler-agent/src/crawl.ts#L109-L133) · [payments/index.ts lines 103–117](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/payments/index.ts#L103-L117) · [payments/index.ts lines 130–153](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/payments/index.ts#L130-L153)
- The gate checks that the payment sender is the crawler badge owner or the registered agent wallet, then checks that the facilitator verified that same payer before settling. The gate waits for the receipt to be saved before releasing the article. [gate.ts lines 50–59](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/gate.ts#L50-L59) · [gate.ts lines 97–147](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/gate.ts#L97-L147) · [gate.ts lines 221–243](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/gate.ts#L221-L243)
- A badge identifies an active registry token and ties its Agent Card to a public account. The demonstration credential is used to create a testnet account. [identity/node.ts lines 60–96](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/identity/node.ts#L60-L96) · [registry/index.ts lines 89–100](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/registry/index.ts#L89-L100) · [registry/index.ts lines 119–125](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/registry/index.ts#L119-L125) · [registry/index.ts lines 190–208](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/packages/concordium-testnet-agent-core/src/registry/index.ts#L190-L208)
- On-chain settlement and local receipt writes happen separately. If payment settles and the receipt write fails, the gate reports the public transaction hash. If an anchor has an unknown outcome or its local record fails to save, the gate pauses further anchors in that process. Reconcile known hashes and their receipt ranges before retrying or restarting after either failure or an exit during anchoring. [gate.ts lines 120–147](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/gate.ts#L120-L147) · [gate.ts lines 263–277](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/gate.ts#L263-L277) · [journal.ts lines 77–103](https://github.com/Driedsandwich/pagereceipt/blob/bb36088e2d326f1ef8b713d62c73567c9563f154/apps/crawl-gate/src/journal.ts#L77-L103)

## Verified on testnet

- Badge onboarding and Agent Card verification, plus the HTTP 402 `BADGE_REQUIRED` response for an unbadged crawler. [Live testnet run](#live-testnet-run-2026-12-06)
- Two funded CCD payments with the self-hosted facilitator and a finalized Register Data anchor. [Live testnet run](#live-testnet-run-2026-12-06)

## Not yet verified

- Settlement through the third-party public facilitator. [Public facilitator capabilities](https://ccd-facilitator.fizzl.eu/supported)
- Mainnet behaviour, including performance and fee economics.
- Identity assurance beyond the testnet demonstration credential.
- WordPress or CDN deployment. [Path to production](docs/PATH_TO_PRODUCTION.md)

## Discovery and classification

The policy path, badge header, and price schema are this project's opt-in protocol. The `llms.txt` link helps agents discover it. The crawler accepts up to 1,000 articles in a policy and reads at most 512 KiB of policy JSON. Paid article bodies have a separate 64 KiB limit. Browser detection is a best-effort rule based on client-supplied signals, including the User-Agent. It routes recognized AI crawlers and unidentified HTTP clients into the payment path. [llms.txt proposal](https://llmstxt.org/) · [OpenAI crawler identifiers](https://developers.openai.com/api/docs/bots) · [Anthropic crawler identifiers](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler) · [Common Crawl bot](https://commoncrawl.org/ccbot)

## License

[MIT License](LICENSE).
