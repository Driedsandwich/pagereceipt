# Concordium testnet demo checklist

Run from the project root on your own machine using Node 20.19 or later in the Node 20 line. Run `npm install && npm run build`. The default TLS node and registry are already set to testnet. [Testnet CAIP identifiers](https://docs.concordium.com/en/mainnet/technical-reference/caip-identifiers.html#test-cases)

## 1. Bootstrap the identity

Use your existing 64-byte seed in hex. Choose unused indices for a new identity and credential. Keep the issuance link and keys file local. Open the printed link in your browser on the same machine, complete the provider flow, and save the public address printed by the CLI. [Concordium identity creation](https://docs.concordium.com/en/mainnet/how-to/integrations/wallet-sdk/wallet-sdk-identity-creation.html) · [Live testnet provider list](https://wallet-proxy.testnet.concordium.com/v2/ip_info) · [Account deployment](https://docs.concordium.com/en/mainnet/how-to/integrations/wallet-sdk/wallet-sdk-credential-deployment.html)

```bash
export CCD_NETWORK=testnet
mkdir -p -m 700 .secrets
export CCD_KEYS_FILE="$PWD/.secrets/owner.keys.json"
export CCD_IDENTITY_INDEX=0 CCD_CREDENTIAL_INDEX=0
read -rs -p 'Testnet seed (128 hex characters): ' CCD_TESTNET_SEED_HEX
printf '\n'
export CCD_TESTNET_SEED_HEX
node dist/src/cli/main.js identity bootstrap
unset CCD_TESTNET_SEED_HEX
```

## 2. Fund the testnet accounts

Set `DEMO_OWNER` to the finalized public address. The documented wallet-proxy faucet is idempotent per finalized account. Check the drop status before using the account for writes. Alternatively, use **Activity → Request CCD** in a testnet Browser Wallet, then transfer test CCD to the owner, anchor, and sponsor as needed. Fund the buyer with the quoted asset. [Wallet-proxy testnet CCD drop](https://github.com/Concordium/concordium-wallet-proxy#testnet-ccd-drop) · [Browser wallet faucet](https://docs.concordium.com/en/mainnet/tutorials/plt/request-ccd.html) · [Concordium exact sponsorship](https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_concordium.md)

```bash
read -r -p 'Finalized testnet owner address: ' DEMO_OWNER
export DEMO_OWNER
export DEMO_WALLET_PROXY="https://wallet-proxy.testnet.concordium.com"
curl --fail-with-body -X PUT "$DEMO_WALLET_PROXY/v0/testnetGTUDrop/$DEMO_OWNER"
read -r -p 'Drop submissionId: ' DEMO_DROP
curl --fail-with-body "$DEMO_WALLET_PROXY/v0/submissionStatus/$DEMO_DROP"
```

## 3. Register and publish the badge

Use a public HTTPS static host with an existing upload path. The example uses SCP and a web root you control. Set both URL and remote path pairs to the same respective files. Use distinct versioned URLs. The second command prints the new short badge and an update hash. [Combined Agent Card example](https://docs.concordium.com/en/mainnet/technical-reference/agent-registry/agent-card.html#example-card) · [Register and setAgentURI](https://proposals.concordium.com/CIS/cis-8004.html#entrypoints) · [Badge extension](https://docs.concordium.com/en/mainnet/technical-reference/agent-registry/concordium-badge.html#agent-card-extension-normative)

```bash
export DEMO_SELLER_URL=http://127.0.0.1:4020/weather
export DEMO_CARD_V1=https://your-public-host.example/agent-v1.json
export DEMO_CARD_V2=https://your-public-host.example/agent-v2.json
export DEMO_UPLOAD_V1=your-user@your-host:/path/to/webroot/agent-v1.json
export DEMO_UPLOAD_V2=your-user@your-host:/path/to/webroot/agent-v2.json
export DEMO_CARD_DIR="$PWD/.secrets"
node --input-type=module <<'JS'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
const draft = {
  type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
  name: 'Weather', description: 'Returns a demo forecast', version: '1.0.0',
  supportedInterfaces: [{ url: process.env.DEMO_SELLER_URL, protocolBinding: 'HTTP+JSON', protocolVersion: '1.0' }],
  capabilities: {}, defaultInputModes: ['text/plain'], defaultOutputModes: ['text/plain'],
  skills: [{ id: 'weather', name: 'Forecast', description: 'Returns a demo forecast', tags: ['weather'] }],
  active: true, x402Support: true
}
await writeFile(join(process.env.DEMO_CARD_DIR, 'agent-v1.json'), JSON.stringify(draft))
JS
scp "$DEMO_CARD_DIR/agent-v1.json" "$DEMO_UPLOAD_V1"
node --input-type=module <<'JS'
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { loadConfig } from './dist/src/config/index.js'
import { loadAccountKeys } from './dist/src/keys/index.js'
import { createRegistry } from './dist/src/registry/index.js'
const registry = createRegistry(loadConfig())
const owner = await loadAccountKeys()
const registered = await registry.registerAgent({ owner, cardUrl: process.env.DEMO_CARD_V1 })
console.log(JSON.stringify(registered))
const card = JSON.parse(await readFile(join(process.env.DEMO_CARD_DIR, 'agent-v1.json'), 'utf8'))
const published = await registry.publishAgentCard({
  owner, badge: registered.badge.short, cardUrl: process.env.DEMO_CARD_V2, card,
  async publish(_url, bytes) {
    const file = join(process.env.DEMO_CARD_DIR, 'agent-v2.json')
    await writeFile(file, bytes)
    await promisify(execFile)('scp', [file, process.env.DEMO_UPLOAD_V2])
  }
})
console.log(JSON.stringify({ badge: registered.badge.short, ...published }))
JS
```

If registration finalized and publication failed, use the short badge from the first JSON line to retry only `publishAgentCard`. Keep the published bytes stable once the update finalizes.

## 4. Verify on the node

Use the short badge from the register command. Read `agent.agentWallet` from the successful result and use it for the seller payee when present. Use `agent.owner` when the wallet is unset. [Badge resolution and verification](https://docs.concordium.com/en/mainnet/technical-reference/agent-registry/concordium-badge.html#resolve-and-verify-a-badge)

```bash
read -r -p 'Registered short badge: ' DEMO_BADGE
export DEMO_BADGE
node dist/src/cli/main.js badge verify "$DEMO_BADGE" --via node --owner "$DEMO_OWNER"
```

## 5. Run the seller

Supply your facilitator base URL. Its `/supported` response must advertise version 2, the exact scheme, the testnet CAIP-2 ID, and `extra.feePayer`. Observe the advertised sponsor and fund it with test CCD. The seller runs in the background on port 4020. Run the buyer and anchor commands in the same shell to reuse the exported settings. [x402 Express server example](https://github.com/x402-foundation/x402/tree/main/examples/typescript/servers/express) · [Concordium exact scheme](https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_concordium.md) · [Pinned Express package](https://www.npmjs.com/package/@x402/express/v/2.28.0)

```bash
read -r -p 'Testnet facilitator HTTPS or loopback base URL: ' CCD_X402_FACILITATOR_URL
export CCD_X402_FACILITATOR_URL
curl -fsS "${CCD_X402_FACILITATOR_URL%/}/supported"
read -r -p 'Verified testnet agent payee: ' DEMO_PAY_TO
export DEMO_PAY_TO DEMO_ASSET=CCD DEMO_AMOUNT=9
node --input-type=module <<'JS' &
import express from 'express'
import { loadConfig } from './dist/src/config/index.js'
import { createSellerMiddleware } from './dist/src/payments/index.js'
const app = express()
const url = new URL(process.env.DEMO_SELLER_URL)
const path = url.pathname
app.use(createSellerMiddleware(loadConfig(), {
  path, payTo: process.env.DEMO_PAY_TO, asset: process.env.DEMO_ASSET, amount: process.env.DEMO_AMOUNT,
  description: 'Demo forecast', mimeType: 'text/plain'
}))
app.get(path, (_req, res) => res.type('text/plain').send('Forecast: clear'))
app.listen(Number(url.port), '127.0.0.1')
JS
```

Run `curl -si --retry 5 --retry-connrefused "$DEMO_SELLER_URL"` and check for HTTP 402 and `PAYMENT-REQUIRED`.

## 6. Pay and persist one receipt

Set the funded buyer file and the exact expected sponsor. This example uses the library so it can pin both the sponsor and the badge owner. It prints the receipt sequence and the CCDExplorer payment link. Start a fresh receipt file for each demo, or use the sequence printed below. [x402 v2 payment and settlement flow](https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_concordium.md)

```bash
export CCD_KEYS_FILE="$PWD/.secrets/buyer.keys.json"
export CCD_RECEIPT_FILE="$PWD/demo.receipts.jsonl"
export DEMO_ASSET=CCD DEMO_MAX_AMOUNT=10
read -r -p 'Expected facilitator fee payer: ' DEMO_FEE_PAYER
export DEMO_FEE_PAYER
node --input-type=module <<'JS'
import { loadConfig } from './dist/src/config/index.js'
import { loadAccountKeys } from './dist/src/keys/index.js'
import { createBuyer } from './dist/src/payments/index.js'
import { createFileReceiptStore, createReceiptLog } from './dist/src/receipts/index.js'
const { DEMO_SELLER_URL: url, DEMO_BADGE: badge, DEMO_OWNER: expectedOwner, DEMO_FEE_PAYER: expectedFeePayer,
  DEMO_ASSET: asset, DEMO_MAX_AMOUNT: maxAmount, CCD_RECEIPT_FILE: file } = process.env
const config = loadConfig()
const buyer = createBuyer(config, await loadAccountKeys())
const paid = await buyer.payAndFetch({ url, badge, expectedOwner, expectedFeePayer, asset, maxAmount })
const log = createReceiptLog(config, createFileReceiptStore(file))
try {
  const receipt = await log.append({ kind: 'payment', data: { url, badge, ...paid.payment } })
  console.log(JSON.stringify({ sequence: receipt.sequence, payment: paid.payment, explorerUrl: paid.explorerUrl }))
} catch {
  process.stderr.write(`RECEIPT_STORE_FAILED ${paid.payment.txHash}\n`)
  process.exitCode = 1
} finally {
  await paid.response.body?.cancel()
}
JS
```

If the buyer reports an uncertain outcome, reconcile the public transaction hash when supplied before attempting another purchase.

## 7. Anchor the receipt

Use a funded testnet anchor account. Set `DEMO_SEQ` to the sequence from step 6. Open the printed CCDExplorer anchor link and check the Register Data payload. [SDK Register Data example](https://docs.concordium.com/concordium-node-sdk-js/12.0.1/pages/transactions.html#create-a-register-data-transaction) · [CCDExplorer testnet transaction format](https://ccdexplorer.io/testnet/transaction/99ae502a42c74c73749845b554f0f96b5eb5add98d0d55583877dd0c563cd8ec)

```bash
export CCD_KEYS_FILE="$PWD/.secrets/anchor.keys.json"
read -r -p 'Payment receipt sequence: ' DEMO_SEQ
node dist/src/cli/main.js receipts verify "$CCD_RECEIPT_FILE"
node dist/src/cli/main.js receipts anchor "$CCD_RECEIPT_FILE" "$DEMO_SEQ" "$DEMO_SEQ"
```
