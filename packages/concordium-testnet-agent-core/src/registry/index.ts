import { AccountAddress, ContractAddress, tokenAddressFromBase58, tokenAddressToBase58 } from '@concordium/web-sdk'
import { checkedNode } from '../chain.js'
import { failure, isAccount, isHex32, object, safeFailure, sameContract, sha256 } from '../common.js'
import type { Account, Config, ContractRef, Hex32, Json } from '../config/index.js'
import type { AccountKeys } from '../keys/index.js'
import { basicCard, extensionUri, fetchCardBytes, parseCard, publicCardUrl } from './card.js'
import { hostedRegistry } from './hosted.js'
import { readAgentAt, readExternalAt, type Snapshot } from './node.js'
import { contractBytes, keyBytes, text, tokenHex, tokenInteger, validProofKey, validReference } from './wire.js'
import { writeRegistry } from './write.js'

export type Badge = { short: string; caip19: string; tokenIdHex: string }
export type ExternalKey = {
  namespace: string; keyType: 'secp256k1-uncompressed' | 'ed25519'; publicKeyHex: string
  proofScheme: 'ethereum-personal-sign' | 'solana-ed25519'
}
export type ExternalReference = { contract: ContractRef; key: Omit<ExternalKey, 'proofScheme'> }
export type AgentRecord = {
  tokenIdHex: string; status: 'Active' | 'Revoked'; owner: Account; agentWallet: Account | null
  cardUrl: string | null; cardHash: Hex32 | null; externalReference?: ExternalReference
}
export type VerifyBadgeInput = { badge: string; via?: 'node' | 'mcp'; expectedOwner?: Account }
const badgeErrors = [
  'INVALID_BADGE', 'AGENT_NOT_FOUND', 'AGENT_INACTIVE', 'OWNER_MISMATCH', 'CARD_UNAVAILABLE',
  'CARD_HASH_MISMATCH', 'CARD_INVALID', 'EXTERNAL_OWNER_MISMATCH', 'REGISTRY_UNAVAILABLE', 'REGISTRY_MISMATCH',
] as const
export type BadgeError = typeof badgeErrors[number]
export type BadgeVerdict = { ok: true; badge: Badge; agent: AgentRecord; via: 'node' | 'mcp' } | { ok: false; code: BadgeError }
export type RegistryWrite = { owner: AccountKeys; contract: ContractRef } & (
  { entrypoint: 'register'; cardUrl: string; cardHash: Hex32; externalReference?: ExternalReference } |
  { entrypoint: 'setAgentURI'; tokenIdHex: string; cardUrl: string; cardHash: Hex32 } |
  { entrypoint: 'registerExternalKey'; key: ExternalKey; proof: Uint8Array } |
  { entrypoint: 'setExternalReference'; tokenIdHex: string; externalReference: ExternalReference }
)
export type RegistryPorts = {
  readAgent?: (tokenIdHex: string) => Promise<AgentRecord | null>
  fetchCard?: (url: string) => Promise<Uint8Array>
  hosted?: {
    getContracts: () => Promise<{ network: 'testnet'; registry: ContractRef; cis8: ContractRef }>
    lookup: (short: string) => Promise<AgentRecord | null>
    checkCard: (short: string) => Promise<{ match: boolean; url?: string; hash?: Hex32 }>
  }
  readExternalOwner?: (reference: ExternalReference, via: 'node' | 'mcp') => Promise<Account | null>
  getGenesisHash?: () => Promise<Hex32>
  write?: (command: RegistryWrite) => Promise<{ txHash: Hex32; tokenIdHex?: string }>
}
export type Registry = {
  verifyBadge(input: VerifyBadgeInput): Promise<BadgeVerdict>
  registerAgent(input: { owner: AccountKeys; cardUrl: string; externalReference?: ExternalReference }): Promise<{ badge: Badge; cardHash: Hex32; txHash: Hex32 }>
  publishAgentCard(input: { owner: AccountKeys; badge: string; cardUrl: string; card: Json; publish: (url: string, bytes: Uint8Array) => Promise<void> }): Promise<{ cardHash: Hex32; txHash: Hex32 }>
  linkExternalKey(input: { owner: AccountKeys; key: ExternalKey; signExternal: (bytes: Uint8Array) => Promise<Uint8Array>; badge?: string }): Promise<{ reference: ExternalReference; txHash: Hex32; agentTxHash?: Hex32 }>
}

const badgePrefix = (config: Config) => config.chainId + '/cis-2:'
const contractId = (config: Config, { index, subindex }: ContractRef) => `${config.chainId}:${index}.${subindex}`

export function buildBadge(config: Config, tokenIdHex: string): Badge {
  try {
    if (!tokenHex(tokenIdHex)) throw new Error()
    const { index, subindex } = config.registryContract
    const short = tokenAddressToBase58({ contract: ContractAddress.create(index, subindex), id: tokenIdHex })
    return { short, caip19: badgePrefix(config) + short, tokenIdHex }
  } catch {
    throw failure('INVALID_BADGE')
  }
}

export function parseBadge(config: Config, value: string) {
  try {
    const prefix = badgePrefix(config)
    const short = value.startsWith(prefix) ? value.slice(prefix.length) : value
    if (!/^[1-9A-HJ-NP-Za-km-z]{1,48}$/.test(short)) throw new Error()
    const { contract, id } = tokenAddressFromBase58(short)
    const badge = buildBadge(config, id)
    if (!sameContract(config.registryContract, contract) || badge.short !== short) throw new Error()
    return badge
  } catch {
    throw failure('INVALID_BADGE')
  }
}

function cardExtensions(card: Record<string, unknown>) {
  const extensions = object(card.capabilities) ? card.capabilities.extensions : undefined
  if (extensions === undefined) return []
  if (!Array.isArray(extensions) || !extensions.every(object)) throw new Error()
  return extensions
}

function validateCard(config: Config, bytes: Uint8Array, badge: Badge, agent: AgentRecord) {
  const card = parseCard(bytes)
  if (!object(card)) throw new Error()
  if ('capabilities' in card && !object(card.capabilities)) throw new Error()
  const badges = cardExtensions(card).filter((extension) => extension.uri === extensionUri)
  const legacy = Object.hasOwn(card, 'concordium')
  if (badges.length + Number(legacy) !== 1) throw new Error()
  const params = legacy ? card.concordium : badges[0].params
  const registry = contractId(config, config.registryContract)
  if (!object(params) || params.tokenAddress !== badge.caip19 || !object(params.owner) ||
    params.owner.account !== `${config.chainId}:${agent.owner}` || !object(params.contracts) ||
    params.contracts.cis8004 !== registry || params.contracts.cis8 !== contractId(config, config.cis8Contract)) throw new Error()
  if (card.registrations !== undefined) {
    if (!Array.isArray(card.registrations) || !card.registrations.every(object)) throw new Error()
    const local = card.registrations.filter((entry) => entry.agentRegistry === registry)
    if (local.length > 1 || local.some(({ agentId }) => typeof agentId !== 'number' ||
      !Number.isSafeInteger(agentId) || BigInt(agentId) !== tokenInteger(badge.tokenIdHex)) ||
      card.registrations.some(({agentRegistry}) => typeof agentRegistry === 'string' &&
        agentRegistry.startsWith('ccd:') && agentRegistry !== registry)) throw new Error()
  }
}

export function createRegistry(config: Config, deps: RegistryPorts = {}): Registry {
  const fetchCard = deps.fetchCard ?? fetchCardBytes
  const hosted = deps.hosted ?? hostedRegistry(config)

  async function nodeRecord(badge: Badge, getSnapshot: () => Promise<Snapshot>) {
    return deps.readAgent ? deps.readAgent(badge.tokenIdHex) : readAgentAt(await getSnapshot(), config, badge.tokenIdHex)
  }

  function activeAgent(agent: AgentRecord | null, badge: Badge, owner?: Account) {
    if (agent === null) throw failure('AGENT_NOT_FOUND')
    if (agent.tokenIdHex !== badge.tokenIdHex) throw failure('REGISTRY_MISMATCH')
    if (agent.status !== 'Active') throw failure('AGENT_INACTIVE')
    if (!isAccount(agent.owner) || (agent.agentWallet !== null && !isAccount(agent.agentWallet))) throw failure('REGISTRY_UNAVAILABLE')
    if (owner !== undefined && agent.owner !== owner) throw failure('OWNER_MISMATCH')
    return agent
  }

  async function loadHostedCard(url: string) {
    try {
      publicCardUrl(url)
      const bytes = await fetchCard(url)
      if (!(bytes instanceof Uint8Array)) throw new Error()
      return bytes
    } catch {
      throw failure('CARD_UNAVAILABLE')
    }
  }

  async function ownedBadge(value: string, owner: Account) {
    const badge = parseBadge(config, value)
    try {
      return { badge, agent: activeAgent(await nodeRecord(badge, () => checkedNode(config)), badge, owner) }
    } catch (error) {
      throw safeFailure(error, badgeErrors, 'REGISTRY_UNAVAILABLE')
    }
  }

  async function submit(command: RegistryWrite) {
    try {
      const result = await (deps.write ?? ((value) => writeRegistry(config, value)))(command)
      if (!isHex32(result.txHash) || (command.entrypoint === 'register' && !tokenHex(result.tokenIdHex))) throw new Error()
      return result
    } catch (error) {
      throw safeFailure(error, ['REGISTRY_WRITE_UNKNOWN'], 'REGISTRY_WRITE_FAILED')
    }
  }

  function validateReference(value: unknown): value is ExternalReference {
    return validReference(value) && sameContract(value.contract, config.cis8Contract)
  }

  return {
    async verifyBadge(input) {
      try {
        if (!input || (input.via !== undefined && input.via !== 'node' && input.via !== 'mcp') ||
          (input.expectedOwner !== undefined && !isAccount(input.expectedOwner))) throw failure('INVALID_BADGE')
        const badge = parseBadge(config, input.badge)
        const via = input.via ?? 'node'
        let snapshot: Promise<Snapshot> | undefined
        const getSnapshot = () => snapshot ??= checkedNode(config)

        let agent: AgentRecord
        if (via === 'node') {
          agent = activeAgent(await nodeRecord(badge, getSnapshot), badge, input.expectedOwner)
        } else {
          const contracts = await hosted.getContracts()
          if (contracts.network !== config.network || !sameContract(contracts.registry, config.registryContract) ||
            !sameContract(contracts.cis8, config.cis8Contract)) throw failure('REGISTRY_MISMATCH')
          agent = activeAgent(await hosted.lookup(badge.short), badge, input.expectedOwner)
        }

        if (agent.externalReference !== undefined) {
          if (!validateReference(agent.externalReference)) throw failure('REGISTRY_MISMATCH')
          const reference = agent.externalReference
          const externalOwner = deps.readExternalOwner ? await deps.readExternalOwner(reference, via) :
            via === 'node' ? await readExternalAt(await getSnapshot(), reference) :
            await hostedRegistry(config).externalOwner(reference)
          if (externalOwner !== agent.owner) throw failure('EXTERNAL_OWNER_MISMATCH')
        }
        if (agent.cardUrl === null || !isHex32(agent.cardHash)) throw failure('CARD_UNAVAILABLE')
        try {
          publicCardUrl(agent.cardUrl)
        } catch {
          throw failure('CARD_UNAVAILABLE')
        }
        if (via === 'mcp') {
          const check = await hosted.checkCard(badge.short)
          if (check.match !== true || (check.url !== undefined && check.url !== agent.cardUrl) ||
            (check.hash !== undefined && check.hash !== agent.cardHash)) throw failure('CARD_HASH_MISMATCH')
        }
        const bytes = await loadHostedCard(agent.cardUrl)
        if (sha256(bytes).toString('hex') !== agent.cardHash) throw failure('CARD_HASH_MISMATCH')
        try {
          validateCard(config, bytes, badge, agent)
        } catch {
          throw failure('CARD_INVALID')
        }
        return { ok: true, badge, agent, via }
      } catch (error) {
        return { ok: false, code: safeFailure(error, badgeErrors, 'REGISTRY_UNAVAILABLE').code }
      }
    },

    async registerAgent({ owner, cardUrl, externalReference }) {
      if (!isAccount(owner?.address)) throw failure('REGISTRY_WRITE_FAILED')
      if (externalReference !== undefined && !validateReference(externalReference)) throw failure('INVALID_EXTERNAL_KEY')
      const bytes = await loadHostedCard(cardUrl)
      try {
        if (!basicCard(parseCard(bytes))) throw new Error()
      } catch {
        throw failure('CARD_INVALID')
      }
      const cardHash = sha256(bytes).toString('hex')
      const { txHash, tokenIdHex } = await submit({ entrypoint: 'register', owner, contract: config.registryContract,
        cardUrl, cardHash, ...(externalReference ? { externalReference } : {}) })
      return { badge: buildBadge(config, tokenIdHex!), txHash, cardHash }
    },

    async publishAgentCard({ owner, badge: value, cardUrl, card, publish }) {
      if (!isAccount(owner?.address)) throw failure('REGISTRY_WRITE_FAILED')
      const { badge, agent } = await ownedBadge(value, owner.address)
      let bytes: Uint8Array
      try {
        publicCardUrl(cardUrl)
        if (cardUrl === agent.cardUrl || !basicCard(card)) throw new Error()
        const id = tokenInteger(badge.tokenIdHex)
        if (id > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error()
        const registry = contractId(config, config.registryContract)
        const previous = cardExtensions(card)
        const old = previous.find((extension) => extension.uri === extensionUri)
        const extensions = [...previous.filter((extension) => extension.uri !== extensionUri), {
          ...old, uri: extensionUri, required: false,
          params: { ...((object(old?.params) && old.params) || {}), tokenAddress: badge.caip19,
            owner: { account: `${config.chainId}:${agent.owner}` },
            contracts: { cis8004: registry, cis8: contractId(config, config.cis8Contract) } },
        }]
        const registrations: unknown = card.registrations ?? []
        if (!Array.isArray(registrations) || !registrations.every(object)) throw new Error()
        const updated = { ...card, capabilities: { ...(object(card.capabilities) ? card.capabilities : {}), extensions },
          registrations: [...registrations.filter((entry) => entry.agentRegistry !== registry),
            { agentId: Number(id), agentRegistry: registry }] }
        delete (updated as Record<string, unknown>).concordium
        bytes = new TextEncoder().encode(JSON.stringify(updated))
      } catch {
        throw failure('CARD_INVALID')
      }
      const cardHash = sha256(bytes).toString('hex')
      try {
        await publish(cardUrl, bytes)
      } catch {
        throw failure('CARD_PUBLISH_FAILED')
      }
      if (sha256(await loadHostedCard(cardUrl)).toString('hex') !== cardHash) throw failure('CARD_HASH_MISMATCH')
      const { txHash } = await submit({ entrypoint: 'setAgentURI', owner, contract: config.registryContract,
        tokenIdHex: badge.tokenIdHex, cardUrl, cardHash })
      return { txHash, cardHash }
    },

    async linkExternalKey({ owner, key, signExternal, badge: value }) {
      if (!validProofKey(key) || !isAccount(owner?.address)) throw failure('INVALID_EXTERNAL_KEY')
      const badge = value === undefined ? undefined : (await ownedBadge(value, owner.address)).badge
      let genesis: string
      try {
        genesis = deps.getGenesisHash ? await deps.getGenesisHash() : (await checkedNode(config)).genesis
        if (!isHex32(genesis) || `ccd:${genesis.slice(0, 32)}` !== config.chainId) throw new Error()
      } catch {
        throw failure('REGISTRY_UNAVAILABLE')
      }
      const bytes = Buffer.concat([Buffer.from('CIS-8/v1/canonical'), AccountAddress.toBuffer(AccountAddress.fromBase58(owner.address)),
        contractBytes(config.cis8Contract), Buffer.from(genesis, 'hex'), text(key.namespace), keyBytes(key), text(key.proofScheme)])
      let proof: Uint8Array
      try {
        proof = await signExternal(bytes)
        if (!(proof instanceof Uint8Array) || proof.length !== (key.keyType === 'ed25519' ? 64 : 65)) throw new Error()
      } catch {
        throw failure('EXTERNAL_SIGN_FAILED')
      }
      const { proofScheme: _, ...keyId } = key
      const reference = { contract: config.cis8Contract, key: keyId }
      const { txHash } = await submit({ entrypoint: 'registerExternalKey', owner, contract: config.cis8Contract, key, proof })
      if (!badge) return { reference, txHash }
      try {
        const result = await submit({ entrypoint: 'setExternalReference', owner, contract: config.registryContract,
          tokenIdHex: badge.tokenIdHex, externalReference: reference })
        return { reference, txHash, agentTxHash: result.txHash }
      } catch (error) {
        throw Object.assign(safeFailure(error, ['REGISTRY_WRITE_UNKNOWN'], 'REGISTRY_WRITE_FAILED'), { bindingTxHash: txHash })
      }
    },
  }
}
