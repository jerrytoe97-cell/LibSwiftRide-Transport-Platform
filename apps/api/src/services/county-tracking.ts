import { randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma, redis } from "../lib.js";
import { findEligibleDriver } from "./driver-eligibility.js";
import { SecurityOperationError } from "./security-operation.js";

// Latest fix only; coordinates and sharing sessions expire after two minutes.
const key = (tripId: string) => `county:gps:${tripId}`;
const point = z.object({ sessionId: z.uuid(), latitude: z.number().finite().min(-90).max(90), longitude: z.number().finite().min(-180).max(180), accuracy: z.number().finite().min(0).max(500), capturedAt: z.number().int().positive() }).strict();
function deny(): never { throw new SecurityOperationError(403, "FORBIDDEN", "County tracking is unavailable to this account"); }
async function access(actorId: string, tripId: string, write: boolean) {
  const actor = await prisma.user.findUnique({ where: { id: actorId }, select: { status: true, role: true } });
  if (actor?.status !== "ACTIVE") deny();
  const trip = await prisma.countyTrip.findUnique({ where: { id: tripId }, include: { driver: { select: { userId: true } } } });
  if (!trip) deny();
  const owner = actor.role === "DRIVER" && trip.driver.userId === actorId;
  if (write && !owner) deny();
  if (!write && !owner && actor.role !== "ADMIN" && !(actor.role === "PASSENGER" && await prisma.countyBooking.count({ where: { tripId, passengerId: actorId, status: "APPROVED" } }))) deny();
  const driver = trip.status === "DEPARTED" ? await findEligibleDriver(prisma, { id: trip.driverId }) : null;
  const eligible = driver?.vehicle?.id === trip.vehicleId;
  if (write && !eligible) throw new SecurityOperationError(409, "TRACKING_UNAVAILABLE", "A departed trip and eligible driver are required");
  return Boolean(eligible);
}
export async function startCountyTracking(actorId: string, tripId: string) {
  await access(actorId, tripId, true);
  const sessionId = randomUUID();
  await redis.set(key(tripId), JSON.stringify({ sessionId, location: null }), "EX", 120);
  return { sessionId };
}
export async function updateCountyTracking(actorId: string, tripId: string, raw: unknown) {
  const input = point.parse(raw), now = Date.now();
  if (input.capturedAt < now - 30_000 || input.capturedAt > now + 5_000) throw new SecurityOperationError(422, "STALE_LOCATION", "A recent GPS reading is required");
  await access(actorId, tripId, true);
  const location = { latitude: input.latitude, longitude: input.longitude, accuracy: input.accuracy, capturedAt: input.capturedAt, updatedAt: now };
  const saved = await redis.eval(`local raw=redis.call('GET',KEYS[1]); if not raw then return 0 end; local old=cjson.decode(raw); if old.sessionId~=ARGV[1] then return 0 end; if old.location~=cjson.null and old.location.capturedAt>=tonumber(ARGV[2]) then return 0 end; redis.call('SET',KEYS[1],ARGV[3],'EX',120); return 1`, 1, key(tripId), input.sessionId, input.capturedAt, JSON.stringify({ sessionId: input.sessionId, location }));
  if (saved !== 1) throw new SecurityOperationError(409, "TRACKING_SESSION_EXPIRED", "Restart GPS sharing to continue");
  return { shared: true };
}
export async function stopCountyTracking(actorId: string, tripId: string, sessionId: string) {
  // Stopping remains possible after completion or revoked vehicle eligibility.
  if (!await prisma.countyTrip.count({ where: { id: tripId, driver: { userId: actorId } } })) deny();
  await redis.eval(`local raw=redis.call('GET',KEYS[1]); if raw and cjson.decode(raw).sessionId==ARGV[1] then return redis.call('DEL',KEYS[1]) end; return 0`, 1, key(tripId), z.uuid().parse(sessionId));
  return { shared: false };
}
export async function readCountyTracking(actorId: string, tripId: string) {
  if (!await access(actorId, tripId, false)) return { status: "unavailable", location: null };
  const raw = await redis.get(key(tripId));
  const stored = raw ? JSON.parse(raw) as { location: { latitude: number; longitude: number; accuracy: number; capturedAt: number; updatedAt: number } | null } : null;
  if (!stored?.location || Date.now() - stored.location.capturedAt > 45_000) return { status: "unavailable", location: null };
  return { status: "live", location: stored.location };
}
