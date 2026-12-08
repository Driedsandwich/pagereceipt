import { expect, it, vi } from 'vitest'
import { loadAccountKeys } from '../src/keys/index.ts'

const address = '3kBx2h5Y2veb4hZgAJWPrr8RyQESKm5TjzF3ti1QQ4VSYLwK1G'
const path = '/ignored/unit.keys.json'
const env = { CCD_KEYS_FILE: path }
// Inert bytes exercised only through a fake signer. No cryptographic key is created.
const dummyHex = '0'.repeat(64)

it('loads the configured path and exposes a signer without exposing the raw field', async () => {
  const readText = vi.fn(async (_: string) => JSON.stringify({
    address, signingKeyHex: dummyHex,
  }))
  const sign = vi.fn(async (_: ArrayBuffer) => ({}))
  const makeSigner = vi.fn((_: string) => ({ sign }))
  const keys = await loadAccountKeys(env, { readText, makeSigner })
  expect(readText).toHaveBeenCalledExactlyOnceWith(path)
  expect(makeSigner).toHaveBeenCalledExactlyOnceWith(dummyHex)
  expect(Object.keys(keys).sort()).toEqual(['address', 'signer'])
  expect(keys.address).toBe(address)
  expect(JSON.stringify(keys)).not.toContain(dummyHex)
  const digest = new ArrayBuffer(32)
  await expect(keys.signer.sign(digest)).resolves.toEqual({})
  expect(sign).toHaveBeenCalledExactlyOnceWith(digest)
})

it('rejects a missing path without reading', async () => {
  const readText = vi.fn(async () => '')
  await expect(loadAccountKeys({}, { readText })).rejects.toMatchObject({
    code: 'KEYS_PATH_REQUIRED',
  })
  expect(readText).not.toHaveBeenCalled()
})

it('keeps key material out of logs and every surfaced error', async () => {
  const secret = 'PRIVATE_FILE_SENTINEL'
  const levels = ['log', 'info', 'warn', 'error', 'debug'] as const
  const logs = levels.map((level) => vi.spyOn(console, level).mockImplementation(() => {}))
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  const validFile = async () => JSON.stringify({ address, signingKeyHex: dummyHex })
  const secretError = () => new Error(`${secret} ${dummyHex}`)
  try {
    const cases = [
      [loadAccountKeys(env, { readText: async () => { throw secretError() } }), 'KEYS_READ_FAILED'],
      [loadAccountKeys(env, { readText: async () => `{"signingKeyHex":"${secret}"` }), 'INVALID_KEYS_FILE'],
      [loadAccountKeys(env, { readText: validFile, makeSigner: () => { throw secretError() } }), 'INVALID_KEYS_FILE'],
      [loadAccountKeys(env, {
        readText: validFile,
        makeSigner: () => ({ sign: async () => { throw secretError() } }),
      }).then((keys) => keys.signer.sign(new ArrayBuffer(32))), 'SIGNING_FAILED'],
    ] as const

    await Promise.all(cases.map(async ([operation, code]) => {
      const error = await operation.catch((failure: unknown) => failure)
      expect(error).toBeInstanceOf(Error)
      expect(error).toMatchObject({ code })
      expect(error).not.toHaveProperty('cause')
      const surfaced = JSON.stringify(Object.getOwnPropertyDescriptors(error))
      expect(surfaced).not.toContain(secret)
      expect(surfaced).not.toContain(dummyHex)
    }))
    for (const capture of [...logs, stdout, stderr]) expect(capture).not.toHaveBeenCalled()
  } finally {
    for (const capture of [...logs, stdout, stderr]) capture.mockRestore()
  }
})
