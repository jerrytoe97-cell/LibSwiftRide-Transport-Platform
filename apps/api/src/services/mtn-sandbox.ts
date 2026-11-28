import { z } from "zod";
import { resilientFetch } from "./http-client.js";

const reference = z.uuidv4();
const operationSchema = z.object({
  referenceId: reference,
  externalId: z.string().min(1).max(128),
  amountMinor: z.number().int().positive().max(2_147_483_647),
  phone: z.string().regex(/^[0-9]{7,15}$/)
});
export type MtnSandboxCollection = z.infer<typeof operationSchema>;
export type MtnSandboxStatus = "PENDING" | "SUCCESSFUL" | "FAILED";

export class MtnSandboxError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

function headerCredential(value: string) {
  if (!value || /[^\x21-\x7e]/.test(value)) throw new MtnSandboxError("CONFIGURATION", "MTN sandbox credential is missing or invalid");
  return value;
}

function amount(minor: number) {
  return `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;
}

// Deliberately sandbox-only: no configurable host or production credentials flow.
// The caller owns a stable, persisted UUID and must reuse it after uncertainty.
export class MtnSandboxClient {
  constructor(private readonly subscriptionKey: string, private readonly accessToken: string) {
    headerCredential(subscriptionKey);
    headerCredential(accessToken);
  }

  private async request(path: string, init: RequestInit) {
    try {
      return await resilientFetch(`https://sandbox.momodeveloper.mtn.com/collection/v1_0/${path}`, {
        ...init,
        headers: { "Ocp-Apim-Subscription-Key": this.subscriptionKey, authorization: `Bearer ${this.accessToken}`,
          "X-Target-Environment": "sandbox", "content-type": "application/json", ...init.headers },
        // A mutation with an unknown outcome must be reconciled, not retried blindly.
        attempts: init.method === "POST" ? 1 : 2, timeoutMs: 8_000, redirect: "error"
      });
    } catch {
      throw new MtnSandboxError("UNKNOWN_OUTCOME", "MTN sandbox request outcome is unknown; query status using the same reference");
    }
  }

  async submitCollection(input: MtnSandboxCollection): Promise<{ referenceId: string; status: "PENDING" }> {
    const operation = operationSchema.parse(input);
    const response = await this.request("requesttopay", {
      method: "POST", headers: { "X-Reference-Id": operation.referenceId },
      body: JSON.stringify({ amount: amount(operation.amountMinor), currency: "EUR", externalId: operation.externalId,
        payer: { partyIdType: "MSISDN", partyId: operation.phone }, payerMessage: "LibSwiftRide sandbox test", payeeNote: "Fictional sandbox collection" })
    });
    if (response.status === 409) throw new MtnSandboxError("REFERENCE_EXISTS", "MTN reference already exists; query and match its status before continuing");
    if (response.status !== 202) throw new MtnSandboxError("UNKNOWN_OUTCOME", "MTN sandbox did not acknowledge the collection; reconcile before resubmitting");
    return { referenceId: operation.referenceId, status: "PENDING" };
  }

  async collectionStatus(input: MtnSandboxCollection): Promise<{ referenceId: string; status: MtnSandboxStatus }> {
    const operation = operationSchema.parse(input);
    const response = await this.request(`requesttopay/${operation.referenceId}`, { method: "GET" });
    if (response.status === 404) throw new MtnSandboxError("NOT_FOUND", "MTN sandbox reference was not found; this is not proof of payment failure");
    if (!response.ok) throw new MtnSandboxError("STATUS_UNAVAILABLE", "MTN sandbox status is unavailable");
    let payload: unknown;
    try { payload = await response.json(); }
    catch { throw new MtnSandboxError("INVALID_STATUS", "MTN sandbox returned an invalid status response"); }
    const parsed = z.object({ amount: z.string().max(32).regex(/^[0-9]+(?:\.[0-9]{1,2})?$/), currency: z.literal("EUR"), externalId: z.string(),
      payer: z.object({ partyIdType: z.literal("MSISDN"), partyId: z.string() }), status: z.enum(["PENDING", "SUCCESSFUL", "FAILED"]) }).safeParse(payload);
    if (!parsed.success) throw new MtnSandboxError("INVALID_STATUS", "MTN sandbox returned an invalid status response");
    const [whole, fraction = ""] = parsed.data.amount.split(".");
    const returnedMinor = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, "0"));
    if (returnedMinor !== BigInt(operation.amountMinor) || parsed.data.externalId !== operation.externalId || parsed.data.payer.partyId !== operation.phone) {
      throw new MtnSandboxError("STATUS_MISMATCH", "MTN sandbox status does not match the expected transaction");
    }
    return { referenceId: operation.referenceId, status: parsed.data.status };
  }
}
