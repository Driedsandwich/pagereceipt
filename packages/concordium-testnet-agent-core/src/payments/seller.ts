import { ExactConcordiumScheme } from '@x402/concordium/exact/server'
import { decodePaymentSignatureHeader, FacilitatorResponseError, HTTPFacilitatorClient, type FacilitatorClient } from '@x402/core/http'
import { x402ResourceServer } from '@x402/core/server'
import { SettleError, VerifyError, type SettleResponse } from '@x402/core/types'
import { paymentMiddleware } from '@x402/express'
import type { RequestHandler } from 'express'
import { failure, isAccount, isHex32, object } from '../common.js'
import type { Config } from '../config/index.js'
import type { SellerOffer } from './index.js'

function facilitator(url: string, network: Config['chainId']): FacilitatorClient {
  const http = new HTTPFacilitatorClient({ url })

  function checkedSettlement(result: Pick<SettleResponse, 'transaction' | 'network'>, success: boolean): SettleResponse {
    if (result.network !== network || (success && !isHex32(result.transaction))) throw new FacilitatorResponseError('PAYMENT_OUTCOME_UNKNOWN')
    return { success, network, transaction: isHex32(result.transaction) ? result.transaction : '',
      ...(success ? {} : { errorReason: 'PAYMENT_REJECTED' }) }
  }

  return {
    async getSupported() {
      try {
        const supported = await http.getSupported()
        const kinds = supported.kinds.filter((kind) => kind.x402Version === 2 && kind.scheme === 'exact' && kind.network === network)
        const feePayer = kinds[0]?.extra?.feePayer
        if (kinds.length !== 1 || !isAccount(feePayer)) throw new Error()
        return { kinds: [{ x402Version: 2, scheme: 'exact', network, extra: { feePayer } }], extensions: [], signers: {} }
      } catch {
        throw new FacilitatorResponseError('FACILITATOR_UNAVAILABLE')
      }
    },
    async verify(payload, requirements) {
      try {
        const result = await http.verify(payload, requirements)
        return result.isValid ? { isValid: true, ...(isAccount(result.payer) ? { payer: result.payer } : {}) } :
          { isValid: false, invalidReason: 'PAYMENT_REJECTED' }
      } catch (error) {
        if (error instanceof VerifyError) return { isValid: false, invalidReason: 'PAYMENT_REJECTED' }
        throw new FacilitatorResponseError('FACILITATOR_UNAVAILABLE')
      }
    },
    async settle(payload, requirements) {
      try {
        const result = await http.settle(payload, requirements)
        return checkedSettlement(result, result.success)
      } catch (error) {
        if (error instanceof SettleError) {
          // An HTTP failure does not prove that the upstream never broadcast.
          return checkedSettlement(error, false)
        }
        throw new FacilitatorResponseError('PAYMENT_OUTCOME_UNKNOWN')
      }
    },
  }
}

export function mountSeller(config: Config, offer: SellerOffer, facilitatorUrl: string): RequestHandler {
  const server = new x402ResourceServer(facilitator(facilitatorUrl, config.chainId))
    .register(config.chainId, new ExactConcordiumScheme())
  const handler = paymentMiddleware({
    ['GET ' + offer.path]: {
      accepts: { scheme: 'exact', network: config.chainId, payTo: offer.payTo, price: { asset: offer.asset, amount: offer.amount } },
      description: offer.description,
      mimeType: offer.mimeType,
    },
  }, server)
  return async (req, res, next) => {
    try {
      // Express GET routes can also match HEAD, case variants and a trailing slash.
      if (req.path.toLowerCase().replace(/(.+?)\/+$/, '$1') !== offer.path.toLowerCase()) return next()
      if (req.path !== offer.path) {
        res.sendStatus(404)
        return
      }
      if (req.method === 'HEAD') {
        res.setHeader('Allow', 'GET')
        res.sendStatus(405)
        return
      }
      if (req.method !== 'GET') return next()
      const header = req.get('payment-signature')
      if (header !== undefined) {
        try {
          const payment: unknown = decodePaymentSignatureHeader(header)
          if (!object(payment) || payment.x402Version !== 2 || !object(payment.accepted) || !object(payment.payload)) throw new Error()
        } catch {
          res.status(400).json({ code: 'PAYMENT_REJECTED' })
          return
        }
      }
      await handler(req, res, next)
    } catch {
      next(failure('FACILITATOR_UNAVAILABLE'))
    }
  }
}
