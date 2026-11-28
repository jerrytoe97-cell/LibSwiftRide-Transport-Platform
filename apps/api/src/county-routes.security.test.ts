import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { countyTravelApi } from "./county-routes.js";
type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: { securityControl?: string; roles?: readonly string[] } }> } };
const routes = (countyTravelApi as unknown as { stack: Layer[] }).stack.flatMap((l) => l.route ? [l.route] : []);
describe("county route authorization", () => {
  it("requires authentication and explicit role authorization on every endpoint", () => {
    expect(routes.length).toBe(32);
    for (const route of routes) {
      const handlers = route.stack.map((s) => s.handle);
      expect(handlers.some((h) => h.securityControl === "authenticate"), route.path).toBe(true);
      const roles = handlers.find((h) => h.securityControl === "authorize")?.roles;
      expect(roles).toEqual(route.path.includes("/tracking") ? route.methods.get ? ["PASSENGER", "DRIVER", "ADMIN"] : ["DRIVER"] : route.path === "/counties" ? ["PASSENGER", "DRIVER"] : route.path.startsWith("/admin/") || route.path === "/vehicles/:id/capacity" ? ["ADMIN"] : [route.path.startsWith("/driver/") || route.path === "/trips" && route.methods.post || route.path === "/trips/:id" || route.path.endsWith("/transitions") || route.path.endsWith("/decision") || route.path.endsWith("/cash-receipt") || route.path.endsWith("/pickup-confirmation") ? "DRIVER" : "PASSENGER"]);
    }
  });
  it("rejects unauthenticated requests before database work", async () => {
    const app = express(); app.use(express.json()); app.use(countyTravelApi);
    await request(app).get("/trips?originCounty=Bong&destinationCounty=Nimba").expect(401);
    await request(app).post("/trips").send({}).expect(401);
    for (const method of ["get", "put"] as const) await request(app)[method]("/trips/00000000-0000-4000-8000-000000000000/tracking").expect(401);
    await request(app).post("/trips/00000000-0000-4000-8000-000000000000/tracking/session").expect(401);
    await request(app).delete("/trips/00000000-0000-4000-8000-000000000000/tracking/session").send({ sessionId: "00000000-0000-4000-8000-000000000000" }).expect(401);
    await request(app).post("/bookings/00000000-0000-4000-8000-000000000000/cancel").expect(401);
  });
});
