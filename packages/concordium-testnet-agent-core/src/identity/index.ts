import { setTimeout as sleep } from 'node:timers/promises'
import { endpoint, failure, isAccount, isHex32, object, safeFailure } from '../common.js'
import type { Account, Config, Hex32 } from '../config/index.js'
import { listenForIdentity } from './callback.js'
import { nodeIdentity } from './node.js'

export type IdentityInput = {
  seedHex: string; keysPath: string; writeLine: (line: string) => void
  identityIndex?: number; credentialIndex?: number; timeoutMs?: number
}
export type IdentityProvider = { ipInfo: unknown; arsInfos: Record<string, unknown>; metadata: { display?: string; issuanceStart: string } }
type IdentityListener = { redirectUri: string; waitForCodeUri: (timeoutMs: number) => Promise<string>; close: () => Promise<void> }
type CreateRequest = { seedHex: string; identityIndex: number; provider: IdentityProvider }
type Deploy = CreateRequest & { keysPath: string; credentialIndex: number; identityObject: unknown }
type Deployed = { address: Account; txHash: Hex32 }
export type IdentityPorts = {
  getJson?: (url: string) => Promise<unknown>
  listen?: () => Promise<IdentityListener>
  createRequest?: (args: CreateRequest) => Promise<unknown>
  sleep?: (ms: number) => Promise<void>
  deploy?: (args: Deploy) => Promise<Deployed>
}

const testIdpOrigin = 'https://id-service.testnet.concordium.com'

function providerList(value: unknown): IdentityProvider {
  const candidates = Array.isArray(value) ? value : object(value) ? Object.values(value) : []
  const valid = candidates.filter((candidate): candidate is IdentityProvider =>
    object(candidate) && object(candidate.metadata) && object(candidate.ipInfo) &&
    object(candidate.arsInfos) && typeof candidate.metadata.issuanceStart === 'string')
  const name = (provider: IdentityProvider) => {
    const description = object(provider.ipInfo) ? provider.ipInfo.ipDescription : undefined
    return object(description) ? description.name : undefined
  }
  const matches = valid.filter((p) =>
    p.metadata.display === 'Concordium testnet IP' || name(p) === 'Concordium testnet IP')
  const providers = matches.length ? matches : valid.filter((p) => {
    if (name(p) !== 'Test IDP (Personal)' || !object(p.ipInfo) || p.ipInfo.ipIdentity !== 0) return false
    try {
      return endpoint(p.metadata.issuanceStart).origin === testIdpOrigin
    } catch {
      return false
    }
  })
  if (providers.length !== 1) throw new Error()
  endpoint(providers[0].metadata.issuanceStart)
  return providers[0]
}

async function json(url: string, timeoutMs: number): Promise<unknown> {
  const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    throw new Error()
  }
  return response.json()
}

async function beforeDeadline<T>(deadline: number, operation: (remaining: number) => Promise<T>): Promise<T> {
  const remaining = Math.floor(deadline - performance.now())
  if (remaining <= 0) throw failure('IDENTITY_TIMEOUT')
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([operation(remaining), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(failure('IDENTITY_TIMEOUT')), remaining)
    })])
  } finally {
    clearTimeout(timer)
  }
}

function trustedStatus(value: string, origin: string) {
  if (typeof value !== 'string' || /[\s\\#]/.test(value)) throw new Error()
  const url = endpoint(value.split('?')[0])
  if (url.origin !== origin) throw new Error()
  return value
}

export async function bootstrapIdentity(config: Config, input: IdentityInput, deps: IdentityPorts = {}): Promise<Deployed> {
  const { identityIndex = 0, credentialIndex = 0, timeoutMs = 600_000 } = input ?? {}
  const integer = (value: number, max: number) => Number.isInteger(value) && value >= 0 && value <= max
  if (!input || typeof input.seedHex !== 'string' || !/^[0-9a-f]{128}$/i.test(input.seedHex) ||
    typeof input.keysPath !== 'string' || !input.keysPath.trim() || input.keysPath.includes('\0') ||
    typeof input.writeLine !== 'function' || !integer(identityIndex, 0xffffffff) || !integer(credentialIndex, 254) ||
    !integer(timeoutMs, 0x7fffffff) || timeoutMs < 1) throw failure('INVALID_IDENTITY_INPUT')

  const node = nodeIdentity(config)
  const request = deps.createRequest ?? node.createRequest
  const deploy = deps.deploy ?? node.deploy
  const getJson = deps.getJson ?? ((url: string, timeoutMs?: number) => json(url, timeoutMs ?? 15_000))
  let provider: IdentityProvider
  try {
    provider = providerList(await getJson(config.walletProxyUrl + '/v2/ip_info'))
  } catch {
    throw failure('IDENTITY_PROVIDER_UNAVAILABLE')
  }

  let callback: IdentityListener
  const identityArgs = { provider, identityIndex, seedHex: input.seedHex }
  let issuance: URL
  let state: string
  try {
    issuance = endpoint(provider.metadata.issuanceStart)
    const identityRequest = await request(identityArgs)
    // Concordium's test IDP parses this field as a versioned V1 request.
    const stateKey = issuance.origin === testIdpOrigin ? 'idObjectRequest' : 'identityRequest'
    state = JSON.stringify({ [stateKey]: identityRequest })
    if (!state || state.includes(input.seedHex)) throw new Error()
    callback = await (deps.listen ?? listenForIdentity)()
  } catch {
    throw failure('IDENTITY_REQUEST_FAILED')
  }

  try {
    const deadline = performance.now() + timeoutMs
    try {
      const redirect = endpoint(callback.redirectUri, true)
      if (redirect.hostname !== '127.0.0.1' || redirect.protocol !== 'http:' ||
        !redirect.port || !/^\/callback\/[a-zA-Z0-9_-]+$/.test(redirect.pathname)) throw new Error()
      issuance.searchParams.set('scope', 'identity')
      issuance.searchParams.set('response_type', 'code')
      issuance.searchParams.set('redirect_uri', callback.redirectUri)
      issuance.searchParams.set('state', state)
      input.writeLine(issuance.href)
    } catch {
      throw failure('IDENTITY_REQUEST_FAILED')
    }
    let statusUrl: string
    try {
      const value = await beforeDeadline(deadline, (remaining) => callback.waitForCodeUri(remaining))
      statusUrl = trustedStatus(value, issuance.origin)
    } catch (error) {
      throw safeFailure(error, ['IDENTITY_TIMEOUT'], 'IDENTITY_CALLBACK_INVALID')
    }
    let identityObject: unknown
    try {
      for (;;) {
        const status = await beforeDeadline(deadline, (remaining) => deps.getJson
          ? deps.getJson(statusUrl) : getJson(statusUrl, Math.min(remaining, 15_000)))
        if (!object(status) || status.status === 'error') throw new Error()
        if (status.status === 'done') {
          if (!object(status.token) || !object(status.token.identityObject) || status.token.identityObject.v !== 0 ||
            !object(status.token.identityObject.value)) throw new Error()
          identityObject = status.token.identityObject.value
          break
        }
        if (status.status !== 'pending') throw new Error()
        await beforeDeadline(deadline, (remaining) => (deps.sleep ?? sleep)(Math.min(remaining, 1000)))
      }
    } catch (error) {
      throw safeFailure(error, ['IDENTITY_TIMEOUT'], 'IDENTITY_ISSUANCE_FAILED')
    }
    try {
      const result = await deploy({ ...identityArgs, keysPath: input.keysPath, credentialIndex, identityObject })
      if (!isAccount(result.address) || !isHex32(result.txHash)) throw new Error()
      return { address: result.address, txHash: result.txHash }
    } catch (error) {
      throw safeFailure(error, ['KEYS_WRITE_FAILED', 'IDENTITY_DEPLOY_UNKNOWN'], 'IDENTITY_DEPLOY_FAILED')
    }
  } finally {
    await callback.close().catch(() => {})
  }
}
