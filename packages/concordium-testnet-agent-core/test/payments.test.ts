import { encodePaymentResponseHeader } from '@x402/core/http'
import { expect, it, vi } from 'vitest'
import { loadConfig } from '../src/config/index.ts'
import {
  createBuyer, createSellerMiddleware, type BuyerPorts, type Quote,
} from '../src/payments/index.ts'
import { buyerProtocol } from '../src/payments/buyer-node.ts'
import { buildBadge, type BadgeVerdict, type VerifyBadgeInput } from '../src/registry/index.ts'

const config = loadConfig({})
const owner = '3kBx2h5Y2veb4hZgAJWPrr8RyQESKm5TjzF3ti1QQ4VSYLwK1G'
const wallet = '3z9dkoTnLi2HEZvjnmKrMec2Gk2NKcEhdi4PugDWzP4GQtZiFa'
const feePayer = '4FmiTW2L2AccyR9VjzsnpWFSAcohXWf7Vf797i36y526mqiEcp'
const buyerAddress = '4ZJBYQbVp3zVZyjCXfZAAYBVkJMyVj8UKUNj9ox5YqTCBdBq2M'
const keys = { address: buyerAddress, signer: { sign: async () => ({}) } }
const badge = buildBadge(config, '2600000000000000')
const url = 'https://seller.example/weather'
const txHash = 'ab'.repeat(32)
const input = { url, badge: badge.short, expectedOwner: owner, asset: 'CCD', maxAmount: '10' }
const quote: Quote = {
  scheme: 'exact', network: config.chainId, asset: 'CCD', amount: '9',
  payTo: owner, maxTimeoutSeconds: 60, extra: { feePayer },
}

function fixture() {
  const verified: BadgeVerdict = {
    ok: true, via: 'node', badge,
    agent: {
      tokenIdHex: badge.tokenIdHex, status: 'Active', owner, agentWallet: null,
      cardUrl: 'https://seller.example/agent-card.json', cardHash: '44'.repeat(32),
    },
  }
  const verifyBadge = vi.fn(async (_: VerifyBadgeInput): Promise<BadgeVerdict> => verified)
  const read402 = vi.fn((_response: Response) => ({
    x402Version: 2, resourceUrl: url, accepts: [quote],
  }))
  const sign = vi.fn(async (_quote: Quote, _url: string) => 'fake-payment-signature')
  const readSettlement = vi.fn((_response: Response) => ({
    success: true, network: config.chainId, txHash,
  }))
  const confirmSettlement = vi.fn(async (_: Parameters<NonNullable<BuyerPorts['confirmSettlement']>>[0]) => true)
  const fetch = vi.fn<typeof globalThis.fetch>(async (_request, options) => {
    return new Headers(options?.headers).has('PAYMENT-SIGNATURE')
      ? new Response('paid forecast', { status: 200 })
      : new Response(null, { status: 402 })
  })
  const deps = { fetch, verifyBadge, protocol: { read402, sign, readSettlement }, confirmSettlement }
  return { verified, deps, fetch, verifyBadge, read402, sign, readSettlement, confirmSettlement,
    buyer: createBuyer(config, keys, deps),
  }
}

it('configures an Express sponsored exact route in atomic units', () => {
  const sellerConfig = loadConfig({ CCD_X402_FACILITATOR_URL: 'http://127.0.0.1:4022' })
  const handler = vi.fn()
  const mount = vi.fn(() => handler)
  const offer = {
    path: '/weather', payTo: owner, asset: 'CCD', amount: '9',
    description: 'Forecast', mimeType: 'text/plain',
  }
  expect(createSellerMiddleware(sellerConfig, offer, { mount })).toBe(handler)
  expect(mount).toHaveBeenCalledExactlyOnceWith({
    ...offer, network: config.chainId, scheme: 'exact', facilitatorUrl: 'http://127.0.0.1:4022',
  })
  expect(() => createSellerMiddleware(config, offer, { mount })).toThrow(
    expect.objectContaining({ code: 'INVALID_PAYMENT_CONFIG' }),
  )
  expect(mount).toHaveBeenCalledTimes(1)
})

it('signs only the verified quote and confirms the sponsored payment before returning the resource', async () => {
  const { buyer, fetch, verifyBadge, sign, confirmSettlement } = fixture()
  const result = await buyer.payAndFetch(input)
  expect(verifyBadge).toHaveBeenCalledExactlyOnceWith({
    badge: badge.short, expectedOwner: owner, via: 'node',
  })
  expect(verifyBadge.mock.invocationCallOrder[0]).toBeLessThan(fetch.mock.invocationCallOrder[0])
  expect(fetch).toHaveBeenCalledTimes(2)
  for (const [request, options] of fetch.mock.calls) {
    expect(String(request)).toBe(url)
    expect(options?.redirect).toBe('error')
    expect(options?.method).toBe('GET')
  }
  expect(new Headers(fetch.mock.calls[0][1]?.headers).has('PAYMENT-SIGNATURE')).toBe(false)
  expect(new Headers(fetch.mock.calls[1][1]?.headers).get('PAYMENT-SIGNATURE')).toBe('fake-payment-signature')
  expect(sign).toHaveBeenCalledExactlyOnceWith(quote, url)
  expect(confirmSettlement).toHaveBeenCalledExactlyOnceWith({ txHash, buyer: buyerAddress, quote })
  expect(result.payment).toEqual({ txHash, payTo: owner, feePayer, asset: 'CCD', amount: '9' })
  expect(result.explorerUrl).toBe(`https://ccdexplorer.io/testnet/transaction/${txHash}`)
  await expect(result.response.text()).resolves.toBe('paid forecast')
})

it('refuses to fetch or sign when the seller badge fails', async () => {
  const { buyer, fetch, verifyBadge, sign } = fixture()
  verifyBadge.mockResolvedValueOnce({ ok: false, code: 'AGENT_INACTIVE' })
  await expect(buyer.payAndFetch(input)).rejects.toMatchObject({ code: 'BADGE_REJECTED' })
  expect(fetch).not.toHaveBeenCalled()
  expect(sign).not.toHaveBeenCalled()
})

it('rejects a wrong payTo before signing or sending a paid retry', async () => {
  const { buyer, fetch, read402, sign, confirmSettlement } = fixture()
  read402.mockReturnValueOnce({ x402Version: 2, resourceUrl: url, accepts: [{ ...quote, payTo: wallet }] })
  await expect(buyer.payAndFetch(input)).rejects.toMatchObject({ code: 'PAY_TO_MISMATCH' })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(sign).not.toHaveBeenCalled()
  expect(confirmSettlement).not.toHaveBeenCalled()
})

it('uses the configured on-chain payment wallet in preference to the owner', async () => {
  const { buyer, verified, verifyBadge, read402, sign } = fixture()
  const walletVerdict: BadgeVerdict = { ...verified, agent: { ...verified.agent, agentWallet: wallet } }
  verifyBadge.mockResolvedValueOnce(walletVerdict).mockResolvedValueOnce(walletVerdict)
  await expect(buyer.payAndFetch(input)).rejects.toMatchObject({ code: 'PAY_TO_MISMATCH' })
  expect(sign).not.toHaveBeenCalled()
  const selected = { ...quote, payTo: wallet }
  read402.mockReturnValueOnce({ x402Version: 2, resourceUrl: url, accepts: [selected] })
  await expect(buyer.payAndFetch(input)).resolves.toMatchObject({ payment: { payTo: wallet } })
  expect(sign).toHaveBeenCalledExactlyOnceWith(selected, url)
})

const invalidQuotes: Array<[string, Quote]> = [
  ['a mainnet quote', { ...quote, network: 'ccd:9dd9ca4d19e9393877d2c44b70f89acb' }],
  ['a quote over the cap', { ...quote, amount: '11' }],
  ['a quote without a valid sponsor', { ...quote, extra: { feePayer: '' } }],
]

it.each(invalidQuotes)('rejects %s before signing', async (_label, candidate) => {
  const { buyer, read402, sign, fetch } = fixture()
  read402.mockReturnValueOnce({ x402Version: 2, resourceUrl: url, accepts: [candidate] })
  await expect(buyer.payAndFetch(input)).rejects.toMatchObject({ code: 'INVALID_QUOTE' })
  expect(sign).not.toHaveBeenCalled()
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('rejects a different sponsor when the caller pins the expected fee payer', async () => {
  const { buyer, sign } = fixture()
  await expect(buyer.payAndFetch({ ...input, expectedFeePayer: wallet })).rejects.toMatchObject({
    code: 'INVALID_QUOTE',
  })
  expect(sign).not.toHaveBeenCalled()
})

it('does not retry when a paid response cannot be confirmed on-chain', async () => {
  const { buyer, fetch, sign, confirmSettlement } = fixture()
  confirmSettlement.mockResolvedValueOnce(false)
  await expect(buyer.payAndFetch(input)).rejects.toMatchObject({ code: 'PAYMENT_OUTCOME_UNKNOWN', txHash })
  expect(sign).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('preserves an unknown settlement outcome when the seller has no transaction hash', async () => {
  const { deps, fetch, confirmSettlement } = fixture()
  const { readSettlement } = buyerProtocol(config, keys)
  const buyer = createBuyer(config, keys, { ...deps, protocol: { ...deps.protocol, readSettlement } })
  fetch.mockResolvedValueOnce(new Response(null, { status: 402 }))
    .mockResolvedValueOnce(new Response(null, {
      status: 402,
      headers: {
        'PAYMENT-RESPONSE': encodePaymentResponseHeader({
          success: false, network: config.chainId, transaction: '', errorReason: 'PAYMENT_OUTCOME_UNKNOWN',
        }),
      },
    }))

  await expect(buyer.payAndFetch(input)).rejects.toMatchObject({ code: 'PAYMENT_OUTCOME_UNKNOWN' })
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(confirmSettlement).not.toHaveBeenCalled()
})

it('serializes through settlement across two buyers using the same account', async () => {
  const { buyer, deps, fetch, verifyBadge, sign, confirmSettlement } = fixture()
  let enteredConfirmation!: () => void
  let finishConfirmation!: () => void
  const entered = new Promise<void>((resolve) => { enteredConfirmation = resolve })
  const gate = new Promise<void>((resolve) => { finishConfirmation = resolve })
  confirmSettlement.mockImplementationOnce(async () => {
    enteredConfirmation()
    await gate
    return true
  })
  const otherInstance = createBuyer(config, keys, deps)
  const first = buyer.payAndFetch(input)
  const both = Promise.all([first, otherInstance.payAndFetch(input)])
  await entered
  try {
    await new Promise<void>((resolve) => { setImmediate(resolve) })
    expect(verifyBadge).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(sign).toHaveBeenCalledTimes(1)
  } finally {
    finishConfirmation()
    await both
  }
  expect(sign).toHaveBeenCalledTimes(2)
  expect(confirmSettlement).toHaveBeenCalledTimes(2)
})
