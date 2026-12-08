import { failure, isAccount, safeFailure } from '../common.js'
import { loadConfig, type Account, type Env, type Hex32 } from '../config/index.js'
import { bootstrapIdentity } from '../identity/index.js'
import { loadAccountKeys } from '../keys/index.js'
import { createMcpTools, startMcpServer } from '../mcp/index.js'
import { createBuyer, isPurchaseInput, type Purchase, type PurchaseInput } from '../payments/index.js'
import { createFileReceiptStore, createReceiptAnchor, createReceiptLog, verifyReceiptChain, type Anchor, type ReceiptLog } from '../receipts/index.js'
import { createRegistry, type BadgeVerdict, type VerifyBadgeInput } from '../registry/index.js'

export type CliHandlers = {
  bootstrap: () => Promise<{ address: Account; txHash: Hex32 }>
  verify: (input: VerifyBadgeInput) => Promise<BadgeVerdict>
  pay: (input: PurchaseInput) => Promise<{ payment: Purchase['payment']; explorerUrl: string }>
  verifyReceipts: (file: string) => Promise<ReturnType<typeof verifyReceiptChain>>
  anchorReceipts: (file: string, input: { from: number; through: number }) => Promise<Anchor>
  serveMcp: () => Promise<void>
}
export type CliPorts = { env?: Env; stdout?: (line: string) => void; stderr?: (line: string) => void; handlers?: Partial<CliHandlers> }

const codes = [
  'INVALID_CONFIG', 'KEYS_PATH_REQUIRED', 'KEYS_READ_FAILED', 'INVALID_KEYS_FILE', 'SIGNING_FAILED',
  'INVALID_IDENTITY_INPUT', 'IDENTITY_PROVIDER_UNAVAILABLE', 'IDENTITY_REQUEST_FAILED', 'IDENTITY_CALLBACK_INVALID',
  'IDENTITY_TIMEOUT', 'IDENTITY_ISSUANCE_FAILED', 'KEYS_WRITE_FAILED', 'IDENTITY_DEPLOY_FAILED', 'IDENTITY_DEPLOY_UNKNOWN',
  'INVALID_BADGE', 'AGENT_NOT_FOUND', 'AGENT_INACTIVE', 'OWNER_MISMATCH', 'CARD_UNAVAILABLE',
  'CARD_HASH_MISMATCH', 'CARD_INVALID', 'EXTERNAL_OWNER_MISMATCH', 'REGISTRY_UNAVAILABLE', 'REGISTRY_MISMATCH',
  'INVALID_PURCHASE', 'BADGE_REJECTED', 'PAYMENT_REQUIRED', 'INVALID_QUOTE', 'PAY_TO_MISMATCH',
  'PAYMENT_SIGN_FAILED', 'PAYMENT_REQUEST_FAILED', 'PAYMENT_REJECTED', 'PAYMENT_OUTCOME_UNKNOWN',
  'INVALID_RECEIPT_RANGE', 'BROKEN_CHAIN', 'RECEIPT_STORE_FAILED', 'ANCHOR_NOT_CONFIGURED', 'ANCHOR_FAILED',
  'ANCHOR_OUTCOME_UNKNOWN', 'MCP_START_FAILED',
] as const

const help = [
  'PageReceipt testnet toolkit',
  '',
  'Usage: node dist/src/cli/main.js <command>',
  '  identity bootstrap',
  '  badge verify <badge> [--via node|mcp] [--owner <account>]',
  '  pay <url> <badge> <asset> <max-amount>',
  '  receipts verify <file>',
  '  receipts anchor <file> <from> <through>',
  '  mcp',
]

function index(value: string | undefined) {
  if (value === undefined) return undefined
  return /^\d+$/.test(value) ? Number(value) : NaN
}

function ioHandlers(env: Env, stdout: (line: string) => void): CliHandlers {
  const defaultFile = () => {
    const file = env.CCD_RECEIPT_FILE ?? './agent.receipts.jsonl'
    if (!file.trim()) throw failure('RECEIPT_STORE_FAILED')
    return file
  }
  async function record(receipts: ReceiptLog, input: PurchaseInput, paid: Purchase) {
    try {
      await receipts.append({ kind: 'payment', data: { url: input.url, badge: input.badge, ...paid.payment } })
    } catch {
      throw failure('RECEIPT_STORE_FAILED', { txHash: paid.payment.txHash })
    } finally {
      void paid.response.body?.cancel().catch(() => {})
    }
  }
  return {
    bootstrap: () => bootstrapIdentity(loadConfig(env), {
      seedHex: env.CCD_TESTNET_SEED_HEX ?? '',
      keysPath: env.CCD_KEYS_FILE ?? '',
      writeLine: stdout,
      identityIndex: index(env.CCD_IDENTITY_INDEX),
      credentialIndex: index(env.CCD_CREDENTIAL_INDEX),
    }),
    verify: (input) => createRegistry(loadConfig(env)).verifyBadge(input),
    async pay(input) {
      const config = loadConfig(env)
      const receipts = createReceiptLog(config, createFileReceiptStore(defaultFile()))
      const buyer = createBuyer(config, await loadAccountKeys(env))
      const paid = await buyer.payAndFetch(input)
      await record(receipts, input, paid)
      return { payment: paid.payment, explorerUrl: paid.explorerUrl }
    },
    async verifyReceipts(file) {
      return verifyReceiptChain(await createFileReceiptStore(file).read())
    },
    async anchorReceipts(file, input) {
      const config = loadConfig(env)
      const keys = await loadAccountKeys(env)
      return createReceiptLog(config, createFileReceiptStore(file), {
        submitAnchor: createReceiptAnchor(config, keys),
      }).anchorBatch(input)
    },
    async serveMcp() {
      const config = loadConfig(env)
      const registry = createRegistry(config)
      const receipts = createReceiptLog(config, createFileReceiptStore(defaultFile()))
      let buyer: ReturnType<typeof createBuyer> | undefined
      const tools = createMcpTools({
        verifyBadge: registry.verifyBadge,
        async payAndFetch(input) {
          buyer ??= createBuyer(config, await loadAccountKeys(env))
          return buyer.payAndFetch(input)
        },
        receipts,
      })
      const server = await startMcpServer(tools)
      const stdin = process.stdin
      try {
        if (!stdin.readableEnded && !stdin.destroyed) {
          await new Promise<void>((resolve) => {
            function end() {
              stdin.off('end', end).off('close', end).off('error', end)
              resolve()
            }
            stdin.once('end', end).once('close', end).once('error', end)
          })
        }
      } finally {
        await server.close()
      }
    },
  }
}

function verifyInput(args: readonly string[]): VerifyBadgeInput | undefined {
  const [badge, ...flags] = args
  if (!badge?.trim() || badge.startsWith('-') || flags.length % 2 !== 0) return
  const input: VerifyBadgeInput = { badge, via: 'node' }
  const seen = new Set<string>()
  for (let i = 0; i < flags.length; i += 2) {
    const [flag, value] = [flags[i], flags[i + 1]]
    if (seen.has(flag)) return
    seen.add(flag)
    if (flag === '--via' && (value === 'node' || value === 'mcp')) input.via = value
    else if (flag === '--owner' && isAccount(value)) input.expectedOwner = value
    else return
  }
  return input
}

export async function runCli(argv: readonly string[], deps: CliPorts = {}): Promise<0 | 1 | 2> {
  const stdout = deps.stdout ?? ((line) => { process.stdout.write(line + '\n') })
  const stderr = deps.stderr ?? ((line) => { process.stderr.write(line + '\n') })
  if (!argv.length || (argv.length === 1 && argv[0] === '--help')) {
    for (const line of help) stdout(line)
    return 0
  }
  const handlers = { ...ioHandlers(deps.env ?? process.env, stdout), ...deps.handlers }
  const usage = () => {
    stderr('INVALID_USAGE')
    return 2 as const
  }
  const show = (value: unknown) =>
    stdout(JSON.stringify(value, (_, item: unknown) => typeof item === 'bigint' ? item.toString() : item))

  try {
    const [command, sub, ...rest] = argv
    if (command === 'identity' && sub === 'bootstrap' && !rest.length) {
      show(await handlers.bootstrap())
    } else if (command === 'badge' && sub === 'verify') {
      const input = verifyInput(rest)
      if (!input) return usage()
      const verdict = await handlers.verify(input)
      if (!verdict.ok) throw verdict
      show(verdict)
    } else if (command === 'pay') {
      const [url, badge, asset, maxAmount] = argv.slice(1)
      const input = { url, badge, asset, maxAmount }
      if (argv.length !== 5 || !isPurchaseInput(input)) return usage()
      show(await handlers.pay(input))
    } else if (command === 'receipts' && sub === 'verify' && rest.length === 1 && rest[0].trim()) {
      const verdict = await handlers.verifyReceipts(rest[0])
      if (!verdict.ok) {
        stderr('BROKEN_CHAIN')
        return 1
      }
      show(verdict)
    } else if (command === 'receipts' && sub === 'anchor' && rest.length === 3) {
      const [file, first, last] = rest
      const from = index(first) ?? NaN
      const through = index(last) ?? NaN
      if (!file.trim() || !Number.isSafeInteger(from) || !Number.isSafeInteger(through) || from < 1 || through < from) return usage()
      show(await handlers.anchorReceipts(file, { from, through }))
    } else if (command === 'mcp' && argv.length === 1) {
      await handlers.serveMcp()
    } else {
      return usage()
    }
    return 0
  } catch (error) {
    const { code, txHash } = safeFailure(error, codes, 'COMMAND_FAILED')
    stderr(txHash ? `${code} ${txHash}` : code)
    return 1
  }
}
