import { writeFile } from 'node:fs/promises'
import { AccountAddress, ConcordiumHdWallet, createCredentialPayload, createIdentityRequest, getAccountAddress,
  getCredentialDeploymentTransactionHash, serializeCredentialDeploymentPayload, signCredentialTransaction,
  TransactionExpiry, TransactionHash, TransactionSummaryType, type ArInfo, type Description, type IdentityObjectV1, type IpInfo } from '@concordium/web-sdk'
import { checkedNode, finalizeWrite, mayHaveSubmitted } from '../chain.js'
import { failure, isHex32, object, safeFailure } from '../common.js'
import type { Config } from '../config/index.js'
import type { IdentityPorts, IdentityProvider } from './index.js'

const hex = (value: unknown): value is string => typeof value === 'string' && /^(?:[0-9a-f]{2})+$/i.test(value)
const uint = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max

const describe = (value: unknown): value is Description =>
  object(value) && typeof value.name === 'string' && typeof value.description === 'string' && typeof value.url === 'string'

function ip(value: unknown): value is IpInfo {
  return object(value) && uint(value.ipIdentity, 0xffffffff) && describe(value.ipDescription) &&
    hex(value.ipVerifyKey) && hex(value.ipCdiVerifyKey)
}

function revoker(value: unknown): value is ArInfo {
  return object(value) && uint(value.arIdentity, 0xffffffff) && value.arIdentity > 0 &&
    describe(value.arDescription) && hex(value.arPublicKey)
}

function providerKeys(provider: IdentityProvider) {
  if (!ip(provider.ipInfo)) throw new Error()
  const entries = Object.entries(provider.arsInfos)
  const arsInfos: Record<string, ArInfo> = {}
  for (const [key, value] of entries) {
    if (!revoker(value) || key !== String(value.arIdentity)) throw new Error()
    arsInfos[key] = value
  }
  if (entries.length < 2) throw new Error()
  return { ipInfo: provider.ipInfo, arsInfos, arThreshold: Math.min(entries.length - 1, 255) }
}

function identity(value: unknown): value is IdentityObjectV1 {
  if (!object(value) || !hex(value.signature) || !object(value.preIdentityObject) || !object(value.attributeList)) return false
  const { preIdentityObject: p, attributeList: a } = value
  return hex(p.idCredPub) && hex(p.idCredSecCommitment) && hex(p.prfKeyCommitmentWithIP) &&
    hex(p.proofsOfKnowledge) && Array.isArray(p.prfKeySharingCoeffCommitments) && p.prfKeySharingCoeffCommitments.every(hex) &&
    object(p.ipArData) && object(p.choiceArData) && Array.isArray(p.choiceArData.arIdentities) &&
    p.choiceArData.arIdentities.every((v) => uint(v, 0xffffffff)) && uint(p.choiceArData.threshold, 255) &&
    typeof a.validTo === 'string' && /^\d{6}$/.test(a.validTo) &&
    typeof a.createdAt === 'string' && /^\d{6}$/.test(a.createdAt) &&
    uint(a.maxAccounts, 255) && a.maxAccounts > 0 && object(a.chosenAttributes) &&
    Object.values(a.chosenAttributes).every((v) => typeof v === 'string')
}

export function nodeIdentity(config: Config): Required<Pick<IdentityPorts, 'createRequest' | 'deploy'>> {
  return {
    async createRequest({ seedHex, identityIndex, provider }) {
      const keys = providerKeys(provider)
      const { node, consensus } = await checkedNode(config)
      const globalContext = await node.getCryptographicParameters(consensus.lastFinalizedBlock)
      return createIdentityRequest({ ...keys, seed: seedHex, net: 'Testnet', identityIndex, globalContext })
    },
    async deploy({ seedHex, keysPath, provider, identityIndex, credentialIndex, identityObject }) {
      try {
        if (!identity(identityObject) || credentialIndex >= identityObject.attributeList.maxAccounts) throw new Error()
        const { ipInfo, arsInfos } = providerKeys(provider)
        const { node, consensus } = await checkedNode(config)
        const globalContext = await node.getCryptographicParameters(consensus.lastFinalizedBlock)
        const expiry = TransactionExpiry.fromDate(new Date(Date.now() + 5 * 60_000))
        const payload = createCredentialPayload({ ipInfo, arsInfos, globalContext, idObject: identityObject, revealedAttributes: [],
          credNumber: credentialIndex, seedAsHex: seedHex, net: 'Testnet', identityIndex }, expiry)
        const addressValue = getAccountAddress(payload.unsignedCdi.credId)
        const address = AccountAddress.toBase58(addressValue)
        const signingKey = ConcordiumHdWallet.fromHex(seedHex, 'Testnet').getAccountSigningKey(ipInfo.ipIdentity, identityIndex, credentialIndex)
        const signingKeyHex = signingKey.toString('hex')
        signingKey.fill(0)
        const signatures = [await signCredentialTransaction(payload, signingKeyHex)]
        const bytes = serializeCredentialDeploymentPayload(signatures, payload)
        const knownHash = getCredentialDeploymentTransactionHash(payload, signatures)
        if (!isHex32(knownHash)) throw new Error()
        try {
          await writeFile(keysPath, JSON.stringify({ address, signingKeyHex }) + '\n', { flag: 'wx', mode: 0o600 })
        } catch {
          throw failure('KEYS_WRITE_FAILED')
        }
        const { txHash, blockHash, summary } = await finalizeWrite(node, async () => {
          try {
            return await node.sendCredentialDeploymentTransaction(bytes, expiry)
          } catch (error) {
            if (mayHaveSubmitted(error)) {
              throw failure('IDENTITY_DEPLOY_UNKNOWN', { txHash: knownHash })
            }
            throw failure('IDENTITY_DEPLOY_FAILED')
          }
        }, 'IDENTITY_DEPLOY_FAILED', 'IDENTITY_DEPLOY_UNKNOWN')
        if (txHash !== knownHash || !summary || summary.type !== TransactionSummaryType.AccountCreation ||
          summary.credentialType !== 'normal' || summary.regId !== payload.unsignedCdi.credId ||
          TransactionHash.toHexString(summary.hash) !== txHash || AccountAddress.toBase58(summary.address) !== address) {
          throw failure('IDENTITY_DEPLOY_FAILED', { txHash })
        }
        try {
          const info = await node.getAccountInfo(addressValue, blockHash)
          if (AccountAddress.toBase58(info.accountAddress) !== address) throw new Error()
        } catch {
          throw failure('IDENTITY_DEPLOY_UNKNOWN', { txHash })
        }
        return { address, txHash }
      } catch (error) {
        throw safeFailure(error, ['KEYS_WRITE_FAILED', 'IDENTITY_DEPLOY_UNKNOWN'], 'IDENTITY_DEPLOY_FAILED')
      }
    },
  }
}
