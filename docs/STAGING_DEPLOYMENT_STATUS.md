# Staging deployment status — 2026-10-03

## STAGING DEPLOYMENT STATUS

Repository configuration reconciled for the existing LibSwiftRide Staging / Staging environment. No deployment or live configuration change was performed. Existing resource identities and last observed failure are recorded in RENDER_STAGING_CHECKLIST.md; current Render state requires a fresh authenticated check. Zoho SMTP uses the existing adapter (admin authentication, support sender/reply-to, STARTTLS on 587). Mapbox remains the staging routing provider. Secrets are entered directly in Render only.

Local branch inspected at 1f48311 with additional uncommitted changes. This document does not certify the working tree, remote revision or deployment. Required verification must pass on the reviewed release. Migration execution, Git publishing and deployment require explicit approval.

## Repository verification — 2026-10-03

- pnpm lint, pnpm typecheck and pnpm build: exit 0; all 11 tasks in each command used local cache.
- Focused API configuration, notifications and routing tests: 3 files / 30 tests passed freshly outside the filesystem sandbox, using synthetic fixtures and loopback test targets.
- pnpm test: failed (exit 1) because esbuild was denied filesystem access loading API/passenger test configuration. Full acceptance is not certified.
- docker compose config --quiet: exit 0, with Docker client configuration access warnings. No image startup or migration was performed.
- Render's authenticated Blueprint validation and live environment/delivery/storage/routing/health checks remain pending. No credential values were inspected or changed.

## Follow-up verification — 2026-10-03

- Fresh API run outside the filesystem sandbox: 40 test files / 231 tests passed (exit 0), using `vitest run --exclude '**/*.acceptance.test.ts'`. Database-dependent acceptance files were excluded; this is not full integration certification.
- Fresh remaining-workspace run: `pnpm test --filter='!@libswiftride/api' --force` passed (12 tasks, no cache; exit 0). SDK 9, KYC scanner 8, passenger 16 and driver 10 tests passed; other selected packages had no test files.
- Total executed tests across these two runs: 274 passed. The earlier filesystem errors were avoided by executing these bounded checks outside the sandbox; no application safeguards were weakened.
- Docker engine is unavailable, so database/Redis acceptance and Docker runtime validation remain pending. No migrations were applied.
- The Render staging environment page could not open because dashboard.render.com returned ERR_NAME_NOT_RESOLVED. Current key presence, deployment logs, Blueprint validation and deployed health remain unverified.
- No live settings, credentials, production resources or Git history were changed. Live payment configuration remains disabled in the staging blueprint.

## Acceptance investigation — 2026-10-05

The full uncached test run started after Docker became available. The vehicle-provisioning acceptance file reported 23 failures because the local test database lacked User.securityVersion. Both the repository schema and generated Prisma client contain this field, so the observed error is a database schema mismatch, not a stale generated client. The repository migration 202609080001_session_concurrency adds the column and nonnegative constraint, adds/backfills RefreshToken.familyId, and creates its index.

A previous read found 45 public tables and 16 completed migration records, but counts alone do not establish which migrations are applied or whether schema drift exists. There are currently 17 repository migration directories. The attempt to read applied migration names on October 5 failed because the Docker engine was unavailable. Do not mark migrations synchronized or apply/reset schema based only on these counts.

The previous process session is no longer available; its final aggregate result was not recovered. The last fully completed test evidence remains the 274 passing database-independent tests from October 3. Restart Docker, compare applied migration names and actual schema, review any drift, then obtain explicit approval before applying local test migrations. Render live state remains unverified. No migration, deployment or live setting change was performed during this investigation.

## SERVICES ONLINE

Current health unverified. Existing staging API: https://libswiftride-transport-platform-1.onrender.com. Last observed deployment failed at e0b1dfa. Static-site names remain proposals; verify actual resources before use.

## DATABASE/MIGRATIONS

Local isolated PostgreSQL/Redis acceptance previously passed. Remote staging database, Redis connectivity and migration status are pending deployment.

## AUTHENTICATION

Local regression passed previously. Remote login, refresh/revocation, MFA, Zoho verification/reset delivery and suspended-account checks pending.

## PASSENGER JOURNEY

Remote booking, tracking, cash completion, receipt/rating and second-passenger isolation pending.

## DRIVER JOURNEY

Remote fictional KYC uploads, authorized vehicle provisioning, online eligibility, acceptance, pickup and completion pending.

## DISPATCH

Remote matching, offer/retry, manual assignment, expired-compliance rejection and WebSocket fan-out pending.

## CASH ACCOUNTING

Local financial regressions passed previously. Remote balanced settlement, referral uniqueness, collection, payout, refund/reversal, adjustments and reconciliation pending. All electronic payments stay disabled.

## ADMIN/FLEET

Test account bootstrap and MFA not yet performed remotely. Audited fleet enrollment and cross-fleet denial pending.

## SECURITY CHECKS

No deployed security checks have run for the new staging release. CORS, HTTPS/session behavior, signed storage URLs, role denials, metrics authentication and session-bound WebSocket delivery must be verified.

## KNOWN ISSUES

- Exact release assembly still needs a decision on preserved uncommitted development; prior local tests included it.
- Private staging bucket, its browser CORS, Mapbox credentials and Zoho app-password presence/delivery need fresh verification.
- Fictional sandbox scanning does not certify malware protection for real documents. External SMS/push are not configured.
- Existing browser suite defaults to older shared hosts; set every staging override before running it.
- Rate limits are process-local; test actual Render proxy behavior and avoid scaling before dispatch/realtime and rate-limit verification.

## PRODUCTION BLOCKERS

No production approval. Deployed end-to-end acceptance, real KYC scanner/storage security, backup/restore, monitoring and operational readiness remain unverified. Orange Money, Lonestar/MTN Mobile Money and Stripe are deferred integrations, not blockers for cash-only fictional staging.
