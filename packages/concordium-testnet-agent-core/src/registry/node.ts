import { ContractAddress, InitName, Parameter, ReceiveName, RejectReasonTag, ReturnValue } from '@concordium/web-sdk'
import { checkedNode } from '../chain.js'
import type { Config, ContractRef } from '../config/index.js'
import { decodeAgent, decodeExternalOwner, keyBytes, tokenBytes } from './wire.js'
import type { ExternalReference } from './index.js'

export type Snapshot = Awaited<ReturnType<typeof checkedNode>>
export const contractAddress = (contract: ContractRef): ContractAddress.Type => ContractAddress.create(contract.index, contract.subindex)

export async function contractMethods(snapshot: Snapshot, contract: ContractRef) {
  const { node, consensus } = snapshot
  const info = await node.getInstanceInfo(contractAddress(contract), consensus.lastFinalizedBlock)
  if (info.version !== 1) throw new Error()
  return { name: InitName.toString(info.name).slice(5), methods: info.methods.map(ReceiveName.toString) }
}

async function invoke(snapshot: Snapshot, contract: ContractRef, entrypoint: string, bytes: Buffer) {
  const { name, methods } = await contractMethods(snapshot, contract)
  const fullName = name + '.' + entrypoint
  if (!methods.includes(fullName)) throw new Error()
  return snapshot.node.invokeContract({
    contract: contractAddress(contract),
    method: ReceiveName.fromString(fullName),
    parameter: Parameter.fromHexString(bytes.toString('hex')),
  }, snapshot.consensus.lastFinalizedBlock)
}

export async function readAgentAt(snapshot: Snapshot, config: Config, id: string) {
  const result = await invoke(snapshot, config.registryContract, 'agentOf', tokenBytes(id))
  if (result.tag === 'failure') {
    if (result.reason?.tag === RejectReasonTag.RejectedReceive && result.reason.rejectReason === -7200) return null
    throw new Error()
  }
  if (!result.returnValue) throw new Error()
  return decodeAgent(Buffer.from(ReturnValue.toBuffer(result.returnValue)))
}

export async function readExternalAt(snapshot: Snapshot, reference: ExternalReference) {
  const result = await invoke(snapshot, reference.contract, 'ownerOfKey', keyBytes(reference.key))
  if (result.tag !== 'success' || !result.returnValue) throw new Error()
  return decodeExternalOwner(Buffer.from(ReturnValue.toBuffer(result.returnValue)), reference.key)
}
