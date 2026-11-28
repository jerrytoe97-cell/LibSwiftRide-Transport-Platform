import express, { type NextFunction, type Request, type Response } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { api } from "./routes.js";
import { hashPassword, issueTokens } from "./auth.js";
import { prisma, redis } from "./lib.js";
import { updateDriverLocation } from "./services/dispatch.js";
import { purgeExpiredRoutePoints } from "./services/location-retention.js";
import { totp } from "./services/mfa.js";

const app = express();
app.use(express.json());
app.use("/api/v1", api);
app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof ZodError) return res.status(422).json({ error: { code: "VALIDATION_ERROR" } });
  return res.status(500).json({ error: { code: "INTERNAL_ERROR" } });
});

const suffix = `${Date.now()}${Math.floor(Math.random() * 1_000)}`;
const passengerPhone = `077${suffix.slice(-7)}`;
const driverPhone = `088${suffix.slice(-7)}`;
let adminToken = "";
let passengerToken = "";
let driverToken = "";
let passengerId = "";
let driverId = "";
let rideId = "";
let referrerId = "";
let referrerCode = "";

describe.sequential("end-to-end acceptance", () => {
  beforeAll(async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(JSON.stringify({
      code: "Ok",
      routes: [{ distance: 6_800, duration: 1_080, geometry: { type: "LineString", coordinates: [[-10.8074, 6.3156], [-10.78, 6.31], [-10.7492, 6.3058]] } }]
    }), { status: 200 })));
    await redis.connect().catch(() => undefined);
    const admin = await prisma.user.create({ data: { phone: `055${suffix.slice(-7)}`, email: `admin-${suffix}@example.test`, passwordHash: await hashPassword("Acceptance-only-password-123!"), firstName: "Acceptance", lastName: "Admin", role: "ADMIN", status: "ACTIVE" } });
    adminToken = (await issueTokens({ sub: admin.id, role: admin.role, mfa: true })).accessToken;
    referrerId = admin.id; referrerCode = admin.referralCode;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma.$disconnect();
    await redis.quit().catch(() => undefined);
  });

  it("registers and verifies a passenger email", async () => {
    const registered = await request(app).post("/api/v1/auth/register").send({ phone: passengerPhone, email: `passenger-${suffix}@example.test`, password: "Passenger-password-123!", firstName: "Test", lastName: "Passenger", role: "PASSENGER", referralCode: referrerCode }).expect(201);
    passengerId = registered.body.data.id;
    passengerToken = registered.body.tokens.accessToken;
    await request(app).post("/api/v1/auth/email-verification/request").set("authorization", `Bearer ${passengerToken}`).expect(202);
    const firstNotification = await prisma.notification.findFirstOrThrow({ where: { userId: passengerId, template: "email-verification" }, orderBy: { createdAt: "desc" } });
    const firstToken = firstNotification.body.replace("Verification token: ", "");
    await request(app).post("/api/v1/auth/email-verification/request").set("authorization", `Bearer ${passengerToken}`).expect(202);
    const notification = await prisma.notification.findFirstOrThrow({ where: { userId: passengerId, template: "email-verification", id: { not: firstNotification.id } }, orderBy: { createdAt: "desc" } });
    const token = notification.body.replace("Verification token: ", "");
    await request(app).post("/api/v1/auth/email-verification/confirm").send({ token: firstToken }).expect(400);
    await request(app).post("/api/v1/auth/email-verification/confirm").send({ token }).expect(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: passengerId } })).emailVerifiedAt).not.toBeNull();
    const profile = await request(app).get("/api/v1/users/me").set("authorization", `Bearer ${passengerToken}`).expect(200);
    expect(profile.body.data.role).toBe("PASSENGER");
    await request(app).patch("/api/v1/users/me").set("authorization", `Bearer ${passengerToken}`).send({ firstName: "Updated", locale: "fr" }).expect(200);
    await request(app).post("/api/v1/devices").set("authorization", `Bearer ${passengerToken}`).send({ platform: "web", pushToken: `acceptance-web-push-${suffix}` }).expect(200);
    const login = await request(app).post("/api/v1/auth/login").send({ phone: passengerPhone, password: "Passenger-password-123!" }).expect(200);
    expect(login.body.tokens.accessToken).toBeTruthy();
    expect(login.body.mfaRequired).toBeUndefined();
    await request(app).post("/api/v1/auth/logout").send({ refreshToken: login.body.tokens.refreshToken }).expect(204);
    await request(app).post("/api/v1/auth/refresh").send({ refreshToken: login.body.tokens.refreshToken }).expect(401);
  });

  it("requires staff MFA enrollment, challenge, and single-use recovery codes", async () => {
    const phone = `066${suffix.slice(-7)}`;
    const password = "Dispatcher-MFA-password-123!";
    await prisma.user.create({ data: { phone, email: `dispatcher-${suffix}@example.test`, passwordHash: await hashPassword(password), firstName: "MFA", lastName: "Dispatcher", role: "DISPATCHER", status: "ACTIVE" } });
    const firstLogin = await request(app).post("/api/v1/auth/login").send({ phone, password }).expect(200);
    expect(firstLogin.body.tokens).toBeUndefined();
    expect(firstLogin.body.mfaEnrollmentRequired).toBe(true);
    const setup = await request(app).post("/api/v1/auth/mfa/enrollment/start").send({ enrollmentToken: firstLogin.body.enrollmentToken }).expect(200);
    expect(setup.headers["cache-control"]).toContain("no-store");
    expect(setup.body.data.recoveryCodes).toHaveLength(8);
    const confirmed = await request(app).post("/api/v1/auth/mfa/enrollment/confirm").send({ enrollmentToken: firstLogin.body.enrollmentToken, code: totp(setup.body.data.secret) }).expect(200);
    expect(confirmed.body.tokens.accessToken).toBeTruthy();
    await request(app).get("/api/v1/auth/mfa/status").set("authorization", `Bearer ${confirmed.body.tokens.accessToken}`).expect(200).expect(({ body }) => {
      expect(body.data).toMatchObject({ required: true, enabled: true, recoveryCodesRemaining: 8 });
    });
    await request(app).post("/api/v1/auth/mfa/enrollment/confirm").send({ enrollmentToken: firstLogin.body.enrollmentToken, code: totp(setup.body.data.secret) }).expect(401);

    const secondLogin = await request(app).post("/api/v1/auth/login").send({ phone, password }).expect(200);
    expect(secondLogin.body.mfaRequired).toBe(true);
    await request(app).post("/api/v1/auth/mfa/challenge").send({ challengeToken: secondLogin.body.challengeToken, code: "000000" }).expect(401);
    const totpLogin = await request(app).post("/api/v1/auth/mfa/challenge").send({ challengeToken: secondLogin.body.challengeToken, code: totp(setup.body.data.secret) }).expect(200);
    const rotated = await request(app).post("/api/v1/auth/mfa/recovery-codes").set("authorization", `Bearer ${totpLogin.body.tokens.accessToken}`).send({ code: totp(setup.body.data.secret) }).expect(200);
    expect(rotated.headers["cache-control"]).toContain("no-store");
    expect(rotated.body.data.recoveryCodes).toHaveLength(8);
    expect(rotated.body.data.recoveryCodes).not.toContain(setup.body.data.recoveryCodes[0]);
    const recoveryCode = rotated.body.data.recoveryCodes[0];

    const recoveryChallenge = await request(app).post("/api/v1/auth/login").send({ phone, password }).expect(200);
    const recoveryLogin = await request(app).post("/api/v1/auth/mfa/challenge").send({ challengeToken: recoveryChallenge.body.challengeToken, code: recoveryCode }).expect(200);
    expect(recoveryLogin.body.tokens.refreshToken).toBeTruthy();
    const thirdLogin = await request(app).post("/api/v1/auth/login").send({ phone, password }).expect(200);
    await request(app).post("/api/v1/auth/mfa/challenge").send({ challengeToken: thirdLogin.body.challengeToken, code: recoveryCode }).expect(401);
    const oldPrivilegedToken = (await issueTokens({ sub: firstLogin.body.data.id, role: "DISPATCHER" })).accessToken;
    await request(app).get("/api/v1/auth/mfa/status").set("authorization", `Bearer ${oldPrivilegedToken}`).expect(401);
  });

  it("registers, submits and approves driver verification", async () => {
    const registered = await request(app).post("/api/v1/auth/register").send({ phone: driverPhone, email: `driver-${suffix}@example.test`, password: "Driver-password-123!", firstName: "Test", lastName: "Driver", role: "DRIVER" }).expect(201);
    driverToken = registered.body.tokens.accessToken;
    const driverLogin = await request(app).post("/api/v1/auth/login").send({ phone: driverPhone, password: "Driver-password-123!" }).expect(200);
    expect(driverLogin.body.tokens.accessToken).toBeTruthy();
    expect(driverLogin.body.mfaRequired).toBeUndefined();
    const onboarded = await request(app).post("/api/v1/drivers/onboarding").set("authorization", `Bearer ${driverToken}`).send({
      firstName: "Test",
      lastName: "Driver",
      residentialAddress: "Broad Street, Monrovia",
      dateOfBirth: "1990-01-01",
      licenseNumber: `LIC-${suffix}`,
      nationalIdRef: `test-id-${suffix}`,
      vehicle: { make: "Toyota", model: "Prius", year: 2022, color: "White", plateNumber: `T${suffix.slice(-6)}`, category: "SEDAN" }
    }).expect(200);
    driverId = onboarded.body.data.id;
    const kycCase = await prisma.kycCase.findUniqueOrThrow({ where: { driverId } });
    await prisma.kycDocument.createMany({ data: ["DRIVER_LICENSE", "NATIONAL_ID", "VEHICLE_REGISTRATION", "INSURANCE", "INSPECTION", "VEHICLE_PHOTOS", "PROFILE_PHOTO"].map((type) => ({ kycCaseId: kycCase.id, type: type as "DRIVER_LICENSE", storageKey: `kyc/clean/acceptance-fictional/${suffix}/${type}`, mimeType: "image/jpeg", sizeBytes: 4, checksum: "a".repeat(64), scanStatus: type === "PROFILE_PHOTO" ? "QUARANTINED" : "CLEAN", scannedAt: type === "PROFILE_PHOTO" ? null : new Date() })) });
    await request(app).post("/api/v1/drivers/kyc/submit").set("authorization", `Bearer ${driverToken}`).expect(422);
    const profilePhoto = await prisma.kycDocument.update({ where: { kycCaseId_type: { kycCaseId: kycCase.id, type: "PROFILE_PHOTO" } }, data: { scanStatus: "CLEAN", scannedAt: new Date() } });
    const submitted = await request(app).post("/api/v1/drivers/kyc/submit").set("authorization", `Bearer ${driverToken}`).expect(200);
    await prisma.kycDocument.update({ where: { id: profilePhoto.id }, data: { scanStatus: "INFECTED" } });
    await request(app).post(`/api/v1/admin/kyc/${submitted.body.data.id}/review`).set("authorization", `Bearer ${adminToken}`).send({ decision: "APPROVED" }).expect(422);
    await prisma.kycDocument.update({ where: { id: profilePhoto.id }, data: { scanStatus: "CLEAN" } });
    await request(app).post(`/api/v1/admin/kyc/${submitted.body.data.id}/review`).set("authorization", `Bearer ${adminToken}`).send({ decision: "APPROVED" }).expect(200);
    const expiresAt = new Date(Date.now() + 365 * 24 * 60 * 60_000);
    await request(app).post(`/api/v1/admin/drivers/${driverId}/vehicle`).set("authorization", `Bearer ${adminToken}`).send({ make: "Toyota", model: "Prius", year: 2022, color: "White", plateNumber: `T${suffix.slice(-6)}`, insuranceExpiresAt: expiresAt.toISOString(), inspectionExpiresAt: expiresAt.toISOString(), registrationExpiresAt: expiresAt.toISOString(), evidenceReference: `fictional-evidence-${suffix}` }).expect(200);
    expect((await prisma.vehicle.findUniqueOrThrow({ where: { driverId } })).active).toBe(true);
    await request(app).post("/api/v1/drivers/me/availability").set("authorization", `Bearer ${driverToken}`).send({ status: "AVAILABLE" }).expect(200);
  });

  it("allows exactly one winner when the assigned driver accepts concurrently", async () => {
    const concurrentRide = await prisma.ride.create({ data: { passengerId, driverId, idempotencyKey: `concurrent-accept-${suffix}`, status: "DRIVER_ASSIGNED", pickupAddress: "Broad Street", pickupLatitude: 6.3156, pickupLongitude: -10.8074, destinationAddress: "Congo Town", destinationLatitude: 6.2900, destinationLongitude: -10.7700, estimatedDistanceM: 4_000, estimatedDurationSec: 900, fareMinor: 1_500, driverEarningsMinor: 1_290, companyCommissionMinor: 210, paymentMethod: "CASH" } });
    await prisma.driver.update({ where: { id: driverId }, data: { status: "ON_TRIP" } });
    await prisma.rideOffer.create({ data: { rideId: concurrentRide.id, driverId } });

    const accept = () => request(app).post(`/api/v1/drivers/rides/${concurrentRide.id}/accept`).set("authorization", `Bearer ${driverToken}`);
    const responses = await Promise.all([accept(), accept()]);

    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(await prisma.rideEvent.count({ where: { rideId: concurrentRide.id, type: "RIDE_ACCEPTED" } })).toBe(1);
    expect(await prisma.rideOffer.count({ where: { rideId: concurrentRide.id, driverId, status: "ACCEPTED" } })).toBe(1);
    expect((await prisma.ride.findUniqueOrThrow({ where: { id: concurrentRide.id } })).acceptedAt).not.toBeNull();

    await prisma.ride.update({ where: { id: concurrentRide.id }, data: { status: "CANCELLED", cancelledAt: new Date() } });
    await prisma.driver.update({ where: { id: driverId }, data: { status: "AVAILABLE" } });
  });

  it("books, assigns and completes the full ride lifecycle with SOS", async () => {
    const locations = {
      pickup: { address: "Broad Street, Monrovia", latitude: 6.3156, longitude: -10.8074 },
      destination: { address: "SKD Complex, Paynesville", latitude: 6.3058, longitude: -10.7492 }
    };
    const quote = await request(app).post("/api/v1/rides/quote").set("authorization", `Bearer ${passengerToken}`).send({ ...locations, rideType: "ECONOMY" }).expect(200);
    expect(quote.body.data).toMatchObject({ estimatedDistanceM: 6_800, estimatedDurationSec: 1_080, rideType: "ECONOMY" });
    expect(quote.body.data.route.geometry).toHaveLength(3);
    const booked = await request(app).post("/api/v1/rides").set("authorization", `Bearer ${passengerToken}`).set("idempotency-key", `ride-${suffix}`).send({
      ...locations,
      rideType: "ECONOMY",
      paymentMethod: "CASH"
    }).expect(201);
    rideId = booked.body.data.id;
    await request(app).post(`/api/v1/dispatch/rides/${rideId}/assign`).set("authorization", `Bearer ${adminToken}`).send({ driverId }).expect(200);
    await request(app).post(`/api/v1/drivers/rides/${rideId}/accept`).set("authorization", `Bearer ${driverToken}`).expect(200);
    const driverUserId = (await prisma.driver.findUniqueOrThrow({ where: { id: driverId }, select: { userId: true } })).userId;
    const liveLocation = await updateDriverLocation(driverUserId, 6.3138, -10.8042);
    expect(liveLocation.driverId).toBe(driverId);
    const tracking = await request(app).get(`/api/v1/rides/${rideId}/tracking`).set("authorization", `Bearer ${passengerToken}`).expect(200);
    expect(tracking.body.data).toMatchObject({ rideId, status: "DRIVER_ARRIVING", current: { latitude: 6.3138, longitude: -10.8042 } });
    await request(app).post(`/api/v1/rides/${rideId}/transitions`).set("authorization", `Bearer ${driverToken}`).send({ status: "DRIVER_ARRIVED" }).expect(200);
    await request(app).post(`/api/v1/rides/${rideId}/transitions`).set("authorization", `Bearer ${passengerToken}`).send({ status: "PASSENGER_BOARDED" }).expect(200);
    await request(app).post(`/api/v1/rides/${rideId}/sos`).set("authorization", `Bearer ${passengerToken}`).send({ category: "SECURITY", latitude: 6.31, longitude: -10.8 }).expect(201);
    await request(app).post(`/api/v1/rides/${rideId}/transitions`).set("authorization", `Bearer ${driverToken}`).send({ status: "IN_PROGRESS" }).expect(200);
    await request(app).post(`/api/v1/rides/${rideId}/transitions`).set("authorization", `Bearer ${driverToken}`).send({ status: "COMPLETED" }).expect(200);
    const ride = await prisma.ride.findUniqueOrThrow({ where: { id: rideId } });
    expect(ride.estimatedDistanceM).toBe(6_800);
    expect(ride.estimatedDurationSec).toBe(1_080);
    expect(ride.driverEarningsMinor + ride.companyCommissionMinor).toBe(ride.fareMinor);
    expect(ride.driverEarningsMinor).toBe(ride.fareMinor - Math.round(ride.fareMinor * 1_400 / 10_000));
    const accounting = await prisma.ledgerJournal.findUniqueOrThrow({ where: { idempotencyKey: `settlement:${rideId}` }, include: { entries: true } });
    expect(accounting.entries.reduce((net, entry) => net + entry.debitMinor - entry.creditMinor, 0n)).toBe(0n);
    expect(accounting.entries.find((entry) => entry.account === "COMPANY_COMMISSION")?.creditMinor).toBe(BigInt(ride.companyCommissionMinor));
    expect(accounting.entries.find((entry) => entry.account === "USER_PAYABLE" && entry.creditMinor > 0n)?.creditMinor).toBe(BigInt(ride.driverEarningsMinor));
    const referral = await prisma.referral.findUniqueOrThrow({ where: { referredUserId: passengerId } });
    expect(referral).toMatchObject({ status: "REWARDED", rewardMinor: Math.round(ride.fareMinor * 200 / 10_000) });
    const reward = await prisma.ledgerJournal.findUniqueOrThrow({ where: { idempotencyKey: `referral-reward:${referral.id}` }, include: { entries: true } });
    expect(reward.entries.find((entry) => entry.account === "REFERRAL_EXPENSE")?.debitMinor).toBe(BigInt(referral.rewardMinor));
    expect((await prisma.wallet.findUniqueOrThrow({ where: { userId: referrerId } })).balanceMinor).toBe(referral.rewardMinor);
    expect(ride.companyCommissionMinor - referral.rewardMinor).toBeGreaterThanOrEqual(0);
    expect(await prisma.safetyIncident.count({ where: { rideId } })).toBe(1);
    expect(await prisma.notification.count({ where: { template: "sos", channel: "PUSH", data: { path: ["rideId"], equals: rideId } } })).toBeGreaterThanOrEqual(1);
    const receipt = await request(app).get(`/api/v1/rides/${rideId}/receipt`).set("authorization", `Bearer ${passengerToken}`).expect(200);
    expect(receipt.body.data.fare.driverEarningsMinor + receipt.body.data.fare.companyCommissionMinor).toBe(receipt.body.data.fare.totalMinor);
    expect(receipt.body.data).toMatchObject({ route: { pickup: "Broad Street, Monrovia", destination: "SKD Complex, Paynesville" }, driver: { vehicle: { make: "Toyota", model: "Prius" } } });
    expect(receipt.body.data.payment).toMatchObject({ method: "CASH", status: "CAPTURED" });
    await request(app).post(`/api/v1/rides/${rideId}/ratings`).set("authorization", `Bearer ${passengerToken}`).send({ score: 5, comment: "Safe acceptance ride" }).expect(201);
    const ratedRide = await request(app).get(`/api/v1/rides/${rideId}`).set("authorization", `Bearer ${passengerToken}`).expect(200);
    expect(ratedRide.body.data.driver.rating).toMatchObject({ average: 5, count: 1 });
    const driverWallet = await request(app).get("/api/v1/wallet").set("authorization", `Bearer ${driverToken}`).expect(200);
    const cashSettlement = await prisma.walletTransaction.findUniqueOrThrow({ where: { idempotencyKey: `ride-earnings:${rideId}` } });
    expect(cashSettlement).toMatchObject({ walletId: driverWallet.body.data.id, type: "DEBIT", amountMinor: receipt.body.data.fare.companyCommissionMinor });
    expect(await prisma.payment.count({ where: { rideId, status: "CAPTURED", method: "CASH" } })).toBe(1);
    expect(await prisma.rating.count({ where: { rideId, authorId: passengerId } })).toBe(1);
    expect(await prisma.rideOffer.count({ where: { rideId, driverId, status: "ACCEPTED" } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: passengerId, channel: "PUSH", data: { path: ["rideId"], equals: rideId } } })).toBeGreaterThanOrEqual(1);
  });

  it("allows only the assigned driver to decline an available offer", async () => {
    const declinedRide = await prisma.ride.create({ data: { passengerId, driverId, idempotencyKey: `decline-${suffix}`, status: "DRIVER_ASSIGNED", pickupAddress: "Broad Street", pickupLatitude: 6.3156, pickupLongitude: -10.8074, destinationAddress: "Congo Town", destinationLatitude: 6.2900, destinationLongitude: -10.7700, estimatedDistanceM: 4_000, estimatedDurationSec: 900, fareMinor: 1_500, driverEarningsMinor: 1_290, companyCommissionMinor: 210, paymentMethod: "CASH" } });
    await prisma.driver.update({ where: { id: driverId }, data: { status: "ON_TRIP" } });
    await prisma.rideOffer.create({ data: { rideId: declinedRide.id, driverId } });
    await request(app).post(`/api/v1/drivers/rides/${declinedRide.id}/reject`).set("authorization", `Bearer ${passengerToken}`).send({ reason: "UNAVAILABLE" }).expect(403);
    await request(app).post(`/api/v1/drivers/rides/${declinedRide.id}/reject`).set("authorization", `Bearer ${driverToken}`).send({ reason: "UNAVAILABLE" }).expect(202);
    expect(await prisma.rideOffer.count({ where: { rideId: declinedRide.id, driverId, status: "REJECTED" } })).toBe(1);
    expect((await prisma.ride.findUniqueOrThrow({ where: { id: declinedRide.id } })).driverId).not.toBe(driverId);
  });

  it("purges only expired route points from terminal rides", async () => {
    const now = new Date("2026-08-08T12:00:00.000Z");
    const terminalRide = await prisma.ride.create({ data: { passengerId, idempotencyKey: `retention-terminal-${suffix}`, status: "COMPLETED", pickupAddress: "A", pickupLatitude: 6.3, pickupLongitude: -10.8, destinationAddress: "B", destinationLatitude: 6.31, destinationLongitude: -10.79, estimatedDistanceM: 1000, estimatedDurationSec: 300, fareMinor: 1000, driverEarningsMinor: 860, companyCommissionMinor: 140, paymentMethod: "CASH", completedAt: now } });
    const activeRide = await prisma.ride.create({ data: { passengerId, idempotencyKey: `retention-active-${suffix}`, status: "SEARCHING", pickupAddress: "A", pickupLatitude: 6.3, pickupLongitude: -10.8, destinationAddress: "B", destinationLatitude: 6.31, destinationLongitude: -10.79, estimatedDistanceM: 1000, estimatedDurationSec: 300, fareMinor: 1000, driverEarningsMinor: 860, companyCommissionMinor: 140, paymentMethod: "CASH" } });
    const [expired, recent, activeOld] = await Promise.all([
      prisma.routePoint.create({ data: { rideId: terminalRide.id, latitude: 6.3, longitude: -10.8, recordedAt: new Date("2026-07-01T00:00:00.000Z") } }),
      prisma.routePoint.create({ data: { rideId: terminalRide.id, latitude: 6.31, longitude: -10.79, recordedAt: new Date("2026-08-01T00:00:00.000Z") } }),
      prisma.routePoint.create({ data: { rideId: activeRide.id, latitude: 6.3, longitude: -10.8, recordedAt: new Date("2026-07-01T00:00:00.000Z") } })
    ]);

    await expect(purgeExpiredRoutePoints(30, now)).resolves.toMatchObject({ deleted: 1 });
    expect(await prisma.routePoint.findMany({ where: { id: { in: [expired.id, recent.id, activeOld.id] } }, orderBy: { id: "asc" } })).toHaveLength(2);
    expect(await prisma.routePoint.count({ where: { id: activeOld.id } })).toBe(1);
  });

  it("protects cancellation and refund replay while manual Mobile Money stays disabled", async () => {
    const cancelled = await prisma.ride.create({ data: { passengerId, idempotencyKey: `cancel-${suffix}`, status: "SEARCHING", pickupAddress: "A", pickupLatitude: 6.3, pickupLongitude: -10.8, destinationAddress: "B", destinationLatitude: 6.31, destinationLongitude: -10.79, estimatedDistanceM: 1000, estimatedDurationSec: 300, fareMinor: 1000, driverEarningsMinor: 860, companyCommissionMinor: 140, paymentMethod: "MTN_MOMO" } });
    await request(app).post(`/api/v1/rides/${cancelled.id}/transitions`).set("authorization", `Bearer ${passengerToken}`).send({ status: "CANCELLED", cancellationReason: "Plans changed" }).expect(200);
    const paidRide = await prisma.ride.create({ data: { passengerId, idempotencyKey: `paid-${suffix}`, status: "CANCELLED", pickupAddress: "A", pickupLatitude: 6.3, pickupLongitude: -10.8, destinationAddress: "B", destinationLatitude: 6.31, destinationLongitude: -10.79, estimatedDistanceM: 1000, estimatedDurationSec: 300, fareMinor: 1000, driverEarningsMinor: 860, companyCommissionMinor: 140, paymentMethod: "MTN_MOMO" } });
    const payment = await prisma.payment.create({ data: { rideId: paidRide.id, provider: "MANUAL", idempotencyKey: `payment-${suffix}`, amountMinor: 1000, method: "MTN_MOMO", status: "PENDING" } });
    const confirmationKey = `confirm-${suffix}`;
    const confirmation = () => request(app).post(`/api/v1/payments/${payment.id}/confirm-mobile-money`).set("authorization", `Bearer ${adminToken}`).set("idempotency-key", confirmationKey).send({ providerReference: `provider-${suffix}`, evidenceReference: `evidence-${suffix}` });
    await confirmation().expect(422);
    await confirmation().expect(422);
    expect(await prisma.manualPaymentConfirmation.count({ where: { paymentId: payment.id } })).toBe(0);
    // Synthetic captured fixture for refund accounting; never invoke a provider.
    await prisma.payment.update({ where: { id: payment.id }, data: { status: "CAPTURED" } });
    const refundKey = `refund-${suffix}`;
    const refund = () => request(app).post(`/api/v1/rides/${paidRide.id}/refunds`).set("authorization", `Bearer ${adminToken}`).set("idempotency-key", refundKey).send({ amountMinor: 500, reason: "Acceptance test refund" });
    await refund().expect(201);
    await refund().expect(201);
    expect(await prisma.refund.count({ where: { idempotencyKey: refundKey } })).toBe(1);
  });

  it("executes corporate, fleet, dispatcher and admin ownership workflows", async () => {
    const manager = await prisma.user.create({ data: { phone: `044${suffix.slice(-7)}`, email: `manager-${suffix}@example.test`, passwordHash: await hashPassword("Manager-password-123!"), firstName: "Business", lastName: "Manager", role: "PASSENGER", status: "ACTIVE" } });
    let managerToken = (await issueTokens({ sub: manager.id, role: manager.role, mfa: true })).accessToken;
    const account = await request(app).post("/api/v1/admin/corporate/accounts").set("authorization", `Bearer ${adminToken}`).send({ name: "Acceptance Company", billingEmail: `billing-${suffix}@example.test`, managerId: manager.id, monthlyBudgetMinor: 100_000 }).expect(201);
    await request(app).get("/api/v1/corporate/account").set("authorization", `Bearer ${managerToken}`).expect(401);
    managerToken = (await issueTokens({ sub: manager.id, role: "BUSINESS_MANAGER", mfa: true })).accessToken;
    await request(app).post("/api/v1/corporate/employees").set("authorization", `Bearer ${managerToken}`).send({ accountId: account.body.data.id, userId: passengerId, monthlyLimitMinor: 50_000 }).expect(201);
    await request(app).get("/api/v1/corporate/account").set("authorization", `Bearer ${managerToken}`).expect(200);
    const fleetManager = await prisma.user.create({ data: { phone: `033${suffix.slice(-7)}`, passwordHash: await hashPassword("Fleet-password-123!"), firstName: "Fleet", lastName: "Manager", role: "FLEET_MANAGER", status: "ACTIVE" } });
    const fleet = await prisma.fleet.create({ data: { name: "Acceptance Fleet", managerId: fleetManager.id } });
    const fleetToken = (await issueTokens({ sub: fleetManager.id, role: fleetManager.role, mfa: true })).accessToken;
    await request(app).post("/api/v1/fleet/drivers").set("authorization", `Bearer ${fleetToken}`).send({ fleetId: fleet.id, driverId }).expect(403);
    await request(app).post("/api/v1/fleet/drivers").set("authorization", `Bearer ${adminToken}`).send({ fleetId: fleet.id, driverId, evidenceReference: "Fictional signed fleet onboarding" }).expect(201);
    expect((await prisma.vehicle.findUniqueOrThrow({ where: { driverId } })).complianceVerifiedAt).toBeNull();
    await request(app).get("/api/v1/fleet/overview").set("authorization", `Bearer ${fleetToken}`).expect(200);
    await request(app).get("/api/v1/dispatch/rides").set("authorization", `Bearer ${adminToken}`).expect(200);
    await request(app).get("/api/v1/admin/audit-logs").set("authorization", `Bearer ${adminToken}`).expect(200);
  });
});
