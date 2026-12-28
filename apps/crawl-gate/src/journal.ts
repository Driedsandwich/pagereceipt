import { z } from "zod";
import type { Anchor, Receipt, ReceiptLog, verifyReceiptChain } from "concordium-testnet-agent-core/receipts";
import { AppError, hasCode, publicHash } from "../../../shared/runtime.js";
import { assetSchema, atomicAmount, badgeSchema, slugSchema, txHashSchema } from "../../../shared/policy.js";

const paymentSchema = z.object({
  slug: slugSchema,
  badge: badgeSchema,
  owner: z.string().min(1),
  amount: atomicAmount,
  asset: assetSchema,
  txHash: txHashSchema
});
const anchorSchema = z.object({
  action: z.literal("receipt_anchor"),
  from: z.number().int().positive().safe(),
  through: z.number().int().positive().safe(),
  root: txHashSchema,
  txHash: txHashSchema
});

export type PagePayment = z.infer<typeof paymentSchema>;
export type AnchorRecord = z.infer<typeof anchorSchema>;
export type JournalSnapshot = {
  payments: Array<PagePayment & { sequence: number }>;
  anchors: AnchorRecord[];
};

export function createJournal(log: ReceiptLog, verify: typeof verifyReceiptChain) {
  let pending: Promise<unknown> = Promise.resolve();
  let pendingAnchor: Promise<unknown> = Promise.resolve();
  let unresolvedAnchor: AppError | undefined;
  let recordedThrough = 0;

  function serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = pending.then(action);
    pending = result.catch(() => {});
    return result;
  }

  async function snapshot(): Promise<JournalSnapshot> {
    const receipts: Receipt[] = [];
    let after = 0;
    while (true) {
      const page = await log.list({ after, limit: 1000 });
      receipts.push(...page);
      if (page.length < 1000) break;
      after = page[page.length - 1].sequence;
    }
    if (!verify(receipts).ok) throw new AppError("BROKEN_CHAIN");

    const payments: JournalSnapshot["payments"] = [];
    const anchors: AnchorRecord[] = [];
    for (const receipt of receipts) {
      if (receipt.kind === "payment") {
        payments.push({ ...paymentSchema.parse(receipt.data), sequence: receipt.sequence });
      } else {
        const marker = anchorSchema.parse(receipt.data);
        const expectedFrom = (anchors.at(-1)?.through ?? 0) + 1;
        if (marker.from !== expectedFrom || marker.through < marker.from ||
            marker.through >= receipt.sequence) {
          throw new AppError("INVALID_ANCHOR_RECORD");
        }
        anchors.push(marker);
      }
    }
    return { payments, anchors };
  }

  async function anchor(selection: Promise<JournalSnapshot>): Promise<Anchor | undefined> {
    if (unresolvedAnchor) throw unresolvedAnchor;
    const { payments, anchors } = await selection;
    const from = Math.max(anchors.at(-1)?.through ?? 0, recordedThrough) + 1;
    const through = payments.at(-1)?.sequence ?? 0;
    if (through < from) return;

    let result: Anchor;
    try {
      result = await log.anchorBatch({ from, through });
    } catch (error) {
      if (hasCode(error, "ANCHOR_OUTCOME_UNKNOWN")) {
        unresolvedAnchor = new AppError("ANCHOR_OUTCOME_UNKNOWN", publicHash(error));
        throw unresolvedAnchor;
      }
      throw error;
    }

    try {
      await serialize(() => log.append({ kind: "action", data: {
        action: "receipt_anchor", from, through, root: result.root, txHash: result.txHash
      } }));
    } catch {
      unresolvedAnchor = new AppError("ANCHOR_RECORD_FAILED", result.txHash);
      throw unresolvedAnchor;
    }
    recordedThrough = through;
    return result;
  }

  return {
    snapshot: () => serialize(snapshot),
    record: (payment: PagePayment) => serialize(async () => {
      const { payments } = await snapshot();
      if (payments.some(({ txHash }) => txHash === payment.txHash)) {
        throw new AppError("PAYMENT_ALREADY_RECORDED", payment.txHash);
      }
      await log.append({ kind: "payment", data: paymentSchema.parse(payment) });
    }),
    anchor: () => {
      // Reserve this request's cutoff before later payments enter the journal queue.
      const selection = serialize(snapshot);
      const result = pendingAnchor.then(() => anchor(selection));
      pendingAnchor = result.catch(() => {});
      return result;
    }
  };
}
