import { expect, it } from 'vitest'
import { loadConfig } from '../../src/config/index.ts'
import { loadAccountKeys } from '../../src/keys/index.ts'
import { createBuyer } from '../../src/payments/index.ts'
import { createRegistry } from '../../src/registry/index.ts'
import {
  createReceiptAnchor, createReceiptLog, receiptMerkleRoot, transactionExplorerUrl,
  verifyReceiptChain, type Receipt,
} from '../../src/receipts/index.ts'

function fixture(name: string): string {
  const value = process.env[name]
  if (!value?.trim()) throw new Error(`Live fixture required: ${name}`)
  return value
}

it.runIf(process.env.LIVE_TESTNET === '1')(
  'verifies a badge, settles one sponsored testnet payment, and anchors its receipt',
  async () => {
    const badge = fixture('LIVE_BADGE')
    const expectedOwner = fixture('LIVE_OWNER')
    const url = fixture('LIVE_SELLER_URL')
    const asset = fixture('LIVE_ASSET')
    const maxAmount = fixture('LIVE_MAX_AMOUNT')
    const expectedFeePayer = fixture('LIVE_FEE_PAYER')
    const buyerKeyFile = fixture('CCD_KEYS_FILE')
    const anchorKeyFile = fixture('LIVE_ANCHOR_KEYS_FILE')
    const config = loadConfig()
    const buyerKeys = await loadAccountKeys({ CCD_KEYS_FILE: buyerKeyFile })
    const anchorKeys = await loadAccountKeys({ CCD_KEYS_FILE: anchorKeyFile })

    const registry = createRegistry(config)
    const verified = await registry.verifyBadge({ badge, expectedOwner, via: 'node' })
    expect(verified).toMatchObject({ ok: true, via: 'node', agent: {
      owner: expectedOwner, status: 'Active', cardHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    } })
    if (!verified.ok) throw new Error('Live badge verification failed')

    const buyer = createBuyer(config, buyerKeys)
    const purchase = await buyer.payAndFetch({ url, badge, expectedOwner, asset, maxAmount, expectedFeePayer })
    expect(purchase.response.ok).toBe(true)
    expect(purchase.payment).toMatchObject({
      asset, payTo: verified.agent.agentWallet ?? expectedOwner, feePayer: expectedFeePayer,
      amount: expect.stringMatching(/^[1-9]\d*$/), txHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    expect(BigInt(purchase.payment.amount) <= BigInt(maxAmount)).toBe(true)
    expect(purchase.explorerUrl).toBe(transactionExplorerUrl(config, purchase.payment.txHash))
    console.info(purchase.explorerUrl)

    const stored: Receipt[] = []
    const log = createReceiptLog(config, {
      read: async () => structuredClone(stored),
      append: async (receipt) => { stored.push(structuredClone(receipt)) },
    }, { submitAnchor: createReceiptAnchor(config, anchorKeys) })
    const receipt = await log.append({ kind: 'payment', data: { url, badge, ...purchase.payment } })
    expect(verifyReceiptChain(await log.list())).toEqual({ ok: true })
    const anchor = await log.anchorBatch({ from: receipt.sequence, through: receipt.sequence })
    expect(anchor).toMatchObject({
      from: 1, through: 1, root: receiptMerkleRoot([receipt.hash]),
      txHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      explorerUrl: transactionExplorerUrl(config, anchor.txHash),
    })
    expect(anchor.txHash).not.toBe(purchase.payment.txHash)
    console.info(anchor.explorerUrl)
  },
  180_000,
)
