# PageReceipt three-minute demo

Record on Concordium testnet using the [run commands](../README.md#run-from-the-workspace-root). Rehearse with two active badges and their committed Agent Cards, a funded buyer, a funded sponsor, and a funded anchor signer. Start with a fresh publisher receipt file so the demonstrated purchase and anchor are easy to find. Keep signer files, credentials, and private wallet screens off camera. Capture the complete payment and anchor before editing any waiting time. [Hackathon submission and judging](https://www.concordium.com/article/concordium-trusted-agents-hackathon-encode-club#how-projects-are-judged)

| Time | Shot and action | Narration |
| --- | --- | --- |
| 0:00–0:18 | Open the sample article in the browser at `/articles/the-quiet-draft`. Show the sample label and the first paragraph. | “An independent writer can keep the site open for readers. When a crawler asks to read, the publisher can offer a price and keep a record of who paid.” |
| 0:18–0:43 | In the terminal, run the unbadged request below. Show HTTP 402, `BADGE_REQUIRED` and the policy URL. Open the policy and point to the article price in atomic CCD units. | “This crawler gets access instructions. The article stays behind the gate. The policy tells an agent which pages it can buy, the prices and which network to use.” |
| 0:43–1:07 | Send the real crawler badge with the second command. Show HTTP 402 plus the `PAYMENT-REQUIRED` header. Briefly decode that header to show the exact quote, publisher account and sponsor. | “The gate checked the crawler’s active registry token and committed Agent Card via the testnet node. The verified crawler can now request payment terms. Its payment has to come from the badge owner or the registered agent wallet.” |
| 1:07–1:41 | Run the CLI with `--pages 1 --max-per-page 10000`. Show one JSON result and its `explorerUrl`. Use `jq` to display the status, transaction hash and a short excerpt. | “The crawler checks the cap and verifies the publisher’s badge before signing. Its wallet pays 10,000 microCCD for the page. The facilitator sponsors the testnet network fee. Once settlement and logging succeed, the crawler gets the article.” |
| 1:41–2:13 | Open `/dashboard`. Point to the crawler badge, owner account at purchase, article slug, page count, amount earned and receipt-chain status. Open the badge's CCDExplorer token link. | “The writer sees which registered crawler paid, who owned its token when it paid, and exactly what it read. The dashboard uses public account identifiers.” |
| 2:13–2:50 | Click **Anchor new receipts**. Once finalized, show the new anchor link. Open the payment link and the anchor link in CCDExplorer. Point out the transfer sender, recipient and amount, then the Register Data transaction. | “The hashes link the local receipts. This Register Data transaction commits a batch root on chain. A verifier can take the receipts and check them against the commitment.” |
| 2:50–3:00 | Return to the dashboard with both explorer tabs visible. | “The first production pilot is an opt-in publisher and crawler pair, with a private origin, real identity onboarding, and measured fees per paid page.” |

## Terminal inserts

```sh
curl -i -A GPTBot/1.4 http://127.0.0.1:8787/articles/the-quiet-draft

curl -i -H "X-Agent-Badge: $CRAWLER_BADGE" \
  http://127.0.0.1:8787/articles/the-quiet-draft
```

Use the crawler environment from the README for the paid shot. This command prints just the fields needed on camera.

```sh
CCD_NETWORK=testnet CCD_KEYS_FILE=/absolute/private/buyer.json \
  CCD_RECEIPT_FILE=/absolute/private/agent.receipts.jsonl CRAWLER_EXPECTED_FEE_PAYER="$SPONSOR_ADDRESS" \
  npm run --silent --workspace @crawl-gate/crawler crawl -- \
    --site http://127.0.0.1:8787 --badge "$CRAWLER_BADGE" --max-per-page 10000 --pages 1 \
  | jq '{slug, status, payment, explorerUrl, excerpt: (.body | split("<p>")[2] | split("</p>")[0])}'
```

A testnet identity demonstrates the credential and public owner binding. Describe the holder as a testnet account and reserve claims about identity-document verification for the production onboarding policy. [Testnet identity setup](https://docs.concordium.com/en/mainnet/tutorials/setup-env.html#set-up-a-wallet) · [Badge verification steps](https://docs.concordium.com/en/mainnet/technical-reference/agent-registry/concordium-badge.html#resolve-and-verify-a-badge)
