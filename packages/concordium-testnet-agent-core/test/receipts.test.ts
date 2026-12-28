import { expect, it, vi } from 'vitest'
import { loadConfig } from '../src/config/index.ts'
import {
  accountExplorerUrl, contractExplorerUrl, createReceiptLog, receiptMerkleRoot,
  transactionExplorerUrl, verifyReceiptChain, type Receipt,
} from '../src/receipts/index.ts'

const config = loadConfig({})
const now = () => new Date('2026-11-30T05:00:00.000Z')
const txHash = 'ab'.repeat(32)
const firstHash = '33abe0f1ca4672e50f521e42259ead0cfac506a59799a291287f7305b5587292'
const root = 'a65582c5c789f0c21bbea3a0d3622fec2f1cbb9e46d9d13c1aa70c79bb92bcc6'

function fixture() {
  const stored: Receipt[] = []
  const store = {
    read: vi.fn(async () => structuredClone(stored)),
    append: vi.fn(async (receipt: Receipt) => { stored.push(structuredClone(receipt)) }),
  }
  const submitAnchor = vi.fn(async (_: Uint8Array) => ({ txHash }))
  return { stored, store, submitAnchor, log: createReceiptLog(config, store, { now, submitAnchor }) }
}

it('appends canonical, hash-chained copies and lists them in order', async () => {
  const { log, store } = fixture()
  const first = await log.append({ kind: 'action', data: { z: 4, a: 'plan' } })
  expect(first).toEqual({
    sequence: 1, at: now().toISOString(), kind: 'action', data: { a: 'plan', z: 4 },
    prevHash: '0'.repeat(64), hash: firstHash,
  })
  const second = await log.append({ kind: 'payment', data: { txHash } })
  expect(second).toMatchObject({ sequence: 2, prevHash: first.hash })
  expect(second.hash).toBe('63f41a408c7077695b99914d5c2740752dd7a9283e5ca2b3a50a595366478fd9')
  await expect(log.list({ after: 1, limit: 1 })).resolves.toEqual([second])
  expect(verifyReceiptChain(await log.list())).toEqual({ ok: true })
  expect(store.append).toHaveBeenCalledTimes(2)
})

it('serializes concurrent appends without duplicate sequence numbers', async () => {
  const { log } = fixture()
  const results = await Promise.all([
    log.append({ kind: 'action', data: { event: 'first' } }),
    log.append({ kind: 'action', data: { event: 'second' } }),
  ])
  expect(results.map(({ sequence }) => sequence)).toEqual([1, 2])
  expect(results[1].prevHash).toBe(results[0].hash)
  expect(verifyReceiptChain(await log.list())).toEqual({ ok: true })
})

it('detects a broken link and refuses to append or anchor the broken chain', async () => {
  const { log, stored, store, submitAnchor } = fixture()
  await log.append({ kind: 'action', data: { action: 'prepare' } })
  await log.append({ kind: 'payment', data: { txHash } })
  stored[1] = { ...stored[1], prevHash: '00'.repeat(32) }
  expect(verifyReceiptChain(stored)).toEqual({ ok: false, code: 'BROKEN_CHAIN', index: 1 })
  await expect(log.append({ kind: 'action', data: null })).rejects.toMatchObject({ code: 'BROKEN_CHAIN' })
  await expect(log.anchorBatch({ from: 1, through: 2 })).rejects.toMatchObject({ code: 'BROKEN_CHAIN' })
  expect(store.append).toHaveBeenCalledTimes(2)
  expect(submitAnchor).not.toHaveBeenCalled()
})

it('detects a changed receipt even when the old hash and link remain present', async () => {
  const { log } = fixture()
  const receipt = await log.append({ kind: 'action', data: { value: 1 } })
  expect(verifyReceiptChain([{ ...receipt, data: { value: 2 } }])).toEqual({
    ok: false, code: 'BROKEN_CHAIN', index: 0,
  })
})

it('anchors the odd-leaf Merkle root using the exact Register Data payload', async () => {
  const { log, submitAnchor } = fixture()
  await log.append({ kind: 'action', data: { z: 4, a: 'plan' } })
  await log.append({ kind: 'payment', data: { txHash } })
  await log.append({ kind: 'action', data: { ok: true } })
  expect(receiptMerkleRoot((await log.list()).map(({ hash }) => hash))).toBe(root)
  expect(receiptMerkleRoot([firstHash])).toBe('79a8c78a5f22a74b3b79fd8f378e5545805bdf7f6029a5fd7943f35bffdee7cd')
  await expect(log.anchorBatch({ from: 1, through: 3 })).resolves.toEqual({
    from: 1, through: 3, root, txHash,
    explorerUrl: `https://ccdexplorer.io/testnet/transaction/${txHash}`,
  })
  expect(submitAnchor).toHaveBeenCalledTimes(1)
  expect(Buffer.from(submitAnchor.mock.calls[0][0]).toString('hex')).toBe(
    '434344523100000000000000010000000000000003' + root,
  )
})

it('rejects anchors outside the available sequence range', async () => {
  const { log, submitAnchor } = fixture()
  await log.append({ kind: 'action', data: null })
  await expect(log.anchorBatch({ from: 1, through: 2 })).rejects.toMatchObject({
    code: 'INVALID_RECEIPT_RANGE',
  })
  expect(submitAnchor).not.toHaveBeenCalled()
})

it('rejects an anchor range that only becomes available after the request', async () => {
  const { log, submitAnchor } = fixture()
  const first = log.append({ kind: 'payment', data: { page: 'first' } })
  const anchor = log.anchorBatch({ from: 1, through: 2 })
  const second = log.append({ kind: 'payment', data: { page: 'second' } })
  await expect(anchor).rejects.toMatchObject({ code: 'INVALID_RECEIPT_RANGE' })
  await expect(first).resolves.toMatchObject({ sequence: 1 })
  await expect(second).resolves.toMatchObject({ sequence: 2 })
  expect(submitAnchor).not.toHaveBeenCalled()
})

it('builds validated CCDExplorer links for accounts, instances and transactions', () => {
  const address = '3kBx2h5Y2veb4hZgAJWPrr8RyQESKm5TjzF3ti1QQ4VSYLwK1G'
  expect(accountExplorerUrl(config, address)).toBe(`https://ccdexplorer.io/testnet/account/${address}`)
  expect(contractExplorerUrl(config, config.registryContract)).toBe('https://ccdexplorer.io/testnet/instance/12802/0')
  expect(transactionExplorerUrl(config, txHash)).toBe(`https://ccdexplorer.io/testnet/transaction/${txHash}`)
  expect(() => transactionExplorerUrl(config, '../mainnet')).toThrow(
    expect.objectContaining({ code: 'INVALID_EXPLORER_ID' }),
  )
})
