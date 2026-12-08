import { isIP } from 'node:net'
import { endpoint, failure, isU64 } from '../common.js'

export type Account = string
export type ContractRef = { index: bigint; subindex: bigint }
export type Env = Readonly<Record<string, string | undefined>>
export type Hex32 = string
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

const chainId = 'ccd:4221332d34e1694168c2a0c0b3fd0f27'

export type Config = {
  network: 'testnet'
  chainId: typeof chainId
  grpc: { host: string; port: number; tls: true }
  walletProxyUrl: string
  registryMcpUrl: string
  registryContract: ContractRef
  cis8Contract: ContractRef
  explorerUrl: string
  facilitatorUrl?: string
}

function contract(value: string): ContractRef {
  if (!/^\d{1,20},\d{1,20}$/.test(value)) throw new Error()
  const [index, subindex] = value.split(',').map(BigInt)
  if (!isU64(index) || !isU64(subindex)) throw new Error()
  return { index, subindex }
}

const base = (url: URL) => url.href.replace(/\/+$/, '')

export function loadConfig(env: Env = process.env): Config {
  try {
    const network = env.CCD_NETWORK ?? 'testnet'
    const host = env.CCD_GRPC_HOST ?? 'grpc.testnet.concordium.com'
    const dnsName = /^(?=.{1,253}$)[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?)*\.?$/i
    const portText = env.CCD_GRPC_PORT ?? '20000'
    const port = Number(portText)
    if (network !== 'testnet' || (!isIP(host) && !dnsName.test(host)) ||
        !/^\d+$/.test(portText) || port < 1 || port > 65535) throw new Error()
    const explorer = endpoint(env.CCD_EXPLORER_URL ?? 'https://ccdexplorer.io/testnet')
    if (!['/testnet', '/testnet/'].includes(explorer.pathname)) throw new Error()
    return {
      network, chainId, grpc: { host, port, tls: true },
      walletProxyUrl: base(endpoint(env.CCD_WALLET_PROXY_URL ?? 'https://wallet-proxy.testnet.concordium.com')),
      registryMcpUrl: endpoint(env.CCD_REGISTRY_MCP_URL ?? 'https://agent-registry-mcp.concordium.com/mcp').href,
      registryContract: contract(env.CCD_REGISTRY_CONTRACT ?? '12802,0'),
      cis8Contract: contract(env.CCD_CIS8_CONTRACT ?? '12801,0'),
      explorerUrl: base(explorer),
      ...(env.CCD_X402_FACILITATOR_URL === undefined ? {} :
        { facilitatorUrl: base(endpoint(env.CCD_X402_FACILITATOR_URL, true)) }),
    }
  } catch {
    throw failure('INVALID_CONFIG')
  }
}
