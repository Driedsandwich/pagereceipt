# Concordium testnet agent core

Shared TypeScript contracts for Concordium Agent Registry badges, sponsored x402 payments, and on-chain audit receipts. [SPEC.md](SPEC.md) defines the public API, fixtures, source citations, and operating instructions. The hackathon closes 2026-12-09 at 23:59 UTC. [Concordium announcement](https://www.concordium.com/article/concordium-trusted-agents-hackathon-encode-club)

This handoff contains the spec and test suite. Once the implementation and dependencies are available, use Node 20 and run `npm test`. The live smoke case requires `LIVE_TESTNET=1`, an active badge with an anchored card, a reachable seller and facilitator, and existing testnet accounts. Keep account files under an ignored directory such as `.secrets/`. See the live fixture table in [SPEC.md](SPEC.md#live-smoke-test).
