import { expect, it, vi } from 'vitest'
import { loadConfig } from '../src/config/index.ts'
import { createMcpTools, startMcpServer } from '../src/mcp/index.ts'
import { buildBadge, type BadgeVerdict, type VerifyBadgeInput } from '../src/registry/index.ts'
import { type Purchase, type PurchaseInput } from '../src/payments/index.ts'
import { type Receipt, type ReceiptInput } from '../src/receipts/index.ts'

const config = loadConfig({})
const badge = buildBadge(config, '2600000000000000')
const owner = '3kBx2h5Y2veb4hZgAJWPrr8RyQESKm5TjzF3ti1QQ4VSYLwK1G'
const txHash = 'bc'.repeat(32)
const request = {
  url: 'https://seller.example/weather', badge: badge.short, asset: 'CCD', maxAmount: '10',
}
const payment = {
  payTo: owner, amount: '9', asset: 'CCD', txHash,
  feePayer: '4FmiTW2L2AccyR9VjzsnpWFSAcohXWf7Vf797i36y526mqiEcp',
}
const explorerUrl = `https://ccdexplorer.io/testnet/transaction/${txHash}`
const receipt: Receipt = {
  kind: 'payment', sequence: 1, at: '2026-11-30T05:00:00.000Z',
  data: { url: request.url, badge: request.badge, ...payment },
  prevHash: '00'.repeat(32), hash: '31'.repeat(32),
}

function fixture() {
  const verifyBadge = vi.fn(async (_: VerifyBadgeInput): Promise<BadgeVerdict> => ({
    ok: true, badge, via: 'node',
    agent: {
      tokenIdHex: badge.tokenIdHex, owner, agentWallet: null, status: 'Active',
      cardUrl: 'https://seller.example/agent-card.json', cardHash: 'ab'.repeat(32),
    },
  }))
  const payAndFetch = vi.fn(async (_: PurchaseInput): Promise<Purchase> => ({
    response: new Response('forecast', { status: 200 }), payment, explorerUrl,
  }))
  const append = vi.fn(async (_: ReceiptInput) => receipt)
  const list = vi.fn(async (_?: { after?: number; limit?: number }) => [receipt])
  const tools = createMcpTools({ verifyBadge, payAndFetch, receipts: { append, list } })
  return { verifyBadge, payAndFetch, append, list, tools }
}

it('exposes the four MCP handlers and starts them via the transport port', async () => {
  const { tools } = fixture()
  const close = vi.fn(async () => {})
  const serve = vi.fn(async (_: typeof tools) => ({ close }))
  expect(Object.keys(tools).sort()).toEqual(['explain_owner', 'list_receipts', 'pay_and_fetch', 'verify_badge'])
  const server = await startMcpServer(tools, serve)
  expect(serve).toHaveBeenCalledExactlyOnceWith(tools)
  await server.close()
  expect(close).toHaveBeenCalledTimes(1)
})

it('returns a structured badge result and explains ownership without exposing identity attributes', async () => {
  const { tools, verifyBadge } = fixture()
  const input = { badge: badge.short, expectedOwner: owner }
  const verification = await tools.verify_badge(input)
  expect(verifyBadge).toHaveBeenCalledExactlyOnceWith(input)
  expect(verification.structuredContent).toMatchObject({ ok: true, agent: { owner } })
  expect(JSON.parse(verification.content[0].text)).toEqual(verification.structuredContent)
  const explanation = await tools.explain_owner(input)
  expect(explanation.structuredContent).toMatchObject({
    owner, agentWallet: null, explanation: expect.stringMatching(/testnet/i),
  })
  expect(explanation.structuredContent).not.toHaveProperty('identityObject')
  expect(explanation.structuredContent).not.toHaveProperty('attributes')
})

it('records one settled MCP payment and returns its resource', async () => {
  const { tools, payAndFetch, append } = fixture()
  const result = await tools.pay_and_fetch(request)
  expect(payAndFetch).toHaveBeenCalledExactlyOnceWith(request)
  expect(append).toHaveBeenCalledExactlyOnceWith({ kind: 'payment', data: receipt.data })
  expect(result.structuredContent).toEqual({ status: 200, body: 'forecast', payment, explorerUrl })
})

it('lists local receipts using the requested cursor and limit', async () => {
  const { tools, list } = fixture()
  const input = { after: 0, limit: 1 }
  await expect(tools.list_receipts(input)).resolves.toMatchObject({
    structuredContent: { receipts: [receipt] },
  })
  expect(list).toHaveBeenCalledExactlyOnceWith(input)
})

it('reports a failed badge and validates malformed payment requests before invoking the buyer', async () => {
  const { tools, verifyBadge, payAndFetch, append } = fixture()
  verifyBadge.mockResolvedValueOnce({ ok: false, code: 'CARD_HASH_MISMATCH' })
  await expect(tools.explain_owner({ badge: badge.short })).resolves.toMatchObject({
    isError: true, structuredContent: { code: 'CARD_HASH_MISMATCH' },
  })
  await expect(tools.pay_and_fetch({ ...request, maxAmount: '-1' })).resolves.toMatchObject({
    isError: true, structuredContent: { code: 'INVALID_TOOL_INPUT' },
  })
  expect(payAndFetch).not.toHaveBeenCalled()
  expect(append).not.toHaveBeenCalled()
})

it('reports a public transaction hash if receipt persistence fails after payment', async () => {
  const { tools, append, payAndFetch } = fixture()
  append.mockRejectedValueOnce(new Error('PRIVATE_RECEIPT_STORE_ERROR'))
  const result = await tools.pay_and_fetch(request)
  expect(result).toMatchObject({
    isError: true, structuredContent: { code: 'RECEIPT_STORE_FAILED', txHash },
  })
  expect(JSON.stringify(result)).not.toContain('PRIVATE_RECEIPT_STORE_ERROR')
  expect(payAndFetch).toHaveBeenCalledTimes(1)
})
