import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { failure, isAccount, isHex32, safeFailure } from '../common.js'
import type { Json } from '../config/index.js'
import { isPurchaseInput, type Purchase, type PurchaseInput } from '../payments/index.js'
import type { ReceiptLog } from '../receipts/index.js'
import type { BadgeVerdict, VerifyBadgeInput } from '../registry/index.js'

export type McpDeps = {
  verifyBadge: (input: VerifyBadgeInput) => Promise<BadgeVerdict>
  payAndFetch: (input: PurchaseInput) => Promise<Purchase>
  receipts: Pick<ReceiptLog, 'append' | 'list'>
}
export type McpResult = {
  isError?: boolean; structuredContent: Record<string, Json>; content: [{ type: 'text'; text: string }]
}
export type McpTools = Record<'verify_badge' | 'pay_and_fetch' | 'list_receipts' | 'explain_owner',
  (input: unknown) => Promise<McpResult>>

const badgeSchema = z.object({ badge: z.string().trim().min(1), via: z.enum(['node', 'mcp']).optional(),
  expectedOwner: z.string().refine(isAccount).optional() }).strict()
const paySchema = z.object({
  url: z.string(), badge: z.string(), expectedOwner: z.string().optional(), asset: z.string(),
  maxAmount: z.string(), expectedFeePayer: z.string().optional(),
}).strict().refine(isPurchaseInput)
const listSchema = z.object({ after: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  limit: z.number().int().min(1).max(1000).optional() }).strict()
const safeCodes = [
  'INVALID_BADGE', 'AGENT_NOT_FOUND', 'AGENT_INACTIVE', 'OWNER_MISMATCH', 'CARD_UNAVAILABLE',
  'CARD_HASH_MISMATCH', 'CARD_INVALID', 'EXTERNAL_OWNER_MISMATCH', 'REGISTRY_UNAVAILABLE', 'REGISTRY_MISMATCH',
  'INVALID_PURCHASE', 'BADGE_REJECTED', 'PAYMENT_REQUIRED', 'INVALID_QUOTE', 'PAY_TO_MISMATCH',
  'PAYMENT_SIGN_FAILED', 'PAYMENT_REQUEST_FAILED', 'PAYMENT_REJECTED', 'PAYMENT_OUTCOME_UNKNOWN',
  'RECEIPT_STORE_FAILED', 'INVALID_RECEIPT_RANGE', 'BROKEN_CHAIN', 'KEYS_PATH_REQUIRED', 'KEYS_READ_FAILED', 'INVALID_KEYS_FILE',
] as const

function result(value: unknown, isError = false): McpResult {
  const text = JSON.stringify(value, (_, item: unknown) => typeof item === 'bigint' ? item.toString() : item)
  return { ...(isError ? { isError: true } : {}), structuredContent: JSON.parse(text), content: [{ type: 'text', text }] }
}

function toolError(code: string, txHash?: unknown) {
  return result({ code, ...(isHex32(txHash) ? { txHash } : {}) }, true)
}

function validated<T>(schema: z.ZodType<T>, run: (input: T) => Promise<McpResult>) {
  return async (input: unknown) => {
    try {
      const parsed = schema.safeParse(input)
      if (!parsed.success) return toolError('INVALID_TOOL_INPUT')
      return await run(parsed.data)
    } catch (error) {
      const { code, txHash } = safeFailure(error, safeCodes, 'TOOL_FAILED')
      return toolError(code, txHash)
    }
  }
}

async function responseBody(response: Response) {
  if (!response.body) return ''
  const limit = 64 * 1024
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) throw new Error()
      chunks.push(value)
    }
    const text = new TextDecoder().decode(Buffer.concat(chunks, size))
    if (Buffer.byteLength(text, 'utf8') > limit) throw new Error()
    return text
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export function createMcpTools(deps: McpDeps): McpTools {
  return {
    verify_badge: validated(badgeSchema, async (input) => {
      const verdict = await deps.verifyBadge(input)
      return verdict.ok ? result(verdict) : toolError(safeFailure(verdict, safeCodes, 'TOOL_FAILED').code)
    }),
    explain_owner: validated(badgeSchema, async (input) => {
      const verdict = await deps.verifyBadge(input)
      if (!verdict.ok) return toolError(safeFailure(verdict, safeCodes, 'TOOL_FAILED').code)
      const { owner, agentWallet } = verdict.agent
      return result({ owner, agentWallet, explanation: 'The Concordium registry identifies the current owner account for this agent. A Concordium testnet account demonstrates deployment of a testnet identity credential. The testnet issuer can issue that credential without an identity document.' })
    }),
    pay_and_fetch: validated(paySchema, async (input) => {
      const { response, payment, explorerUrl } = await deps.payAndFetch(input)
      try {
        await deps.receipts.append({ kind: 'payment', data: { url: input.url, badge: input.badge, ...payment } })
      } catch {
        void response.body?.cancel().catch(() => {})
        return toolError('RECEIPT_STORE_FAILED', payment.txHash)
      }
      try {
        return result({ status: response.status, body: await responseBody(response), payment, explorerUrl })
      } catch {
        return toolError('RESOURCE_READ_FAILED', payment.txHash)
      }
    }),
    list_receipts: validated(listSchema, async (input) => result({ receipts: await deps.receipts.list(input) })),
  }
}

type ServerHandle = { close: () => Promise<void> }
type Serve = (tools: McpTools) => Promise<ServerHandle>

export async function startMcpServer(tools: McpTools, serve?: Serve): Promise<ServerHandle> {
  try {
    if (serve) return await serve(tools)
    const server = new McpServer({ name: 'concordium-testnet-agent-core', title: 'PageReceipt testnet toolkit', version: '0.0.0' })
    server.registerTool('verify_badge', { description: 'Verify a Concordium testnet agent badge.', inputSchema: badgeSchema }, tools.verify_badge)
    server.registerTool('explain_owner', { description: 'Explain the verified owner and the testnet credential.', inputSchema: badgeSchema }, tools.explain_owner)
    server.registerTool('pay_and_fetch', { description: 'Pay for a verified agent resource and record the receipt.', inputSchema: paySchema }, tools.pay_and_fetch)
    server.registerTool('list_receipts', { description: 'List verified local receipts in order.', inputSchema: listSchema }, tools.list_receipts)
    // Keep SDK schema discovery and normalize all project tool failures to the same structured envelope.
    server.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      if (!Object.hasOwn(tools, params.name)) return toolError('INVALID_TOOL_INPUT')
      try {
        return await tools[params.name as keyof McpTools](params.arguments ?? {})
      } catch {
        return toolError('TOOL_FAILED')
      }
    })
    try {
      await server.connect(new StdioServerTransport())
      return { close: async () => {
        try {
          await server.close()
        } catch {
          throw failure('MCP_START_FAILED')
        }
      } }
    } catch {
      await server.close().catch(() => {})
      throw failure('MCP_START_FAILED')
    }
  } catch {
    throw failure('MCP_START_FAILED')
  }
}
