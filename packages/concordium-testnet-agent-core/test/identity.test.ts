import { expect, it, vi } from 'vitest'
import { loadConfig } from '../src/config/index.ts'
import { bootstrapIdentity, type IdentityPorts } from '../src/identity/index.ts'

const config = loadConfig({})
const issuanceStart = 'https://ip.example/issue'
const statusUrl = 'https://ip.example/status/opaque'
const address = '3kBx2h5Y2veb4hZgAJWPrr8RyQESKm5TjzF3ti1QQ4VSYLwK1G'
const txHash = '12'.repeat(32)
const provider = {
  metadata: { display: 'Concordium testnet IP', issuanceStart },
  ipInfo: { ipIdentity: 0 },
  arsInfos: { '1': {}, '2': {} },
}

function fixture() {
  const identityObject = { opaque: true }
  const writeLine = vi.fn((_line: string) => {})
  const close = vi.fn(async () => {})
  const waitForCodeUri = vi.fn(async (_timeout: number) => statusUrl)
  const listen = vi.fn(async () => ({
    redirectUri: 'http://127.0.0.1:49152/callback/fake-session', waitForCodeUri, close,
  }))
  const createRequest = vi.fn(async (_: Parameters<NonNullable<IdentityPorts['createRequest']>>[0]) => ({
    proof: 'fake-public-request',
  }))
  const deploy = vi.fn(async (_: Parameters<NonNullable<IdentityPorts['deploy']>>[0]) => ({
    address, txHash,
  }))
  const sleep = vi.fn(async (_: number) => {})
  const getJson = vi.fn(async (_: string): Promise<unknown> => [provider])
  const input = { seedHex: '00'.repeat(64), keysPath: '.secrets/unit.keys.json', writeLine }
  return { identityObject, input, writeLine, waitForCodeUri, close, deps: {
    listen, createRequest, deploy, sleep, getJson,
  } }
}

it('prints the manual provider URL, polls pending issuance, then deploys the returned identity', async () => {
  const { deps, input, identityObject, writeLine, waitForCodeUri, close } = fixture()
  deps.getJson.mockResolvedValueOnce([
    { ...provider, metadata: { ...provider.metadata, display: 'other provider' } }, provider,
  ]).mockResolvedValueOnce({ status: 'pending' })
    .mockResolvedValueOnce({ status: 'done', token: { identityObject: { v: 0, value: identityObject } } })

  await expect(bootstrapIdentity(config, input, deps)).resolves.toEqual({ address, txHash })
  expect(deps.getJson.mock.calls).toEqual([
    ['https://wallet-proxy.testnet.concordium.com/v2/ip_info'], [statusUrl], [statusUrl],
  ])
  expect(deps.createRequest).toHaveBeenCalledExactlyOnceWith({
    provider, identityIndex: 0, seedHex: input.seedHex,
  })
  expect(writeLine).toHaveBeenCalledTimes(1)
  const url = new URL(writeLine.mock.calls[0][0])
  expect(`${url.origin}${url.pathname}`).toBe(issuanceStart)
  expect(url.searchParams.get('scope')).toBe('identity')
  expect(url.searchParams.get('response_type')).toBe('code')
  expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:49152/callback/fake-session')
  expect(JSON.parse(url.searchParams.get('state')!)).toEqual({
    identityRequest: { proof: 'fake-public-request' },
  })
  expect(url.href).not.toContain(input.seedHex)
  expect(deps.listen.mock.invocationCallOrder[0]).toBeLessThan(writeLine.mock.invocationCallOrder[0])
  expect(writeLine.mock.invocationCallOrder[0]).toBeLessThan(waitForCodeUri.mock.invocationCallOrder[0])
  expect(deps.sleep).toHaveBeenCalledExactlyOnceWith(1000)
  expect(deps.deploy).toHaveBeenCalledExactlyOnceWith({
    provider, identityObject, identityIndex: 0, credentialIndex: 0,
    seedHex: input.seedHex, keysPath: input.keysPath,
  })
  expect(close).toHaveBeenCalledTimes(1)
})

it('rejects an untrusted status URL before fetching it and closes the listener', async () => {
  const { input, deps, waitForCodeUri, close } = fixture()
  waitForCodeUri.mockResolvedValueOnce('https://other.example/status/private')
  await expect(bootstrapIdentity(config, input, deps)).rejects.toMatchObject({
    code: 'IDENTITY_CALLBACK_INVALID',
  })
  expect(deps.getJson).toHaveBeenCalledTimes(1)
  expect(deps.deploy).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledTimes(1)
})

it('closes the listener on issuer failure and does not surface provider details', async () => {
  const { input, deps, close } = fixture()
  deps.getJson.mockResolvedValueOnce([provider])
    .mockResolvedValueOnce({ status: 'error', detail: 'IDENTITY_SECRET' })
  const error = await bootstrapIdentity(config, input, deps).catch((failure: unknown) => failure)
  expect(error).toMatchObject({ code: 'IDENTITY_ISSUANCE_FAILED' })
  expect(String(error)).not.toContain('IDENTITY_SECRET')
  expect(deps.deploy).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledTimes(1)
})

it('reports a missing testnet provider before opening a loopback listener', async () => {
  const { input, deps } = fixture()
  deps.getJson.mockResolvedValueOnce([])
  await expect(bootstrapIdentity(config, input, deps)).rejects.toMatchObject({
    code: 'IDENTITY_PROVIDER_UNAVAILABLE',
  })
  expect(deps.listen).not.toHaveBeenCalled()
})
