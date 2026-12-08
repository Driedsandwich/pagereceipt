import { readFile } from 'node:fs/promises'
import { buildBasicAccountSigner, type AccountSigner } from '@concordium/web-sdk'
import { failure, isAccount, object } from '../common.js'
import type { Account, Env } from '../config/index.js'

type Signer = Pick<AccountSigner, 'sign'> & Partial<Pick<AccountSigner, 'getSignatureCount'>>
export type AccountKeys = { address: Account; signer: Signer }
export type KeyPorts = { readText?: (path: string) => Promise<string>; makeSigner?: (keyHex: string) => Signer }

export async function loadAccountKeys(env: Env = process.env, deps: KeyPorts = {}): Promise<AccountKeys & { signer: AccountSigner }> {
  const path = env.CCD_KEYS_FILE
  if (!path?.trim()) throw failure('KEYS_PATH_REQUIRED')
  let raw: string
  try {
    raw = await (deps.readText ?? ((name) => readFile(name, 'utf8')))(path)
  } catch {
    throw failure('KEYS_READ_FAILED')
  }
  try {
    const value: unknown = JSON.parse(raw)
    if (!object(value) || !isAccount(value.address) ||
      typeof value.signingKeyHex !== 'string' || !/^[0-9a-f]{64}$/i.test(value.signingKeyHex)) throw new Error()
    const signer = (deps.makeSigner ?? buildBasicAccountSigner)(value.signingKeyHex)
    if (typeof signer.sign !== 'function') throw new Error()
    return { address: value.address, signer: { getSignatureCount: () => 1n, async sign(digest) {
      try {
        return await signer.sign(digest)
      } catch {
        throw failure('SIGNING_FAILED')
      }
    } } }
  } catch {
    throw failure('INVALID_KEYS_FILE')
  }
}

/** The local file format uses one credential and one key. */
export function sdkSigner({ signer }: AccountKeys): AccountSigner {
  return {
    sign: (digest) => signer.sign(digest),
    getSignatureCount: () => signer.getSignatureCount?.() ?? 1n,
  }
}
