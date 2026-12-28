import { TokenId } from '@concordium/web-sdk/plt'
import type { RequestHandler } from 'express'
import { accountGroup, withAccountNonce } from '../chain.js'
import { endpoint, failure, isAccount, isHex32, object, serialize, u64Max } from '../common.js'
import type { Account, Config, Hex32 } from '../config/index.js'
import type { AccountKeys } from '../keys/index.js'
import { transactionExplorerUrl } from '../receipts/index.js'
import { createRegistry, type BadgeVerdict, type VerifyBadgeInput } from '../registry/index.js'
import { buyerProtocol, confirmOnNode } from './buyer-node.js'
import { mountSeller } from './seller.js'

export type SellerOffer = { path: string; payTo: Account; asset: string; amount: string; description: string; mimeType: string }
export type SellerPorts = { mount?: (offer: SellerOffer & { network: string; scheme: 'exact'; facilitatorUrl: string }) => RequestHandler }
export type PurchaseInput = { url: string; badge: string; expectedOwner?: Account; asset: string; maxAmount: string; expectedFeePayer?: Account }
export type Quote = {
  scheme: string; network: string; asset: string; amount: string; payTo: Account
  maxTimeoutSeconds: number; extra: { feePayer: Account; [key: string]: unknown }
}
export type Purchase = {
  response: Response; payment: { txHash: Hex32; payTo: Account; feePayer: Account; asset: string; amount: string }; explorerUrl: string
}
export type Buyer = { payAndFetch(input: PurchaseInput): Promise<Purchase> }
export type BuyerPorts = {
  fetch?: typeof fetch
  verifyBadge?: (input: VerifyBadgeInput) => Promise<BadgeVerdict>
  protocol?: {
    read402(response: Response): { x402Version: number; resourceUrl: string; accepts: Quote[] }
    sign(quote: Quote, resourceUrl: string): Promise<string>
    readSettlement(response: Response): { success: boolean; network: string; txHash: string; errorReason?: string }
  }
  confirmSettlement?: (input: { txHash: Hex32; quote: Quote; buyer: Account }) => Promise<boolean>
}

const purchases = new Map<string, Promise<void>>()
const amount = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= u64Max

function asset(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.toUpperCase() === 'CCD') return value === 'CCD'
  try {
    TokenId.fromString(value)
    return true
  } catch {
    return false
  }
}

export function isPurchaseInput(value: unknown): value is PurchaseInput {
  if (!object(value) || typeof value.url !== 'string' || typeof value.badge !== 'string' || !value.badge.trim() ||
    !asset(value.asset) || !amount(value.maxAmount) ||
    (value.expectedOwner !== undefined && !isAccount(value.expectedOwner)) ||
    (value.expectedFeePayer !== undefined && !isAccount(value.expectedFeePayer))) return false
  try {
    if (value.url !== value.url.trim() || /[\s\\#]/.test(value.url)) return false
    endpoint(value.url.split('?')[0], true)
    return true
  } catch {
    return false
  }
}

export function createSellerMiddleware(config: Config, offer: SellerOffer, deps: SellerPorts = {}): RequestHandler {
  try {
    if (!config.facilitatorUrl || !offer || typeof offer.path !== 'string' ||
      !/^\/(?:[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*(?:\/[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*)*)?$/.test(offer.path) ||
      !isAccount(offer.payTo) || !amount(offer.amount) || !asset(offer.asset) ||
      typeof offer.description !== 'string' || !offer.description.trim() || /[\u0000-\u001f\u007f]/.test(offer.description) ||
      typeof offer.mimeType !== 'string' || !/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/.test(offer.mimeType)) throw new Error()
    const facilitatorUrl = endpoint(config.facilitatorUrl, true).href.replace(/\/+$/, '')
    return deps.mount ? deps.mount({ ...offer, network: config.chainId, scheme: 'exact', facilitatorUrl }) :
      mountSeller(config, offer, facilitatorUrl)
  } catch {
    throw failure('INVALID_PAYMENT_CONFIG')
  }
}

function selectedQuote(required: ReturnType<NonNullable<BuyerPorts['protocol']>['read402']>, input: PurchaseInput, config: Config) {
  if (required.x402Version !== 2 || required.resourceUrl !== input.url || !Array.isArray(required.accepts)) throw new Error()
  const matches = required.accepts.filter((q) => object(q) && q.scheme === 'exact' && q.network === config.chainId && q.asset === input.asset)
  const [quote] = matches
  if (matches.length !== 1 || !amount(quote.amount) || BigInt(quote.amount) > BigInt(input.maxAmount) ||
    !isAccount(quote.payTo) || !object(quote.extra) || !isAccount(quote.extra.feePayer) ||
    (input.expectedFeePayer !== undefined && quote.extra.feePayer !== input.expectedFeePayer) ||
    !Number.isInteger(quote.maxTimeoutSeconds) || quote.maxTimeoutSeconds < 6 || quote.maxTimeoutSeconds > 600) throw new Error()
  return quote
}

function closeBody(response: Response) {
  void response.body?.cancel().catch(() => {})
}

export function createBuyer(config: Config, keys: AccountKeys, deps: BuyerPorts = {}): Buyer {
  const verify = deps.verifyBadge ?? createRegistry(config).verifyBadge
  const fetchResource = deps.fetch ?? globalThis.fetch
  const confirm = deps.confirmSettlement ?? ((request) => confirmOnNode(config, request))

  return {
    async payAndFetch(input) {
      if (!isPurchaseInput(input) || !isAccount(keys?.address)) throw failure('INVALID_PURCHASE')
      const request = { ...input }
      return serialize(purchases, accountGroup(keys.address), async () => {
        let payTo: Account
        try {
          const verdict = await verify({ badge: request.badge, via: 'node',
            ...(request.expectedOwner !== undefined ? { expectedOwner: request.expectedOwner } : {}) })
          if (!verdict.ok || verdict.via !== 'node' || verdict.agent.status !== 'Active' || !isAccount(verdict.agent.owner) ||
            (request.expectedOwner !== undefined && request.expectedOwner !== verdict.agent.owner)) throw new Error()
          payTo = verdict.agent.agentWallet ?? verdict.agent.owner
          if (!isAccount(payTo)) throw new Error()
        } catch {
          throw failure('BADGE_REJECTED')
        }

        let unpaid: Response
        try {
          unpaid = await fetchResource(request.url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000) })
        } catch {
          throw failure('PAYMENT_REQUEST_FAILED')
        }
        if (unpaid.status !== 402) {
          closeBody(unpaid)
          throw failure('PAYMENT_REQUIRED')
        }

        let quote: Quote
        let protocol: NonNullable<BuyerPorts['protocol']>
        try {
          protocol = deps.protocol ?? buyerProtocol(config, keys)
          quote = selectedQuote(protocol.read402(unpaid), request, config)
        } catch {
          throw failure('INVALID_QUOTE')
        } finally {
          closeBody(unpaid)
        }
        if (quote.payTo !== payTo) throw failure('PAY_TO_MISMATCH')

        return withAccountNonce(keys.address, async () => {
          let headers: Headers
          try {
            const signature = await protocol.sign(quote, request.url)
            if (typeof signature !== 'string' || !signature.trim()) throw new Error()
            headers = new Headers({ 'PAYMENT-SIGNATURE': signature })
          } catch {
            throw failure('PAYMENT_SIGN_FAILED')
          }

          let txHash: Hex32 | undefined
          let paid: Response | undefined
          let settlement: ReturnType<NonNullable<BuyerPorts['protocol']>['readSettlement']>
          try {
            paid = await fetchResource(request.url, { method: 'GET', redirect: 'error', headers, signal: AbortSignal.timeout(120_000) })
            settlement = protocol.readSettlement(paid)
            txHash = isHex32(settlement.txHash) ? settlement.txHash : undefined
          } catch {
            if (paid) closeBody(paid)
            throw failure('PAYMENT_OUTCOME_UNKNOWN')
          }
          if (settlement.success === false && settlement.network === config.chainId && !txHash &&
            settlement.errorReason !== 'PAYMENT_OUTCOME_UNKNOWN') {
            closeBody(paid)
            throw failure('PAYMENT_REJECTED')
          }
          try {
            if (!paid.ok || settlement.success !== true || settlement.network !== config.chainId || !txHash ||
              await confirm({ txHash, quote, buyer: keys.address }) !== true) throw new Error()
          } catch {
            closeBody(paid)
            throw failure('PAYMENT_OUTCOME_UNKNOWN', txHash ? { txHash } : undefined)
          }
          const payment = { txHash, payTo, feePayer: quote.extra.feePayer, asset: quote.asset, amount: quote.amount }
          return { response: paid, payment, explorerUrl: transactionExplorerUrl(config, txHash) }
        })
      })
    },
  }
}
