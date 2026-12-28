import { open, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { AccountAddress, DataBlob, Transaction, TransactionHash, TransactionKindString, TransactionSummaryType } from '@concordium/web-sdk'
import { checkedNode, finalizeWrite, mayHaveSubmitted, withAccountNonce } from '../chain.js'
import { errorCode, failure, isAccount, isHex32, isU64, object, safeFailure, serialize, sha256 } from '../common.js'
import type { Account, Config, ContractRef, Hex32, Json } from '../config/index.js'
import { sdkSigner, type AccountKeys } from '../keys/index.js'

export type ReceiptInput = { kind: 'action' | 'payment'; data: Json }
export type Receipt = ReceiptInput & { sequence: number; at: string; prevHash: Hex32; hash: Hex32 }
export type ReceiptStore = { read: () => Promise<Receipt[]>; append: (receipt: Receipt) => Promise<void> }
export type AnchorSubmit = (bytes: Uint8Array) => Promise<{ txHash: Hex32 }>
export type Anchor = { from: number; through: number; root: Hex32; txHash: Hex32; explorerUrl: string }
export type ReceiptLog = {
  append: (input: ReceiptInput) => Promise<Receipt>
  list: (input?: { after?: number; limit?: number }) => Promise<Receipt[]>
  anchorBatch: (input: { from: number; through: number }) => Promise<Anchor>
}

const zero = '0'.repeat(64)
const number = (value: number, min = 1) => Number.isSafeInteger(value) && value >= min
const kind = (value: unknown) => value === 'action' || value === 'payment'

function canonical(value: unknown): string {
  if (typeof value === 'string') {
    if (/[\uD800-\uDFFF]/u.test(value)) throw new Error()
    return JSON.stringify(value)
  }
  if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return '[' + Array.from(value, canonical).join(',') + ']'
  if (object(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    return '{' + Object.keys(value).sort().map((key) => canonical(key) + ':' + canonical(value[key])).join(',') + '}'
  }
  throw new Error()
}

export function verifyReceiptChain(receipts: ReadonlyArray<Receipt>): { ok: true } | { ok: false; code: 'BROKEN_CHAIN'; index: number } {
  let prevHash = zero
  for (let index = 0; index < receipts.length; index++) {
    try {
      const { hash, ...body } = receipts[index]
      if (Object.keys(body).length !== 5 || !Object.hasOwn(body, 'data') || body.sequence !== index + 1 || body.prevHash !== prevHash ||
        !kind(body.kind) || new Date(body.at).toISOString() !== body.at || !isHex32(hash) ||
        sha256(canonical(body)).toString('hex') !== hash) throw new Error()
      prevHash = hash
    } catch {
      return { ok: false, code: 'BROKEN_CHAIN', index }
    }
  }
  return { ok: true }
}

export function receiptMerkleRoot(hashes: ReadonlyArray<Hex32>): Hex32 {
  if (!hashes.length || !Array.from(hashes).every(isHex32)) throw failure('INVALID_RECEIPT_RANGE')
  let level = hashes.map((hash) => sha256(Buffer.concat([Buffer.of(0), Buffer.from(hash, 'hex')])))
  while (level.length > 1) {
    const next: Buffer[] = []
    for (let index = 0; index < level.length; index += 2) {
      const left = level[index]
      next.push(sha256(Buffer.concat([Buffer.of(1), left, level[index + 1] ?? left])))
    }
    level = next
  }
  return level[0].toString('hex')
}

const fileWrites = new Map<string, Promise<void>>()
const filePaths = new WeakMap<ReceiptStore, string>()
const logOperations = {
  stores: new WeakMap<ReceiptStore, Promise<void>>(),
  files: new Map<string, Promise<void>>(),
}
const anchorOperations = {
  stores: new WeakMap<ReceiptStore, Promise<void>>(),
  files: new Map<string, Promise<void>>(),
}

export function createFileReceiptStore(path: string): ReceiptStore {
  const file = resolve(path)
  const store: ReceiptStore = {
    async read() {
      try {
        const bytes = await readFile(file)
        const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        if (raw && !raw.endsWith('\n')) throw new Error()
        return raw.split('\n').filter((line) => line !== '').map((line) => {
          const parsed: unknown = JSON.parse(line)
          if (!object(parsed)) throw new Error()
          return parsed as Receipt
        })
      } catch (error) {
        if (errorCode(error) === 'ENOENT') return []
        throw failure('RECEIPT_STORE_FAILED')
      }
    },
    append(receipt) {
      return serialize(fileWrites, file, async () => {
        try {
          const handle = await open(file, 'a', 0o600)
          try {
            await handle.appendFile(canonical(receipt) + '\n', 'utf8')
            await handle.sync()
          } finally {
            await handle.close()
          }
        } catch {
          throw failure('RECEIPT_STORE_FAILED')
        }
      })
    },
  }
  filePaths.set(store, file)
  return store
}

export function createReceiptLog(config: Config, store: ReceiptStore, deps: { now?: () => Date; submitAnchor?: AnchorSubmit } = {}): ReceiptLog {
  const file = filePaths.get(store)
  function locked<T>(task: () => Promise<T>, operations = logOperations) {
    return file === undefined ? serialize(operations.stores, store, task) : serialize(operations.files, file, task)
  }
  async function read() {
    let receipts: Receipt[]
    try {
      receipts = await store.read()
      if (!Array.isArray(receipts)) throw new Error()
    } catch {
      throw failure('RECEIPT_STORE_FAILED')
    }
    if (!verifyReceiptChain(receipts).ok) throw failure('BROKEN_CHAIN')
    return receipts
  }
  return {
    async append(input) {
      let data: Json
      let receiptKind: ReceiptInput['kind']
      try {
        receiptKind = input.kind
        if (!kind(receiptKind)) throw new Error()
        data = JSON.parse(canonical(input.data))
      } catch {
        throw failure('INVALID_RECEIPT')
      }
      return locked(async () => {
        const receipts = await read()
        const sequence = receipts.length + 1
        let at: string
        try {
          at = (deps.now?.() ?? new Date()).toISOString()
        } catch {
          throw failure('INVALID_RECEIPT')
        }
        const body = { sequence, at, kind: receiptKind, data, prevHash: receipts.at(-1)?.hash ?? zero }
        const receipt = { ...body, hash: sha256(canonical(body)).toString('hex') }
        try {
          await store.append(structuredClone(receipt))
        } catch {
          throw failure('RECEIPT_STORE_FAILED')
        }
        return receipt
      })
    },
    async list({ after = 0, limit = 100 } = {}) {
      if (!number(after, 0) || !number(limit) || limit > 1000) throw failure('INVALID_RECEIPT_RANGE')
      return locked(async () => structuredClone((await read()).slice(after, after + limit)))
    },
    async anchorBatch({ from, through }) {
      if (!number(from) || !number(through) || through < from) throw failure('INVALID_RECEIPT_RANGE')
      // Select the range in receipt operation order, then wait for the submission turn.
      const selection = locked(async () => {
        const receipts = await read()
        if (through > receipts.length) throw failure('INVALID_RECEIPT_RANGE')
        return receipts.slice(from - 1, through).map(({ hash }) => hash)
      })
      return locked(async () => {
        const hashes = await selection
        if (!deps.submitAnchor) throw failure('ANCHOR_NOT_CONFIGURED')
        const root = receiptMerkleRoot(hashes)
        const bytes = Buffer.alloc(53)
        bytes.write('CCDR1')
        bytes.writeBigUInt64BE(BigInt(from), 5)
        bytes.writeBigUInt64BE(BigInt(through), 13)
        bytes.write(root, 21, 'hex')
        let txHash: Hex32
        try {
          ({ txHash } = await deps.submitAnchor(bytes))
          if (!isHex32(txHash)) throw new Error()
        } catch (error) {
          throw safeFailure(error, ['ANCHOR_OUTCOME_UNKNOWN'], 'ANCHOR_FAILED')
        }
        return { from, through, root, txHash, explorerUrl: transactionExplorerUrl(config, txHash) }
      }, anchorOperations)
    },
  }
}

export function createReceiptAnchor(config: Config, keys: AccountKeys): AnchorSubmit {
  return async (bytes) => {
    try {
      if (!(bytes instanceof Uint8Array) || bytes.length > 256) throw new Error()
      const data = new DataBlob(Uint8Array.from(bytes).buffer)
      return await withAccountNonce(keys.address, async () => {
        const { node } = await checkedNode(config)
        const sender = AccountAddress.fromBase58(keys.address)
        const { nonce } = await node.getNextAccountNonce(sender)
        const tx = Transaction.registerData({ data }).addMetadata({ sender, nonce }).build()
        const signed = await Transaction.signAndFinalize(tx, sdkSigner(keys))
        // The block-item encoding includes the kind byte required by the node's transaction hash.
        const knownHash = sha256(Transaction.serializeBlockItem(signed)).toString('hex')
        const { summary, txHash } = await finalizeWrite(node, async () => {
          try {
            return await node.sendTransaction(signed)
          } catch (error) {
            if (mayHaveSubmitted(error)) throw failure('ANCHOR_OUTCOME_UNKNOWN', { txHash: knownHash })
            throw failure('ANCHOR_FAILED')
          }
        }, 'ANCHOR_FAILED', 'ANCHOR_OUTCOME_UNKNOWN')
        if (knownHash !== txHash || !summary || summary.type !== TransactionSummaryType.AccountTransaction ||
          TransactionHash.toHexString(summary.hash) !== txHash ||
          summary.transactionType !== TransactionKindString.RegisterData ||
          AccountAddress.toBase58(summary.sender) !== keys.address || summary.dataRegistered.data !== data.toString()) {
          throw failure('ANCHOR_FAILED', { txHash })
        }
        return { txHash }
      })
    } catch (error) {
      throw safeFailure(error, ['ANCHOR_OUTCOME_UNKNOWN'], 'ANCHOR_FAILED')
    }
  }
}

export function accountExplorerUrl(config: Config, address: Account): string {
  if (!isAccount(address)) throw failure('INVALID_EXPLORER_ID')
  return `${config.explorerUrl}/account/${address}`
}

export function contractExplorerUrl(config: Config, contract: ContractRef): string {
  if (!contract || !isU64(contract.index) || !isU64(contract.subindex)) throw failure('INVALID_EXPLORER_ID')
  return `${config.explorerUrl}/instance/${contract.index}/${contract.subindex}`
}

export function transactionExplorerUrl(config: Config, txHash: Hex32): string {
  if (!isHex32(txHash)) throw failure('INVALID_EXPLORER_ID')
  return `${config.explorerUrl}/transaction/${txHash}`
}
