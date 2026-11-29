import { afterEach, describe, expect, it, vi } from "vitest";
import { MtnSandboxClient } from "./mtn-sandbox.js";

const operation = { referenceId: "00000000-0000-4000-8000-000000000001", externalId: "fictional-collection", amountMinor: 12345, phone: "46733123450" };
const client = () => new MtnSandboxClient("fictional-subscription-key", "fictional-access-token");
const status = { amount: "123.45", currency: "EUR", externalId: operation.externalId, payer: { partyIdType: "MSISDN", partyId: operation.phone }, status: "SUCCESSFUL" };
afterEach(() => vi.unstubAllGlobals());

describe("native MTN sandbox collection", () => {
  it("uses native sandbox headers, a caller-owned UUID, and exact decimal minor units", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await client().submitCollection(operation)).toEqual({ referenceId: operation.referenceId, status: "PENDING" });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://sandbox.momodeveloper.mtn.com/collection/v1_0/requesttopay");
    expect(init.redirect).toBe("error");
    expect(init.headers).toMatchObject({ "X-Reference-Id": operation.referenceId, "X-Target-Environment": "sandbox", "Ocp-Apim-Subscription-Key": "fictional-subscription-key" });
    expect(JSON.parse(init.body)).toMatchObject({ amount: "123.45", currency: "EUR", externalId: operation.externalId, payer: { partyIdType: "MSISDN", partyId: operation.phone } });
  });

  it.each([1, 100, 2_147_483_647])("converts %s minor units without rounding", async (amountMinor) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);
    await client().submitCollection({ ...operation, amountMinor });
    const expected = new Map([[1, "0.01"], [100, "1.00"], [2_147_483_647, "21474836.47"]]);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).amount).toBe(expected.get(amountMinor));
  });

  it("does not retry a mutation after an uncertain network outcome or leak provider errors", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("fictional-access-token sensitive provider response"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(client().submitCollection(operation)).rejects.toMatchObject({ code: "UNKNOWN_OUTCOME" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not treat a duplicate reference as a successful payment", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 409 })));
    await expect(client().submitCollection(operation)).rejects.toMatchObject({ code: "REFERENCE_EXISTS" });
  });

  it("keeps a server error uncertain and does not retry the collection", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(client().submitCollection(operation)).rejects.toMatchObject({ code: "UNKNOWN_OUTCOME" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("accepts terminal status only after matching money, currency, payer and external ID", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(status)));
    expect(await client().collectionStatus(operation)).toEqual({ referenceId: operation.referenceId, status: "SUCCESSFUL" });
  });

  it.each([{ amount: "123.46" }, { currency: "LRD" }, { externalId: "another-operation" }, { payer: { partyIdType: "MSISDN", partyId: "46733123451" } }, { status: "UNKNOWN" }, { amount: "1e2" }])("rejects mismatched or malformed status %j", async (change) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...status, ...change })));
    await expect(client().collectionStatus(operation)).rejects.toThrow();
  });

  it("does not interpret a missing status as a failed collection", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    await expect(client().collectionStatus(operation)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("validates the operation before any network request", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    for (const change of [{ amountMinor: 0 }, { amountMinor: 0.5 }, { referenceId: "bad-reference" }, { phone: "+231 invalid" }]) {
      await expect(client().submitCollection({ ...operation, ...change })).rejects.toThrow();
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(() => new MtnSandboxClient("", "fictional-token")).toThrow();
  });
});
