import { loadConfig } from "concordium-testnet-agent-core/config";
import {
  createReceiptLog, verifyReceiptChain, type AnchorSubmit, type Receipt
} from "concordium-testnet-agent-core/receipts";
import { expect, it, vi } from "vitest";
import { createJournal } from "../apps/crawl-gate/src/journal.js";
import { ANCHOR_TX, CRAWLER_BADGE, OFFER, OWNER, SECOND_OFFER, TX } from "./fixtures.js";

it("records a paid visit while an earlier anchor awaits finalization", async () => {
  const receipts: Receipt[] = [];
  const nextAnchorTx = "d".repeat(64);
  let announceSubmission!: () => void;
  let finishFinalization!: () => void;
  const submitted = new Promise<void>((resolve) => { announceSubmission = resolve; });
  const finalization = new Promise<void>((resolve) => { finishFinalization = resolve; });
  const submitAnchor = vi.fn<AnchorSubmit>()
    .mockImplementationOnce(async () => {
      announceSubmission();
      await finalization;
      return { txHash: ANCHOR_TX };
    })
    .mockResolvedValue({ txHash: nextAnchorTx });
  const log = createReceiptLog(loadConfig({}), {
    read: async () => structuredClone(receipts),
    append: async (receipt) => { receipts.push(receipt); }
  }, { submitAnchor });
  const journal = createJournal(log, verifyReceiptChain);
  const crawler = { badge: CRAWLER_BADGE, owner: OWNER, asset: "CCD" };
  await journal.record({ ...crawler, slug: OFFER.slug, amount: OFFER.amount, txHash: TX });

  const firstAnchor = journal.anchor();
  await submitted;
  const paid = journal.record({
    ...crawler, slug: SECOND_OFFER.slug, amount: SECOND_OFFER.amount, txHash: "c".repeat(64)
  });
  const secondAnchor = journal.anchor();
  let snapshot: Awaited<ReturnType<typeof journal.snapshot>> | undefined;
  const loaded = paid.then(() => journal.snapshot()).then((value) => { snapshot = value; });
  try {
    await expect.poll(() => snapshot?.payments.map(({ slug }) => slug)).toEqual([OFFER.slug, SECOND_OFFER.slug]);
    expect(snapshot?.anchors).toEqual([]);
    expect(submitAnchor).toHaveBeenCalledOnce();
  } finally {
    finishFinalization();
    await Promise.all([firstAnchor, paid, secondAnchor, loaded]);
  }

  await expect(firstAnchor).resolves.toMatchObject({ from: 1, through: 1, txHash: ANCHOR_TX });
  await expect(secondAnchor).resolves.toMatchObject({ from: 2, through: 2, txHash: nextAnchorTx });
  expect(submitAnchor).toHaveBeenCalledTimes(2);
  expect((await journal.snapshot()).anchors.map(({ txHash }) => txHash)).toEqual([ANCHOR_TX, nextAnchorTx]);
});
