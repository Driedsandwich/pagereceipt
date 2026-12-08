import { AccountAddress, Contract, Energy, EntrypointName, Parameter, ReceiveName, TransactionEventTag, TransactionHash,
  TransactionKindString, TransactionSummaryType } from '@concordium/web-sdk'
import { checkedNode, finalizeWrite, mayHaveSubmitted, withAccountNonce } from '../chain.js'
import { failure, object, safeFailure, sameContract } from '../common.js'
import type { Config } from '../config/index.js'
import { sdkSigner } from '../keys/index.js'
import type { RegistryWrite } from './index.js'
import { contractAddress, contractMethods } from './node.js'
import { cardBytes, keyBytes, refOption, text, tokenBytes, vector, WireReader } from './wire.js'

function encode(command: RegistryWrite) {
  const account = AccountAddress.toBuffer(AccountAddress.fromBase58(command.owner.address))
  const empty = Buffer.alloc(4)
  switch (command.entrypoint) {
    case 'register': {
      const fields = Buffer.concat([cardBytes(command.cardUrl, command.cardHash), refOption(command.externalReference)])
      return { parameter: Buffer.concat([fields, empty]), tag: 240, event: Buffer.concat([account, fields]) }
    }
    case 'setAgentURI': {
      const fields = Buffer.concat([tokenBytes(command.tokenIdHex), cardBytes(command.cardUrl, command.cardHash)])
      return { parameter: fields, tag: 241, event: fields }
    }
    case 'setExternalReference': {
      const fields = Buffer.concat([tokenBytes(command.tokenIdHex), refOption(command.externalReference)])
      return { parameter: fields, tag: 242, event: fields }
    }
    case 'registerExternalKey': {
      const key = keyBytes(command.key)
      return {
        parameter: Buffer.concat([key, text(command.key.proofScheme), vector(command.proof), empty]),
        tag: 231,
        event: Buffer.concat([account, key]),
      }
    }
  }
}

export async function writeRegistry(config: Config, command: RegistryWrite) {
  try {
    return await withAccountNonce(command.owner.address, async () => {
      const snapshot = await checkedNode(config)
      const { node, consensus } = snapshot
      const { name, methods } = await contractMethods(snapshot, command.contract)
      const entry = command.entrypoint === 'registerExternalKey' && !methods.includes(name + '.registerExternalKey')
        ? 'register' : command.entrypoint
      const receive = name + '.' + entry
      if (!methods.includes(receive)) throw new Error()
      const contract = await Contract.create(node, contractAddress(command.contract))
      const senderAddress = AccountAddress.fromBase58(command.owner.address)
      const entrypoint = EntrypointName.fromString(entry)
      const { parameter, tag, event } = encode(command)
      const serialize = (value: Buffer) => Uint8Array.from(value).buffer
      const dry = await contract.dryRun.invokeMethod(entrypoint, senderAddress, serialize, parameter, consensus.lastFinalizedBlock)
      if (dry.tag !== 'success') throw new Error()
      const energy = Energy.create(dry.usedEnergy.value + 1000n)
      const { summary, txHash } = await finalizeWrite(node, async () => {
        try {
          return await contract.createAndSendUpdateTransaction(entrypoint, serialize,
            { senderAddress, energy }, parameter, sdkSigner(command.owner))
        } catch (error) {
          if (object(error) && error.methodName === 'SendBlockItem' && mayHaveSubmitted(error)) {
            throw failure('REGISTRY_WRITE_UNKNOWN')
          }
          throw failure('REGISTRY_WRITE_FAILED')
        }
      }, 'REGISTRY_WRITE_FAILED', 'REGISTRY_WRITE_UNKNOWN')
      if (!summary || summary.type !== TransactionSummaryType.AccountTransaction || summary.transactionType !== TransactionKindString.Update ||
        TransactionHash.toHexString(summary.hash) !== txHash || AccountAddress.toBase58(summary.sender) !== command.owner.address) throw failure('REGISTRY_WRITE_FAILED', { txHash })
      const events = summary.events.flatMap((trace) => trace?.tag === TransactionEventTag.Updated &&
        sameContract(trace.address, command.contract) && ReceiveName.toString(trace.receiveName) === receive &&
        trace.instigator.type === 'AddressAccount' && AccountAddress.toBase58(trace.instigator.address) === command.owner.address &&
        Parameter.toHexString(trace.message) === parameter.toString('hex')
        ? trace.events.filter((log) => log.buffer[0] === tag) : [])
      if (events.length !== 1) throw failure('REGISTRY_WRITE_FAILED', { txHash })
      const bytes = Buffer.from(events[0].buffer.subarray(1))
      const r = new WireReader(bytes)
      const tokenIdHex = command.entrypoint === 'register' ? r.token() : undefined
      const logged = bytes.subarray(tokenIdHex === undefined ? 0 : 9)
      // The live testnet registry (12802/0) appends a u64 timestamp to the logged event.
      const matches = logged.equals(event) || (logged.length === event.length + 8 && logged.subarray(0, event.length).equals(event))
      if (!matches) throw failure('REGISTRY_WRITE_FAILED', { txHash })
      return { txHash, ...(tokenIdHex ? { tokenIdHex } : {}) }
    })
  } catch (error) {
    throw safeFailure(error, ['REGISTRY_WRITE_UNKNOWN'], 'REGISTRY_WRITE_FAILED')
  }
}
