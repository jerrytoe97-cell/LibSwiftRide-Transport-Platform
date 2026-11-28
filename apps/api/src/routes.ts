import { countyTravelApi } from "./county-routes.js";
import { createHash, randomBytes } from "node:crypto";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { authenticate, authorize, hashPassword, issueTokens, revokeRefreshToken, revokeSessionFamily, rotateRefreshToken, verifyPassword } from "./auth.js";
import { config } from "./config.js";
import { addressQuery, gpsQuery, geocode, GeocodingError } from "./services/geocoding.js";
import { economyTariff, effectiveSurgeMultiplier, tariffForBookedRide } from "./pricing-config.js";
import { COMPANY_SHARE_BPS, DRIVER_SHARE_BPS, calculateSplit, prisma, redis } from "./lib.js";
import { writeAudit } from "./services/audit.js";
import { rideWalletSettlement } from "./services/ride-wallet-settlement.js";
import { credit, debit, postJournal, postRideSettlement } from "./services/ledger.js";
import { cashEvidenceSchema, recordCashCommission, recordDriverCashRefund, resolveCashPayout } from "./services/cash-accounting.js";
import { adjustmentSchema, adjustDriverPayable, reversePayableAdjustment } from "./services/accounting-adjustments.js";
import { reconcileDriverWallet } from "./services/reconciliation.js";
import { matchDriver } from "./services/dispatch.js";
import { calculateFare, calculatePromoDiscount, demandMultiplierFor } from "./services/fare.js";
import { markNotificationRead, queueNotification } from "./services/notifications.js";
import { adminPaymentConfiguration, mobileMoneyDisplayNumber } from "./services/payment-settings.js";
import { paymentProvider, verifyWebhookSignature } from "./services/payments.js";
import { assertTransition, type RideState } from "./services/ride-state.js";
import { validateAvailabilityWindow, validateRideSchedule } from "./services/scheduling.js";
import { logger } from "./logger.js";
import { distanceMetres, estimateEtaSeconds } from "./services/tracking.js";
import { createReceiptPdf } from "./services/receipt-pdf.js";
import { referralRewardFor } from "./services/referrals.js";
import { fraudAction, fraudScore, incentiveQualified, zoneMultiplierFor } from "./services/phase5.js";
import { calculateRoadRoute, RoutingError } from "./services/routing.js";
import { decryptMfaSecret, encryptMfaSecret, generateMfaSecret, generateRecoveryCodes, provisioningUri, recoveryCodeHash, requiresMfa, verifyTotp } from "./services/mfa.js";
import { liberianPhoneLookupCandidates, normalizeLiberianPhone, selectAuthenticatedIdentity, strongPasswordSchema } from "./services/identity.js";
import { allowedKycMimeTypes, createKycDownloadUrl, createKycUploadIntent, deleteKycObject, kycUploadEnabled, verifyAndScanKycObject } from "./services/kyc-storage.js";
import { transactionalEmailContent } from "./services/transactional-email-templates.js";
import { FinancialOperationError, requestDriverPayout, requestRefund, reviewRefund } from "./services/financial-operations.js";
import { publicDriver, publicRide } from "./services/public-projections.js";
import { consumeVerificationToken, lockIdentity } from "./services/verification-tokens.js";
import { eligibleDriverWhere, lockDriverIdentity } from "./services/driver-eligibility.js";
import { provisionVehicle } from "./services/vehicle-provisioning.js";
import { completeKycDocument, submitKyc, reviewKyc } from "./services/kyc-operations.js";
import { SecurityOperationError } from "./services/security-operation.js";
import { requireActiveAdministrator } from "./services/active-administrator.js";
import { adminOperationalSnapshot, businessTravelReport, utcMonthBounds } from "./services/operational-dashboards.js";

import { SafetyOperationError, updateSafetyIncident, escalateSafetyIncident, safetyContact } from "./services/safety-operations.js";
import { PROFILE_PHOTO_MAX_BYTES, canShareRideContact, profilePhotoMimeTypes, validateProfilePhoto } from "./services/profile-photo.js";
import { canReplaceKycDocument, missingKycDocumentTypes, requiredKycDocumentTypes } from "./services/driver-onboarding.js";

export const api = Router();
api.use("/county-travel", countyTravelApi);
const asyncRoute = (handler: (req: any, res: any) => Promise<unknown>) =>
  (req: any, res: any, next: any) => Promise.resolve(handler(req, res)).catch((error) => {
    if (error instanceof SecurityOperationError) return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    return next(error);
  });
const financialRoute = (handler: (req: any, res: any) => Promise<unknown>) => asyncRoute(async (req, res) => {
  try { return await handler(req, res); }
  catch (error) {
    if (error instanceof FinancialOperationError) return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    throw error;
  }
});

api.get("/profile/photo", authenticate, asyncRoute(async (req, res) => {
  const photo = await prisma.profilePhoto.findUnique({ where: { userId: req.user!.sub } });
  if (!photo) return res.status(404).json({ error: { code: "PROFILE_PHOTO_NOT_FOUND", message: "No profile photo has been uploaded" } });
  res.setHeader("content-type", photo.mimeType);
  res.setHeader("cache-control", "private, no-store");
  res.send(Buffer.from(photo.bytes));
}));

api.put("/profile/photo", authenticate, authorize("PASSENGER", "DRIVER"), asyncRoute(async (req, res) => {
  const mimeType = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (!profilePhotoMimeTypes.includes(mimeType as typeof profilePhotoMimeTypes[number])) return res.status(415).json({ error: { code: "PROFILE_PHOTO_TYPE_UNSUPPORTED", message: "Profile photos must be JPEG, PNG, or WebP images" } });
  const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const validated = validateProfilePhoto(bytes, mimeType);
  const photo = await prisma.profilePhoto.upsert({ where: { userId: req.user!.sub }, update: { bytes, ...validated }, create: { userId: req.user!.sub, bytes, ...validated } });
  await writeAudit({ actorId: req.user!.sub, action: "PROFILE_PHOTO_UPDATED", entityType: "ProfilePhoto", entityId: photo.id, ipAddress: req.ip, metadata: { mimeType: validated.mimeType, sizeBytes: validated.sizeBytes } });
  res.json({ data: { available: true, maxBytes: PROFILE_PHOTO_MAX_BYTES } });
}));

const registration = z.object({
  phone: z.string().transform((value, context) => {
    try { return normalizeLiberianPhone(value); }
    catch (error) { context.addIssue({ code: "custom", message: error instanceof Error ? error.message : "Invalid phone" }); return z.NEVER; }
  }),
  email: z.email().optional(),
  password: strongPasswordSchema,
  firstName: z.string().min(1).max(80),
  lastName: z.string().min(1).max(80),
  role: z.enum(["PASSENGER", "DRIVER"]),
  referralCode: z.string().trim().min(6).max(80).optional()
});

api.post("/auth/register", asyncRoute(async (req, res) => {
  const input = registration.parse(req.body);
  const { password, email, referralCode, ...profile } = input;
  const existingPhone = await prisma.user.findFirst({ where: { phone: { in: liberianPhoneLookupCandidates(profile.phone) } }, select: { id: true } });
  if (existingPhone) return res.status(409).json({ error: { code: "ACCOUNT_EXISTS", message: "An account already exists with this phone number or email address. Sign in instead." } });
  const referrer = referralCode ? await prisma.user.findUnique({ where: { referralCode }, select: { id: true } }) : null;
  if (referralCode && !referrer) return res.status(422).json({ error: { code: "INVALID_REFERRAL", message: "Referral code is invalid" } });
  const passwordHash = await hashPassword(password);
  const user = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: { ...profile, ...(email ? { email } : {}), passwordHash, status: "ACTIVE", referralCode: `LSR${randomBytes(5).toString("hex").toUpperCase()}`, ...(referrer ? { referredById: referrer.id } : {}) },
      select: { id: true, phone: true, email: true, firstName: true, lastName: true, role: true }
    });
    if (referrer) await tx.referral.create({ data: { referrerId: referrer.id, referredUserId: created.id } });
    return created;
  });
  res.status(201).json({ data: user, tokens: await issueTokens({ sub: user.id, role: user.role }) });
}));

api.get("/referrals/me", authenticate, asyncRoute(async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.user!.sub }, select: { referralCode: true, referralRewards: { orderBy: { createdAt: "desc" }, select: { id: true, status: true, rewardMinor: true, qualifiedAt: true, rewardedAt: true, createdAt: true } } } });
  res.json({ data: user });
}));

api.get("/users/me", authenticate, asyncRoute(async (req, res) => {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: req.user!.sub },
    select: {
      id: true,
      phone: true,
      email: true,
      emailVerifiedAt: true,
      firstName: true,
      lastName: true,
      role: true,
      status: true,
      locale: true,
      createdAt: true
    }
  });
  res.json({ data: user });
}));

api.patch("/users/me", authenticate, asyncRoute(async (req, res) => {
  const input = z.object({
    firstName: z.string().trim().min(1).max(80).optional(),
    lastName: z.string().trim().min(1).max(80).optional(),
    email: z.email().nullable().optional(),
    locale: z.enum(["en", "fr"]).optional()
  }).refine((value) => Object.keys(value).length > 0, "At least one profile field is required").parse(req.body);
  const profileUpdate = {
    ...(input.firstName !== undefined ? { firstName: input.firstName } : {}),
    ...(input.lastName !== undefined ? { lastName: input.lastName } : {}),
    ...(input.locale !== undefined ? { locale: input.locale } : {}),
    ...(input.email !== undefined ? { email: input.email, emailVerifiedAt: null } : {})
  };
  const user = await prisma.$transaction(async (tx) => {
    await lockIdentity(tx, req.user!.sub);
    if (input.email !== undefined) {
      await tx.verificationToken.updateMany({ where: { userId: req.user!.sub, type: { in: ["EMAIL_VERIFY", "PASSWORD_RESET"] }, usedAt: null }, data: { usedAt: new Date() } });
    }
    return tx.user.update({
    where: { id: req.user!.sub },
    data: profileUpdate,
    select: {
      id: true,
      phone: true,
      email: true,
      emailVerifiedAt: true,
      firstName: true,
      lastName: true,
      role: true,
      status: true,
      locale: true
    }
  });
  });
  await writeAudit({ actorId: req.user!.sub, action: "PROFILE_UPDATED", entityType: "User", entityId: req.user!.sub, ipAddress: req.ip, metadata: { fields: Object.keys(input) } });
  res.json({ data: user });
}));

api.patch("/users/me/preferences", authenticate, asyncRoute(async (req, res) => {
  const locale = z.object({ locale: z.enum(["en", "fr"]) }).parse(req.body).locale;
  const user = await prisma.user.update({ where: { id: req.user!.sub }, data: { locale }, select: { locale: true } });
  res.json({ data: user });
}));

api.post("/auth/login", asyncRoute(async (req, res) => {
  const input = z.object({ phone: z.string(), password: z.string() }).parse(req.body);
  const identifier = input.phone.trim();
  let matchingUsers;
  if (identifier.includes("@")) {
    matchingUsers = await prisma.user.findMany({ where: { email: { equals: identifier, mode: "insensitive" } }, take: 2 });
  } else {
    let phoneCandidates: string[];
    try { phoneCandidates = liberianPhoneLookupCandidates(identifier); }
    catch { return res.status(401).json({ error: { code: "INVALID_CREDENTIALS", message: "Phone, email, or password is incorrect" } }); }
    matchingUsers = await prisma.user.findMany({ where: { phone: { in: phoneCandidates } }, take: 2 });
  }
  const user = await selectAuthenticatedIdentity(matchingUsers, input.password, verifyPassword);
  if (!user) {
    return res.status(401).json({ error: { code: "INVALID_CREDENTIALS", message: "Phone, email, or password is incorrect" } });
  }
  if (requiresMfa(user.role)) {
    const credential = await prisma.mfaCredential.findUnique({ where: { userId: user.id }, select: { verifiedAt: true } });
    const type = credential?.verifiedAt ? "MFA_LOGIN" : "MFA_ENROLL";
    const challengeToken = await createVerificationToken(user.id, type, user.securityVersion);
    if (type === "MFA_LOGIN") return res.json({ data: { id: user.id, role: user.role }, mfaRequired: true, challengeToken });
    return res.json({ data: { id: user.id, role: user.role }, mfaEnrollmentRequired: true, enrollmentToken: challengeToken });
  }
  res.json({ data: { id: user.id, role: user.role }, tokens: await issueTokens({ sub: user.id, role: user.role }, undefined, user.securityVersion) });
}));

api.post("/auth/refresh", asyncRoute(async (req, res) => {
  const token = z.object({ refreshToken: z.string().min(20) }).parse(req.body).refreshToken;
  try {
    res.json({ tokens: await rotateRefreshToken(token) });
  } catch {
    res.status(401).json({ error: { code: "INVALID_REFRESH_TOKEN", message: "Refresh token is invalid or expired" } });
  }
}));

api.post("/auth/logout", asyncRoute(async (req, res) => {
  const token = z.object({ refreshToken: z.string().min(20) }).parse(req.body).refreshToken;
  await revokeRefreshToken(token);
  res.status(204).send();
}));

const demoAccounts = {
  PASSENGER: "+231000000001",
  DRIVER: "+231000000002",
  ADMIN: "+231000000003",
  DISPATCHER: "+231000000004",
  FLEET_MANAGER: "+231000000005",
  BUSINESS_MANAGER: "+231000000006"
} as const;

api.post("/auth/demo-login", asyncRoute(async (req, res) => {
  if (!config.DEMO_MODE || config.NODE_ENV === "production") {
    return res.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found" } });
  }
  const role = z.enum(["PASSENGER", "DRIVER", "ADMIN", "DISPATCHER", "FLEET_MANAGER", "BUSINESS_MANAGER"]).parse(req.body?.role);
  const user = await prisma.user.findUnique({ where: { phone: demoAccounts[role] }, select: { id: true, role: true, firstName: true, lastName: true, status: true } });
  if (!user || user.role !== role || user.status !== "ACTIVE") {
    return res.status(503).json({ error: { code: "DEMO_ACCOUNT_UNAVAILABLE", message: "Run the demo seed before using one-click login" } });
  }
  await writeAudit({ actorId: user.id, action: "DEMO_LOGIN", entityType: "User", entityId: user.id, ipAddress: req.ip });
  res.json({ data: { id: user.id, role: user.role, firstName: user.firstName, lastName: user.lastName }, tokens: await issueTokens({ sub: user.id, role: user.role, mfa: requiresMfa(user.role) }) });
}));

api.get("/auth/sessions", authenticate, asyncRoute(async (req, res) => {
  const sessions = await prisma.refreshToken.findMany({ where: { userId: req.user!.sub, revokedAt: null, expiresAt: { gt: new Date() } }, select: { id: true, createdAt: true, expiresAt: true }, orderBy: { createdAt: "desc" } });
  res.json({ data: sessions });
}));

api.delete("/auth/sessions/:id", authenticate, asyncRoute(async (req, res) => {
  const revoked = await revokeSessionFamily(req.user!.sub, req.params.id);
  if (!revoked) return res.status(404).json({ error: { code: "SESSION_NOT_FOUND", message: "Session not found" } });
  await writeAudit({ actorId: req.user!.sub, action: "SESSION_REVOKED", entityType: "RefreshToken", entityId: req.params.id, ipAddress: req.ip });
  res.status(204).send();
}));

const tokenDigest = (value: string) => createHash("sha256").update(value).digest("hex");
async function createVerificationToken(userId: string, type: "EMAIL_VERIFY" | "PASSWORD_RESET" | "MFA_LOGIN" | "MFA_ENROLL", expectedVersion?: number) {
  const token = randomBytes(32).toString("hex");
  const issuedAt = new Date();
  await prisma.$transaction(async (tx) => {
    await lockIdentity(tx, userId);
    const current = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    if (current.status !== "ACTIVE" || (expectedVersion !== undefined && current.securityVersion !== expectedVersion)) throw Object.assign(new Error("Credentials changed"), { status: 401, code: "INVALID_TOKEN" });
    await tx.verificationToken.updateMany({
      where: { userId, type, usedAt: null },
      data: { usedAt: issuedAt }
    });
    await tx.verificationToken.create({
      data: { userId, type, tokenHash: tokenDigest(token), expiresAt: new Date(issuedAt.getTime() + (type === "PASSWORD_RESET" ? 3_600_000 : type.startsWith("MFA_") ? 300_000 : 86_400_000)) }
    });
  });
  return token;
}

function mfaKey() {
  if (!config.MFA_ENCRYPTION_KEY) throw Object.assign(new Error("MFA encryption is not configured"), { status: 503, code: "MFA_NOT_CONFIGURED" });
  return config.MFA_ENCRYPTION_KEY;
}

async function validMfaToken(token: string, type: "MFA_LOGIN" | "MFA_ENROLL") {
  const record = await prisma.verificationToken.findUnique({ where: { tokenHash: tokenDigest(token) }, include: { user: true } });
  return record && record.type === type && !record.usedAt && record.expiresAt > new Date() && record.user.status === "ACTIVE" && requiresMfa(record.user.role) ? record : null;
}

api.post("/auth/mfa/enrollment/start", asyncRoute(async (req, res) => {
  const enrollmentToken = z.object({ enrollmentToken: z.string().min(32) }).parse(req.body).enrollmentToken;
  const record = await validMfaToken(enrollmentToken, "MFA_ENROLL");
  if (!record) return res.status(401).json({ error: { code: "INVALID_MFA_ENROLLMENT", message: "MFA enrollment has expired. Sign in again." } });
  const secret = generateMfaSecret();
  const recoveryCodes = generateRecoveryCodes();
  await prisma.$transaction(async (tx) => {
    await lockIdentity(tx, record.userId);
    const current = await tx.verificationToken.findUniqueOrThrow({ where: { id: record.id } });
    const enrolled = await tx.mfaCredential.findUnique({ where: { userId: record.userId } });
    if (current.usedAt || current.expiresAt <= new Date() || enrolled?.verifiedAt) throw Object.assign(new Error("MFA enrollment is unavailable"), { status: 401, code: "INVALID_MFA_ENROLLMENT" });
    await tx.mfaCredential.upsert({
    where: { userId: record.userId },
    update: { encryptedSecret: encryptMfaSecret(secret, mfaKey()), recoveryCodeHashes: recoveryCodes.map(recoveryCodeHash), verifiedAt: null },
    create: { userId: record.userId, encryptedSecret: encryptMfaSecret(secret, mfaKey()), recoveryCodeHashes: recoveryCodes.map(recoveryCodeHash) }
  });
  });
  await writeAudit({ actorId: record.userId, action: "MFA_ENROLLMENT_STARTED", entityType: "User", entityId: record.userId, ipAddress: req.ip });
  res.setHeader("cache-control", "no-store");
  res.json({ data: { secret, provisioningUri: provisioningUri(secret, record.user.email ?? record.user.phone), recoveryCodes } });
}));

api.post("/auth/mfa/enrollment/confirm", asyncRoute(async (req, res) => {
  const input = z.object({ enrollmentToken: z.string().min(32), code: z.string().regex(/^\d{6}$/) }).parse(req.body);
  const record = await validMfaToken(input.enrollmentToken, "MFA_ENROLL");
  if (!record) return res.status(401).json({ error: { code: "INVALID_MFA_ENROLLMENT", message: "MFA enrollment has expired. Sign in again." } });
  const credential = await prisma.mfaCredential.findUnique({ where: { userId: record.userId } });
  if (!credential || !verifyTotp(decryptMfaSecret(credential.encryptedSecret, mfaKey()), input.code)) {
    return res.status(401).json({ error: { code: "INVALID_MFA_CODE", message: "The authenticator code is incorrect" } });
  }
  const tokens = await prisma.$transaction(async (tx) => {
    await lockIdentity(tx, record.userId);
    await consumeVerificationToken(tx, record.id, "MFA_ENROLL");
    const changed = await tx.mfaCredential.updateMany({ where: { id: credential.id, encryptedSecret: credential.encryptedSecret, verifiedAt: null }, data: { verifiedAt: new Date() } });
    if (changed.count !== 1) throw Object.assign(new Error("MFA enrollment changed"), { status: 401, code: "INVALID_MFA_ENROLLMENT" });
    await tx.refreshToken.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    return issueTokens({ sub: record.user.id, role: record.user.role, mfa: true }, tx, record.user.securityVersion);
  });
  await writeAudit({ actorId: record.userId, action: "MFA_ENABLED", entityType: "User", entityId: record.userId, ipAddress: req.ip });
  res.json({ data: { id: record.user.id, role: record.user.role }, tokens });
}));

api.post("/auth/mfa/challenge", asyncRoute(async (req, res) => {
  const input = z.object({ challengeToken: z.string().min(32), code: z.string().min(6).max(20) }).parse(req.body);
  const record = await validMfaToken(input.challengeToken, "MFA_LOGIN");
  if (!record) return res.status(401).json({ error: { code: "INVALID_MFA_CHALLENGE", message: "MFA challenge has expired. Sign in again." } });
  const credential = await prisma.mfaCredential.findUniqueOrThrow({ where: { userId: record.userId } });
  const hashes = z.array(z.string()).parse(credential.recoveryCodeHashes);
  const submittedRecoveryHash = recoveryCodeHash(input.code);
  const recoveryIndex = hashes.indexOf(submittedRecoveryHash);
  const valid = verifyTotp(decryptMfaSecret(credential.encryptedSecret, mfaKey()), input.code) || recoveryIndex >= 0;
  if (!valid) return res.status(401).json({ error: { code: "INVALID_MFA_CODE", message: "The authenticator or recovery code is incorrect" } });
  const tokens = await prisma.$transaction(async (tx) => {
    await lockIdentity(tx, record.userId);
    await consumeVerificationToken(tx, record.id, "MFA_LOGIN");
    const lockedCredential = await tx.mfaCredential.findUniqueOrThrow({ where: { id: credential.id } });
    if (!lockedCredential.verifiedAt || lockedCredential.encryptedSecret !== credential.encryptedSecret) throw Object.assign(new Error("MFA credential changed"), { status: 401, code: "INVALID_MFA_CODE" });
    if (recoveryIndex >= 0) {
      const current = await tx.mfaCredential.findUniqueOrThrow({ where: { id: credential.id } });
      const currentHashes = z.array(z.string()).parse(current.recoveryCodeHashes);
      const currentIndex = currentHashes.indexOf(submittedRecoveryHash);
      if (currentIndex < 0) throw Object.assign(new Error("Recovery code was already used"), { code: "INVALID_MFA_CODE" });
      await tx.mfaCredential.update({ where: { id: credential.id }, data: { recoveryCodeHashes: currentHashes.filter((_, index) => index !== currentIndex) } });
    }
    return issueTokens({ sub: record.user.id, role: record.user.role, mfa: true }, tx, record.user.securityVersion);
  });
  await writeAudit({ actorId: record.userId, action: recoveryIndex >= 0 ? "MFA_RECOVERY_LOGIN" : "MFA_LOGIN", entityType: "User", entityId: record.userId, ipAddress: req.ip });
  res.json({ data: { id: record.user.id, role: record.user.role }, tokens });
}));

api.get("/auth/mfa/status", authenticate, asyncRoute(async (req, res) => {
  const credential = await prisma.mfaCredential.findUnique({ where: { userId: req.user!.sub }, select: { verifiedAt: true, recoveryCodeHashes: true } });
  const hashes = credential ? z.array(z.string()).parse(credential.recoveryCodeHashes) : [];
  res.json({ data: { required: requiresMfa(req.user!.role), enabled: Boolean(credential?.verifiedAt), recoveryCodesRemaining: hashes.length } });
}));

api.post("/auth/mfa/recovery-codes", authenticate, asyncRoute(async (req, res) => {
  if (!requiresMfa(req.user!.role)) return res.status(403).json({ error: { code: "MFA_NOT_REQUIRED", message: "MFA recovery codes are available only to staff accounts" } });
  const code = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(req.body).code;
  const credential = await prisma.mfaCredential.findUnique({ where: { userId: req.user!.sub } });
  if (!credential?.verifiedAt || !verifyTotp(decryptMfaSecret(credential.encryptedSecret, mfaKey()), code)) {
    return res.status(401).json({ error: { code: "INVALID_MFA_CODE", message: "The authenticator code is incorrect" } });
  }
  const recoveryCodes = generateRecoveryCodes();
  await prisma.$transaction(async (tx) => {
    await lockIdentity(tx, req.user!.sub);
    const current = await tx.mfaCredential.findUniqueOrThrow({ where: { id: credential.id } });
    if (!current.verifiedAt || current.encryptedSecret !== credential.encryptedSecret) throw Object.assign(new Error("MFA credential changed"), { status: 401, code: "INVALID_MFA_CODE" });
    await tx.mfaCredential.update({ where: { id: credential.id }, data: { recoveryCodeHashes: recoveryCodes.map(recoveryCodeHash) } });
  });
  await writeAudit({ actorId: req.user!.sub, action: "MFA_RECOVERY_CODES_ROTATED", entityType: "User", entityId: req.user!.sub, ipAddress: req.ip });
  res.setHeader("cache-control", "no-store");
  res.json({ data: { recoveryCodes } });
}));

api.post("/auth/email-verification/request", authenticate, asyncRoute(async (req, res) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.sub } });
  if (!user.email) return res.status(422).json({ error: { code: "EMAIL_REQUIRED", message: "Add an email address first" } });
  const token = await createVerificationToken(user.id, "EMAIL_VERIFY");
  await queueNotification({ userId: user.id, channel: "EMAIL", template: "email-verification", title: "Verify your LibSwiftRide email", body: `Verification token: ${token}` });
  res.status(202).json({ data: { accepted: true } });
}));

api.post("/auth/email-verification/confirm", asyncRoute(async (req, res) => {
  const token = z.object({ token: z.string().min(32) }).parse(req.body).token;
  const record = await prisma.verificationToken.findUnique({ where: { tokenHash: tokenDigest(token) } });
  if (!record || record.type !== "EMAIL_VERIFY" || record.usedAt || record.expiresAt < new Date()) return res.status(400).json({ error: { code: "INVALID_TOKEN", message: "Verification token is invalid or expired" } });
  await prisma.$transaction(async (tx) => {
    await lockIdentity(tx, record.userId);
    await consumeVerificationToken(tx, record.id, "EMAIL_VERIFY");
    await tx.user.update({ where: { id: record.userId }, data: { emailVerifiedAt: new Date() } });
  });
  res.json({ data: { verified: true } });
}));

api.post("/auth/password-reset/request", asyncRoute(async (req, res) => {
  const email = z.object({ email: z.email() }).parse(req.body).email;
  const user = await prisma.user.findUnique({ where: { email } });
  if (user?.emailVerifiedAt && user.status === "ACTIVE") {
    await (async () => {
      const token = await createVerificationToken(user.id, "PASSWORD_RESET");
      await queueNotification({ userId: user.id, channel: "EMAIL", ...transactionalEmailContent({ template: "password-reset", token }) });
    })().catch(() => undefined);
  }
  res.status(202).json({ data: { accepted: true } });
}));

api.post("/auth/password-reset/confirm", asyncRoute(async (req, res) => {
  const input = z.object({ token: z.string().min(32), password: strongPasswordSchema }).parse(req.body);
  const record = await prisma.verificationToken.findUnique({ where: { tokenHash: tokenDigest(input.token) } });
  if (!record || record.type !== "PASSWORD_RESET" || record.usedAt || record.expiresAt < new Date()) return res.status(400).json({ error: { code: "INVALID_TOKEN", message: "Reset token is invalid or expired" } });
  const securityAlert = transactionalEmailContent({ template: "account-security-alert", event: "Your LibSwiftRide password was changed and all previous sessions were signed out." });
  const passwordHash = await hashPassword(input.password);
  await prisma.$transaction(async (tx) => {
    await lockIdentity(tx, record.userId);
    const user = await tx.user.findUniqueOrThrow({ where: { id: record.userId } });
    if (!user.emailVerifiedAt || user.status !== "ACTIVE") throw Object.assign(new Error("Recovery is unavailable"), { status: 400, code: "INVALID_TOKEN" });
    await consumeVerificationToken(tx, record.id, "PASSWORD_RESET");
    await tx.user.update({ where: { id: record.userId }, data: { passwordHash, securityVersion: { increment: 1 } } });
    await tx.verificationToken.updateMany({ where: { userId: record.userId, usedAt: null }, data: { usedAt: new Date() } });
    await tx.refreshToken.updateMany({ where: { userId: record.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.notification.create({ data: { userId: record.userId, channel: "EMAIL", ...securityAlert } });
  });
  res.json({ data: { reset: true } });
}));

const location = z.object({
  address: z.string().min(3).max(240),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180)
});
const quoteInput = z.object({ pickup: location, destination: location });
const rideType = z.literal("ECONOMY").default("ECONOMY");
const rideNotificationContent: Partial<Record<RideState, { title: string; body: string }>> = {
  DRIVER_ARRIVING: { title: "Driver on the way", body: "Your driver is travelling to the pickup location." },
  DRIVER_ARRIVED: { title: "Driver arrived", body: "Your driver has arrived at the pickup location." },
  PASSENGER_BOARDED: { title: "Passenger aboard", body: "The passenger confirmed that they are in the vehicle." },
  IN_PROGRESS: { title: "Trip started", body: "Your LibSwiftRide trip is now in progress." },
  COMPLETED: { title: "Trip completed", body: "Your trip is complete. Your receipt is ready." },
  CANCELLED: { title: "Ride cancelled", body: "This ride has been cancelled. Open LibSwiftRide for details." }
};

async function ratingSummary(subjectId: string) {
  const rating = await prisma.rating.aggregate({ where: { subjectId, status: { in: ["PENDING", "PUBLISHED"] } }, _avg: { score: true }, _count: true });
  return { average: rating._avg?.score ?? null, count: rating._count };
}
const mobileMoneyMethod = z.enum(["ORANGE_MONEY", "MTN_MOMO"]);
const addressLookupLimit = rateLimit({ windowMs: 60_000, limit: 60, keyGenerator: (req) => req.user!.sub,
  handler: (_req, res) => res.status(429).json({ error: { code: "ADDRESS_SEARCH_RATE_LIMIT", message: "Please wait before searching again." } }) });
// POST keeps searches and precise GPS coordinates out of request URLs/access logs.
api.post("/locations/search", authenticate, authorize("PASSENGER"), addressLookupLimit, asyncRoute(async (req, res) => {
  const input = z.object({ query: addressQuery }).parse(req.body);
  res.setHeader("cache-control", "private, no-store");
  try { res.json({ data: await geocode(input) }); }
  catch (error) {
    if (!(error instanceof GeocodingError)) throw error;
    res.status(503).json({ error: { code: "GEOCODING_UNAVAILABLE", message: error.message } });
  }
}));
api.post("/locations/reverse", authenticate, authorize("PASSENGER"), addressLookupLimit, asyncRoute(async (req, res) => {
  const input = gpsQuery.parse(req.body);
  res.setHeader("cache-control", "private, no-store");
  try { res.json({ data: (await geocode(input))[0] ?? null }); }
  catch (error) {
    if (!(error instanceof GeocodingError)) throw error;
    res.status(503).json({ error: { code: "GEOCODING_UNAVAILABLE", message: error.message } });
  }
}));
async function currentDemandMultiplier(pickup?: { latitude: number; longitude: number }) {
  if (!config.SURGE_PRICING_ENABLED) return economyTariff.defaultMultiplier;
  const [searchingRides, availableDrivers, zones] = await Promise.all([
    prisma.ride.count({ where: { status: "SEARCHING" } }),
    prisma.driver.count({ where: { status: "AVAILABLE", verifiedAt: { not: null } } }),
    pickup ? prisma.geofenceZone.findMany({ where: { active: true }, select: { centerLatitude: true, centerLongitude: true, radiusM: true, multiplierBps: true } }) : Promise.resolve([])
  ]);
  return effectiveSurgeMultiplier(config.SURGE_PRICING_ENABLED, demandMultiplierFor(searchingRides, availableDrivers), pickup ? zoneMultiplierFor(pickup, zones.map((zone) => ({ ...zone, centerLatitude: Number(zone.centerLatitude), centerLongitude: Number(zone.centerLongitude) }))) : 1);
}

api.get("/payments/mobile-money/:method/display", authenticate, authorize("PASSENGER"), asyncRoute(async (req, res) => {
  if (!config.PAYMENTS_ENABLED) return res.status(422).json({ error: { code: "PAYMENT_METHOD_DISABLED", message: "Pay the driver in cash on arrival at your destination" } });
  const method = mobileMoneyMethod.parse(req.params.method);
  const paymentNumber = mobileMoneyDisplayNumber(method);
  if (!paymentNumber) {
    return res.status(503).json({ error: { code: "PAYMENT_DESTINATION_UNAVAILABLE", message: "This Mobile Money destination is not configured" } });
  }
  res.setHeader("cache-control", "private, no-store");
  res.json({ data: { method, paymentNumber } });
}));

api.post("/rides/quote", authenticate, authorize("PASSENGER"), asyncRoute(async (req, res) => {
  const input = quoteInput.extend({ promoCode: z.string().optional(), rideType }).parse(req.body);
  const promo = input.promoCode ? await prisma.promoCode.findFirst({ where: { code: input.promoCode.toUpperCase(), active: true, startsAt: { lte: new Date() }, expiresAt: { gte: new Date() } } }) : null;
  try {
    const route = await calculateRoadRoute(input.pickup, input.destination, undefined, { requestId: req.id });
    const fare = calculateFare({ distanceM: route.distanceM, durationSec: route.durationSec, demandMultiplier: await currentDemandMultiplier(input.pickup), ...(promo ? { promo } : {}) });
    res.json({ data: { ...fare, rideType: input.rideType, route: { geometry: route.geometry } } });
  } catch (error) {
    if (!(error instanceof RoutingError)) throw error;
    res.status(error.httpStatus).json({ error: { code: error.code, message: error.message } });
  }
}));

api.post("/rides", authenticate, authorize("PASSENGER"), asyncRoute(async (req, res) => {
  const input = quoteInput.extend({
    rideType,
    paymentMethod: z.enum(["CASH", "ORANGE_MONEY", "MTN_MOMO", "STRIPE", "WALLET"]).default("CASH"),
    promoCode: z.string().optional(),
    scheduledFor: z.coerce.date().optional(),
    corporateEmployeeId: z.uuid().optional(),
    ridePassId: z.uuid().optional(),
    airport: z.object({
      airportCode: z.string().trim().min(3).max(8).transform((value) => value.toUpperCase()),
      flightNumber: z.string().trim().min(2).max(20),
      terminal: z.string().trim().max(40).optional(),
      arrivalAt: z.coerce.date(),
      meetAndGreet: z.boolean().default(false)
    }).optional()
  }).parse(req.body);
  if (!config.PAYMENTS_ENABLED && input.paymentMethod !== "CASH") return res.status(422).json({ error: { code: "PAYMENT_METHOD_DISABLED", message: "Only cash on arrival at your destination is available" } });
  if (input.scheduledFor && !validateRideSchedule(input.scheduledFor)) {
    return res.status(422).json({ error: { code: "INVALID_SCHEDULE", message: "Scheduled rides must be 15 minutes to 30 days in advance" } });
  }
  const idempotencyKey = z.string().min(8).parse(req.header("idempotency-key"));
  const replay = await prisma.ride.findUnique({ where: { passengerId_idempotencyKey: { passengerId: req.user!.sub, idempotencyKey } } });
  if (replay) return res.json({ data: replay });
  let roadRoute: Awaited<ReturnType<typeof calculateRoadRoute>>;
  try {
    roadRoute = await calculateRoadRoute(input.pickup, input.destination);
  } catch (error) {
    if (!(error instanceof RoutingError)) throw error;
    const status = error.code === "ROUTING_NETWORK_FAILURE" ? 503 : 422;
    return res.status(status).json({ error: { code: error.code, message: error.message } });
  }
  const [passenger, corporateEmployee, ridePass, recentRides, failedPayments] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { id: req.user!.sub }, select: { createdAt: true, email: true } }),
    input.corporateEmployeeId ? prisma.corporateEmployee.findFirst({ where: { id: input.corporateEmployeeId, userId: req.user!.sub, active: true, account: { active: true } }, include: { account: true } }) : null,
    input.ridePassId ? prisma.ridePass.findFirst({ where: { id: input.ridePassId, userId: req.user!.sub, status: "ACTIVE", expiresAt: { gt: new Date() }, ridesRemaining: { gt: 0 } } }) : null,
    prisma.ride.count({ where: { passengerId: req.user!.sub, requestedAt: { gte: new Date(Date.now() - 3_600_000) } } }),
    prisma.payment.count({ where: { ride: { passengerId: req.user!.sub }, status: "FAILED", createdAt: { gte: new Date(Date.now() - 86_400_000) } } })
  ]);
  if (input.corporateEmployeeId && !corporateEmployee) return res.status(403).json({ error: { code: "CORPORATE_ACCOUNT_DENIED", message: "Corporate ride access is unavailable" } });
  if (input.ridePassId && !ridePass) return res.status(422).json({ error: { code: "RIDE_PASS_UNAVAILABLE", message: "Ride pass is inactive, expired, or has no credits" } });
  const riskScore = fraudScore({ bookingsLastHour: recentRides, failedPaymentsLastDay: failedPayments, accountAgeHours: Math.floor((Date.now() - passenger.createdAt.getTime()) / 3_600_000), promoAttemptsLastHour: input.promoCode ? 1 : 0 });
  const riskAction = fraudAction(riskScore);
  if (riskAction !== "ALLOW") {
    await prisma.fraudSignal.create({ data: { userId: req.user!.sub, entityType: "RideBooking", rule: "BOOKING_VELOCITY", score: riskScore, action: riskAction, metadata: { recentRides, failedPayments } } });
    if (riskAction === "BLOCK") return res.status(429).json({ error: { code: "BOOKING_REVIEW_REQUIRED", message: "This booking cannot be processed automatically" } });
  }
  const promoCandidate = input.promoCode ? await prisma.promoCode.findFirst({ where: { code: input.promoCode.toUpperCase(), active: true, startsAt: { lte: new Date() }, expiresAt: { gte: new Date() } }, include: { campaign: true } }) : null;
  let promo = promoCandidate &&
    (promoCandidate.maxUses == null || promoCandidate.uses < promoCandidate.maxUses) &&
    (!promoCandidate.campaign || (promoCandidate.campaign.active && promoCandidate.campaign.startsAt <= new Date() && promoCandidate.campaign.endsAt >= new Date() && promoCandidate.campaign.spentMinor < promoCandidate.campaign.budgetMinor))
    ? promoCandidate : null;
  const demandMultiplier = await currentDemandMultiplier(input.pickup);
  let { subtotalMinor: _subtotalMinor, ...pricing } = calculateFare({ distanceM: roadRoute.distanceM, durationSec: roadRoute.durationSec, demandMultiplier, ...(promo ? { promo } : {}) });
  if (promo?.campaign && promo.campaign.spentMinor + pricing.discountMinor > promo.campaign.budgetMinor) {
    promo = null;
    ({ subtotalMinor: _subtotalMinor, ...pricing } = calculateFare({ distanceM: roadRoute.distanceM, durationSec: roadRoute.durationSec, demandMultiplier }));
  }
  if (corporateEmployee) {
    const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    const [employeeSpend, accountSpend] = await Promise.all([
      prisma.ride.aggregate({ where: { corporateEmployeeId: corporateEmployee.id, requestedAt: { gte: monthStart }, status: { not: "CANCELLED" } }, _sum: { fareMinor: true } }),
      prisma.ride.aggregate({ where: { corporateEmployee: { accountId: corporateEmployee.accountId }, requestedAt: { gte: monthStart }, status: { not: "CANCELLED" } }, _sum: { fareMinor: true } })
    ]);
    if ((employeeSpend._sum.fareMinor ?? 0) + pricing.fareMinor > corporateEmployee.monthlyLimitMinor || (accountSpend._sum.fareMinor ?? 0) + pricing.fareMinor > corporateEmployee.account.monthlyBudgetMinor) {
      return res.status(422).json({ error: { code: "CORPORATE_BUDGET_EXCEEDED", message: "This ride exceeds the available corporate travel budget" } });
    }
  }
  const ride = await prisma.$transaction(async (tx) => {
    if (ridePass) {
      const claimed = await tx.ridePass.updateMany({ where: { id: ridePass.id, userId: req.user!.sub, status: "ACTIVE", expiresAt: { gt: new Date() }, ridesRemaining: { gt: 0 } }, data: { ridesRemaining: { decrement: 1 } } });
      if (!claimed.count) throw new Error("Ride pass credit is no longer available");
    }
    const created = await tx.ride.create({ data: {
        passengerId: req.user!.sub, idempotencyKey, status: input.scheduledFor ? "REQUESTED" : "SEARCHING",
        serviceType: input.airport ? "AIRPORT" : corporateEmployee ? "CORPORATE" : "RIDE",
        pickupAddress: input.pickup.address, pickupLatitude: input.pickup.latitude, pickupLongitude: input.pickup.longitude,
        destinationAddress: input.destination.address, destinationLatitude: input.destination.latitude,
        destinationLongitude: input.destination.longitude, paymentMethod: input.paymentMethod,
        ...(promo ? { promoCodeId: promo.id } : {}), ...(corporateEmployee ? { corporateEmployeeId: corporateEmployee.id } : {}),
        ...(ridePass ? { ridePassId: ridePass.id } : {}), ...pricing,
        ...(input.scheduledFor ? { scheduledFor: input.scheduledFor } : {}),
        events: { create: { type: input.scheduledFor ? "RIDE_SCHEDULED" : "RIDE_REQUESTED", actorId: req.user!.sub } }
      } });
    if (input.airport) {
      const { terminal, ...airport } = input.airport;
      await tx.airportPickup.create({ data: { rideId: created.id, ...airport, ...(terminal ? { terminal } : {}) } });
    }
    if (promo) {
      await tx.promoCode.update({ where: { id: promo.id }, data: { uses: { increment: 1 } } });
      if (promo.campaignId) await tx.couponCampaign.update({ where: { id: promo.campaignId }, data: { spentMinor: { increment: pricing.discountMinor } } });
    }
    return created;
  });
  if (passenger.email) await queueNotification({ userId: ride.passengerId, channel: "EMAIL", ...transactionalEmailContent({ template: "ride-booking-confirmation", rideReference: `LSR-${ride.id.slice(0, 8).toUpperCase()}`, pickup: ride.pickupAddress, destination: ride.destinationAddress, ...(ride.scheduledFor ? { scheduledFor: ride.scheduledFor.toISOString() } : {}) }) });
  if (!input.scheduledFor) void matchDriver(ride.id).catch((error) => logger.error({ err: error, rideId: ride.id }, "automatic matching failed"));
  res.status(201).json({ data: ride });
}));

api.get("/rides", authenticate, asyncRoute(async (req, res) => {
  const limit = z.coerce.number().int().min(1).max(100).default(25).parse(req.query.limit);
  const cursor = z.string().uuid().optional().parse(req.query.cursor);
  const status = z.enum(["REQUESTED", "SEARCHING", "DRIVER_ASSIGNED", "DRIVER_ARRIVING", "DRIVER_ARRIVED", "PASSENGER_BOARDED", "IN_PROGRESS", "COMPLETED", "CANCELLED"]).optional().parse(req.query.status);
  const driver = req.user!.role === "DRIVER" ? await prisma.driver.findUnique({ where: { userId: req.user!.sub } }) : null;
  if (req.user!.role !== "PASSENGER" && !driver && !["ADMIN", "SUPPORT"].includes(req.user!.role)) {
    return res.status(403).json({ error: { code: "FORBIDDEN", message: "Ride history is unavailable for this role" } });
  }
  const participantWhere = req.user!.role === "PASSENGER" ? { passengerId: req.user!.sub } : driver ? { driverId: driver.id } : {};
  const rides = await prisma.ride.findMany({
    where: { ...participantWhere, ...(status ? { status } : {}) },
    orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    include: { driver: { include: { user: { select: { id: true, firstName: true, lastName: true } }, vehicle: true } }, payment: true, ratings: true }
  });
  const hasMore = rides.length > limit;
  const page = hasMore ? rides.slice(0, limit) : rides;
  const driverUserIds = [...new Set(page.flatMap((ride) => ride.driver ? [ride.driver.userId] : []))];
  const summaries = new Map(await Promise.all(driverUserIds.map(async (userId) => [userId, await ratingSummary(userId)] as const)));
  const data = page.map((ride) => ({ ...publicRide(ride), driver: ride.driver ? { ...publicDriver(ride.driver), rating: summaries.get(ride.driver.userId) ?? { average: null, count: 0 } } : null }));
  res.json({ data, meta: { hasMore, nextCursor: hasMore ? page.at(-1)?.id ?? null : null } });
}));

api.get("/promos/active", authenticate, authorize("PASSENGER"), asyncRoute(async (_req, res) => {
  const now = new Date();
  const promos = await prisma.promoCode.findMany({
    where: {
      active: true,
      startsAt: { lte: now },
      expiresAt: { gte: now },
      OR: [{ maxUses: null }, { uses: { lt: prisma.promoCode.fields.maxUses } }],
      AND: [{ OR: [{ campaignId: null }, { campaign: { is: { active: true, startsAt: { lte: now }, endsAt: { gte: now } } } }] }]
    },
    select: { code: true, description: true, percentageOff: true, amountOffMinor: true, maxDiscountMinor: true, minimumFareMinor: true, expiresAt: true, campaign: { select: { budgetMinor: true, spentMinor: true } } },
    orderBy: [{ percentageOff: "desc" }, { expiresAt: "asc" }],
    take: 5
  });
  const data = promos.filter((promo) => !promo.campaign || promo.campaign.spentMinor < promo.campaign.budgetMinor).map(({ campaign: _campaign, ...promo }) => promo);
  res.json({ data });
}));

api.post("/promos/validate", authenticate, authorize("PASSENGER"), asyncRoute(async (req, res) => {
  const input = z.object({ code: z.string().trim().min(3).max(30), fareMinor: z.number().int().positive() }).parse(req.body);
  const promo = await prisma.promoCode.findFirst({
    where: { code: input.code.toUpperCase(), active: true, startsAt: { lte: new Date() }, expiresAt: { gte: new Date() } }
  });
  if (!promo || (promo.maxUses != null && promo.uses >= promo.maxUses) || input.fareMinor < promo.minimumFareMinor) {
    return res.status(404).json({ error: { code: "PROMO_NOT_AVAILABLE", message: "This promotion is invalid or unavailable" } });
  }
  const discountMinor = calculatePromoDiscount(input.fareMinor, promo);
  res.json({ data: { code: promo.code, description: promo.description, eligible: true, discountMinor } });
}));

api.get("/rides/:id", authenticate, asyncRoute(async (req, res) => {
  const ride = await prisma.ride.findUnique({ where: { id: req.params.id }, include: { passenger: { select: { id: true, firstName: true, lastName: true, phone: true, profilePhoto: { select: { id: true } } } }, driver: { include: { user: { select: { id: true, firstName: true, lastName: true, phone: true, profilePhoto: { select: { id: true } } } }, vehicle: true } }, payment: true } });
  if (!ride) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Ride not found" } });
  const ownsRide = ride.passengerId === req.user!.sub || ride.driver?.userId === req.user!.sub;
  if (!ownsRide && !["ADMIN", "SUPPORT"].includes(req.user!.role)) return res.status(403).json({ error: { code: "FORBIDDEN", message: "Ride access denied" } });
  const shareContact = canShareRideContact(ride, req.user!.sub);
  const driverRating = ride.driver ? await ratingSummary(ride.driver.userId) : null;
  const { passenger, ...rideWithoutPassenger } = ride;
  const rideData = publicRide(rideWithoutPassenger);
  const driver = ride.driver ? { ...publicDriver(ride.driver), user: { id: ride.driver.user.id, firstName: ride.driver.user.firstName, lastName: ride.driver.user.lastName, ...(shareContact && ride.passengerId === req.user!.sub ? { phone: ride.driver.user.phone, photoAvailable: Boolean(ride.driver.user.profilePhoto), photoUrl: `/rides/${ride.id}/peer-photo` } : {}) }, rating: driverRating } : null;
  const passengerContact = shareContact && ride.driver?.userId === req.user!.sub ? { id: passenger.id, firstName: passenger.firstName, lastName: passenger.lastName, phone: passenger.phone, photoAvailable: Boolean(passenger.profilePhoto), photoUrl: `/rides/${ride.id}/peer-photo` } : undefined;
  res.setHeader("cache-control", "private, no-store");
  res.json({ data: { ...rideData, driver, ...(passengerContact ? { passenger: passengerContact } : {}) } });
}));

api.get("/rides/:id/peer-photo", authenticate, asyncRoute(async (req, res) => {
  const ride = await prisma.ride.findUnique({ where: { id: req.params.id }, include: { driver: { select: { userId: true } } } });
  if (!ride || !canShareRideContact(ride, req.user!.sub)) return res.status(404).json({ error: { code: "PROFILE_PHOTO_NOT_FOUND", message: "Profile photo is unavailable" } });
  const peerId = ride.passengerId === req.user!.sub ? ride.driver!.userId : ride.passengerId;
  const photo = await prisma.profilePhoto.findUnique({ where: { userId: peerId } });
  if (!photo) return res.status(404).json({ error: { code: "PROFILE_PHOTO_NOT_FOUND", message: "Profile photo is unavailable" } });
  res.setHeader("content-type", photo.mimeType);
  res.setHeader("cache-control", "private, no-store");
  res.send(Buffer.from(photo.bytes));
}));

api.get("/rides/:id/receipt", authenticate, asyncRoute(async (req, res) => {
  const ride = await prisma.ride.findUnique({ where: { id: req.params.id }, include: { driver: { include: { user: { select: { firstName: true, lastName: true } }, vehicle: { select: { make: true, model: true, plateNumber: true } } } }, payment: true, refunds: { where: { status: "COMPLETED" }, select: { amountMinor: true } }, promoCode: { select: { code: true } } } });
  if (!ride || ride.status !== "COMPLETED") return res.status(404).json({ error: { code: "RECEIPT_NOT_FOUND", message: "Completed ride receipt not found" } });
  const participant = ride.passengerId === req.user!.sub || ride.driver?.userId === req.user!.sub;
  if (!participant && !["ADMIN", "SUPPORT"].includes(req.user!.role)) return res.status(403).json({ error: { code: "FORBIDDEN", message: "Receipt access denied" } });
  res.json({ data: {
    receiptNumber: `LSR-${ride.id.slice(0, 8).toUpperCase()}`, rideId: ride.id, completedAt: ride.completedAt,
    route: { pickup: ride.pickupAddress, destination: ride.destinationAddress },
    fare: { subtotalMinor: ride.fareMinor + ride.discountMinor, baseFareMinor: ride.baseFareMinor, dynamicMultiplierBps: ride.dynamicMultiplierBps, waitingTimeSec: ride.waitingTimeSec, waitingFeeMinor: ride.waitingFeeMinor, tollMinor: ride.tollMinor, discountMinor: ride.discountMinor, totalMinor: ride.fareMinor, refundedMinor: ride.refunds.reduce((sum, refund) => sum + refund.amountMinor, 0), driverEarningsMinor: ride.driverEarningsMinor, companyCommissionMinor: ride.companyCommissionMinor, currency: ride.currency },
    payment: ride.payment ? { method: ride.payment.method, status: ride.payment.status } : { method: ride.paymentMethod, status: ride.paymentMethod === "CASH" ? "AUTHORIZED" : "PENDING" },
    promoCode: ride.promoCode?.code ?? null, driver: ride.driver ? { name: `${ride.driver.user.firstName} ${ride.driver.user.lastName}`, vehicle: ride.driver.vehicle } : null
  } });
}));

api.get("/rides/:id/receipt.pdf", authenticate, asyncRoute(async (req, res) => {
  const ride = await prisma.ride.findUnique({ where: { id: req.params.id }, include: { driver: { include: { user: { select: { firstName: true, lastName: true } }, vehicle: { select: { make: true, model: true, plateNumber: true } } } }, payment: true, promoCode: { select: { code: true } } } });
  if (!ride || ride.status !== "COMPLETED") return res.status(404).json({ error: { code: "RECEIPT_NOT_FOUND", message: "Completed ride receipt not found" } });
  const participant = ride.passengerId === req.user!.sub || ride.driver?.userId === req.user!.sub;
  if (!participant && !["ADMIN", "SUPPORT"].includes(req.user!.role)) return res.status(403).json({ error: { code: "FORBIDDEN", message: "Receipt access denied" } });
  const receiptNumber = `LSR-${ride.id.slice(0, 8).toUpperCase()}`;
  const pdf = createReceiptPdf([
    "LibSwiftRide trip receipt", `Receipt: ${receiptNumber}`, `Completed: ${ride.completedAt?.toISOString() ?? ""}`,
    `Route: ${ride.pickupAddress} to ${ride.destinationAddress}`, `Base fare: ${(ride.baseFareMinor / 100).toFixed(2)} ${ride.currency}`,
    `Waiting fee: ${(ride.waitingFeeMinor / 100).toFixed(2)} ${ride.currency}`, `Tolls: ${(ride.tollMinor / 100).toFixed(2)} ${ride.currency}`,
    `Discount: ${(ride.discountMinor / 100).toFixed(2)} ${ride.currency}`, `Total: ${(ride.fareMinor / 100).toFixed(2)} ${ride.currency}`,
    `Payment: ${ride.payment?.method ?? ride.paymentMethod} (${ride.payment?.status ?? "PENDING"})`,
    `Driver: ${ride.driver ? `${ride.driver.user.firstName} ${ride.driver.user.lastName}` : "Unassigned"}`, `Vehicle: ${ride.driver?.vehicle ? `${ride.driver.vehicle.make} ${ride.driver.vehicle.model} (${ride.driver.vehicle.plateNumber})` : "Not assigned"}`,
    `Driver allocation: ${(ride.driverEarningsMinor / 100).toFixed(2)} ${ride.currency}`, `Platform commission: ${(ride.companyCommissionMinor / 100).toFixed(2)} ${ride.currency}`, `Promo: ${ride.promoCode?.code ?? "None"}`
  ]);
  res.setHeader("content-type", "application/pdf");
  res.setHeader("content-disposition", `attachment; filename="${receiptNumber}.pdf"`);
  res.setHeader("cache-control", "private, no-store");
  res.send(pdf);
}));

api.get("/rides/:id/chat", authenticate, asyncRoute(async (req, res) => {
  const ride = await prisma.ride.findUnique({ where: { id: req.params.id }, include: { driver: true } });
  if (!ride || (ride.passengerId !== req.user!.sub && ride.driver?.userId !== req.user!.sub)) return res.status(404).json({ error: { code: "CHAT_NOT_FOUND", message: "Ride chat not found" } });
  const messages = await prisma.chatMessage.findMany({ where: { rideId: ride.id }, select: { id: true, senderId: true, content: true, readAt: true, createdAt: true }, orderBy: { createdAt: "asc" }, take: 500 });
  await prisma.chatMessage.updateMany({ where: { rideId: ride.id, senderId: { not: req.user!.sub }, readAt: null }, data: { readAt: new Date() } });
  res.json({ data: messages });
}));

api.post("/rides/:id/transitions", authenticate, authorize("PASSENGER", "DRIVER", "ADMIN", "SUPPORT"), asyncRoute(async (req, res) => {
  const input = z.object({
    status: z.enum(["SEARCHING", "DRIVER_ARRIVING", "DRIVER_ARRIVED", "PASSENGER_BOARDED", "IN_PROGRESS", "COMPLETED", "CANCELLED"]),
    cancellationReason: z.string().trim().min(3).max(240).optional(),
    waitingTimeSec: z.number().int().min(0).max(86_400).optional(),
    tollMinor: z.number().int().min(0).max(10_000_000).optional()
  }).refine((value) => value.status !== "CANCELLED" || Boolean(value.cancellationReason), "Cancellation reason is required").parse(req.body);
  const { status } = input;
  const ride = await prisma.ride.findUnique({ where: { id: req.params.id }, include: { passenger: { select: { email: true } }, driver: true, payment: true, promoCode: true } });
  if (!ride) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Ride not found" } });
  const participant = ride.passengerId === req.user!.sub || ride.driver?.userId === req.user!.sub;
  if (!participant && !["ADMIN", "SUPPORT"].includes(req.user!.role)) return res.status(403).json({ error: { code: "FORBIDDEN", message: "Ride access denied" } });
  assertTransition(ride.status as RideState, status);
  const driverAction = ["DRIVER_ARRIVING", "DRIVER_ARRIVED", "IN_PROGRESS", "COMPLETED"].includes(status);
  if (req.user!.role !== "ADMIN" && ((input.tollMinor !== undefined && input.tollMinor !== ride.tollMinor) || (input.waitingTimeSec !== undefined && input.waitingTimeSec !== ride.waitingTimeSec))) return res.status(403).json({ error: { code: "FARE_ADJUSTMENT_FORBIDDEN", message: "Fare adjustments require administrator review" } });
  if (driverAction && ride.driver?.userId !== req.user!.sub && req.user!.role !== "ADMIN") return res.status(403).json({ error: { code: "DRIVER_REQUIRED", message: "Only the assigned driver can perform this transition" } });
  if (status === "PASSENGER_BOARDED" && ride.passengerId !== req.user!.sub && req.user!.role !== "ADMIN") return res.status(403).json({ error: { code: "PASSENGER_REQUIRED", message: "Only the passenger can confirm boarding" } });
  if (status === "COMPLETED" && ride.paymentMethod !== "CASH" && !config.PAYMENTS_ENABLED) return res.status(503).json({ error: { code: "PAYMENTS_DISABLED", message: "Electronic settlement is disabled pending provider certification" } });
  if (status === "COMPLETED" && ride.paymentMethod !== "CASH" && ride.payment?.status !== "CAPTURED") return res.status(409).json({ error: { code: "PAYMENT_NOT_CONFIRMED", message: "Electronic payment must be confirmed before completion" } });
  const finalPricing = status === "COMPLETED" ? (() => {
    const { subtotalMinor: _subtotalMinor, ...persistedPricing } = calculateFare({
      distanceM: ride.estimatedDistanceM, durationSec: ride.estimatedDurationSec,
      demandMultiplier: ride.dynamicMultiplierBps / 10_000,
      waitingTimeSec: input.waitingTimeSec ?? ride.waitingTimeSec, tollMinor: input.tollMinor ?? ride.tollMinor,
      ...(ride.promoCode ? { promo: ride.promoCode } : {})
    }, tariffForBookedRide(ride.baseFareMinor));
    return persistedPricing;
  })() : null;
  if (status === "COMPLETED" && ride.paymentMethod !== "CASH" && ride.payment?.amountMinor !== finalPricing!.fareMinor) {
    return res.status(409).json({ error: { code: "PAYMENT_AMOUNT_MISMATCH", message: "Confirm the adjusted fare before completing the ride" } });
  }
  const updated = await prisma.$transaction(async (tx) => {
    // Serialize first-ride qualification, even when two trips finish concurrently.
    await lockIdentity(tx, ride.passengerId);
    const now = new Date();
    if (status === "COMPLETED" && ride.paymentMethod !== "CASH") {
      const paid = await tx.payment.findUnique({ where: { rideId: ride.id } });
      if (!paid || paid.status !== "CAPTURED" || paid.method !== ride.paymentMethod || paid.currency !== ride.currency || paid.amountMinor !== finalPricing!.fareMinor) throw Object.assign(new Error("Payment changed before settlement"), { code: "PAYMENT_CONFLICT" });
    }
    const result = await tx.ride.update({ where: { id: ride.id, status: ride.status }, data: {
      status,
      ...(status === "DRIVER_ARRIVING" ? { acceptedAt: now } : {}),
      ...(status === "DRIVER_ARRIVED" ? { arrivedAt: now } : {}),
      ...(status === "PASSENGER_BOARDED" ? { boardedAt: now } : {}),
      ...(status === "IN_PROGRESS" ? { startedAt: now } : {}),
      ...(status === "COMPLETED" ? { completedAt: now, ...finalPricing } : {}),
      ...(status === "CANCELLED" ? { cancelledAt: now, cancellationReason: input.cancellationReason! } : {}),
      ...(status === "SEARCHING" ? { driverId: null } : {})
    } });
    await tx.rideEvent.create({ data: { rideId: ride.id, type: `RIDE_${status}`, actorId: req.user!.sub, ...(status === "CANCELLED" ? { metadata: { reason: input.cancellationReason } } : {}) } });
    if (ride.driverId && ["COMPLETED", "CANCELLED", "SEARCHING"].includes(status)) {
      await tx.driver.updateMany({ where: { id: ride.driverId, status: "ON_TRIP", ...eligibleDriverWhere(now) }, data: { status: "AVAILABLE" } });
      await tx.driver.updateMany({ where: { id: ride.driverId, status: "ON_TRIP" }, data: { status: "OFFLINE" } });
      if (status !== "COMPLETED") await tx.rideOffer.updateMany({ where: { rideId: ride.id, driverId: ride.driverId, status: "OFFERED" }, data: { status: "REJECTED", respondedAt: now } });
    }
    if (status === "COMPLETED" && ride.driver) {
      const earningsMinor = finalPricing!.driverEarningsMinor;
      if (ride.paymentMethod === "CASH") {
        await tx.$queryRaw`SELECT id FROM "Payment" WHERE "rideId" = ${ride.id} FOR UPDATE`;
        const existingPayment = await tx.payment.findUnique({ where: { rideId: ride.id } });
        if (existingPayment && (existingPayment.method !== "CASH" || existingPayment.provider !== "CASH" || existingPayment.currency !== ride.currency || !["PENDING", "CAPTURED"].includes(existingPayment.status) || (existingPayment.status === "CAPTURED" && existingPayment.amountMinor !== finalPricing!.fareMinor))) throw new SecurityOperationError(409, "PAYMENT_CONFLICT", "Existing payment cannot be captured as this cash settlement");
        await tx.payment.upsert({ where: { rideId: ride.id }, update: { amountMinor: finalPricing!.fareMinor, status: "CAPTURED", capturedAt: now }, create: { rideId: ride.id, provider: "CASH", providerRef: `cash:${ride.id}`, idempotencyKey: `cash:${ride.id}`, amountMinor: finalPricing!.fareMinor, currency: ride.currency, method: "CASH", status: "CAPTURED", capturedAt: now } });
      }
      const wallet = await tx.wallet.upsert({ where: { userId: ride.driver.userId }, update: {}, create: { userId: ride.driver.userId } });
      if (wallet.currency !== ride.currency) throw new SecurityOperationError(409, "CURRENCY_MISMATCH", "Ride and driver wallet currencies must match");
      await postRideSettlement(tx, { rideId: ride.id, driverUserId: ride.driver.userId, actorId: req.user!.sub, currency: ride.currency, cash: ride.paymentMethod === "CASH", fareMinor: finalPricing!.fareMinor, driverMinor: earningsMinor, companyMinor: finalPricing!.companyCommissionMinor });
      const settlement = rideWalletSettlement(ride.paymentMethod, finalPricing!.fareMinor, earningsMinor);
      if (settlement.amountMinor > 0) {
        const settledWallet = await tx.wallet.update({ where: { id: wallet.id }, data: { balanceMinor: { increment: settlement.deltaMinor } } });
        await tx.walletTransaction.create({ data: { walletId: wallet.id, type: settlement.type, amountMinor: settlement.amountMinor, balanceMinor: settledWallet.balanceMinor, reference: `ride:${ride.id}`, idempotencyKey: `ride-earnings:${ride.id}`, description: settlement.description } });
      }
      const programs = await tx.incentiveProgram.findMany({ where: { active: true, startsAt: { lte: now }, endsAt: { gte: now }, OR: [{ fleetId: null }, { fleetId: ride.driver.fleetId }] } });
      for (const program of programs) {
        const rideCount = await tx.ride.count({ where: { driverId: ride.driver.id, status: "COMPLETED", completedAt: { gte: program.startsAt, lte: program.endsAt } } });
        if (incentiveQualified(rideCount, program.minimumRides)) {
          const existingAward = await tx.driverIncentive.findUnique({ where: { programId_driverId: { programId: program.id, driverId: ride.driver.id } } });
          if (!existingAward) {
            await tx.driverIncentive.create({ data: { programId: program.id, driverId: ride.driver.id, rideCount, amountMinor: program.bonusMinor } });
            if (program.bonusMinor > 0) await postJournal(tx, { idempotencyKey: `incentive:${program.id}:${ride.driver.id}`, kind: "INCENTIVE_EXPENSE", reference: ride.id, currency: ride.currency, actorId: req.user!.sub, evidence: `qualified-incentive:${program.id}`, lines: [debit("INCENTIVE_EXPENSE", "platform", program.bonusMinor), credit("USER_PAYABLE", ride.driver.userId, program.bonusMinor)] });
            const latestWallet = await tx.wallet.findUniqueOrThrow({ where: { id: wallet.id } });
            await tx.wallet.update({ where: { id: wallet.id }, data: { balanceMinor: { increment: program.bonusMinor }, transactions: { create: { type: "CREDIT", amountMinor: program.bonusMinor, balanceMinor: latestWallet.balanceMinor + program.bonusMinor, reference: `incentive:${program.id}:${ride.driver.id}`, idempotencyKey: `incentive:${program.id}:${ride.driver.id}`, description: `Driver incentive: ${program.name}` } } } });
          }
        }
      }
    }
    if (status === "COMPLETED") {
      const referral = await tx.referral.findUnique({ where: { referredUserId: ride.passengerId } });
      const completedRides = await tx.ride.count({ where: { passengerId: ride.passengerId, status: "COMPLETED" } });
      if (referral?.status === "PENDING" && referral.referrerId !== ride.passengerId && completedRides === 1) {
        const referralRewardMinor = referralRewardFor(completedRides, finalPricing!.fareMinor);
        if (referralRewardMinor > finalPricing!.companyCommissionMinor) throw new Error("Referral exceeds company commission");
        const claimed = await tx.referral.updateMany({ where: { id: referral.id, status: "PENDING" }, data: { status: "REWARDED", rewardMinor: referralRewardMinor, qualifiedAt: now, rewardedAt: now } });
        if (claimed.count !== 1) throw Object.assign(new Error("Referral qualification changed"), { code: "RIDE_CONFLICT" });
        const referrerWallet = await tx.wallet.upsert({ where: { userId: referral.referrerId }, update: {}, create: { userId: referral.referrerId } });
        if (referrerWallet.currency !== ride.currency) throw new SecurityOperationError(409, "CURRENCY_MISMATCH", "Referral wallet currency must match the ride");
        if (referralRewardMinor > 0) await postJournal(tx, { idempotencyKey: `referral-reward:${referral.id}`, kind: "REFERRAL_EXPENSE", reference: ride.id, currency: ride.currency, actorId: req.user!.sub, evidence: `one-time-first-ride:${referral.id}`, lines: [debit("REFERRAL_EXPENSE", "platform", referralRewardMinor), credit("USER_PAYABLE", referral.referrerId, referralRewardMinor)] });
        const credited = await tx.wallet.update({ where: { id: referrerWallet.id }, data: { balanceMinor: { increment: referralRewardMinor } } });
        await tx.walletTransaction.create({ data: { walletId: credited.id, type: "CREDIT", amountMinor: referralRewardMinor, balanceMinor: credited.balanceMinor, reference: `referral:${referral.id}`, idempotencyKey: `referral-reward:${referral.id}`, description: "First-ride referral funded from company commission", metadata: { rideId: ride.id, grossCommissionMinor: finalPricing!.companyCommissionMinor, companyNetMinor: finalPricing!.companyCommissionMinor - referralRewardMinor } } });
        await tx.rideEvent.create({ data: { rideId: ride.id, type: "REFERRAL_COMMISSION_ALLOCATED", metadata: { referralId: referral.id, rewardMinor: referralRewardMinor, companyNetMinor: finalPricing!.companyCommissionMinor - referralRewardMinor } } });
        await tx.notification.createMany({ data: [{ userId: referral.referrerId, channel: "IN_APP", template: "referral-reward", title: "Referral reward earned", body: "Your referral completed their first ride. The reward is now in your wallet." }, { userId: referral.referrerId, channel: "PUSH", template: "referral-reward", title: "Referral reward earned", body: "Your referral reward is now in your wallet." }] });
      }
    }
    return result;
  });
  const notification = rideNotificationContent[status];
  const recipientId = ride.passengerId === req.user!.sub ? ride.driver?.userId : ride.passengerId;
  if (notification && recipientId) {
    const data = { rideId: ride.id, status, url: "/" };
    await Promise.all([
      queueNotification({ userId: recipientId, channel: "IN_APP", template: `ride-${status.toLowerCase().replaceAll("_", "-")}`, ...notification, data }),
      queueNotification({ userId: recipientId, channel: "PUSH", template: `ride-${status.toLowerCase().replaceAll("_", "-")}`, ...notification, data })
    ]);
  }
  if (status === "CANCELLED" && ride.passenger.email) await queueNotification({ userId: ride.passengerId, channel: "EMAIL", ...transactionalEmailContent({ template: "ride-cancelled", rideReference: `LSR-${ride.id.slice(0, 8).toUpperCase()}`, reason: input.cancellationReason! }) });
  res.json({ data: updated });
}));

api.post("/drivers/rides/:id/accept", authenticate, authorize("DRIVER"), asyncRoute(async (req, res) => {
  const driver = await prisma.driver.findUnique({ where: { userId: req.user!.sub }, include: { vehicle: true, kycCase: true } });
  if (!driver) return res.status(404).json({ error: { code: "DRIVER_NOT_FOUND", message: "Driver profile not found" } });
  const accepted = await prisma.$transaction(async (tx) => {
    await lockIdentity(tx, req.user!.sub);
    const claimed = await tx.ride.updateMany({
      where: { id: req.params.id, driverId: driver.id, status: "DRIVER_ASSIGNED", driver: { is: { ...eligibleDriverWhere(), status: "ON_TRIP" } }, offers: { some: { driverId: driver.id, status: "OFFERED", offeredAt: { gt: new Date(Date.now() - 60_000) } } } },
      data: { status: "DRIVER_ARRIVING", acceptedAt: new Date() }
    });
    if (!claimed.count) return null;
    await tx.rideOffer.updateMany({ where: { rideId: req.params.id, driverId: driver.id, status: "OFFERED" }, data: { status: "ACCEPTED", respondedAt: new Date() } });
    await tx.rideEvent.create({ data: { rideId: req.params.id, type: "RIDE_ACCEPTED", actorId: req.user!.sub, metadata: { driverId: driver.id } } });
    return tx.ride.findUnique({ where: { id: req.params.id } });
  });
  if (!accepted) return res.status(409).json({ error: { code: "OFFER_UNAVAILABLE", message: "This ride offer is no longer available" } });
  await Promise.all([
    queueNotification({ userId: accepted.passengerId, channel: "IN_APP", template: "ride-accepted", title: "Your driver accepted", body: "Your driver is on the way to the pickup location.", data: { rideId: accepted.id, url: "/" } }),
    queueNotification({ userId: accepted.passengerId, channel: "PUSH", template: "ride-accepted", title: "Your driver accepted", body: "Your driver is on the way to the pickup location.", data: { rideId: accepted.id, url: "/" } })
  ]);
  res.json({ data: accepted });
}));

api.post("/drivers/rides/:id/reject", authenticate, authorize("DRIVER"), asyncRoute(async (req, res) => {
  const reason = z.object({ reason: z.enum(["TOO_FAR", "UNAVAILABLE", "VEHICLE_ISSUE", "OTHER"]) }).parse(req.body).reason;
  const driver = await prisma.driver.findUnique({ where: { userId: req.user!.sub }, select: { id: true } });
  if (!driver) return res.status(404).json({ error: { code: "DRIVER_NOT_FOUND", message: "Driver profile not found" } });
  const rejected = await prisma.$transaction(async (tx) => {
    const released = await tx.ride.updateMany({
      where: { id: req.params.id, driverId: driver.id, status: "DRIVER_ASSIGNED" },
      data: { driverId: null, status: "SEARCHING" }
    });
    if (!released.count) return false;
    await tx.driver.update({ where: { id: driver.id }, data: { status: "AVAILABLE" } });
    await tx.rideOffer.upsert({
      where: { rideId_driverId: { rideId: req.params.id, driverId: driver.id } },
      update: { status: "REJECTED", respondedAt: new Date() },
      create: { rideId: req.params.id, driverId: driver.id, status: "REJECTED", respondedAt: new Date() }
    });
    await tx.rideEvent.create({ data: { rideId: req.params.id, type: "RIDE_OFFER_REJECTED", actorId: req.user!.sub, metadata: { driverId: driver.id, reason } } });
    return true;
  });
  if (!rejected) return res.status(409).json({ error: { code: "OFFER_UNAVAILABLE", message: "This ride offer is no longer available" } });
  void matchDriver(req.params.id).catch((error) => logger.error({ err: error, rideId: req.params.id }, "ride rematch after rejection failed"));
  res.status(202).json({ data: { rejected: true } });
}));

api.post("/rides/:id/ratings", authenticate, asyncRoute(async (req, res) => {
  const input = z.object({ score: z.number().int().min(1).max(5), comment: z.string().max(500).optional() }).parse(req.body);
  const ride = await prisma.ride.findUnique({ where: { id: req.params.id }, include: { driver: true } });
  if (!ride || ride.status !== "COMPLETED" || !ride.driver) return res.status(422).json({ error: { code: "RIDE_NOT_RATEABLE", message: "Only completed rides can be rated" } });
  const subjectId = ride.passengerId === req.user!.sub ? ride.driver.userId : ride.driver.userId === req.user!.sub ? ride.passengerId : null;
  if (!subjectId) return res.status(403).json({ error: { code: "FORBIDDEN", message: "Only ride participants can rate" } });
  const { comment, ...ratingInput } = input;
  const rating = await prisma.rating.create({ data: { rideId: ride.id, authorId: req.user!.sub, subjectId, ...ratingInput, ...(comment ? { comment, status: "PENDING" } : {}) } });
  res.status(201).json({ data: rating });
}));

api.get("/wallet", authenticate, asyncRoute(async (req, res) => {
  const wallet = await prisma.wallet.upsert({ where: { userId: req.user!.sub }, update: {}, create: { userId: req.user!.sub }, include: { transactions: { orderBy: { createdAt: "desc" }, take: 50 } } });
  res.json({ data: wallet });
}));

api.get("/rides/:id/tracking", authenticate, asyncRoute(async (req, res) => {
  const ride = await prisma.ride.findUnique({ where: { id: req.params.id }, include: { driver: true } });
  if (!ride) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Ride not found" } });
  const participant = ride.passengerId === req.user!.sub || ride.driver?.userId === req.user!.sub;
  if (!participant && !["ADMIN", "SUPPORT", "DISPATCHER"].includes(req.user!.role)) return res.status(403).json({ error: { code: "FORBIDDEN", message: "Tracking access denied" } });
  const raw = ride.driverId ? await redis.get(`driver:location:${ride.driverId}`) : null;
  const current = raw ? JSON.parse(raw) as { latitude: number; longitude: number; at: string } : null;
  const destination = ["IN_PROGRESS", "PASSENGER_BOARDED"].includes(ride.status)
    ? { latitude: Number(ride.destinationLatitude), longitude: Number(ride.destinationLongitude) }
    : { latitude: Number(ride.pickupLatitude), longitude: Number(ride.pickupLongitude) };
  const remainingDistanceM = current ? distanceMetres(current, destination) : null;
  res.json({ data: { rideId: ride.id, status: ride.status, current, remainingDistanceM, etaSeconds: remainingDistanceM == null ? null : estimateEtaSeconds(remainingDistanceM) } });
}));

api.get("/rides/:id/route-replay", authenticate, asyncRoute(async (req, res) => {
  const ride = await prisma.ride.findUnique({ where: { id: req.params.id }, include: { driver: true } });
  if (!ride) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Ride not found" } });
  const participant = ride.passengerId === req.user!.sub || ride.driver?.userId === req.user!.sub;
  if (!participant && !["ADMIN", "SUPPORT", "DISPATCHER"].includes(req.user!.role)) return res.status(403).json({ error: { code: "FORBIDDEN", message: "Route replay access denied" } });
  const points = await prisma.routePoint.findMany({ where: { rideId: ride.id }, select: { latitude: true, longitude: true, heading: true, speedMps: true, recordedAt: true }, orderBy: { recordedAt: "asc" }, take: 10_000 });
  res.json({ data: { rideId: ride.id, points } });
}));

api.get("/safety/emergency-contacts", authenticate, asyncRoute(async (req, res) => {
  res.json({ data: await prisma.emergencyContact.findMany({ where: { userId: req.user!.sub }, orderBy: { createdAt: "asc" } }) });
}));

api.post("/safety/emergency-contacts", authenticate, asyncRoute(async (req, res) => {
  const input = z.object({ name: z.string().trim().min(2).max(80), phone: z.string().trim().min(8).max(20), relationship: z.string().trim().min(2).max(40) }).parse(req.body);
  const count = await prisma.emergencyContact.count({ where: { userId: req.user!.sub } });
  if (count >= 5) return res.status(409).json({ error: { code: "CONTACT_LIMIT", message: "Up to five emergency contacts are supported" } });
  res.status(201).json({ data: await prisma.emergencyContact.create({ data: { userId: req.user!.sub, ...input } }) });
}));

api.delete("/safety/emergency-contacts/:id", authenticate, asyncRoute(async (req, res) => {
  const removed = await prisma.emergencyContact.deleteMany({ where: { id: req.params.id, userId: req.user!.sub } });
  if (!removed.count) return res.status(404).json({ error: { code: "CONTACT_NOT_FOUND", message: "Emergency contact not found" } });
  res.status(204).send();
}));

api.post("/rides/:id/sos", authenticate, asyncRoute(async (req, res) => {
  const input = z.object({ category: z.enum(["MEDICAL", "SECURITY", "CRASH", "HARASSMENT", "OTHER"]), note: z.string().trim().max(500).optional(), latitude: z.number().min(-90).max(90).optional(), longitude: z.number().min(-180).max(180).optional() }).parse(req.body);
  const ride = await prisma.ride.findUnique({ where: { id: req.params.id }, include: { driver: true } });
  if (!ride || (ride.passengerId !== req.user!.sub && ride.driver?.userId !== req.user!.sub)) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Active ride not found" } });
  if (["COMPLETED", "CANCELLED"].includes(ride.status)) return res.status(409).json({ error: { code: "RIDE_ENDED", message: "SOS is only available for an active ride" } });
  const incident = await prisma.$transaction(async (tx) => {
    const created = await tx.safetyIncident.create({ data: {
      rideId: ride.id, reporterId: req.user!.sub, category: input.category,
      ...(input.note ? { note: input.note } : {}),
      ...(input.latitude != null ? { latitude: input.latitude } : {}),
      ...(input.longitude != null ? { longitude: input.longitude } : {})
    } });
    await tx.rideEvent.create({ data: { rideId: ride.id, type: "SOS_ACTIVATED", actorId: req.user!.sub, metadata: { incidentId: created.id, category: input.category } } });
    return created;
  });
  await writeAudit({ actorId: req.user!.sub, action: "SOS_ACTIVATED", entityType: "SafetyIncident", entityId: incident.id, ipAddress: req.ip, metadata: { rideId: ride.id, category: input.category } });
  const responders = await prisma.user.findMany({ where: { role: { in: ["ADMIN", "SUPPORT", "DISPATCHER"] }, status: "ACTIVE" }, select: { id: true } });
  await Promise.all(responders.flatMap((user) => ["IN_APP", "PUSH"].map((channel) => queueNotification({ userId: user.id, channel: channel as "IN_APP" | "PUSH", template: "sos", title: "Urgent ride safety alert", body: `SOS requires immediate response for ride ${ride.id.slice(0, 8)}.`, data: { rideId: ride.id, incidentId: incident.id, url: "/" } }))));
  res.status(201).json({ data: { id: incident.id, status: incident.status, createdAt: incident.createdAt } });
}));

const safetyRoute = (handler: (req: any, res: any) => Promise<unknown>) => asyncRoute(async (req, res) => {
  try { return await handler(req, res); }
  catch (error) {
    if (error instanceof SafetyOperationError) return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    throw error;
  }
});

api.patch("/safety/incidents/:id", authenticate, authorize("ADMIN", "SUPPORT", "DISPATCHER"), safetyRoute(async (req, res) => {
  const status = z.object({ status: z.enum(["ACKNOWLEDGED", "RESOLVED"]) }).parse(req.body).status;
  res.json({ data: await updateSafetyIncident(z.uuid().parse(req.params.id), status, { actorId: req.user!.sub, ipAddress: req.ip }) });
}));

api.post("/safety/incidents/:id/escalate", authenticate, authorize("ADMIN", "SUPPORT", "DISPATCHER"), safetyRoute(async (req, res) => {
  res.json({ data: await escalateSafetyIncident(z.uuid().parse(req.params.id), { actorId: req.user!.sub, ipAddress: req.ip }) });
}));

api.post("/safety/incidents/:id/contact", authenticate, authorize("ADMIN", "SUPPORT", "DISPATCHER"), safetyRoute(async (req, res) => {
  const { target } = z.object({ target: z.enum(["driver", "passenger"]) }).parse(req.body);
  res.set("Cache-Control", "no-store");
  res.json({ data: await safetyContact(z.uuid().parse(req.params.id), target, { actorId: req.user!.sub, ipAddress: req.ip }) });
}));

api.get("/safety/incidents", authenticate, authorize("ADMIN", "SUPPORT", "DISPATCHER"), asyncRoute(async (req, res) => {
  const status = z.enum(["OPEN", "ACKNOWLEDGED", "RESOLVED"]).optional().parse(req.query.status);
  res.json({ data: await prisma.safetyIncident.findMany({ where: status ? { status } : {}, include: { ride: { select: { id: true, status: true, pickupAddress: true, destinationAddress: true } } }, orderBy: { createdAt: "desc" }, take: 100 }) });
}));

api.post("/rides/:id/share", authenticate, asyncRoute(async (req, res) => {
  const ride = await prisma.ride.findUnique({ where: { id: req.params.id }, include: { driver: true } });
  if (!ride || (ride.passengerId !== req.user!.sub && ride.driver?.userId !== req.user!.sub)) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Ride not found" } });
  if (["COMPLETED", "CANCELLED"].includes(ride.status)) return res.status(409).json({ error: { code: "RIDE_ENDED", message: "Only active trips can be shared" } });
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Math.min(Date.now() + 24 * 3_600_000, (ride.scheduledFor ?? ride.requestedAt).getTime() + 48 * 3_600_000));
  const share = await prisma.tripShare.create({ data: { rideId: ride.id, ownerId: req.user!.sub, tokenHash: tokenDigest(token), expiresAt } });
  res.status(201).json({ data: { id: share.id, token, expiresAt } });
}));

api.delete("/rides/:rideId/shares/:id", authenticate, asyncRoute(async (req, res) => {
  const revoked = await prisma.tripShare.updateMany({ where: { id: req.params.id, rideId: req.params.rideId, ownerId: req.user!.sub, revokedAt: null }, data: { revokedAt: new Date() } });
  if (!revoked.count) return res.status(404).json({ error: { code: "SHARE_NOT_FOUND", message: "Active trip share not found" } });
  res.status(204).send();
}));

api.get("/trip-shares/:token", asyncRoute(async (req, res) => {
  const share = await prisma.tripShare.findUnique({ where: { tokenHash: tokenDigest(req.params.token) }, include: { ride: { include: { driver: { include: { user: { select: { firstName: true } }, vehicle: { select: { make: true, model: true, plateNumber: true } } } } } } } });
  if (!share || share.revokedAt || share.expiresAt <= new Date()) return res.status(404).json({ error: { code: "SHARE_EXPIRED", message: "Trip share is unavailable" } });
  const raw = share.ride.driverId ? await redis.get(`driver:location:${share.ride.driverId}`) : null;
  res.setHeader("cache-control", "private, no-store");
  res.json({ data: { status: share.ride.status, pickupAddress: share.ride.pickupAddress, destinationAddress: share.ride.destinationAddress, driver: share.ride.driver ? { firstName: share.ride.driver.user.firstName, vehicle: share.ride.driver.vehicle } : null, location: raw ? JSON.parse(raw) : null, expiresAt: share.expiresAt } });
}));

api.get("/favourite-places", authenticate, authorize("PASSENGER"), asyncRoute(async (req, res) => {
  res.json({ data: await prisma.favouritePlace.findMany({ where: { userId: req.user!.sub }, orderBy: [{ type: "asc" }, { label: "asc" }] }) });
}));

api.post("/favourite-places", authenticate, authorize("PASSENGER"), asyncRoute(async (req, res) => {
  const input = z.object({ type: z.enum(["HOME", "WORK", "CUSTOM"]), label: z.string().trim().min(1).max(40), address: z.string().trim().min(3).max(240), latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).parse(req.body);
  const place = await prisma.favouritePlace.upsert({ where: { userId_label: { userId: req.user!.sub, label: input.label } }, update: input, create: { userId: req.user!.sub, ...input } });
  res.status(201).json({ data: place });
}));

api.delete("/favourite-places/:id", authenticate, authorize("PASSENGER"), asyncRoute(async (req, res) => {
  const removed = await prisma.favouritePlace.deleteMany({ where: { id: req.params.id, userId: req.user!.sub } });
  if (!removed.count) return res.status(404).json({ error: { code: "PLACE_NOT_FOUND", message: "Favourite place not found" } });
  res.status(204).send();
}));

api.post("/rides/:id/payments", authenticate, asyncRoute(async (req, res) => {
  const input = z.object({ method: z.enum(["CASH", "ORANGE_MONEY", "MTN_MOMO", "STRIPE", "WALLET"]), phone: z.string().optional(), returnUrl: z.url().optional() }).parse(req.body);
  if (!config.PAYMENTS_ENABLED && input.method !== "CASH") return res.status(422).json({ error: { code: "PAYMENT_METHOD_DISABLED", message: "Only cash on arrival at your destination is available" } });
  const ride = await prisma.ride.findUnique({ where: { id: req.params.id } });
  if (!ride || ride.passengerId !== req.user!.sub) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Ride not found" } });
  const idempotencyKey = z.string().min(8).parse(req.header("idempotency-key"));
  const existing = await prisma.payment.findFirst({ where: { OR: [{ idempotencyKey }, { rideId: ride.id }] } });
  if (existing) return res.json({ data: existing });
  if (input.method === "WALLET") {
    const payment = await prisma.$transaction(async (tx) => {
      const wallet = await tx.wallet.findUnique({ where: { userId: req.user!.sub } });
      if (!wallet || wallet.balanceMinor < ride.fareMinor) throw new Error("Insufficient wallet balance");
      const updated = await tx.wallet.update({ where: { id: wallet.id }, data: { balanceMinor: { decrement: ride.fareMinor } } });
      await tx.walletTransaction.create({ data: { walletId: wallet.id, type: "DEBIT", amountMinor: ride.fareMinor, balanceMinor: updated.balanceMinor, reference: `ride-payment:${ride.id}`, idempotencyKey, description: "Ride payment" } });
      return tx.payment.create({ data: { rideId: ride.id, provider: "WALLET", providerRef: `wallet:${ride.id}`, idempotencyKey, amountMinor: ride.fareMinor, currency: ride.currency, method: "WALLET", status: "CAPTURED", capturedAt: new Date() } });
    });
    return res.status(201).json({ data: payment });
  }
  const provider = paymentProvider(input.method);
  const result = await provider.createPayment({ amountMinor: ride.fareMinor, currency: ride.currency, idempotencyKey, ...(input.phone ? { phone: input.phone } : {}), ...(input.returnUrl ? { returnUrl: input.returnUrl } : {}) });
  const payment = await prisma.payment.create({ data: { rideId: ride.id, provider: input.method, providerRef: result.providerRef, idempotencyKey, amountMinor: ride.fareMinor, currency: ride.currency, method: input.method, status: result.status, ...(result.checkoutUrl ? { providerPayload: { checkoutUrl: result.checkoutUrl } } : {}) } });
  res.status(201).json({ data: payment, checkoutUrl: result.checkoutUrl });
}));

api.post("/payments/:id/confirm-cash", authenticate, authorize("DRIVER", "ADMIN"), asyncRoute(async (req, res) => {
  const payment = await prisma.payment.findUnique({ where: { id: req.params.id }, include: { ride: { include: { driver: true } } } });
  if (!payment || payment.method !== "CASH") return res.status(404).json({ error: { code: "CASH_PAYMENT_NOT_FOUND", message: "Cash payment not found" } });
  if (req.user!.role === "DRIVER" && payment.ride.driver?.userId !== req.user!.sub) return res.status(403).json({ error: { code: "FORBIDDEN", message: "Payment confirmation denied" } });
  const confirmed = await prisma.payment.update({ where: { id: payment.id }, data: { status: "CAPTURED", capturedAt: new Date() } });
  await writeAudit({ actorId: req.user!.sub, action: "CASH_PAYMENT_CONFIRMED", entityType: "Payment", entityId: payment.id, ipAddress: req.ip });
  res.json({ data: confirmed });
}));

api.post("/payments/:id/confirm-mobile-money", authenticate, authorize("ADMIN", "SUPPORT"), asyncRoute(async (req, res) => {
  if (!config.PAYMENTS_ENABLED) return res.status(422).json({ error: { code: "PAYMENT_METHOD_DISABLED", message: "Electronic payments are disabled" } });
  const input = z.object({
    providerReference: z.string().trim().min(6).max(120),
    evidenceReference: z.string().trim().min(6).max(240)
  }).parse(req.body);
  const idempotencyKey = z.string().min(8).parse(req.header("idempotency-key"));
  const payment = await prisma.payment.findUnique({ where: { id: req.params.id } });
  if (!payment || !["ORANGE_MONEY", "MTN_MOMO"].includes(payment.method)) return res.status(404).json({ error: { code: "MOBILE_MONEY_PAYMENT_NOT_FOUND", message: "Mobile Money payment not found" } });
  const priorConfirmation = await prisma.manualPaymentConfirmation.findUnique({ where: { idempotencyKey } });
  if (priorConfirmation) {
    if (priorConfirmation.paymentId !== payment.id) return res.status(409).json({ error: { code: "IDEMPOTENCY_KEY_REUSED", message: "Idempotency key belongs to another payment" } });
    return res.json({ data: payment });
  }
  if (!["PENDING", "AUTHORIZED"].includes(payment.status)) return res.status(409).json({ error: { code: "PAYMENT_NOT_CONFIRMABLE", message: "Payment is not awaiting confirmation" } });
  const confirmed = await prisma.$transaction(async (tx) => {
    await tx.manualPaymentConfirmation.create({ data: { paymentId: payment.id, idempotencyKey, providerReference: input.providerReference, evidenceReference: input.evidenceReference, confirmedById: req.user!.sub } });
    const updated = await tx.payment.update({ where: { id: payment.id, status: payment.status }, data: { status: "CAPTURED", providerRef: input.providerReference, capturedAt: new Date() } });
    await tx.auditLog.create({ data: { actorId: req.user!.sub, action: "MOBILE_MONEY_PAYMENT_CONFIRMED", entityType: "Payment", entityId: payment.id, ipAddress: req.ip, metadata: { idempotencyKey, method: payment.method, evidenceRecorded: true } } });
    return updated;
  });
  res.json({ data: confirmed });
}));

api.post("/rides/:id/refunds", authenticate, authorize("ADMIN", "SUPPORT"), financialRoute(async (req, res) => {
  const input = z.object({ amountMinor: z.number().int().positive().max(2_147_483_647), reason: z.string().trim().min(5).max(500) }).parse(req.body);
  const idempotencyKey = z.string().min(8).parse(req.header("idempotency-key"));
  const refund = await requestRefund({ ...input, rideId: req.params.id, idempotencyKey, actorId: req.user!.sub, ...(req.ip ? { ipAddress: req.ip } : {}) });
  res.status(201).json({ data: refund });
}));

api.patch("/admin/refunds/:id", authenticate, authorize("ADMIN"), financialRoute(async (req, res) => {
  const status = z.object({ status: z.enum(["APPROVED", "REJECTED"]) }).parse(req.body).status;
  const refund = await reviewRefund({ refundId: req.params.id, status, actorId: req.user!.sub, ...(req.ip ? { ipAddress: req.ip } : {}) });
  res.json({ data: refund });
}));

api.get("/drivers/me/payouts", authenticate, authorize("DRIVER"), asyncRoute(async (req, res) => {
  const driver = await prisma.driver.findUnique({ where: { userId: req.user!.sub }, select: { id: true } });
  if (!driver) return res.status(404).json({ error: { code: "DRIVER_NOT_FOUND", message: "Driver profile not found" } });
  res.json({ data: await prisma.driverPayout.findMany({ where: { driverId: driver.id }, orderBy: { createdAt: "desc" }, take: 100 }) });
}));

api.post("/admin/drivers/:id/payouts", authenticate, authorize("ADMIN"), financialRoute(async (req, res) => {
  const input = z.object({ amountMinor: z.number().int().positive().max(2_147_483_647), periodStart: z.coerce.date(), periodEnd: z.coerce.date() }).refine((value) => value.periodEnd > value.periodStart, "Invalid payout period").parse(req.body);
  const idempotencyKey = z.string().min(8).parse(req.header("idempotency-key"));
  const payout = await requestDriverPayout({ ...input, driverId: req.params.id, idempotencyKey, actorId: req.user!.sub, ...(req.ip ? { ipAddress: req.ip } : {}) });
  res.status(201).json({ data: payout });
}));

const cashJournalResponse = (journal: { id: string; kind: string; reference: string; currency: string; createdAt: Date }) => ({ id: journal.id, kind: journal.kind, reference: journal.reference, currency: journal.currency, createdAt: journal.createdAt });
api.post("/admin/drivers/:id/reconciliation", authenticate, authorize("ADMIN"), financialRoute(async (req, res) => {
  const result = await reconcileDriverWallet({ actorId: req.user!.sub, driverId: z.uuid().parse(req.params.id), idempotencyKey: z.uuid().parse(req.header("idempotency-key")) });
  res.json({ data: result });
}));
api.post("/admin/drivers/:id/adjustments", authenticate, authorize("ADMIN"), financialRoute(async (req, res) => {
  const input = adjustmentSchema.parse({ ...req.body, driverId: req.params.id, idempotencyKey: req.header("idempotency-key") });
  const journal = await adjustDriverPayable({ ...input, actorId: req.user!.sub });
  res.json({ data: cashJournalResponse(journal) });
}));
api.post("/admin/adjustments/:id/reversal", authenticate, authorize("ADMIN"), financialRoute(async (req, res) => {
  const input = z.object({ evidence: z.string().trim().min(8).max(500) }).parse(req.body);
  const journal = await reversePayableAdjustment({ ...input, actorId: req.user!.sub, journalId: z.uuid().parse(req.params.id) });
  res.json({ data: cashJournalResponse(journal) });
}));
api.post("/admin/drivers/:id/cash-collections", authenticate, authorize("ADMIN"), financialRoute(async (req, res) => {
  const input = cashEvidenceSchema.extend({ amountMinor: z.number().int().positive().max(2_147_483_647) }).parse({ ...req.body, idempotencyKey: req.header("idempotency-key") });
  const journal = await recordCashCommission({ ...input, actorId: req.user!.sub, driverId: z.uuid().parse(req.params.id) });
  res.json({ data: cashJournalResponse(journal) });
}));
api.post("/admin/payouts/:id/cash-resolution", authenticate, authorize("ADMIN"), financialRoute(async (req, res) => {
  const input = cashEvidenceSchema.extend({ outcome: z.enum(["PAID", "CANCELLED"]) }).parse({ ...req.body, idempotencyKey: req.header("idempotency-key") });
  const journal = await resolveCashPayout({ ...input, actorId: req.user!.sub, payoutId: z.uuid().parse(req.params.id) });
  res.json({ data: cashJournalResponse(journal) });
}));
api.post("/admin/refunds/:id/cash-completion", authenticate, authorize("ADMIN"), financialRoute(async (req, res) => {
  const input = cashEvidenceSchema.parse({ ...req.body, idempotencyKey: req.header("idempotency-key") });
  const journal = await recordDriverCashRefund({ ...input, actorId: req.user!.sub, refundId: z.uuid().parse(req.params.id) });
  res.json({ data: cashJournalResponse(journal) });
}));

api.get("/notifications", authenticate, asyncRoute(async (req, res) => {
  const limit = z.coerce.number().int().min(1).max(100).default(25).parse(req.query.limit);
  const unreadOnly = z.enum(["true", "false"]).default("false").transform((value) => value === "true").parse(req.query.unreadOnly);
  const where = { userId: req.user!.sub, channel: "IN_APP" as const, ...(unreadOnly ? { readAt: null } : {}) };
  const [notifications, unread] = await Promise.all([
    prisma.notification.findMany({ where, orderBy: { createdAt: "desc" }, take: limit }),
    prisma.notification.count({ where: { userId: req.user!.sub, channel: "IN_APP", readAt: null } })
  ]);
  res.json({ data: notifications, meta: { unread } });
}));

api.post("/notifications/:id/read", authenticate, asyncRoute(async (req, res) => {
  await markNotificationRead(req.user!.sub, req.params.id);
  res.status(204).send();
}));

api.post("/drivers/onboarding", authenticate, authorize("DRIVER"), asyncRoute(async (req, res) => {
  const input = z.object({
    firstName: z.string().trim().min(2).max(80), lastName: z.string().trim().min(2).max(80),
    residentialAddress: z.string().trim().min(5).max(240),
    dateOfBirth: z.coerce.date().refine((date) => date <= new Date(Date.now() - 18 * 365.2425 * 86_400_000) && date >= new Date(Date.now() - 85 * 365.2425 * 86_400_000), "Driver must be between 18 and 85 years old"),
    licenseNumber: z.string().trim().min(4).max(80), nationalIdRef: z.string().trim().min(4).max(120),
    vehicle: z.object({ make: z.string().trim().min(2).max(80), model: z.string().trim().min(1).max(80), year: z.number().int().min(1990).max(new Date().getUTCFullYear() + 1), color: z.string().trim().min(2).max(40), plateNumber: z.string().trim().min(3).max(30), category: z.enum(["SEDAN", "SUV", "MOTORBIKE", "VAN"]) })
  }).parse(req.body);
  const { firstName, lastName, vehicle, ...driverInput } = input;
  const driver = await prisma.$transaction(async (tx) => {
    await lockIdentity(tx, req.user!.sub);
    const existing = await tx.driver.findUnique({ where: { userId: req.user!.sub }, include: { kycCase: true } });
    if (existing && (existing.verifiedAt || existing.status === "SUSPENDED" || existing.status === "ON_TRIP" || (existing.kycCase && !["DRAFT", "REJECTED"].includes(existing.kycCase.status)))) {
      throw Object.assign(new Error("Verified or locked identity requires administrator review"), { status: 409, code: "IDENTITY_LOCKED" });
    }
    await tx.user.update({ where: { id: req.user!.sub }, data: { firstName, lastName } });
    const saved = await tx.driver.upsert({ where: { userId: req.user!.sub }, update: { ...driverInput, onboardingStep: "DOCUMENTS" }, create: { userId: req.user!.sub, ...driverInput, onboardingStep: "DOCUMENTS" } });
    await tx.vehicle.upsert({ where: { driverId: saved.id }, update: { ...vehicle, active: false }, create: { driverId: saved.id, ...vehicle, active: false } });
    await tx.kycCase.upsert({ where: { driverId: saved.id }, update: {}, create: { driverId: saved.id } });
    await tx.auditLog.create({ data: { actorId: req.user!.sub, action: "DRIVER_IDENTITY_SUBMITTED", entityType: "Driver", entityId: saved.id } });
    return saved;
  });
  res.json({ data: driver });
}));

api.get("/drivers/me/onboarding", authenticate, authorize("DRIVER"), asyncRoute(async (req, res) => {
  const driver = await prisma.driver.findUnique({
    where: { userId: req.user!.sub },
    select: {
      id: true,
      onboardingStep: true,
      verifiedAt: true,
      status: true,
      licenseNumber: true,
      nationalIdRef: true,
      residentialAddress: true,
      dateOfBirth: true,
      user: { select: { firstName: true, lastName: true, phone: true } },
      kycCase: {
        select: {
          id: true,
          status: true,
          submittedAt: true,
          reviewedAt: true,
          rejectionCode: true,
          rejectionNotes: true,
          documents: { select: { type: true, expiresAt: true, createdAt: true, sizeBytes: true, scanStatus: true } }
        }
      },
      vehicle: { select: { id: true, make: true, model: true, year: true, color: true, plateNumber: true, category: true, active: true } }
    }
  });
  res.json({ data: driver });
}));

const kycDocumentType = z.enum(["NATIONAL_ID", "DRIVER_LICENSE", "VEHICLE_REGISTRATION", "INSURANCE", "INSPECTION", "VEHICLE_PHOTOS", "PROFILE_PHOTO"]);
const kycMimeType = z.enum(allowedKycMimeTypes);

api.get("/drivers/kyc/uploads/config", authenticate, authorize("DRIVER"), asyncRoute(async (_req, res) => {
  res.json({ data: { enabled: kycUploadEnabled(), fictionalOnly: config.KYC_FICTIONAL_ONLY, maxBytes: config.KYC_UPLOAD_MAX_BYTES, mimeTypes: allowedKycMimeTypes } });
}));

api.post("/drivers/kyc/uploads", authenticate, authorize("DRIVER"), asyncRoute(async (req, res) => {
  if (!kycUploadEnabled()) return res.status(503).json({ error: { code: "KYC_STORAGE_UNAVAILABLE", message: "Private document storage is not configured" } });
  const input = z.object({ type: kycDocumentType, mimeType: kycMimeType, sizeBytes: z.number().int().positive().max(config.KYC_UPLOAD_MAX_BYTES), fictionalDocument: z.boolean() })
    .refine((value) => value.fictionalDocument === config.KYC_FICTIONAL_ONLY, "Document classification does not match this environment").parse(req.body);
  const driver = await prisma.driver.findUnique({ where: { userId: req.user!.sub } });
  if (!driver) return res.status(404).json({ error: { code: "DRIVER_NOT_FOUND", message: "Complete driver onboarding first" } });
  const kycCase = await prisma.kycCase.upsert({ where: { driverId: driver.id }, update: {}, create: { driverId: driver.id } });
  if (!canReplaceKycDocument(kycCase.status, input.type, kycCase.rejectionCode)) return res.status(409).json({ error: { code: "KYC_LOCKED", message: kycCase.status === "REJECTED" ? "Only documents requested by the reviewer may be replaced" : "Documents cannot be changed during review" } });
  const intent = await createKycUploadIntent({ caseId: kycCase.id, type: input.type, mimeType: input.mimeType, sizeBytes: input.sizeBytes });
  await writeAudit({ actorId: req.user!.sub, action: "KYC_UPLOAD_AUTHORIZED", entityType: "KycCase", entityId: kycCase.id, ipAddress: req.ip, metadata: { type: input.type, mimeType: input.mimeType, sizeBytes: input.sizeBytes, fictional: config.KYC_FICTIONAL_ONLY } });
  res.status(201).json({ data: intent });
}));

api.post("/drivers/kyc/uploads/complete", authenticate, authorize("DRIVER"), asyncRoute(async (req, res) => {
  const input = z.object({ type: kycDocumentType, storageKey: z.string().min(20).max(300), mimeType: kycMimeType, sizeBytes: z.number().int().positive().max(config.KYC_UPLOAD_MAX_BYTES), checksum: z.string().regex(/^[a-f0-9]{64}$/i) }).parse(req.body);
  const driver = await prisma.driver.findUnique({ where: { userId: req.user!.sub }, include: { kycCase: true } });
  if (!driver?.kycCase) return res.status(404).json({ error: { code: "KYC_NOT_STARTED", message: "Complete driver onboarding first" } });
  if (!canReplaceKycDocument(driver.kycCase.status, input.type, driver.kycCase.rejectionCode)) return res.status(409).json({ error: { code: "KYC_LOCKED", message: driver.kycCase.status === "REJECTED" ? "Only documents requested by the reviewer may be replaced" : "Documents cannot be changed during review" } });
  if (!input.storageKey.startsWith(`kyc/quarantine/${driver.kycCase.id}/${input.type}/`)) return res.status(403).json({ error: { code: "KYC_UPLOAD_FORBIDDEN", message: "Upload does not belong to this verification case" } });
  let verified: Awaited<ReturnType<typeof verifyAndScanKycObject>>;
  try {
    verified = await verifyAndScanKycObject(input);
  } catch (error) {
    await deleteKycObject(input.storageKey).catch(() => undefined);
    await writeAudit({ actorId: req.user!.sub, action: "KYC_DOCUMENT_SCAN_REJECTED", entityType: "KycCase", entityId: driver.kycCase.id, ipAddress: req.ip, metadata: { type: input.type, reason: typeof error === "object" && error && "code" in error ? String(error.code) : "KYC_SCAN_FAILED" } });
    throw error;
  }
  const { previous, document } = await completeKycDocument({
    userId: req.user!.sub, caseId: driver.kycCase.id, type: input.type,
    storageKey: verified.storageKey, mimeType: input.mimeType, sizeBytes: input.sizeBytes, checksum: verified.checksum, scannedAt: verified.scannedAt
  }).catch(async (error) => {
    await deleteKycObject(verified.storageKey).catch(() => undefined);
    throw error;
  });
  if (previous && previous.storageKey !== verified.storageKey) await deleteKycObject(previous.storageKey).catch((error) => logger.warn({ err: error, documentId: previous.id }, "superseded KYC object cleanup failed"));
  await writeAudit({ actorId: req.user!.sub, action: "KYC_DOCUMENT_SCANNED", entityType: "KycDocument", entityId: document.id, ipAddress: req.ip, metadata: { type: input.type, scanStatus: verified.scanStatus, scannerProvider: config.KYC_SCANNER_PROVIDER } });
  res.json({ data: { id: document.id, type: document.type, sizeBytes: document.sizeBytes, scanStatus: document.scanStatus, createdAt: document.createdAt } });
}));

api.post("/drivers/kyc/submit", authenticate, authorize("DRIVER"), asyncRoute(async (req, res) => {
  const driver = await prisma.driver.findUnique({ where: { userId: req.user!.sub }, include: { user: { select: { email: true } }, vehicle: true, kycCase: { include: { documents: true } } } });
  if (!driver?.kycCase) return res.status(422).json({ error: { code: "KYC_NOT_STARTED", message: "Upload verification documents first" } });
  if (!["DRAFT", "REJECTED"].includes(driver.kycCase.status)) return res.status(409).json({ error: { code: "KYC_LOCKED", message: "Verification has already been submitted" } });
  const profileComplete = Boolean(driver.residentialAddress && driver.dateOfBirth && driver.licenseNumber && driver.nationalIdRef);
  const vehicleComplete = Boolean(driver.vehicle?.make && driver.vehicle.model && driver.vehicle.year && driver.vehicle.color && driver.vehicle.plateNumber && driver.vehicle.category);
  if (!profileComplete || !vehicleComplete) return res.status(422).json({ error: { code: "ONBOARDING_INCOMPLETE", message: "Complete driver and vehicle information before submission" } });
  const missing = missingKycDocumentTypes(driver.kycCase.documents);
  if (missing.length) return res.status(422).json({ error: { code: "KYC_DOCUMENTS_REQUIRED", message: `Required documents are missing or not clean: ${missing.join(", ")}` } });
  const { submitted } = await submitKyc(req.user!.sub);
  const applicationReceived = transactionalEmailContent({ template: "driver-application-received" });
  await Promise.all([
    queueNotification({ userId: req.user!.sub, channel: "IN_APP", ...applicationReceived }),
    ...(driver.user.email ? [queueNotification({ userId: req.user!.sub, channel: "EMAIL", ...applicationReceived })] : [])
  ]);
  res.json({ data: submitted });
}));

api.get("/admin/kyc", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const status = z.enum(["SUBMITTED", "UNDER_REVIEW", "APPROVED", "REJECTED", "EXPIRED"]).optional().parse(req.query.status);
  const cases = await prisma.kycCase.findMany({ where: status ? { status } : { status: { in: ["SUBMITTED", "UNDER_REVIEW"] } }, include: { driver: { select: { id: true, residentialAddress: true, dateOfBirth: true, licenseNumber: true, nationalIdRef: true, user: { select: { id: true, firstName: true, lastName: true } }, vehicle: { select: { id: true, make: true, model: true, year: true, color: true, plateNumber: true, category: true, active: true } } } }, documents: { select: { id: true, type: true, mimeType: true, sizeBytes: true, scanStatus: true, createdAt: true } }, reviewer: { select: { id: true, firstName: true, lastName: true } } }, orderBy: { submittedAt: "asc" }, take: 100 });
  res.json({ data: cases });
}));

api.post("/admin/kyc/:id/review", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ decision: z.enum(["APPROVED", "REJECTED"]), rejectedDocumentTypes: z.array(z.enum(requiredKycDocumentTypes)).min(1).optional(), rejectionNotes: z.string().trim().min(5).max(500).optional() }).refine((value) => value.decision === "APPROVED" || Boolean(value.rejectedDocumentTypes?.length && value.rejectionNotes), "Rejected documents and a reason are required").parse(req.body);
  const existing = await prisma.kycCase.findUnique({ where: { id: req.params.id }, include: { driver: { include: { user: { select: { email: true } }, vehicle: true } }, documents: { select: { type: true, scanStatus: true } } } });
  if (!existing || !["SUBMITTED", "UNDER_REVIEW"].includes(existing.status)) return res.status(409).json({ error: { code: "KYC_NOT_REVIEWABLE", message: "KYC case is not reviewable" } });
  if (input.decision === "APPROVED" && missingKycDocumentTypes(existing.documents).length) return res.status(422).json({ error: { code: "KYC_DOCUMENTS_NOT_CLEAN", message: "All required documents must pass scanning before approval" } });
  if (input.decision === "APPROVED" && !(existing.driver.residentialAddress && existing.driver.dateOfBirth && existing.driver.vehicle?.category)) return res.status(422).json({ error: { code: "ONBOARDING_INCOMPLETE", message: "Driver and vehicle details must be complete before approval" } });
  const rejectionCode = input.decision === "REJECTED" ? `DOCUMENTS:${input.rejectedDocumentTypes!.join(",")}` : null;
  const { result } = await reviewKyc({ caseId: existing.id, actorId: req.user!.sub, ...input, ...(rejectionCode ? { rejectionCode } : {}) });
  const reviewNotice = input.decision === "APPROVED"
    ? transactionalEmailContent({ template: "kyc-approved" })
    : transactionalEmailContent({ template: "kyc-rejected", ...(input.rejectionNotes ? { reason: input.rejectionNotes } : {}) });
  await Promise.all([
    queueNotification({ userId: existing.driver.userId, channel: "IN_APP", ...reviewNotice }),
    ...(existing.driver.user.email ? [queueNotification({ userId: existing.driver.userId, channel: "EMAIL", ...reviewNotice })] : []),
    ...(input.decision === "APPROVED" ? [queueNotification({ userId: existing.driver.userId, channel: "IN_APP", ...transactionalEmailContent({ template: "driver-activated" }) })] : [])
  ]);
  res.json({ data: result });
}));

api.post("/devices", authenticate, asyncRoute(async (req, res) => {
  const input = z.object({ platform: z.enum(["ios", "android", "web"]), pushToken: z.string().min(20).max(500) }).parse(req.body);
  const device = await prisma.device.upsert({ where: { pushToken: input.pushToken }, update: { userId: req.user!.sub, platform: input.platform, active: true, lastSeenAt: new Date() }, create: { userId: req.user!.sub, ...input } });
  res.json({ data: device });
}));

api.post("/admin/kyc/documents/:id/access", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const document = await prisma.kycDocument.findUnique({ where: { id: req.params.id }, include: { kycCase: true } });
  if (!document || !["SUBMITTED", "UNDER_REVIEW"].includes(document.kycCase.status) || document.scanStatus !== "CLEAN") return res.status(404).json({ error: { code: "KYC_DOCUMENT_UNAVAILABLE", message: "Reviewable clean document not found" } });
  const url = await createKycDownloadUrl(document.storageKey);
  if (document.kycCase.status === "SUBMITTED") {
    const started = await prisma.kycCase.updateMany({ where: { id: document.kycCaseId, status: "SUBMITTED" }, data: { status: "UNDER_REVIEW", reviewerId: req.user!.sub } });
    if (started.count) await writeAudit({ actorId: req.user!.sub, action: "KYC_REVIEW_STARTED", entityType: "KycCase", entityId: document.kycCaseId, ipAddress: req.ip });
  }
  await writeAudit({ actorId: req.user!.sub, action: "KYC_DOCUMENT_ACCESSED", entityType: "KycDocument", entityId: document.id, ipAddress: req.ip, metadata: { caseId: document.kycCaseId, type: document.type } });
  res.setHeader("cache-control", "no-store");
  res.json({ data: { url, expiresIn: 120 } });
}));

api.delete("/devices/:id", authenticate, asyncRoute(async (req, res) => {
  const disabled = await prisma.device.updateMany({ where: { id: req.params.id, userId: req.user!.sub, active: true }, data: { active: false } });
  if (!disabled.count) return res.status(404).json({ error: { code: "DEVICE_NOT_FOUND", message: "Active device not found" } });
  res.status(204).send();
}));

api.post("/admin/notifications", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ role: z.enum(["PASSENGER", "DRIVER", "FLEET_MANAGER", "DISPATCHER", "SUPPORT"]).optional(), userIds: z.array(z.uuid()).max(500).optional(), title: z.string().trim().min(3).max(120), body: z.string().trim().min(3).max(500), push: z.boolean().default(true) })
    .refine((value) => Boolean(value.role) !== Boolean(value.userIds?.length), "Choose either a role or user IDs").parse(req.body);
  const recipients = await prisma.user.findMany({ where: { status: "ACTIVE", ...(input.role ? { role: input.role } : { id: { in: input.userIds! } }) }, select: { id: true }, take: 5_000 });
  if (!recipients.length) return res.status(422).json({ error: { code: "NO_RECIPIENTS", message: "No active recipients matched" } });
  const rows = recipients.flatMap((user) => [{ userId: user.id, channel: "IN_APP" as const, template: "admin-broadcast", title: input.title, body: input.body }, ...(input.push ? [{ userId: user.id, channel: "PUSH" as const, template: "admin-broadcast", title: input.title, body: input.body }] : [])]);
  await prisma.notification.createMany({ data: rows });
  await writeAudit({ actorId: req.user!.sub, action: "ADMIN_NOTIFICATION_SENT", entityType: "Notification", ipAddress: req.ip, metadata: { recipients: recipients.length, role: input.role ?? null, push: input.push } });
  res.status(202).json({ data: { recipients: recipients.length, notifications: rows.length } });
}));

api.post("/admin/drivers/:id/vehicle", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const driverId = z.uuid().parse(req.params.id);
  res.json({ data: await provisionVehicle(driverId, req.user!.sub, req.body) });
}));

api.post("/fleet/vehicles", authenticate, authorize("FLEET_MANAGER", "ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ fleetId: z.uuid(), make: z.string(), model: z.string(), year: z.number().int().min(1990).max(2030), color: z.string(), plateNumber: z.string().min(3) }).parse(req.body);
  const fleet = await prisma.fleet.findUnique({ where: { id: input.fleetId } });
  if (!fleet || (req.user!.role !== "ADMIN" && fleet.managerId !== req.user!.sub)) return res.status(403).json({ error: { code: "FORBIDDEN", message: "Fleet access denied" } });
  const vehicle = await prisma.vehicle.create({ data: input });
  await writeAudit({ actorId: req.user!.sub, action: "VEHICLE_CREATED", entityType: "Vehicle", entityId: vehicle.id, ipAddress: req.ip });
  res.status(201).json({ data: vehicle });
}));

api.get("/fleet/overview", authenticate, authorize("FLEET_MANAGER", "ADMIN"), asyncRoute(async (req, res) => {
  const fleets = await prisma.fleet.findMany({ where: req.user!.role === "ADMIN" ? {} : { managerId: req.user!.sub }, include: { drivers: { include: { user: true, vehicle: true } }, vehicles: true } });
  res.json({ data: fleets.map((fleet) => ({ ...fleet, drivers: fleet.drivers.map(publicDriver) })) });
}));

api.get("/dispatch/rides", authenticate, authorize("DISPATCHER", "ADMIN", "SUPPORT"), asyncRoute(async (_req, res) => {
  const rides = await prisma.ride.findMany({ where: { status: { in: ["SEARCHING", "DRIVER_ASSIGNED", "DRIVER_ARRIVING", "DRIVER_ARRIVED", "PASSENGER_BOARDED", "IN_PROGRESS"] } }, include: { passenger: { select: { id: true, firstName: true, lastName: true, phone: true } }, driver: { include: { user: { select: { firstName: true, lastName: true, phone: true } }, vehicle: true } } }, orderBy: { requestedAt: "asc" }, take: 200 });
  res.json({ data: rides });
}));

api.get("/dispatch/drivers", authenticate, authorize("DISPATCHER", "ADMIN"), asyncRoute(async (_req, res) => {
  const drivers = await prisma.driver.findMany({
    where: { status: "AVAILABLE", ...eligibleDriverWhere() },
    select: { id: true, status: true, user: { select: { firstName: true, lastName: true } }, vehicle: { select: { make: true, model: true, plateNumber: true } } },
    orderBy: { updatedAt: "asc" },
    take: 200
  });
  const withLocations = await Promise.all(drivers.map(async (driver) => {
    const raw = await redis.get(`driver:location:${driver.id}`);
    return { ...driver, location: raw ? JSON.parse(raw) : null };
  }));
  res.json({ data: withLocations });
}));

api.patch("/dispatch/drivers/:id/status", authenticate, authorize("DISPATCHER", "ADMIN"), asyncRoute(async (req, res) => {
  const status = z.object({ status: z.enum(["OFFLINE", "SUSPENDED"]) }).parse(req.body).status;
  const existing = await prisma.driver.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: { code: "DRIVER_NOT_FOUND", message: "Driver not found" } });
  if (existing.status === "ON_TRIP") return res.status(409).json({ error: { code: "ACTIVE_TRIP", message: "An active-trip driver cannot be changed" } });
  const driver = await prisma.$transaction(async (tx) => {
    await lockIdentity(tx, existing.userId);
    const changed = await tx.driver.updateMany({ where: { id: existing.id, status: { not: "ON_TRIP" } }, data: { status } });
    if (!changed.count) throw new SecurityOperationError(409, "ACTIVE_TRIP", "An active-trip driver cannot be changed");
    await tx.auditLog.create({ data: { actorId: req.user!.sub, action: `DRIVER_${status}`, entityType: "Driver", entityId: existing.id } });
    return tx.driver.findUniqueOrThrow({ where: { id: existing.id } });
  });
  res.json({ data: { id: driver.id, status: driver.status } });
}));

api.post("/dispatch/rides/:id/assign", authenticate, authorize("DISPATCHER", "ADMIN"), asyncRoute(async (req, res) => {
  const driverId = z.object({ driverId: z.uuid() }).parse(req.body).driverId;
  const assigned = await prisma.$transaction(async (tx) => {
    await lockDriverIdentity(tx, driverId);
    const driver = await tx.driver.updateMany({ where: { id: driverId, status: "AVAILABLE", ...eligibleDriverWhere() }, data: { status: "ON_TRIP" } });
    if (!driver.count) throw new SecurityOperationError(409, "DRIVER_NOT_READY", "Driver is unavailable or lacks current verified compliance");
    const claimed = await tx.ride.updateMany({ where: { id: req.params.id, status: "SEARCHING", driverId: null }, data: { driverId, status: "DRIVER_ASSIGNED" } });
    if (!claimed.count) throw new SecurityOperationError(409, "RIDE_CONFLICT", "Ride is no longer available for assignment");
    const ride = await tx.ride.findUniqueOrThrow({ where: { id: req.params.id } });
    await tx.rideEvent.create({ data: { rideId: ride.id, type: "DRIVER_ASSIGNED_MANUALLY", actorId: req.user!.sub, metadata: { driverId } } });
    await tx.rideOffer.upsert({ where: { rideId_driverId: { rideId: ride.id, driverId } }, update: { status: "OFFERED", offeredAt: new Date(), respondedAt: null }, create: { rideId: ride.id, driverId } });
    await tx.auditLog.create({ data: { actorId: req.user!.sub, action: "RIDE_ASSIGNED", entityType: "Ride", entityId: ride.id, metadata: { driverId } } });
    return ride;
  });
  res.json({ data: assigned });
}));

api.get("/reports/operations", authenticate, authorize("ADMIN", "DISPATCHER", "FLEET_MANAGER"), asyncRoute(async (req, res) => {
  const input = z.object({ from: z.coerce.date(), to: z.coerce.date() }).refine((value) => value.to > value.from && value.to.getTime() - value.from.getTime() <= 366 * 86_400_000, "Report range must be 366 days or less").parse(req.query);
  const fleet = req.user!.role === "FLEET_MANAGER" ? await prisma.fleet.findUnique({ where: { managerId: req.user!.sub } }) : null;
  if (req.user!.role === "FLEET_MANAGER" && !fleet) return res.status(403).json({ error: { code: "FLEET_REQUIRED", message: "An assigned fleet is required" } });
  const rides = await prisma.ride.findMany({ where: { requestedAt: { gte: input.from, lte: input.to }, ...(fleet ? { driver: { fleetId: fleet.id } } : {}) }, select: { status: true, fareMinor: true, driverEarningsMinor: true, companyCommissionMinor: true, requestedAt: true, completedAt: true } });
  const completed = rides.filter((ride) => ride.status === "COMPLETED");
  res.json({ data: { period: input, rides: rides.length, completedRides: completed.length, completionRate: rides.length ? completed.length / rides.length : 0, grossBookingsMinor: completed.reduce((sum, ride) => sum + ride.fareMinor, 0), driverEarningsMinor: completed.reduce((sum, ride) => sum + ride.driverEarningsMinor, 0), platformCommissionMinor: completed.reduce((sum, ride) => sum + ride.companyCommissionMinor, 0), currency: "LRD" } });
}));

api.post("/admin/promos", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ code: z.string().min(3).max(30).transform((v) => v.toUpperCase()), description: z.string(), percentageOff: z.number().int().min(1).max(100).optional(), amountOffMinor: z.number().int().positive().optional(), maxDiscountMinor: z.number().int().positive().optional(), minimumFareMinor: z.number().int().min(0).default(0), startsAt: z.coerce.date(), expiresAt: z.coerce.date(), maxUses: z.number().int().positive().optional(), campaignId: z.uuid().optional() }).refine((v) => Boolean(v.percentageOff) !== Boolean(v.amountOffMinor), "Choose percentage or fixed discount").parse(req.body);
  const { percentageOff, amountOffMinor, maxDiscountMinor, maxUses, campaignId, ...promoInput } = input;
  const promo = await prisma.promoCode.create({ data: { ...promoInput, ...(percentageOff != null ? { percentageOff } : {}), ...(amountOffMinor != null ? { amountOffMinor } : {}), ...(maxDiscountMinor != null ? { maxDiscountMinor } : {}), ...(maxUses != null ? { maxUses } : {}), ...(campaignId ? { campaignId } : {}) } });
  await writeAudit({ actorId: req.user!.sub, action: "PROMO_CREATED", entityType: "PromoCode", entityId: promo.id, ipAddress: req.ip });
  res.status(201).json({ data: promo });
}));

api.get("/reports/analytics", authenticate, authorize("ADMIN", "DISPATCHER"), asyncRoute(async (req, res) => {
  const input = z.object({ from: z.coerce.date(), to: z.coerce.date() }).refine((value) => value.to > value.from && value.to.getTime() - value.from.getTime() <= 366 * 86_400_000, "Report range must be 366 days or less").parse(req.query);
  const where = { requestedAt: { gte: input.from, lte: input.to } };
  const [rides, passengers, drivers, payments, incidents] = await Promise.all([
    prisma.ride.findMany({ where, select: { status: true, fareMinor: true, discountMinor: true, waitingFeeMinor: true, tollMinor: true, driverEarningsMinor: true, companyCommissionMinor: true, requestedAt: true, acceptedAt: true, completedAt: true, passengerId: true, driverId: true } }),
    prisma.user.count({ where: { role: "PASSENGER", createdAt: { gte: input.from, lte: input.to } } }),
    prisma.driver.count({ where: { createdAt: { gte: input.from, lte: input.to } } }),
    prisma.payment.groupBy({ by: ["status", "method"], where: { createdAt: { gte: input.from, lte: input.to } }, _count: true, _sum: { amountMinor: true } }),
    prisma.safetyIncident.count({ where: { createdAt: { gte: input.from, lte: input.to } } })
  ]);
  const completed = rides.filter((ride) => ride.status === "COMPLETED");
  const accepted = rides.filter((ride) => ride.acceptedAt);
  const average = (values: number[]) => values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
  res.json({ data: {
    period: input,
    rides: { total: rides.length, completed: completed.length, cancelled: rides.filter((ride) => ride.status === "CANCELLED").length, uniquePassengers: new Set(rides.map((ride) => ride.passengerId)).size, activeDrivers: new Set(rides.flatMap((ride) => ride.driverId ? [ride.driverId] : [])).size, averageAcceptanceSec: average(accepted.map((ride) => Math.round((ride.acceptedAt!.getTime() - ride.requestedAt.getTime()) / 1000))), averageTripSec: average(completed.filter((ride) => ride.completedAt).map((ride) => Math.round((ride.completedAt!.getTime() - ride.requestedAt.getTime()) / 1000))) },
    revenue: { grossMinor: completed.reduce((sum, ride) => sum + ride.fareMinor, 0), driverEarningsMinor: completed.reduce((sum, ride) => sum + ride.driverEarningsMinor, 0), platformCommissionMinor: completed.reduce((sum, ride) => sum + ride.companyCommissionMinor, 0), discountsMinor: completed.reduce((sum, ride) => sum + ride.discountMinor, 0), waitingFeesMinor: completed.reduce((sum, ride) => sum + ride.waitingFeeMinor, 0), tollsMinor: completed.reduce((sum, ride) => sum + ride.tollMinor, 0), currency: "LRD" },
    growth: { newPassengers: passengers, newDrivers: drivers }, payments, safetyIncidents: incidents
  } });
}));

api.get("/admin/promos", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const active = z.enum(["true", "false"]).optional().transform((value) => value == null ? undefined : value === "true").parse(req.query.active);
  const promotions = await prisma.promoCode.findMany({ where: active == null ? {} : { active }, orderBy: { createdAt: "desc" }, take: 100 });
  res.json({ data: promotions });
}));

api.patch("/admin/promos/:id", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ active: z.boolean().optional(), expiresAt: z.coerce.date().optional(), maxUses: z.number().int().positive().nullable().optional() }).refine((value) => Object.keys(value).length > 0, "At least one setting is required").parse(req.body);
  const promo = await prisma.promoCode.update({ where: { id: req.params.id }, data: { ...(input.active != null ? { active: input.active } : {}), ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}), ...(input.maxUses !== undefined ? { maxUses: input.maxUses } : {}) } });
  await writeAudit({ actorId: req.user!.sub, action: "PROMO_UPDATED", entityType: "PromoCode", entityId: promo.id, ipAddress: req.ip, metadata: { fields: Object.keys(input) } });
  res.json({ data: promo });
}));

api.get("/admin/passengers", authenticate, authorize("ADMIN", "SUPPORT"), asyncRoute(async (req, res) => {
  const status = z.enum(["PENDING", "ACTIVE", "SUSPENDED", "DEACTIVATED"]).optional().parse(req.query.status);
  const search = z.string().trim().max(80).optional().parse(req.query.search);
  const passengers = await prisma.user.findMany({
    where: { role: "PASSENGER", ...(status ? { status } : {}), ...(search ? { OR: [{ firstName: { contains: search, mode: "insensitive" } }, { lastName: { contains: search, mode: "insensitive" } }, { phone: { contains: search } }] } : {}) },
    select: { id: true, firstName: true, lastName: true, phone: true, email: true, status: true, createdAt: true, _count: { select: { rides: true, ratingsGiven: true } } },
    orderBy: { createdAt: "desc" }, take: 100
  });
  res.json({ data: passengers });
}));

api.patch("/admin/passengers/:id/status", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const status = z.object({ status: z.enum(["ACTIVE", "SUSPENDED", "DEACTIVATED"]) }).parse(req.body).status;
  const passenger = await prisma.user.findFirst({ where: { id: req.params.id, role: "PASSENGER" } });
  if (!passenger) return res.status(404).json({ error: { code: "PASSENGER_NOT_FOUND", message: "Passenger not found" } });
  const updated = await prisma.$transaction(async (tx) => {
    await lockIdentity(tx, passenger.id);
    const changed = await tx.user.update({ where: { id: passenger.id, role: "PASSENGER" }, data: { status, securityVersion: { increment: 1 } } });
    await tx.refreshToken.updateMany({ where: { userId: passenger.id, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.verificationToken.updateMany({ where: { userId: passenger.id, usedAt: null }, data: { usedAt: new Date() } });
    await tx.auditLog.create({ data: { actorId: req.user!.sub, action: `PASSENGER_${status}`, entityType: "User", entityId: passenger.id, ipAddress: req.ip } });
    return changed;
  });
  res.json({ data: { id: updated.id, status: updated.status } });
}));

api.get("/admin/reviews", authenticate, authorize("ADMIN", "SUPPORT"), asyncRoute(async (req, res) => {
  const status = z.enum(["PENDING", "PUBLISHED", "HIDDEN"]).default("PENDING").parse(req.query.status);
  const reviews = await prisma.rating.findMany({ where: { status }, include: { author: { select: { id: true, firstName: true, lastName: true } }, subject: { select: { id: true, firstName: true, lastName: true } }, ride: { select: { id: true, completedAt: true } } }, orderBy: { createdAt: "asc" }, take: 100 });
  res.json({ data: reviews });
}));

api.patch("/admin/reviews/:id", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const status = z.object({ status: z.enum(["PUBLISHED", "HIDDEN"]) }).parse(req.body).status;
  const review = await prisma.rating.update({ where: { id: req.params.id }, data: { status, moderatedAt: new Date(), moderatedById: req.user!.sub } });
  await writeAudit({ actorId: req.user!.sub, action: `REVIEW_${status}`, entityType: "Rating", entityId: review.id, ipAddress: req.ip });
  res.json({ data: review });
}));

api.get("/drivers/me/earnings", authenticate, authorize("DRIVER"), asyncRoute(async (req, res) => {
  const driver = await prisma.driver.findUnique({ where: { userId: req.user!.sub } });
  if (!driver) return res.status(404).json({ error: { code: "DRIVER_NOT_FOUND", message: "Driver profile not found" } });
  const totals = await prisma.ride.aggregate({
    where: { driverId: driver.id, status: "COMPLETED" },
    _sum: { driverEarningsMinor: true, companyCommissionMinor: true, fareMinor: true },
    _count: true
  });
  res.json({ data: { currency: "LRD", completedRides: totals._count, ...totals._sum } });
}));

api.get("/drivers/me/dashboard", authenticate, authorize("DRIVER"), asyncRoute(async (req, res) => {
  const driver = await prisma.driver.findUnique({
    where: { userId: req.user!.sub },
    include: { vehicle: true, kycCase: true, user: { select: { firstName: true, lastName: true } } }
  });
  if (!driver) return res.status(404).json({ error: { code: "DRIVER_NOT_FOUND", message: "Driver profile not found" } });
  const now = new Date();
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const weekStart = new Date(todayStart.getTime() - 6 * 86_400_000);
  const [earnings, todayEarnings, weekEarnings, cancelledRides, rating, activeRide, unreadNotifications, wallet] = await Promise.all([
    prisma.ride.aggregate({ where: { driverId: driver.id, status: "COMPLETED" }, _sum: { driverEarningsMinor: true }, _count: true }),
    prisma.ride.aggregate({ where: { driverId: driver.id, status: "COMPLETED", completedAt: { gte: todayStart } }, _sum: { driverEarningsMinor: true }, _count: true }),
    prisma.ride.aggregate({ where: { driverId: driver.id, status: "COMPLETED", completedAt: { gte: weekStart } }, _sum: { driverEarningsMinor: true }, _count: true }),
    prisma.ride.count({ where: { driverId: driver.id, status: "CANCELLED" } }),
    prisma.rating.aggregate({ where: { subjectId: req.user!.sub }, _avg: { score: true }, _count: true }),
    prisma.ride.findFirst({
      where: { driverId: driver.id, status: { in: ["DRIVER_ASSIGNED", "DRIVER_ARRIVING", "DRIVER_ARRIVED", "PASSENGER_BOARDED", "IN_PROGRESS"] } },
      include: { passenger: { select: { id: true, firstName: true, lastName: true, phone: true, profilePhoto: { select: { id: true } } } } },
      orderBy: { requestedAt: "desc" }
    }),
    prisma.notification.count({ where: { userId: req.user!.sub, readAt: null } }),
    prisma.wallet.upsert({ where: { userId: req.user!.sub }, update: {}, create: { userId: req.user!.sub }, select: { balanceMinor: true, currency: true } })
  ]);
  res.json({
    data: {
      driver: { id: driver.id, firstName: driver.user.firstName, lastName: driver.user.lastName, status: driver.status, verifiedAt: driver.verifiedAt, onboardingStep: driver.onboardingStep, kycStatus: driver.kycCase?.status ?? null, vehicle: driver.vehicle },
      earnings: {
        currency: "LRD",
        completedRides: earnings._count,
        driverEarningsMinor: earnings._sum.driverEarningsMinor ?? 0,
        today: { completedRides: todayEarnings._count, driverEarningsMinor: todayEarnings._sum.driverEarningsMinor ?? 0 },
        lastSevenDays: { completedRides: weekEarnings._count, driverEarningsMinor: weekEarnings._sum.driverEarningsMinor ?? 0 }
      },
      performance: { completedRides: earnings._count, cancelledRides, completionRate: earnings._count + cancelledRides ? earnings._count / (earnings._count + cancelledRides) : 0 },
      wallet,
      rating: { average: rating._avg.score, count: rating._count },
      activeRide: activeRide ? { ...activeRide, passenger: { id: activeRide.passenger.id, firstName: activeRide.passenger.firstName, lastName: activeRide.passenger.lastName, phone: activeRide.passenger.phone, photoAvailable: Boolean(activeRide.passenger.profilePhoto), photoUrl: `/rides/${activeRide.id}/peer-photo` } } : null,
      unreadNotifications
    }
  });
}));

api.get("/drivers/me/availability-schedule", authenticate, authorize("DRIVER"), asyncRoute(async (req, res) => {
  const driver = await prisma.driver.findUnique({ where: { userId: req.user!.sub }, select: { id: true } });
  if (!driver) return res.status(404).json({ error: { code: "DRIVER_NOT_FOUND", message: "Driver profile not found" } });
  res.json({ data: await prisma.driverAvailability.findMany({ where: { driverId: driver.id, endsAt: { gte: new Date() }, active: true }, orderBy: { startsAt: "asc" }, take: 100 }) });
}));

api.post("/drivers/me/availability-schedule", authenticate, authorize("DRIVER"), asyncRoute(async (req, res) => {
  const input = z.object({ startsAt: z.coerce.date(), endsAt: z.coerce.date() }).refine((value) => validateAvailabilityWindow(value.startsAt, value.endsAt), "Availability must be a future window of 24 hours or less").parse(req.body);
  const driver = await prisma.driver.findUnique({ where: { userId: req.user!.sub }, select: { id: true } });
  if (!driver) return res.status(404).json({ error: { code: "DRIVER_NOT_FOUND", message: "Driver profile not found" } });
  const overlap = await prisma.driverAvailability.count({ where: { driverId: driver.id, active: true, startsAt: { lt: input.endsAt }, endsAt: { gt: input.startsAt } } });
  if (overlap) return res.status(409).json({ error: { code: "AVAILABILITY_OVERLAP", message: "Availability windows cannot overlap" } });
  res.status(201).json({ data: await prisma.driverAvailability.create({ data: { driverId: driver.id, ...input } }) });
}));

api.delete("/drivers/me/availability-schedule/:id", authenticate, authorize("DRIVER"), asyncRoute(async (req, res) => {
  const driver = await prisma.driver.findUnique({ where: { userId: req.user!.sub }, select: { id: true } });
  if (!driver) return res.status(404).json({ error: { code: "DRIVER_NOT_FOUND", message: "Driver profile not found" } });
  const cancelled = await prisma.driverAvailability.updateMany({ where: { id: req.params.id, driverId: driver.id, startsAt: { gt: new Date() } }, data: { active: false } });
  if (!cancelled.count) return res.status(404).json({ error: { code: "WINDOW_NOT_FOUND", message: "Future availability window not found" } });
  res.status(204).send();
}));

api.post("/drivers/me/availability", authenticate, authorize("DRIVER"), asyncRoute(async (req, res) => {
  const status = z.object({ status: z.enum(["AVAILABLE", "OFFLINE"]) }).parse(req.body).status;
  const driver = await prisma.driver.findUnique({ where: { userId: req.user!.sub }, include: { vehicle: true, kycCase: true } });
  if (!driver) return res.status(404).json({ error: { code: "DRIVER_NOT_FOUND", message: "Driver profile not found" } });
  if (status === "AVAILABLE" && (!driver.verifiedAt || driver.kycCase?.status !== "APPROVED" || !driver.vehicle?.active)) return res.status(422).json({ error: { code: "DRIVER_NOT_READY", message: "Approved verification and an active vehicle are required" } });
  if (["ON_TRIP", "SUSPENDED"].includes(driver.status)) return res.status(409).json({ error: { code: "DRIVER_LOCKED", message: "Availability cannot change during a trip or suspension" } });
  const updated = await prisma.$transaction(async (tx) => {
    await lockIdentity(tx, req.user!.sub);
    const changed = await tx.driver.updateMany({ where: { id: driver.id, status: { in: ["OFFLINE", "AVAILABLE"] }, ...(status === "AVAILABLE" ? eligibleDriverWhere() : {}) }, data: { status } });
    if (changed.count !== 1) throw new SecurityOperationError(409, "DRIVER_NOT_READY", "Approved KYC, reviewed documents and current vehicle compliance are required");
    return tx.driver.findUniqueOrThrow({ where: { id: driver.id } });
  });
  res.json({ data: updated });
}));

api.post("/payments/webhooks/:provider", asyncRoute(async (req, res) => {
  if (!config.PAYMENTS_ENABLED) return res.status(503).json({ error: { code: "PAYMENT_METHOD_DISABLED", message: "Electronic payments are disabled" } });
  if (!verifyWebhookSignature(req.rawBody ?? "", req.header("x-libswiftride-signature") ?? "", config.PAYMENT_WEBHOOK_SECRET)) {
    return res.status(401).json({ error: { code: "INVALID_SIGNATURE", message: "Webhook signature invalid" } });
  }
  const event = z.object({ providerRef: z.string(), status: z.enum(["CAPTURED", "FAILED", "REFUNDED"]) }).parse(req.body);
  const payment = await prisma.payment.findUnique({ where: { providerRef: event.providerRef } });
  if (!payment) return res.status(204).send();
  const transitions = { PENDING: ["CAPTURED", "FAILED"], AUTHORIZED: ["CAPTURED", "FAILED"], CAPTURED: ["REFUNDED"], FAILED: [], REFUNDED: [] } as const;
  if (!(transitions[payment.status] as readonly string[]).includes(event.status)) return res.status(204).send();
  await prisma.$transaction(async (tx) => {
    await tx.payment.update({ where: { id: payment.id }, data: { status: event.status, ...(event.status === "CAPTURED" ? { capturedAt: new Date() } : {}) } });
    if (event.status === "REFUNDED") await tx.refund.updateMany({ where: { paymentId: payment.id, status: { in: ["APPROVED", "PROCESSING"] } }, data: { status: "COMPLETED" } });
  });
  res.status(204).send();
}));

api.get("/admin/overview", authenticate, authorize("ADMIN"), asyncRoute(async (_req, res) => {
  res.setHeader("cache-control", "private, no-store");
  const [activeRides, availableDrivers, captured] = await Promise.all([
    prisma.ride.count({ where: { status: { in: ["SEARCHING", "DRIVER_ASSIGNED", "DRIVER_ARRIVING", "DRIVER_ARRIVED", "PASSENGER_BOARDED", "IN_PROGRESS"] } } }),
    prisma.driver.count({ where: { status: "AVAILABLE" } }),
    prisma.payment.aggregate({ where: { status: "CAPTURED", currency: "LRD" }, _sum: { amountMinor: true } })
  ]);
  const [users, completedRides, ratings] = await Promise.all([
    prisma.user.groupBy({ by: ["role"], _count: true }),
    prisma.ride.count({ where: { status: "COMPLETED" } }),
    prisma.rating.aggregate({ _avg: { score: true } })
  ]);
  const operational = await adminOperationalSnapshot(prisma, () => redis.ping());
  res.json({ data: { activeRides, availableDrivers, completedRides, users, averageRating: ratings._avg.score, grossBookingsMinor: captured._sum.amountMinor ?? 0, currency: "LRD", operational } });
}));

api.get("/admin/settings/payments", authenticate, authorize("ADMIN"), asyncRoute(async (_req, res) => {
  res.setHeader("cache-control", "private, no-store");
  res.json({ data: adminPaymentConfiguration() });
}));

api.post("/admin/corporate/accounts", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ name: z.string().trim().min(2).max(120), billingEmail: z.email(), managerId: z.uuid(), monthlyBudgetMinor: z.number().int().positive() }).parse(req.body);
  const manager = await prisma.user.findUnique({ where: { id: input.managerId } });
  if (!manager || !["PASSENGER", "BUSINESS_MANAGER"].includes(manager.role)) return res.status(422).json({ error: { code: "INVALID_MANAGER", message: "Select an eligible account manager" } });
  const account = await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: manager.id }, data: { role: "BUSINESS_MANAGER" } });
    return tx.corporateAccount.create({ data: input });
  });
  await writeAudit({ actorId: req.user!.sub, action: "CORPORATE_ACCOUNT_CREATED", entityType: "CorporateAccount", entityId: account.id, ipAddress: req.ip });
  res.status(201).json({ data: account });
}));

api.get("/corporate/account", authenticate, authorize("BUSINESS_MANAGER", "ADMIN"), asyncRoute(async (req, res) => {
  const accountId = z.string().uuid().optional().parse(req.query.accountId);
  const account = await prisma.corporateAccount.findFirst({
    where: req.user!.role === "ADMIN" ? (accountId ? { id: accountId } : {}) : { managerId: req.user!.sub },
    include: { employees: { include: { user: { select: { id: true, firstName: true, lastName: true, email: true, status: true } } }, orderBy: { createdAt: "desc" } } }
  });
  if (!account) return res.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "Corporate account not found" } });
  const period = utcMonthBounds();
  const spend = await prisma.ride.aggregate({ where: { corporateEmployee: { accountId: account.id }, requestedAt: { gte: period.from, lt: period.to }, status: { not: "CANCELLED" } }, _sum: { fareMinor: true }, _count: true });
  res.json({ data: { ...account, currentMonth: { rides: spend._count, spendMinor: spend._sum.fareMinor ?? 0, remainingBudgetMinor: Math.max(0, account.monthlyBudgetMinor - (spend._sum.fareMinor ?? 0)), currency: "LRD", periodFrom: period.from, periodTo: period.to } } });
}));

api.get("/corporate/rides", authenticate, authorize("BUSINESS_MANAGER", "ADMIN"), asyncRoute(async (req, res) => {
  res.setHeader("cache-control", "private, no-store");
  res.json(await businessTravelReport(prisma, { id: req.user!.sub, role: req.user!.role }, req.query));
}));

api.post("/corporate/employees", authenticate, authorize("BUSINESS_MANAGER", "ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ accountId: z.uuid(), userId: z.uuid(), monthlyLimitMinor: z.number().int().positive() }).parse(req.body);
  const account = await prisma.corporateAccount.findFirst({ where: { id: input.accountId, ...(req.user!.role === "ADMIN" ? {} : { managerId: req.user!.sub }), active: true } });
  if (!account || input.monthlyLimitMinor > account.monthlyBudgetMinor) return res.status(422).json({ error: { code: "INVALID_EMPLOYEE_LIMIT", message: "Account access or employee limit is invalid" } });
  const employee = await prisma.corporateEmployee.create({ data: input });
  await writeAudit({ actorId: req.user!.sub, action: "CORPORATE_EMPLOYEE_ADDED", entityType: "CorporateEmployee", entityId: employee.id, ipAddress: req.ip, metadata: { accountId: account.id } });
  res.status(201).json({ data: employee });
}));

api.patch("/corporate/employees/:id", authenticate, authorize("BUSINESS_MANAGER", "ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ active: z.boolean().optional(), monthlyLimitMinor: z.number().int().positive().optional() }).refine((value) => Object.keys(value).length > 0).parse(req.body);
  const employee = await prisma.corporateEmployee.findUnique({ where: { id: req.params.id }, include: { account: true } });
  if (!employee || (req.user!.role !== "ADMIN" && employee.account.managerId !== req.user!.sub)) return res.status(404).json({ error: { code: "EMPLOYEE_NOT_FOUND", message: "Employee not found" } });
  if (input.monthlyLimitMinor && input.monthlyLimitMinor > employee.account.monthlyBudgetMinor) return res.status(422).json({ error: { code: "INVALID_EMPLOYEE_LIMIT", message: "Employee limit exceeds the account budget" } });
  const updated = await prisma.corporateEmployee.update({ where: { id: employee.id }, data: { ...(input.active != null ? { active: input.active } : {}), ...(input.monthlyLimitMinor != null ? { monthlyLimitMinor: input.monthlyLimitMinor } : {}) } });
  await writeAudit({ actorId: req.user!.sub, action: "CORPORATE_EMPLOYEE_UPDATED", entityType: "CorporateEmployee", entityId: updated.id, ipAddress: req.ip, metadata: { fields: Object.keys(input) } });
  res.json({ data: updated });
}));

api.post("/fleet/drivers", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ fleetId: z.uuid(), driverId: z.uuid(), evidenceReference: z.string().trim().min(8).max(200) }).parse(req.body);
  await prisma.$transaction(async (tx) => {
    await lockDriverIdentity(tx, input.driverId);
    await requireActiveAdministrator(tx, req.user!.sub);
    const fleet = await tx.fleet.findUnique({ where: { id: input.fleetId } });
    if (!fleet) throw new SecurityOperationError(404, "FLEET_NOT_FOUND", "Fleet not found");
    const assigned = await tx.driver.updateMany({ where: { id: input.driverId, fleetId: null, status: { in: ["OFFLINE", "AVAILABLE"] }, user: { status: "ACTIVE", role: "DRIVER" } }, data: { fleetId: fleet.id, status: "OFFLINE" } });
    if (!assigned.count) throw new SecurityOperationError(409, "DRIVER_UNAVAILABLE", "Driver is already assigned, inactive or on a trip");
    await tx.vehicle.updateMany({ where: { driverId: input.driverId }, data: { complianceVerifiedAt: null, complianceVerifiedById: null } });
    await tx.auditLog.create({ data: { actorId: req.user!.sub, action: "FLEET_DRIVER_ASSIGNED", entityType: "Driver", entityId: input.driverId, metadata: { fleetId: fleet.id, evidenceReference: input.evidenceReference, complianceReviewRequired: true } } });
  });
  res.status(201).json({ data: { fleetId: input.fleetId, driverId: input.driverId } });
}));

api.delete("/fleet/drivers/:id", authenticate, authorize("FLEET_MANAGER", "ADMIN"), asyncRoute(async (req, res) => {
  await prisma.$transaction(async (tx) => {
    await lockDriverIdentity(tx, z.uuid().parse(req.params.id));
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${req.user!.sub} FOR SHARE`;
    const actor = await tx.user.findUnique({ where: { id: req.user!.sub }, select: { role: true, status: true } });
    await tx.$queryRaw`SELECT id FROM "Fleet" WHERE id = (SELECT "fleetId" FROM "Driver" WHERE id = ${req.params.id}) FOR SHARE`;
    const driver = await tx.driver.findUnique({ where: { id: req.params.id }, include: { fleet: true } });
    if (!driver?.fleet || driver.status === "ON_TRIP" || actor?.status !== "ACTIVE" || (actor.role !== "ADMIN" && (actor.role !== "FLEET_MANAGER" || driver.fleet.managerId !== req.user!.sub))) throw new SecurityOperationError(409, "DRIVER_CANNOT_BE_REMOVED", "Driver is unavailable for removal");
    await tx.driver.update({ where: { id: driver.id }, data: { fleetId: null, ...(driver.status !== "SUSPENDED" ? { status: "OFFLINE" } : {}) } });
    await tx.vehicle.updateMany({ where: { driverId: driver.id }, data: { driverId: null, complianceVerifiedAt: null, complianceVerifiedById: null } });
    await tx.auditLog.create({ data: { actorId: req.user!.sub, action: "FLEET_DRIVER_REMOVED", entityType: "Driver", entityId: driver.id, metadata: { fleetId: driver.fleet.id } } });
  });
  res.status(204).send();
}));

api.post("/admin/incentives", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ name: z.string().trim().min(2).max(120), minimumRides: z.number().int().positive(), bonusMinor: z.number().int().positive(), startsAt: z.coerce.date(), endsAt: z.coerce.date(), fleetId: z.uuid().optional() }).refine((value) => value.endsAt > value.startsAt).parse(req.body);
  const { fleetId, ...programInput } = input;
  const program = await prisma.incentiveProgram.create({ data: { ...programInput, ...(fleetId ? { fleetId } : {}) } });
  await writeAudit({ actorId: req.user!.sub, action: "INCENTIVE_CREATED", entityType: "IncentiveProgram", entityId: program.id, ipAddress: req.ip });
  res.status(201).json({ data: program });
}));

api.get("/drivers/me/incentives", authenticate, authorize("DRIVER"), asyncRoute(async (req, res) => {
  const driver = await prisma.driver.findUnique({ where: { userId: req.user!.sub } });
  if (!driver) return res.status(404).json({ error: { code: "DRIVER_NOT_FOUND", message: "Driver not found" } });
  const programs = await prisma.incentiveProgram.findMany({ where: { active: true, endsAt: { gte: new Date() }, OR: [{ fleetId: null }, { fleetId: driver.fleetId }] }, include: { awards: { where: { driverId: driver.id } } }, orderBy: { endsAt: "asc" } });
  const data = await Promise.all(programs.map(async (program) => ({ ...program, completedRides: await prisma.ride.count({ where: { driverId: driver.id, status: "COMPLETED", completedAt: { gte: program.startsAt, lte: program.endsAt } } }), awarded: Boolean(program.awards.length) })));
  res.json({ data });
}));

api.get("/admin/settings/commission", authenticate, authorize("ADMIN"), asyncRoute(async (_req, res) => {
  const history = await prisma.commissionPolicy.findMany({ orderBy: { effectiveAt: "desc" }, take: 50 });
  res.json({ data: { enforced: { driverShareBps: DRIVER_SHARE_BPS, companyCommissionBps: COMPANY_SHARE_BPS }, editable: false, history } });
}));

api.post("/admin/settings/commission", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ driverShareBps: z.literal(DRIVER_SHARE_BPS), companyCommissionBps: z.literal(COMPANY_SHARE_BPS), effectiveAt: z.coerce.date(), reason: z.string().trim().min(10).max(500) }).parse(req.body);
  const snapshot = await prisma.commissionPolicy.create({ data: { ...input, createdById: req.user!.sub } });
  await writeAudit({ actorId: req.user!.sub, action: "COMMISSION_POLICY_ACKNOWLEDGED", entityType: "CommissionPolicy", entityId: snapshot.id, ipAddress: req.ip, metadata: { driverShareBps: DRIVER_SHARE_BPS, companyCommissionBps: COMPANY_SHARE_BPS } });
  res.status(201).json({ data: snapshot });
}));

api.get("/geofence-zones", authenticate, authorize("ADMIN", "DISPATCHER"), asyncRoute(async (_req, res) => {
  res.json({ data: await prisma.geofenceZone.findMany({ orderBy: { name: "asc" } }) });
}));

api.post("/admin/geofence-zones", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ name: z.string().trim().min(2).max(100), centerLatitude: z.number().min(-90).max(90), centerLongitude: z.number().min(-180).max(180), radiusM: z.number().int().min(100).max(100_000), multiplierBps: z.number().int().min(10_000).max(30_000), airportCode: z.string().trim().min(3).max(8).optional() }).parse(req.body);
  const { airportCode, ...zoneInput } = input;
  const zone = await prisma.geofenceZone.create({ data: { ...zoneInput, ...(airportCode ? { airportCode } : {}) } });
  await writeAudit({ actorId: req.user!.sub, action: "GEOFENCE_CREATED", entityType: "GeofenceZone", entityId: zone.id, ipAddress: req.ip });
  res.status(201).json({ data: zone });
}));

api.get("/dispatch/airport-pickups", authenticate, authorize("DISPATCHER", "ADMIN"), asyncRoute(async (_req, res) => {
  const pickups = await prisma.airportPickup.findMany({ where: { ride: { status: { notIn: ["COMPLETED", "CANCELLED"] } } }, include: { ride: { include: { driver: { include: { user: { select: { firstName: true, lastName: true } } } } } } }, orderBy: { arrivalAt: "asc" }, take: 200 });
  res.json({ data: pickups });
}));

api.post("/deliveries", authenticate, authorize("PASSENGER"), asyncRoute(async (req, res) => {
  const input = z.object({ pickup: location, dropoff: location, recipientName: z.string().trim().min(2).max(120), recipientPhone: z.string().min(8).max(20), packageDescription: z.string().trim().min(3).max(300) }).parse(req.body);
  const idempotencyKey = z.string().min(8).parse(req.header("idempotency-key"));
  const replay = await prisma.delivery.findUnique({ where: { customerId_idempotencyKey: { customerId: req.user!.sub, idempotencyKey } } });
  if (replay) return res.json({ data: replay });
  const fareMinor = Math.max(500, Math.round(distanceMetres(input.pickup, input.dropoff) * 0.2));
  const split = calculateSplit(fareMinor);
  const delivery = await prisma.delivery.create({ data: { customerId: req.user!.sub, idempotencyKey, pickupAddress: input.pickup.address, pickupLatitude: input.pickup.latitude, pickupLongitude: input.pickup.longitude, dropoffAddress: input.dropoff.address, dropoffLatitude: input.dropoff.latitude, dropoffLongitude: input.dropoff.longitude, recipientName: input.recipientName, recipientPhone: input.recipientPhone, packageDescription: input.packageDescription, fareMinor, ...split } });
  res.status(201).json({ data: delivery });
}));

api.get("/deliveries", authenticate, asyncRoute(async (req, res) => {
  const driver = req.user!.role === "DRIVER" ? await prisma.driver.findUnique({ where: { userId: req.user!.sub } }) : null;
  const where = req.user!.role === "PASSENGER" ? { customerId: req.user!.sub } : driver ? { driverId: driver.id } : ["ADMIN", "DISPATCHER", "SUPPORT"].includes(req.user!.role) ? {} : null;
  if (!where) return res.status(403).json({ error: { code: "FORBIDDEN", message: "Delivery access denied" } });
  res.json({ data: await prisma.delivery.findMany({ where, orderBy: { requestedAt: "desc" }, take: 100 }) });
}));

api.post("/dispatch/deliveries/:id/assign", authenticate, authorize("DISPATCHER", "ADMIN"), asyncRoute(async (req, res) => {
  const driverId = z.object({ driverId: z.uuid() }).parse(req.body).driverId;
  const delivery = await prisma.$transaction(async (tx) => {
    const claimed = await tx.driver.updateMany({ where: { id: driverId, status: "AVAILABLE", verifiedAt: { not: null } }, data: { status: "ON_TRIP" } });
    if (!claimed.count) throw new Error("Driver is unavailable");
    return tx.delivery.update({ where: { id: req.params.id, status: "REQUESTED" }, data: { driverId, status: "ASSIGNED" } });
  });
  await writeAudit({ actorId: req.user!.sub, action: "DELIVERY_ASSIGNED", entityType: "Delivery", entityId: delivery.id, ipAddress: req.ip, metadata: { driverId } });
  res.json({ data: delivery });
}));

api.post("/deliveries/:id/transitions", authenticate, authorize("PASSENGER", "DRIVER", "ADMIN", "DISPATCHER"), asyncRoute(async (req, res) => {
  const input = z.object({ status: z.enum(["PICKED_UP", "IN_TRANSIT", "DELIVERED", "CANCELLED"]), proofOfDeliveryRef: z.string().trim().min(8).max(240).optional() }).refine((value) => value.status !== "DELIVERED" || Boolean(value.proofOfDeliveryRef)).parse(req.body);
  const delivery = await prisma.delivery.findUnique({ where: { id: req.params.id }, include: { driver: true } });
  if (!delivery) return res.status(404).json({ error: { code: "DELIVERY_NOT_FOUND", message: "Delivery not found" } });
  const allowed = { ASSIGNED: ["PICKED_UP", "CANCELLED"], PICKED_UP: ["IN_TRANSIT", "CANCELLED"], IN_TRANSIT: ["DELIVERED", "CANCELLED"], REQUESTED: ["CANCELLED"], DELIVERED: [], CANCELLED: [] } as const;
  if (!(allowed[delivery.status] as readonly string[]).includes(input.status)) return res.status(409).json({ error: { code: "INVALID_DELIVERY_TRANSITION", message: "Delivery transition is not allowed" } });
  const participant = delivery.customerId === req.user!.sub || delivery.driver?.userId === req.user!.sub || ["ADMIN", "DISPATCHER"].includes(req.user!.role);
  if (!participant) return res.status(403).json({ error: { code: "FORBIDDEN", message: "Delivery access denied" } });
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.delivery.update({ where: { id: delivery.id, status: delivery.status }, data: { status: input.status, ...(input.status === "DELIVERED" ? { proofOfDeliveryRef: input.proofOfDeliveryRef!, completedAt: new Date() } : {}) } });
    if (delivery.driverId && ["DELIVERED", "CANCELLED"].includes(input.status)) await tx.driver.update({ where: { id: delivery.driverId }, data: { status: "AVAILABLE" } });
    return row;
  });
  res.json({ data: updated });
}));

api.get("/ride-passes/products", authenticate, asyncRoute(async (_req, res) => {
  res.json({ data: await prisma.ridePassProduct.findMany({ where: { active: true }, orderBy: { priceMinor: "asc" } }) });
}));

api.get("/ride-passes/me", authenticate, authorize("PASSENGER"), asyncRoute(async (req, res) => {
  res.json({ data: await prisma.ridePass.findMany({ where: { userId: req.user!.sub }, include: { product: true }, orderBy: { createdAt: "desc" } }) });
}));

api.post("/admin/ride-pass-products", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ name: z.string().trim().min(2).max(100), priceMinor: z.number().int().positive(), rideCredits: z.number().int().positive().max(100), validityDays: z.number().int().min(1).max(366) }).parse(req.body);
  const product = await prisma.ridePassProduct.create({ data: input });
  await writeAudit({ actorId: req.user!.sub, action: "RIDE_PASS_PRODUCT_CREATED", entityType: "RidePassProduct", entityId: product.id, ipAddress: req.ip });
  res.status(201).json({ data: product });
}));

api.post("/admin/ride-passes/grant", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ productId: z.uuid(), userId: z.uuid(), reason: z.string().trim().min(10).max(300) }).parse(req.body);
  const product = await prisma.ridePassProduct.findUniqueOrThrow({ where: { id: input.productId } });
  const startsAt = new Date();
  const pass = await prisma.ridePass.create({ data: { productId: product.id, userId: input.userId, ridesRemaining: product.rideCredits, startsAt, expiresAt: new Date(startsAt.getTime() + product.validityDays * 86_400_000) } });
  await writeAudit({ actorId: req.user!.sub, action: "RIDE_PASS_GRANTED", entityType: "RidePass", entityId: pass.id, ipAddress: req.ip, metadata: { reason: input.reason } });
  res.status(201).json({ data: pass });
}));

api.post("/admin/campaigns", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ name: z.string().trim().min(2).max(120), budgetMinor: z.number().int().positive(), startsAt: z.coerce.date(), endsAt: z.coerce.date() }).refine((value) => value.endsAt > value.startsAt).parse(req.body);
  const campaign = await prisma.couponCampaign.create({ data: input });
  await writeAudit({ actorId: req.user!.sub, action: "COUPON_CAMPAIGN_CREATED", entityType: "CouponCampaign", entityId: campaign.id, ipAddress: req.ip });
  res.status(201).json({ data: campaign });
}));

api.get("/admin/campaigns", authenticate, authorize("ADMIN"), asyncRoute(async (_req, res) => {
  res.json({ data: await prisma.couponCampaign.findMany({ include: { promoCodes: true }, orderBy: { createdAt: "desc" }, take: 100 }) });
}));

api.get("/admin/fraud-signals", authenticate, authorize("ADMIN", "SUPPORT"), asyncRoute(async (req, res) => {
  const action = z.enum(["REVIEW", "BLOCK"]).optional().parse(req.query.action);
  res.json({ data: await prisma.fraudSignal.findMany({ where: { ...(action ? { action } : {}), reviewedAt: null }, orderBy: { createdAt: "desc" }, take: 200 }) });
}));

api.patch("/admin/fraud-signals/:id/review", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const signal = await prisma.fraudSignal.update({ where: { id: req.params.id }, data: { reviewedAt: new Date(), reviewedById: req.user!.sub } });
  await writeAudit({ actorId: req.user!.sub, action: "FRAUD_SIGNAL_REVIEWED", entityType: "FraudSignal", entityId: signal.id, ipAddress: req.ip });
  res.json({ data: signal });
}));

api.get("/admin/audit-logs", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional(), actorId: z.uuid().optional(), action: z.string().max(100).optional(), entityType: z.string().max(100).optional(), cursor: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
  const rows = await prisma.auditLog.findMany({ where: { ...(input.actorId ? { actorId: input.actorId } : {}), ...(input.action ? { action: input.action } : {}), ...(input.entityType ? { entityType: input.entityType } : {}), ...((input.from || input.to) ? { createdAt: { ...(input.from ? { gte: input.from } : {}), ...(input.to ? { lte: input.to } : {}) } } : {}) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: input.limit + 1, ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}) });
  const page = rows.slice(0, input.limit);
  res.json({ data: page, page: { nextCursor: rows.length > input.limit ? page.at(-1)?.id : null } });
}));

api.get("/reports/advanced", authenticate, authorize("ADMIN"), asyncRoute(async (req, res) => {
  const input = z.object({ from: z.coerce.date(), to: z.coerce.date() }).refine((value) => value.to > value.from && value.to.getTime() - value.from.getTime() <= 366 * 86_400_000).parse(req.query);
  const [rides, deliveries, corporate, incentives, campaigns, fraud] = await Promise.all([
    prisma.ride.groupBy({ by: ["serviceType", "status"], where: { requestedAt: { gte: input.from, lte: input.to } }, _count: true, _sum: { fareMinor: true, driverEarningsMinor: true, companyCommissionMinor: true } }),
    prisma.delivery.groupBy({ by: ["status"], where: { requestedAt: { gte: input.from, lte: input.to } }, _count: true, _sum: { fareMinor: true, driverEarningsMinor: true, companyCommissionMinor: true } }),
    prisma.ride.aggregate({ where: { corporateEmployeeId: { not: null }, requestedAt: { gte: input.from, lte: input.to } }, _count: true, _sum: { fareMinor: true } }),
    prisma.driverIncentive.aggregate({ where: { awardedAt: { gte: input.from, lte: input.to } }, _count: true, _sum: { amountMinor: true } }),
    prisma.couponCampaign.aggregate({ where: { createdAt: { lte: input.to }, endsAt: { gte: input.from } }, _count: true, _sum: { budgetMinor: true, spentMinor: true } }),
    prisma.fraudSignal.groupBy({ by: ["action"], where: { createdAt: { gte: input.from, lte: input.to } }, _count: true })
  ]);
  res.json({ data: { period: input, rides, deliveries, corporate, incentives, campaigns, fraud, commission: { driverShareBps: DRIVER_SHARE_BPS, companyCommissionBps: COMPANY_SHARE_BPS }, currency: "LRD" } });
}));
