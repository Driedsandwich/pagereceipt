import { AccountAddress, BlockHash, TransactionHash } from '@concordium/web-sdk'
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs'
import { errorCode, failure, safeFailure, serialize } from './common.js'
import type { Account, Config } from './config/index.js'

const grpcTimeout = 60_000
export const nonceQueue = new Map<string, Promise<void>>()

export function accountGroup(address: Account) {
  return Buffer.from(AccountAddress.toBuffer(AccountAddress.fromBase58(address))).subarray(0, 29).toString('hex')
}

export function nodeClient(config: Config) {
  const host = config.grpc.host.includes(':') && !config.grpc.host.startsWith('[')
    ? `[${config.grpc.host}]` : config.grpc.host
  return new ConcordiumGRPCNodeClient(host, config.grpc.port, credentials.createSsl(), { timeout: grpcTimeout })
}

export async function checkedNode(config: Config, node = nodeClient(config)) {
  const consensus = await node.getConsensusStatus()
  const genesis = BlockHash.toHexString(consensus.genesisBlock)
  if (`ccd:${genesis.slice(0, 32)}` !== config.chainId) throw new Error()
  return { node, consensus, genesis }
}

export function mayHaveSubmitted(error: unknown) {
  const code = errorCode(error)
  return !['INVALID_ARGUMENT', 'PERMISSION_DENIED', 'NOT_FOUND', 'FAILED_PRECONDITION',
    'UNIMPLEMENTED', 'UNAUTHENTICATED', 'OUT_OF_RANGE'].includes(String(code))
}

export async function finalizeWrite(
  node: ConcordiumGRPCNodeClient,
  send: () => Promise<TransactionHash.Type>,
  failed: string,
  unknown: string,
) {
  let hash: TransactionHash.Type
  try {
    hash = await send()
  } catch (error) {
    throw safeFailure(error, [unknown], failed)
  }
  const txHash = TransactionHash.toHexString(hash)
  try {
    const result = await node.waitForTransactionFinalization(hash)
    return { txHash, ...result }
  } catch {
    throw failure(unknown, { txHash })
  }
}

export function withAccountNonce<T>(account: Account, task: () => Promise<T>) {
  return serialize(nonceQueue, accountGroup(account), task)
}
