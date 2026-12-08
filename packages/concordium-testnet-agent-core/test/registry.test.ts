import { expect, it, vi } from 'vitest'
import { loadConfig } from '../src/config/index.ts'
import {
  buildBadge, createRegistry, type AgentRecord, type ExternalKey, type RegistryWrite,
} from '../src/registry/index.ts'

const config = loadConfig({})
const tokenIdHex = '2600000000000000'
const short = 'JyP9UbzVSG9ePCa6hjJW8'
const caip19 = `${config.chainId}/cis-2:${short}`
const owner = '3kBx2h5Y2veb4hZgAJWPrr8RyQESKm5TjzF3ti1QQ4VSYLwK1G'
const other = '3z9dkoTnLi2HEZvjnmKrMec2Gk2NKcEhdi4PugDWzP4GQtZiFa'
const keys = { address: owner, signer: { sign: async () => ({}) } }
const cardUrl = 'https://seller.example/cards/v1.json'
const newUrl = 'https://seller.example/cards/v2.json'
const txHash = 'ab'.repeat(32)
const uri = 'https://docs.concordium.com/a2a-extensions/concordium-badge/v1'
const draft = {
  type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
  name: 'Weather',
  description: 'Local forecasts',
  version: '1.0.0',
  supportedInterfaces: [{ url: 'https://seller.example/weather', protocolBinding: 'HTTP+JSON', protocolVersion: '1.0' }],
  capabilities: { extensions: [{ uri, required: false, params: {
    tokenAddress: null,
    owner: { account: `${config.chainId}:${owner}` },
    contracts: {
      cis8004: `${config.chainId}:12802.0`,
      cis8: `${config.chainId}:12801.0`,
    },
    verify: 'Check the registry and card digest.',
  } }] },
  defaultInputModes: ['text/plain'],
  defaultOutputModes: ['text/plain'],
  skills: [{ id: 'weather', name: 'Forecast', description: 'Local forecasts', tags: ['weather'] }],
  active: true,
  x402Support: true,
}
const card = {
  ...draft,
  capabilities: { extensions: draft.capabilities.extensions.map((extension) => ({
    ...extension, params: { ...extension.params, tokenAddress: caip19 },
  })) },
  registrations: [{ agentId: 38, agentRegistry: `${config.chainId}:12802.0` }],
}
const utf8 = (value: string) => new TextEncoder().encode(value)
const encode = (value: unknown) => utf8(JSON.stringify(value))
async function sha256(bytes: Uint8Array) {
  return Buffer.from(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes))).toString('hex')
}

async function fixture() {
  const bytes = encode(card)
  const agent: AgentRecord = {
    tokenIdHex, owner, status: 'Active', agentWallet: null, cardUrl,
    cardHash: await sha256(bytes),
  }
  const fetchCard = vi.fn(async (_: string) => bytes)
  const readAgent = vi.fn(async (_: string): Promise<AgentRecord | null> => agent)
  return { agent, fetchCard, readAgent, registry: createRegistry(config, { fetchCard, readAgent }) }
}

it('encodes the testnet token into its known short and CAIP-19 badge strings', () => {
  expect(buildBadge(config, tokenIdHex)).toEqual({ short, caip19, tokenIdHex })
  expect(() => buildBadge(config, '26')).toThrow(expect.objectContaining({ code: 'INVALID_BADGE' }))
})

it('verifies an active owner and a matching Agent Card through the node port', async () => {
  const { registry, readAgent, fetchCard, agent } = await fixture()
  await expect(registry.verifyBadge({ badge: caip19, expectedOwner: owner })).resolves.toEqual({
    ok: true, badge: { short, caip19, tokenIdHex }, agent, via: 'node',
  })
  expect(readAgent).toHaveBeenCalledExactlyOnceWith(tokenIdHex)
  expect(fetchCard).toHaveBeenCalledExactlyOnceWith(cardUrl)
})

it('rejects a tampered card even when its parsed JSON is identical', async () => {
  const { registry, fetchCard } = await fixture()
  fetchCard.mockResolvedValueOnce(utf8(JSON.stringify(card, null, 2)))
  await expect(registry.verifyBadge({ badge: short })).resolves.toEqual({
    ok: false, code: 'CARD_HASH_MISMATCH',
  })
})

it('rejects an inactive agent before fetching the card', async () => {
  const { registry, readAgent, fetchCard, agent } = await fixture()
  readAgent.mockResolvedValueOnce({ ...agent, status: 'Revoked' })
  await expect(registry.verifyBadge({ badge: short })).resolves.toEqual({
    ok: false, code: 'AGENT_INACTIVE',
  })
  expect(fetchCard).not.toHaveBeenCalled()
})

it('rejects another network before any lookup', async () => {
  const { registry, readAgent } = await fixture()
  await expect(registry.verifyBadge({
    badge: `ccd:9dd9ca4d19e9393877d2c44b70f89acb/cis-2:${short}`,
  })).resolves.toEqual({ ok: false, code: 'INVALID_BADGE' })
  expect(readAgent).not.toHaveBeenCalled()
})

it('rejects an unexpected owner before fetching the card', async () => {
  const { registry, fetchCard } = await fixture()
  await expect(registry.verifyBadge({ badge: short, expectedOwner: other })).resolves.toEqual({
    ok: false, code: 'OWNER_MISMATCH',
  })
  expect(fetchCard).not.toHaveBeenCalled()
})

it('rejects an anchored card whose embedded owner differs from the registry', async () => {
  const { agent, readAgent, fetchCard, registry } = await fixture()
  const bytes = utf8(JSON.stringify(card).replace(owner, other))
  readAgent.mockResolvedValueOnce({ ...agent, cardHash: await sha256(bytes) })
  fetchCard.mockResolvedValueOnce(bytes)
  await expect(registry.verifyBadge({ badge: short })).resolves.toEqual({
    ok: false, code: 'CARD_INVALID',
  })
})

it('checks the hosted mapping and requires both hosted and local card verification', async () => {
  const { agent, readAgent, fetchCard } = await fixture()
  const getContracts = vi.fn(async () => ({
    network: 'testnet' as const, registry: config.registryContract, cis8: config.cis8Contract,
  }))
  const lookup = vi.fn(async (_: string) => agent)
  const checkCard = vi.fn(async (_: string) => ({ match: true }))
  const registry = createRegistry(config, { readAgent, fetchCard, hosted: { getContracts, lookup, checkCard } })
  await expect(registry.verifyBadge({ badge: caip19, via: 'mcp' })).resolves.toMatchObject({
    ok: true, via: 'mcp', agent: { owner },
  })
  expect(getContracts.mock.invocationCallOrder[0]).toBeLessThan(lookup.mock.invocationCallOrder[0])
  expect(lookup).toHaveBeenCalledExactlyOnceWith(short)
  expect(checkCard).toHaveBeenCalledExactlyOnceWith(short)
  expect(fetchCard).toHaveBeenCalledExactlyOnceWith(cardUrl)
  expect(readAgent).not.toHaveBeenCalled()

  checkCard.mockResolvedValueOnce({ match: false })
  await expect(registry.verifyBadge({ badge: short, via: 'mcp' })).resolves.toEqual({
    ok: false, code: 'CARD_HASH_MISMATCH',
  })

  getContracts.mockResolvedValueOnce({ network: 'testnet', registry: { index: 10082n, subindex: 0n }, cis8: config.cis8Contract })
  lookup.mockClear()
  await expect(registry.verifyBadge({ badge: short, via: 'mcp' })).resolves.toEqual({
    ok: false, code: 'REGISTRY_MISMATCH',
  })
  expect(lookup).not.toHaveBeenCalled()
})

it('registers a draft by hashing the hosted response and using the minted ID', async () => {
  const bytes = encode(draft)
  const write = vi.fn(async (_: RegistryWrite) => ({ txHash, tokenIdHex }))
  const registry = createRegistry(config, { fetchCard: async () => bytes, write })
  const cardHash = await sha256(bytes)
  await expect(registry.registerAgent({ owner: keys, cardUrl })).resolves.toEqual({
    badge: { short, caip19, tokenIdHex }, cardHash, txHash,
  })
  expect(write).toHaveBeenCalledExactlyOnceWith({
    contract: config.registryContract, entrypoint: 'register', owner: keys, cardUrl, cardHash,
  })
})

it('publishes the badge-bearing version, verifies served bytes, and pins the new URL and hash', async () => {
  const { readAgent } = await fixture()
  let uploaded = new Uint8Array(0)
  const publish = vi.fn(async (_: string, bytes: Uint8Array) => { uploaded = Uint8Array.from(bytes) })
  const fetchCard = vi.fn(async (_: string) => uploaded)
  const write = vi.fn(async (_: RegistryWrite) => ({ txHash }))
  const registry = createRegistry(config, { readAgent, fetchCard, write })
  const result = await registry.publishAgentCard({ owner: keys, badge: short, cardUrl: newUrl, card: draft, publish })
  expect(JSON.parse(new TextDecoder().decode(uploaded))).toMatchObject({
    name: draft.name, x402Support: true, registrations: card.registrations,
    capabilities: { extensions: [{
      uri, params: {
        tokenAddress: caip19,
        owner: { account: `${config.chainId}:${owner}` },
        contracts: { cis8004: `${config.chainId}:12802.0`, cis8: `${config.chainId}:12801.0` },
      },
    }] },
  })
  expect(draft.capabilities.extensions[0].params.tokenAddress).toBeNull()
  expect(publish).toHaveBeenCalledExactlyOnceWith(newUrl, uploaded)
  expect(fetchCard).toHaveBeenCalledExactlyOnceWith(newUrl)
  expect(fetchCard.mock.invocationCallOrder[0]).toBeLessThan(write.mock.invocationCallOrder[0])
  expect(result).toEqual({ cardHash: await sha256(uploaded), txHash })
  expect(write).toHaveBeenCalledExactlyOnceWith({
    contract: config.registryContract, entrypoint: 'setAgentURI', owner: keys,
    tokenIdHex, cardUrl: newUrl, cardHash: result.cardHash,
  })
})

it('links an external key using canonical bytes before attaching the CIS-8 reference', async () => {
  const { readAgent } = await fixture()
  const genesis = config.chainId.slice(4) + '11'.repeat(16)
  const key: ExternalKey = {
    namespace: 'eip155:11155111', keyType: 'secp256k1-uncompressed',
    publicKeyHex: '04' + '11'.repeat(64), proofScheme: 'ethereum-personal-sign',
  }
  const proof = new Uint8Array(65).fill(42)
  const signExternal = vi.fn(async (_: Uint8Array) => proof)
  const agentTxHash = 'cc'.repeat(32)
  const write = vi.fn(async (_: RegistryWrite) => ({ txHash }))
  write.mockResolvedValueOnce({ txHash }).mockResolvedValueOnce({ txHash: agentTxHash })
  const registry = createRegistry(config, { readAgent, getGenesisHash: async () => genesis, write })
  const { proofScheme: _proofScheme, ...keyId } = key
  const reference = { contract: config.cis8Contract, key: keyId }

  await expect(registry.linkExternalKey({ owner: keys, key, signExternal, badge: short }))
    .resolves.toEqual({ reference, txHash, agentTxHash })
  expect(signExternal).toHaveBeenCalledTimes(1)
  const canonical = Buffer.from(signExternal.mock.calls[0][0])
  expect(canonical.subarray(0, 18).toString('ascii')).toBe('CIS-8/v1/canonical')
  expect(canonical.subarray(66, 98).toString('hex')).toBe(genesis)
  expect(write.mock.calls.map(([call]) => call)).toEqual([
    { entrypoint: 'registerExternalKey', contract: config.cis8Contract, owner: keys, key, proof },
    { entrypoint: 'setExternalReference', contract: config.registryContract, owner: keys, tokenIdHex, externalReference: reference },
  ])
})

it('rejects a CIS-8 binding that is no longer owned by the registry owner', async () => {
  const { agent, fetchCard } = await fixture()
  const reference = {
    contract: config.cis8Contract,
    key: { namespace: 'solana:mainnet', keyType: 'ed25519' as const, publicKeyHex: '11'.repeat(32) },
  }
  const readExternalOwner = vi.fn(async () => other)
  const registry = createRegistry(config, {
    readAgent: async () => ({ ...agent, externalReference: reference }), readExternalOwner, fetchCard,
  })
  await expect(registry.verifyBadge({ badge: short })).resolves.toEqual({
    ok: false, code: 'EXTERNAL_OWNER_MISMATCH',
  })
  expect(readExternalOwner).toHaveBeenCalledExactlyOnceWith(reference, 'node')
})
