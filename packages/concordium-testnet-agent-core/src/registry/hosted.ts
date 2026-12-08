import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { isAccount, isHex32, isU64, object } from '../common.js'
import type { Config } from '../config/index.js'
import { parseBadge, type AgentRecord, type ExternalReference } from './index.js'
import { tokenInteger, validReference } from './wire.js'

function uint(value: unknown) {
  const number = typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) :
    typeof value === 'string' && /^\d{1,20}$/.test(value) ? BigInt(value) : undefined
  if (!isU64(number)) throw new Error()
  return number
}

function contract(value: unknown) {
  if (!object(value)) throw new Error()
  return { index: uint(value.index), subindex: uint(value.subindex) }
}

function externalRef(value: unknown): ExternalReference {
  if (!object(value)) throw new Error()
  const cis8 = object(value.kind) ? value.kind.Cis8 : undefined
  const kind = Array.isArray(cis8) && cis8.length === 1 ? cis8[0] : cis8 ?? value.kind
  const key = value.external_key ?? (object(kind) ? kind.key ?? kind : undefined)
  if (!object(key)) throw new Error()
  const bytes = key.public_key
  const publicKeyHex = key.public_key_hex ?? (Array.isArray(bytes) &&
    bytes.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255) ? Buffer.from(bytes).toString('hex') : bytes)
  const result = { contract: contract(value.contract_address ?? value.contract),
    key: { namespace: key.namespace, keyType: key.key_type, publicKeyHex } }
  if (!validReference(result)) throw new Error()
  return result
}

export function hostedRegistry(config: Config) {
  function session<T>(operation: (call: (name: string, args?: Record<string, unknown>) => Promise<unknown>) => Promise<T>) {
    return (async () => {
      const client = new Client({ name: 'concordium-testnet-agent-core', version: '0.0.0' })
      const options = { timeout: 10_000 }
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL(config.registryMcpUrl), {
          requestInit: { redirect: 'error', signal: AbortSignal.timeout(20_000) },
        }), options)
        const { tools } = await client.listTools(undefined, options)
        return await operation(async (name, args = {}) => {
          const schema = tools.find((tool) => tool.name === name)?.inputSchema
          const properties = schema?.properties
          const network = properties?.network
          if (!schema || !properties || !object(network) || !Array.isArray(network.enum) ||
            !network.enum.includes(config.network) ||
            !Object.keys(args).every((key) => Object.hasOwn(properties, key)) ||
            !(schema.required ?? []).every((key) => key === 'network' || Object.hasOwn(args, key))) throw new Error()
          const result = await client.callTool({ name, arguments: { ...args, network: config.network } }, undefined, options)
          if (result.isError) throw new Error()
          if (result.structuredContent !== undefined) return result.structuredContent
          const content = result.content
          if (!Array.isArray(content) || content.length !== 1 ||
            !object(content[0]) || content[0].type !== 'text' || typeof content[0].text !== 'string') throw new Error()
          return JSON.parse(content[0].text) as unknown
        })
      } finally {
        await client.close()
      }
    })()
  }

  return {
    getContracts: () => session(async (call) => {
      const [info, status] = await Promise.all([call('contract_info'), call('network_status')])
      if (!object(info) || !object(status) || info.network !== 'testnet' || status.network !== 'testnet') throw new Error()
      return { network: 'testnet' as const, registry: contract(info.cis8004_contract), cis8: contract(info.cis8_contract) }
    }),
    lookup: (short: string) => session(async (call): Promise<AgentRecord | null> => {
      const { tokenIdHex } = parseBadge(config, short)
      const id = tokenInteger(tokenIdHex)
      const entry = await call('agent_by_token_address', { token_address: short })
      if (entry === null) return null
      if (!object(entry) || entry.network !== config.network) throw new Error()
      if (entry.found === false && entry.token_address === short) return null
      if (entry.token_address !== short || uint(entry.token_id) !== id || !isAccount(entry.owner_account) ||
        (entry.status !== 'Active' && entry.status !== 'Revoked') ||
        (entry.agent_uri !== null && typeof entry.agent_uri !== 'string') ||
        (entry.metadata_hash_hex !== null && !isHex32(entry.metadata_hash_hex))) throw new Error()
      let wallet = entry.agent_wallet
      if (wallet === undefined) {
        const walletResult = await call('get_agent_wallet', { token_id: id.toString() })
        if (!object(walletResult)) throw new Error()
        wallet = walletResult.agent_wallet
      }
      if (wallet !== null && !isAccount(wallet)) throw new Error()
      return { tokenIdHex, owner: entry.owner_account, status: entry.status, agentWallet: wallet,
        cardUrl: entry.agent_uri, cardHash: entry.metadata_hash_hex,
        ...(entry.external_reference == null ? {} : { externalReference: externalRef(entry.external_reference) }) }
    }),
    checkCard: (short: string) => session(async (call) => {
      const id = tokenInteger(parseBadge(config, short).tokenIdHex)
      const result = await call('verify_agent_card', { token_id: id.toString(), fetch: true })
      if (!object(result) || result.network !== config.network || uint(result.token_id) !== id) throw new Error()
      if (result.match === false || result.match === null) return { match: false }
      if (result.match !== true || typeof result.on_chain_uri !== 'string' || !isHex32(result.on_chain_hash_hex)) throw new Error()
      return { match: true, url: result.on_chain_uri, hash: result.on_chain_hash_hex }
    }),
    externalOwner: (reference: ExternalReference) => session(async (call) => {
      const { namespace, keyType, publicKeyHex } = reference.key
      const result = await call('owner_of_key', { external_key: { namespace, key_type: keyType, public_key_hex: publicKeyHex } })
      if (result === null) return null
      if (!object(result) || (result.network !== undefined && result.network !== config.network)) throw new Error()
      const owner = result.owner_account ?? result.owner ?? null
      if (owner !== null && !isAccount(owner)) throw new Error()
      return owner
    }),
  }
}
