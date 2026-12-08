import { AccountAddress } from '@concordium/web-sdk'
import { isU64, object } from '../common.js'
import type { ContractRef } from '../config/index.js'
import type { AgentRecord, ExternalKey, ExternalReference } from './index.js'

export const tokenHex = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{16}$/.test(value)
export const tokenInteger = (hex: string) => Buffer.from(hex, 'hex').readBigUInt64LE()
export const isContractRef = (v: unknown): v is ContractRef => object(v) && isU64(v.index) && isU64(v.subindex)

export function validKey(key: unknown): key is ExternalReference['key'] {
  return object(key) && typeof key.namespace === 'string' && typeof key.publicKeyHex === 'string' &&
    ((key.keyType === 'secp256k1-uncompressed' && /^eip155:[1-9]\d{0,31}$/.test(key.namespace) &&
      /^04[0-9a-f]{128}$/.test(key.publicKeyHex)) ||
     (key.keyType === 'ed25519' && /^solana:[a-zA-Z0-9_-]{1,32}$/.test(key.namespace) &&
      /^[0-9a-f]{64}$/.test(key.publicKeyHex)))
}

export function validProofKey(key: unknown): key is ExternalKey {
  return validKey(key) && 'proofScheme' in key &&
    key.proofScheme === (key.keyType === 'ed25519' ? 'solana-ed25519' : 'ethereum-personal-sign')
}

export const validReference = (v: unknown): v is ExternalReference =>
  object(v) && isContractRef(v.contract) && validKey(v.key)

export class WireReader {
  private offset = 0
  constructor(private readonly bytes: Buffer) {}

  take(length: number) {
    if (this.offset + length > this.bytes.length) throw new Error()
    const value = this.bytes.subarray(this.offset, this.offset + length)
    this.offset += length
    return value
  }

  byte() { return this.take(1)[0] }
  u32() { return this.take(4).readUInt32LE() }
  u64() { return this.take(8).readBigUInt64LE() }
  vector() { return this.take(this.u32()) }
  text() { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(this.vector()) }
  hash() { return this.take(32).toString('hex') }
  account() { return AccountAddress.toBase58(AccountAddress.fromBuffer(Uint8Array.from(this.take(32)).buffer)) }
  token() {
    if (this.byte() !== 8) throw new Error()
    return this.take(8).toString('hex')
  }

  option<T>(read: () => T): T | null {
    const tag = this.byte()
    if (tag === 0) return null
    if (tag !== 1) throw new Error()
    return read()
  }

  key() {
    const key = { namespace: this.text(), keyType: this.text(), publicKeyHex: this.vector().toString('hex') }
    if (!validKey(key)) throw new Error()
    return key
  }

  reference(): ExternalReference {
    const contract = { index: this.u64(), subindex: this.u64() }
    if (this.byte() !== 0) throw new Error()
    return { contract, key: this.key() }
  }

  end() {
    if (this.offset !== this.bytes.length) throw new Error()
  }
}

export function decodeAgent(bytes: Buffer): AgentRecord | null {
  const r = new WireReader(bytes)
  // The deployed module wraps AgentView in Option and appends its metadata vector.
  const deployed = bytes[0] === 0 || bytes[0] === 1
  if (deployed && r.byte() === 0) {
    r.end()
    return null
  }
  const tokenIdHex = r.token()
  const owner = r.account()
  const cardUrl = r.option(() => r.text())
  const cardHash = r.option(() => r.hash())
  const externalReference = r.option(() => r.reference())
  const agentWallet = r.option(() => r.account())
  const status = r.byte()
  if (status !== 0 && status !== 1) throw new Error()
  r.u64()
  r.option(() => r.u64())
  r.option(() => r.text())
  if (deployed) {
    const entries = r.u32()
    for (let index = 0; index < entries; index++) {
      r.text()
      r.vector()
    }
  }
  r.end()
  return { tokenIdHex, owner, cardUrl, cardHash, agentWallet, status: status === 0 ? 'Active' : 'Revoked',
    ...(externalReference ? { externalReference } : {}) }
}

export function decodeExternalOwner(bytes: Buffer, expectedKey: ExternalReference['key']) {
  const r = new WireReader(bytes)
  const owner = r.option(() => {
    const account = r.account()
    if (!keyBytes(r.key()).equals(keyBytes(expectedKey))) throw new Error()
    r.text()
    const size = r.u32()
    for (let i = 0; i < size; i++) {
      r.text()
      r.text()
    }
    if (r.byte() !== 0) throw new Error()
    r.u64()
    return account
  })
  r.end()
  return owner
}

export function vector(bytes: Uint8Array) {
  const length = Buffer.alloc(4)
  length.writeUInt32LE(bytes.length)
  return Buffer.concat([length, bytes])
}
export const text = (value: string) => vector(Buffer.from(value, 'utf8'))
export const keyBytes = (key: ExternalReference['key']) =>
  Buffer.concat([text(key.namespace), text(key.keyType), vector(Buffer.from(key.publicKeyHex, 'hex'))])
export const tokenBytes = (token: string) => Buffer.from('08' + token, 'hex')
export function contractBytes(contract: ContractRef) {
  const bytes = Buffer.alloc(16)
  bytes.writeBigUInt64LE(contract.index)
  bytes.writeBigUInt64LE(contract.subindex, 8)
  return bytes
}
export const refOption = (ref?: ExternalReference) => ref
  ? Buffer.concat([Buffer.of(1), contractBytes(ref.contract), Buffer.of(0), keyBytes(ref.key)]) : Buffer.of(0)
export const cardBytes = (uri: string, hash: string) =>
  Buffer.concat([Buffer.of(1), text(uri), Buffer.of(1), Buffer.from(hash, 'hex')])
