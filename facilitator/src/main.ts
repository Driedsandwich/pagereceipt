import { BlockHash } from "@concordium/web-sdk";
import { ConcordiumGRPCNodeClient, credentials } from "@concordium/web-sdk/nodejs";
import { CONCORDIUM_TESTNET_CAIP2, toConcordiumFacilitatorSigner } from "@x402/concordium";
import { loadConfig } from "concordium-testnet-agent-core/config";
import { loadAccountKeys } from "concordium-testnet-agent-core/keys";
import { AppError, port } from "../../shared/runtime.js";
import { createFacilitatorApp } from "./facilitator.js";

async function main() {
  const config = loadConfig();
  const listenPort = port(process.env.FACILITATOR_PORT, 4022);
  const keys = await loadAccountKeys();
  const { host, port: grpcPort } = config.grpc;
  const node = new ConcordiumGRPCNodeClient(host, grpcPort, credentials.createSsl());
  const consensus = await node.getConsensusStatus();
  const genesis = BlockHash.toHexString(consensus.genesisBlock);
  if (config.chainId !== CONCORDIUM_TESTNET_CAIP2 || !genesis.startsWith(config.chainId.slice(4))) {
    throw new AppError("FACILITATOR_REQUIRES_TESTNET");
  }
  const signer = toConcordiumFacilitatorSigner(keys.address, keys.signer, {
    host, port: grpcPort, useTls: true, network: CONCORDIUM_TESTNET_CAIP2
  });
  const app = createFacilitatorApp(signer);
  const server = app.listen(listenPort, "127.0.0.1", () => {
    console.info(`Facilitator listening on http://127.0.0.1:${listenPort}`);
  });
  server.on("error", () => {
    console.error("FACILITATOR_LISTEN_FAILED");
    process.exitCode = 1;
  });
}

main().catch((error: unknown) => {
  console.error(error instanceof AppError ? error.code : "FACILITATOR_START_FAILED");
  process.exitCode = 1;
});
