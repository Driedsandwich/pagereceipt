import { expect, it, vi } from 'vitest'
import { runCli } from '../src/cli/index.ts'
import { type VerifyBadgeInput } from '../src/registry/index.ts'

const badge = 'JyP9UbzVSG9ePCa6hjJW8'
const address = '3kBx2h5Y2veb4hZgAJWPrr8RyQESKm5TjzF3ti1QQ4VSYLwK1G'
const txHash = 'a4'.repeat(32)

function output() {
  return {
    env: {},
    stdout: vi.fn((_line: string) => {}),
    stderr: vi.fn((_line: string) => {}),
  }
}

it('shows help with exit 0', async () => {
  const out = output()
  await expect(runCli(['--help'], out)).resolves.toBe(0)
  const help = out.stdout.mock.calls.flat().join('\n')
  expect(help).toContain('badge verify')
  expect(help).toContain('identity bootstrap')
  expect(help).toContain('receipts anchor')
  expect(out.stderr).not.toHaveBeenCalled()
})

it('rejects invalid flags with exit 2 before calling a handler', async () => {
  const out = output()
  const verify = vi.fn(async (_: VerifyBadgeInput) => ({ ok: false as const, code: 'INVALID_BADGE' as const }))
  await expect(runCli(['badge', 'verify', badge, '--via', 'mainnet'], {
    ...out, handlers: { verify },
  })).resolves.toBe(2)
  expect(verify).not.toHaveBeenCalled()
  expect(out.stderr).toHaveBeenCalled()
})

it('routes a badge lookup with owner and backend flags and reports a failed verdict', async () => {
  const out = output()
  const verify = vi.fn(async (_: VerifyBadgeInput) => ({ ok: false as const, code: 'AGENT_INACTIVE' as const }))
  await expect(runCli(['badge', 'verify', badge, '--via', 'mcp', '--owner', address], {
    ...out, handlers: { verify },
  })).resolves.toBe(1)
  expect(verify).toHaveBeenCalledExactlyOnceWith({ badge, via: 'mcp', expectedOwner: address })
  expect(out.stderr.mock.calls.flat().join('\n')).toContain('AGENT_INACTIVE')
  expect(out.stdout).not.toHaveBeenCalled()
})

it('emits one JSON line containing the public identity bootstrap result', async () => {
  const out = output()
  const bootstrap = vi.fn(async () => ({ address, txHash }))
  await expect(runCli(['identity', 'bootstrap'], { ...out, handlers: { bootstrap } })).resolves.toBe(0)
  expect(bootstrap).toHaveBeenCalledTimes(1)
  expect(out.stdout).toHaveBeenCalledTimes(1)
  expect(JSON.parse(out.stdout.mock.calls[0][0])).toEqual({ address, txHash })
  expect(out.stderr).not.toHaveBeenCalled()
})

it('redacts exception details while retaining the public hash on an uncertain write', async () => {
  const out = output()
  const anchorReceipts = vi.fn(async () => {
    throw Object.assign(new Error('SENSITIVE_KEY_REFERENCE'), {
      code: 'ANCHOR_OUTCOME_UNKNOWN', txHash,
    })
  })
  await expect(runCli(['receipts', 'anchor', 'demo.receipts.jsonl', '1', '2'], {
    ...out, handlers: { anchorReceipts },
  })).resolves.toBe(1)
  expect(anchorReceipts).toHaveBeenCalledExactlyOnceWith('demo.receipts.jsonl', { from: 1, through: 2 })
  const diagnostic = out.stderr.mock.calls.flat().join('\n')
  expect(diagnostic).toContain('ANCHOR_OUTCOME_UNKNOWN')
  expect(diagnostic).toContain(txHash)
  expect(diagnostic).not.toContain('SENSITIVE_KEY_REFERENCE')
})
