import { AccountAddress, TransactionEventTag, TransactionHash, TransactionKindString, TransactionSummaryType } from '@concordium/web-sdk'
import { TokenHolder } from '@concordium/web-sdk/plt'
import { ExactConcordiumScheme } from '@x402/concordium/exact/client'
import { x402Client } from '@x402/core/client'
import { x402HTTPClient } from '@x402/core/http'
import type { PaymentRequired } from '@x402/core/types'
import { checkedNode } from '../chain.js'
import { object } from '../common.js'
import type { Config } from '../config/index.js'
import { sdkSigner, type AccountKeys } from '../keys/index.js'
import type { BuyerPorts, Quote } from './index.js'

export function buyerProtocol(config: Config, keys: AccountKeys): NonNullable<BuyerPorts['protocol']> {
  const http = new x402HTTPClient(new x402Client().setSpendControls(false).register(config.chainId, new ExactConcordiumScheme({
    accountAddress: AccountAddress.fromBase58(keys.address),
    signer: sdkSigner(keys),
  }, { grpcUrl: `${config.grpc.host}:${config.grpc.port}`, useTls: true })))
  const resources = new WeakMap<Quote, PaymentRequired['resource']>()

  return {
    read402(response) {
      const requirement = http.getPaymentRequiredResponse((name) => response.headers.get(name))
      if (!object(requirement.resource) || typeof requirement.resource.url !== 'string' || !Array.isArray(requirement.accepts)) {
        throw new Error()
      }
      for (const quote of requirement.accepts) {
        if (object(quote)) resources.set(quote as Quote, requirement.resource)
      }
      return { x402Version: requirement.x402Version, resourceUrl: requirement.resource.url, accepts: requirement.accepts as Quote[] }
    },

    async sign(quote, resourceUrl) {
      if (config.grpc.host.includes(':')) throw new Error()
      await checkedNode(config)
      const resource = resources.get(quote)
      if (resource?.url !== resourceUrl) throw new Error()
      const payload = await http.createPaymentPayload({
        x402Version: 2,
        resource,
        accepts: [{ ...quote, network: config.chainId }],
      })
      return http.encodePaymentSignatureHeader(payload)['PAYMENT-SIGNATURE']
    },

    readSettlement(response) {
      const settlement = http.getPaymentSettleResponse((name) => name.toUpperCase() === 'PAYMENT-RESPONSE' ? response.headers.get(name) : null)
      return {
        success: settlement.success, network: settlement.network, txHash: settlement.transaction,
        errorReason: settlement.errorReason,
      }
    },
  }
}

export async function confirmOnNode(config: Config, { txHash, quote, buyer }:
  Parameters<NonNullable<BuyerPorts['confirmSettlement']>>[0]) {
  const { node } = await checkedNode(config)
  const { summary } = await node.waitForTransactionFinalization(TransactionHash.fromHexString(txHash))
  if (!summary || summary.type !== TransactionSummaryType.AccountTransaction ||
    TransactionHash.toHexString(summary.hash) !== txHash ||
    AccountAddress.toBase58(summary.sender) !== buyer ||
    !summary.sponsor || AccountAddress.toBase58(summary.sponsor.sponsor) !== quote.extra.feePayer) return false

  const amount = BigInt(quote.amount)
  if (quote.asset === 'CCD') {
    return (summary.transactionType === TransactionKindString.Transfer || summary.transactionType === TransactionKindString.TransferWithMemo) &&
      AccountAddress.toBase58(summary.transfer.to) === quote.payTo && summary.transfer.amount.microCcdAmount === amount
  }
  if (summary.transactionType !== TransactionKindString.TokenUpdate || summary.events.length !== 1) return false
  const event = summary.events[0]
  return event?.tag === TransactionEventTag.TokenTransfer && event.tokenId.value === quote.asset &&
    TokenHolder.instanceOf(event.from) && TokenHolder.toBase58(event.from) === buyer &&
    TokenHolder.instanceOf(event.to) && TokenHolder.toBase58(event.to) === quote.payTo &&
    event.amount.value === amount
}
