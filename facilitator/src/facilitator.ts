import { AsyncLocalStorage } from "node:async_hooks";
import express from "express";
import type { FacilitatorConcordiumSigner } from "@x402/concordium";
import { ExactConcordiumScheme } from "@x402/concordium/exact/facilitator";
import { x402Facilitator } from "@x402/core/facilitator";
import { PaymentPayloadV2Schema, PaymentRequirementsV2Schema } from "@x402/core/schemas";
import { CONCORDIUM_TESTNET_CAIP2 } from "@x402/concordium";
import type { PaymentPayload, PaymentRequirements, SettleResponse } from "@x402/core/types";
import { atomicAmount, txHashSchema } from "../../shared/policy.js";

const network = CONCORDIUM_TESTNET_CAIP2;

const rejectionCodes = new Set([
  "INVALID_ARGUMENT", "PERMISSION_DENIED", "NOT_FOUND", "FAILED_PRECONDITION",
  "UNIMPLEMENTED", "UNAUTHENTICATED", "OUT_OF_RANGE"
]);

export function createFacilitatorApp(sponsor: FacilitatorConcordiumSigner) {
  if (sponsor.getNetwork() !== network) throw new Error("FACILITATOR_REQUIRES_TESTNET");
  const submissions = new AsyncLocalStorage<{ outcomeUnknown: boolean }>();
  const signer: FacilitatorConcordiumSigner = {
    getAddress: sponsor.getAddress.bind(sponsor),
    getNetwork: sponsor.getNetwork.bind(sponsor),
    getAccountInfo: sponsor.getAccountInfo.bind(sponsor),
    addSponsorSignature: sponsor.addSponsorSignature.bind(sponsor),
    waitForFinalization: sponsor.waitForFinalization.bind(sponsor),
    getTokenBalance: sponsor.getTokenBalance.bind(sponsor),
    getTokenDecimals: sponsor.getTokenDecimals.bind(sponsor),
    async submitTransaction(transaction) {
      try {
        return await sponsor.submitTransaction(transaction);
      } catch (error) {
        // The x402 scheme flattens submission errors to text. Keep the node's status per request.
        const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
        const submission = submissions.getStore();
        if (submission) submission.outcomeUnknown = typeof code !== "string" || !rejectionCodes.has(code);
        throw error;
      }
    }
  };
  // The Foundation example registers schemes on x402Facilitator and routes the
  // three HTTP methods to getSupported, verify and settle.
  const facilitator = new x402Facilitator().register(network,
    new ExactConcordiumScheme({ signer, requireFinalization: true }));
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "32kb" }));
  app.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.get("/supported", (_req, res) => res.json(facilitator.getSupported()));

  function parse(body: unknown): { payload: PaymentPayload; requirements: PaymentRequirements } | undefined {
    if (typeof body !== "object" || body === null) return;
    const request = body as Record<string, unknown>;
    if (request.x402Version !== undefined && request.x402Version !== 2) return;
    const payload = PaymentPayloadV2Schema.safeParse(request.paymentPayload);
    const requirements = PaymentRequirementsV2Schema.safeParse(request.paymentRequirements);
    if (!payload.success || !requirements.success) return;

    const { accepted } = payload.data;
    const terms = requirements.data;
    if (terms.scheme !== "exact" || terms.network !== network ||
        accepted.scheme !== terms.scheme || accepted.network !== terms.network ||
        accepted.asset !== terms.asset || accepted.amount !== terms.amount ||
        accepted.payTo !== terms.payTo || accepted.maxTimeoutSeconds !== terms.maxTimeoutSeconds ||
        accepted.extra?.feePayer !== terms.extra?.feePayer ||
        terms.extra?.feePayer !== sponsor.getAddress() ||
        !atomicAmount.safeParse(terms.amount).success ||
        !Number.isInteger(terms.maxTimeoutSeconds) ||
        terms.maxTimeoutSeconds < 6 || terms.maxTimeoutSeconds > 600) return;

    return { payload: payload.data as PaymentPayload, requirements: terms as PaymentRequirements };
  }

  app.post("/verify", async (req, res) => {
    const input = parse(req.body);
    if (!input) {
      res.status(400).json({ code: "INVALID_PAYMENT_REQUEST" });
      return;
    }
    const result = await facilitator.verify(input.payload, input.requirements);
    res.json(result.isValid
      ? { isValid: true, payer: result.payer }
      : { isValid: false, invalidReason: "PAYMENT_VERIFICATION_FAILED" });
  });

  app.post("/settle", async (req, res) => {
    const input = parse(req.body);
    if (!input) {
      res.status(400).json({ code: "INVALID_PAYMENT_REQUEST" });
      return;
    }
    const submission = { outcomeUnknown: false };
    const result = await submissions.run(submission, () => facilitator.settle(input.payload, input.requirements));
    const parsedHash = txHashSchema.safeParse(result.transaction);
    const success = result.success && parsedHash.success && result.network === network && !!result.payer;
    const unknownOutcome = parsedHash.success || result.success || submission.outcomeUnknown;
    const response: SettleResponse = {
      success, network, transaction: parsedHash.success ? parsedHash.data : "",
      ...(success ? { payer: result.payer } : {
        errorReason: unknownOutcome ? "PAYMENT_OUTCOME_UNKNOWN" : "PAYMENT_REJECTED"
      })
    };
    res.json(response);
  });

  app.use((_req, res) => res.status(404).json({ code: "NOT_FOUND" }));
  const handleError: express.ErrorRequestHandler = (error, _req, res, _next) => {
    if (error?.type === "entity.parse.failed" || error?.type === "entity.too.large") {
      res.status(error.type === "entity.too.large" ? 413 : 400).json({ code: "INVALID_PAYMENT_REQUEST" });
    } else {
      res.status(503).json({ code: "FACILITATOR_UNAVAILABLE" });
    }
  };
  app.use(handleError);
  return app;
}
