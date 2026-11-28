import { config as loadEnvironment } from "dotenv";
import { fileURLToPath } from "node:url";
import { MtnSandboxClient, MtnSandboxError } from "./services/mtn-sandbox.js";

// Read-only certification probe. It never submits a collection or updates a ledger.
loadEnvironment({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("Sandbox probe is unavailable in production");
  const client = new MtnSandboxClient(process.env.MTN_SANDBOX_COLLECTION_SUBSCRIPTION_KEY ?? "", process.env.MTN_SANDBOX_ACCESS_TOKEN ?? "");
  const result = await client.collectionStatus({
    referenceId: process.env.MTN_SANDBOX_REFERENCE_ID ?? "",
    externalId: process.env.MTN_SANDBOX_EXTERNAL_ID ?? "",
    amountMinor: Number(process.env.MTN_SANDBOX_AMOUNT_MINOR),
    phone: process.env.MTN_SANDBOX_TEST_MSISDN ?? ""
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

main().catch((error: unknown) => {
  // Do not print validation payloads, credentials, payer details, or provider bodies.
  process.stderr.write(`${error instanceof MtnSandboxError ? error.code : "INVALID_SANDBOX_CONFIGURATION"}: Sandbox status could not be verified.\n`);
  process.exitCode = 1;
});
