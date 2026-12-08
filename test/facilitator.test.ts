import { AccountAddress, CcdAmount, SequenceNumber, TransactionExpiry } from "@concordium/web-sdk";
import { Transaction } from "@concordium/web-sdk/transactions";
import type { FacilitatorConcordiumSigner } from "@x402/concordium";
import type { Network } from "@x402/core/types";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { createFacilitatorApp } from "../facilitator/src/facilitator.js";
import { NETWORK, OWNER, PAYMENT_TERMS, PAY_TO, SPONSOR } from "./fixtures.js";

function fakeSponsor() {
  return {
    getAddress: vi.fn(() => SPONSOR),
    getNetwork: vi.fn(() => NETWORK),
    getAccountInfo: vi.fn(async () => { throw new Error("private node diagnostics"); }),
    addSponsorSignature: vi.fn(),
    submitTransaction: vi.fn(),
    waitForFinalization: vi.fn(),
    getTokenBalance: vi.fn(),
    getTokenDecimals: vi.fn()
  } satisfies FacilitatorConcordiumSigner;
}

function paymentRequest() {
  const transfer = Transaction.transfer({
    toAddress: AccountAddress.fromBase58(PAY_TO),
    amount: CcdAmount.fromMicroCcd(BigInt(PAYMENT_TERMS.amount))
  }).addMetadata({
    sender: AccountAddress.fromBase58(OWNER),
    nonce: SequenceNumber.create(1n),
    expiry: TransactionExpiry.fromEpochSeconds(Math.floor(Date.now() / 1000) + 60)
  }).addSponsor(AccountAddress.fromBase58(SPONSOR)).build();
  const signatureFixture = { "0": { "0": "0".repeat(128) } };
  const signedTransaction = JSON.parse(JSON.stringify(
    Transaction.toJSON(Transaction.addSignature(transfer, signatureFixture)),
    (_key, value: unknown) => typeof value === "bigint" ? Number(value) : value
  ));
  return {
    x402Version: 2,
    paymentRequirements: PAYMENT_TERMS,
    paymentPayload: { x402Version: 2, accepted: PAYMENT_TERMS, payload: { signedTransaction } }
  };
}

it("advertises the installed Concordium exact scheme and the configured sponsor", async () => {
  const sponsor = fakeSponsor();
  const response = await request(createFacilitatorApp(sponsor)).get("/supported").expect(200);
  expect(response.body).toEqual({
    kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK, extra: { feePayer: SPONSOR } }],
    extensions: [], signers: { "ccd:*": [SPONSOR] }
  });
  expect(sponsor.getAccountInfo).not.toHaveBeenCalled();
});

it.each(["/verify", "/settle"])("routes %s through the real scheme with an injected chain signer", async (endpoint) => {
  const sponsor = fakeSponsor();
  const response = await request(createFacilitatorApp(sponsor)).post(endpoint).send(paymentRequest()).expect(200);
  expect(sponsor.getAccountInfo).toHaveBeenCalledExactlyOnceWith(OWNER);
  expect(sponsor.addSponsorSignature).not.toHaveBeenCalled();
  expect(sponsor.submitTransaction).not.toHaveBeenCalled();
  expect(response.text).not.toContain("private node diagnostics");
  expect(response.body).toEqual(endpoint === "/verify"
    ? { isValid: false, invalidReason: "PAYMENT_VERIFICATION_FAILED" }
    : { success: false, network: NETWORK, transaction: "", errorReason: "PAYMENT_REJECTED" });
});

it("rejects hostile or malformed route requests without querying the chain", async () => {
  const sponsor = fakeSponsor();
  const app = createFacilitatorApp(sponsor);
  const payment = paymentRequest();
  await request(app).post("/verify").send({}).expect(400);
  await request(app).post("/verify").type("json").send("{broken").expect(400);
  await request(app).post("/settle").send({
    ...payment, paymentRequirements: { ...PAYMENT_TERMS, network: "ccd:other" }
  }).expect(400);
  expect(sponsor.getAccountInfo).not.toHaveBeenCalled();
});

it("requires a testnet signer at construction", () => {
  const sponsor = fakeSponsor();
  sponsor.getNetwork.mockReturnValue("ccd:*" as Network);
  expect(() => createFacilitatorApp(sponsor)).toThrow("FACILITATOR_REQUIRES_TESTNET");
});
