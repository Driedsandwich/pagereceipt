import { expect, it } from 'vitest'
import { loadConfig } from '../src/config/index.ts'

it('loads the documented testnet defaults from an empty environment', () => {
  expect(loadConfig({})).toMatchObject({
    network: 'testnet',
    chainId: 'ccd:4221332d34e1694168c2a0c0b3fd0f27',
    grpc: { host: 'grpc.testnet.concordium.com', port: 20000, tls: true },
    walletProxyUrl: 'https://wallet-proxy.testnet.concordium.com',
    registryMcpUrl: 'https://agent-registry-mcp.concordium.com/mcp',
    registryContract: { index: 12802n, subindex: 0n },
    cis8Contract: { index: 12801n, subindex: 0n },
    explorerUrl: 'https://ccdexplorer.io/testnet',
  })
  expect(loadConfig({}).facilitatorUrl).toBeUndefined()
})

it('accepts supported overrides and preserves uint64 precision', () => {
  expect(loadConfig({
    CCD_NETWORK: 'testnet',
    CCD_GRPC_HOST: 'node.example',
    CCD_GRPC_PORT: '24443',
    CCD_WALLET_PROXY_URL: 'https://wallet.example/',
    CCD_REGISTRY_MCP_URL: 'https://registry.example/mcp',
    CCD_REGISTRY_CONTRACT: '18446744073709551615,1',
    CCD_CIS8_CONTRACT: '87,2',
    CCD_EXPLORER_URL: 'https://explorer.example/testnet/',
    CCD_X402_FACILITATOR_URL: 'http://127.0.0.1:4022',
  })).toMatchObject({
    grpc: { host: 'node.example', port: 24443, tls: true },
    walletProxyUrl: 'https://wallet.example',
    registryMcpUrl: 'https://registry.example/mcp',
    registryContract: { index: 18446744073709551615n, subindex: 1n },
    cis8Contract: { index: 87n, subindex: 2n },
    explorerUrl: 'https://explorer.example/testnet',
    facilitatorUrl: 'http://127.0.0.1:4022',
  })
})

it.each([
  ['CCD_NETWORK', 'mainnet'],
  ['CCD_GRPC_PORT', '0'],
  ['CCD_REGISTRY_CONTRACT', '18446744073709551616,0'],
  ['CCD_CIS8_CONTRACT', '1,-1'],
  ['CCD_REGISTRY_MCP_URL', 'https://user:secret@registry.example/mcp'],
  ['CCD_EXPLORER_URL', 'https://explorer.example/mainnet'],
  ['CCD_X402_FACILITATOR_URL', 'http://facilitator.example'],
])('rejects invalid configuration for %s', (name, value) => {
  expect(() => loadConfig({ [name]: value })).toThrow(expect.objectContaining({
    code: 'INVALID_CONFIG',
  }))
})
