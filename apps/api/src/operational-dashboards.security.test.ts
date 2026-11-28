import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { issueTokens } from "./auth.js";
import { prisma, redis } from "./lib.js";
import { api } from "./routes.js";

const app = express();
app.use(express.json());
app.use("/api/v1", api);
app.use((error: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(error instanceof ZodError ? 400 : error.status ?? 500).json({ error: { message: error.message } });
});
afterEach(() => vi.restoreAllMocks());

async function token(role: string) {
  let session: any;
  vi.spyOn(prisma, "$queryRaw").mockResolvedValue([]);
  vi.spyOn(prisma, "$transaction").mockImplementation(async (operation: any) => operation(prisma));
  vi.spyOn(prisma.user, "findUniqueOrThrow").mockResolvedValue({ id: "fictional-owner", role, status: "ACTIVE", securityVersion: 0 } as never);
  vi.spyOn(prisma.refreshToken, "create").mockImplementation((async ({ data }: any) => { session = { ...data, revokedAt: null }; return session; }) as never);
  vi.spyOn(prisma.refreshToken, "findUnique").mockImplementation((async () => ({ ...session, user: { id: "fictional-owner", role, status: "ACTIVE", securityVersion: 0 } })) as never);
  return (await issueTokens({ sub: "fictional-owner", role, mfa: true })).accessToken;
}

const accountId = randomUUID();
const period = "from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z";

describe("business travel report boundaries", () => {
  it("does not expose business history to passenger sessions", async () => {
    const access = await token("PASSENGER");
    const read = vi.spyOn(prisma.ride, "findMany");
    await request(app).get(`/api/v1/corporate/rides?accountId=${accountId}&${period}`).set("authorization", `Bearer ${access}`).expect(403);
    expect(read).not.toHaveBeenCalled();
  });

  it("denies an unknown or unrelated account before reading its rides", async () => {
    const access = await token("BUSINESS_MANAGER");
    const account = vi.spyOn(prisma.corporateAccount, "findFirst").mockResolvedValue(null);
    const read = vi.spyOn(prisma.ride, "findMany");
    await request(app).get(`/api/v1/corporate/rides?accountId=${accountId}&${period}`).set("authorization", `Bearer ${access}`).expect(404);
    expect(account).toHaveBeenCalledWith(expect.objectContaining({ where: { id: accountId, managerId: "fictional-owner" } }));
    expect(read).not.toHaveBeenCalled();
  });

  it("returns a bounded, private report with only company-travel fields", async () => {
    const access = await token("BUSINESS_MANAGER");
    vi.spyOn(prisma.corporateAccount, "findFirst").mockResolvedValue({ id: accountId, name: "Fictional Business" } as never);
    const rows = Array.from({ length: 3 }, () => ({ id: randomUUID(), status: "COMPLETED", requestedAt: new Date("2026-11-02T10:00:00Z"), completedAt: new Date("2026-11-02T11:00:00Z"), pickupAddress: "Fictional station", destinationAddress: "Fictional office", fareMinor: 12345, currency: "LRD", passenger: { firstName: "Fictional", lastName: "Employee", passwordHash: "must-never-return", phone: "must-never-return" }, providerPayload: "must-never-return" }));
    const read = vi.spyOn(prisma.ride, "findMany").mockResolvedValue(rows as never);
    const response = await request(app).get(`/api/v1/corporate/rides?accountId=${accountId}&${period}&limit=2`).set("authorization", `Bearer ${access}`).expect(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.body.data).toHaveLength(2);
    expect(response.body.data[0]).toMatchObject({ fareMinor: 12345, employee: { firstName: "Fictional", lastName: "Employee" } });
    expect(response.body.meta.nextCursor).toBe(rows[1]!.id);
    expect(JSON.stringify(response.body)).not.toMatch(/must-never-return|passwordHash|providerPayload/);
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ corporateEmployee: { account: { id: accountId, managerId: "fictional-owner" } } }), take: 3 }));
  });

  it("rejects an invisible cursor without enumerating account history", async () => {
    const access = await token("BUSINESS_MANAGER");
    vi.spyOn(prisma.corporateAccount, "findFirst").mockResolvedValue({ id: accountId, name: "Fictional Business" } as never);
    vi.spyOn(prisma.ride, "findFirst").mockResolvedValue(null);
    const read = vi.spyOn(prisma.ride, "findMany");
    await request(app).get(`/api/v1/corporate/rides?accountId=${accountId}&${period}&cursor=${randomUUID()}`).set("authorization", `Bearer ${access}`).expect(400);
    expect(read).not.toHaveBeenCalled();
  });

  it("rejects unbounded periods before accessing company data", async () => {
    const access = await token("BUSINESS_MANAGER");
    const account = vi.spyOn(prisma.corporateAccount, "findFirst");
    await request(app).get(`/api/v1/corporate/rides?accountId=${accountId}&from=2020-01-01&to=2026-12-01`).set("authorization", `Bearer ${access}`).expect(400);
    expect(account).not.toHaveBeenCalled();
  });
});

describe("admin operational snapshot", () => {
  it("reports real zero queues and Redis failure without claiming healthy services", async () => {
    const access = await token("ADMIN");
    vi.spyOn(prisma.ride, "count").mockResolvedValue(0);
    vi.spyOn(prisma.driver, "count").mockResolvedValue(0);
    const captured = vi.spyOn(prisma.payment, "aggregate").mockResolvedValue({ _sum: { amountMinor: 0 } } as never);
    vi.spyOn(prisma.user, "groupBy").mockResolvedValue([{ role: "PASSENGER", _count: 0 }] as never);
    vi.spyOn(prisma.rating, "aggregate").mockResolvedValue({ _avg: { score: null } } as never);
    vi.spyOn(prisma.ride, "findMany").mockResolvedValue([]);
    vi.spyOn(prisma.refund, "count").mockResolvedValue(0);
    vi.spyOn(prisma.refund, "findMany").mockResolvedValue([]);
    vi.spyOn(prisma.driverPayout, "count").mockResolvedValue(0);
    vi.spyOn(prisma.driverPayout, "findMany").mockResolvedValue([]);
    vi.spyOn(prisma.payment, "count").mockResolvedValue(0);
    vi.spyOn(redis, "ping").mockRejectedValue(new Error("fictional dependency unavailable"));
    const response = await request(app).get("/api/v1/admin/overview").set("authorization", `Bearer ${access}`).expect(200);
    expect(response.body.data.operational).toMatchObject({ activeRides: [], refunds: [], payouts: [], queues: { refundRequests: 0, payoutRequests: 0, failedPayments: 0 }, dependencies: { postgres: "ok", redis: "unavailable" } });
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(captured).toHaveBeenCalledWith({ where: { status: "CAPTURED", currency: "LRD" }, _sum: { amountMinor: true } });
  });
});
