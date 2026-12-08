import { createHash } from 'node:crypto'
import { AccountAddress } from '@concordium/web-sdk'
import type { ContractRef } from './config/index.js'

export function failure<C extends string>(code: C, publicFields?: { txHash?: string; bindingTxHash?: string }) {
  return Object.assign(new Error(code), { code }, publicFields)
}

export function errorCode(error: unknown): unknown {
  return object(error) ? error.code : undefined
}

export function safeFailure<C extends string>(error: unknown, codes: readonly C[], fallback: C) {
  const code = codes.find((candidate) => candidate === errorCode(error)) ?? fallback
  return failure(code, object(error) ? {
    ...(isHex32(error.txHash) ? { txHash: error.txHash } : {}),
    ...(isHex32(error.bindingTxHash) ? { bindingTxHash: error.bindingTxHash } : {}),
  } : undefined)
}

export function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const isHex32 = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)

export const u64Max = (1n << 64n) - 1n
export const isU64 = (value: unknown): value is bigint =>
  typeof value === 'bigint' && value >= 0n && value <= u64Max

export const sameContract = (a: ContractRef, b: ContractRef) =>
  a.index === b.index && a.subindex === b.subindex

export function isAccount(value: unknown): value is string {
  try {
    return typeof value === 'string' && AccountAddress.toBase58(AccountAddress.fromBase58(value)) === value
  } catch {
    return false
  }
}

export const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest()

export function endpoint(value: unknown, allowLoopback = false) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /[\s\\?#]/.test(value)) throw new Error()
  const url = new URL(value)
  if (!url.hostname || url.username || url.password || value.split('/')[2].includes('@')) throw new Error()
  if (url.protocol !== 'https:' && !(allowLoopback && url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw new Error()
  return url
}

export function serialize<K, T>(queue: { get(key: K): Promise<void> | undefined; set(key: K, value: Promise<void>): unknown; delete(key: K): boolean }, key: K, task: () => Promise<T>): Promise<T> {
  const pending = (queue.get(key) ?? Promise.resolve()).then(task)
  const done = pending.then(() => {}, () => {})
  queue.set(key, done)
  void done.then(() => {
    if (queue.get(key) === done) queue.delete(key)
  })
  return pending
}
