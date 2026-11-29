# County Travel: implementation and release guide

County Travel is a separate scheduled-seat service in the Passenger and Driver apps, with administrative controls in Admin. This development implementation is under review; it is not a certified live deployment. Current verification and release gates are recorded in [the production readiness review](PRODUCTION_READINESS_2026-11-20.md).

## Test URLs

Run the API on port 4000, Passenger on 3001 and Driver on 3002:

- Passenger: http://127.0.0.1:3001/#county-travel
- Driver: http://127.0.0.1:3002/#county-travel
- On-demand rides: the same portals with #on-demand.

These are local development URLs and require running services. Exact deployed Passenger and Driver resource URLs must be confirmed in the approved staging environment. The existing staging blueprint contains proposed names; those names are not proof of deployed sites.

## Behavior

All 15 Liberian counties are provided by the authenticated county API. Trips use manually entered stations/towns/landmarks and UTC pickup timestamps displayed in Africa/Monrovia. County views never mount the on-demand map or GPS runtime. Internet is still necessary.

Only ACTIVE DRIVER accounts with registered, verified, non-suspended driver profiles, approved KYC, clean reviewed documents, and assigned active vehicles with current reviewed compliance can publish. A driver may schedule future trips while offline. Departure also requires eligibility and no current on-demand trip or other departed county trip. It sets Driver.status to ON_TRIP; completion returns it to OFFLINE rather than implicitly enabling GPS or on-demand availability.

Vehicle details are snapshotted from the assigned reviewed vehicle. Published price/currency/route are immutable; drivers can edit pickup point/time and offered passenger capacity before departure. Physical vehicle-detail changes are blocked while county trips are scheduled/departed. Document renewal remains allowed before departure; the existing ON_TRIP guard still blocks vehicle provisioning during an active trip. Changing physical details after those trips end clears passenger-capacity verification.

Passenger capacity excludes the driver. Existing vehicles have no inferred capacity. Trips display UNVERIFIED when passenger-capacity verification is missing. An active MFA-authenticated administrator can attest capacity through the county operator review form or POST /api/v1/county-travel/vehicles/:vehicleId/capacity with { seats, evidenceReference }. The transaction creates an append-only audit event. Reduction below existing scheduled/departed trip capacity is rejected. Driver clients cannot attest capacity.

PENDING and APPROVED bookings reserve seats. Pending means 'Pending driver approval'; approved means 'Seats confirmed'. Rejection/cancellation releases seats once. Only owners can manage trips/decisions and only booking owners can cancel their bookings before departure. Departing rejects unresolved pending requests and notifies their passengers. Completed trips retain their booking history; trip status conveys completion.

Trip-row FOR UPDATE locks serialize booking, decisions, cancellation, pickup/capacity edits and trip transitions. Actor identity FOR NO KEY UPDATE locks (compatible with notification foreign-key key-share locks) serialize actor-scoped retry keys across trips, protecting concurrent identical requests. Booking creation updates the trip counter and inserts the booking, notifications and audit in one transaction. Database constraints bound capacity/reserved seats, integer money/currency and county names. Unique actor/key indexes and a partial unique index prevent duplicate live passenger/trip reservations. Every reservation mutation must retain this lock order; do not update these tables through ad-hoc application code.

A retry key is a UUID and is checked against a canonical request hash. Reusing it for another payload returns 409. Publish/booking forms preserve original payloads and keys in session storage after uncertain network failures and lock edits until the result is confirmed. Sign-out clears saved intents. Repeated decisions, cancellations and lifecycle transitions do not repeat notifications or seat releases.

Passenger confirmations use a server quote and final server-calculated integer totals. Booking rows preserve the existing calculateSplit 86% driver / 14% platform allocation for LRD or USD. These are expected allocations, not paid earnings.

## Cash records and administration

County Travel accepts CASH only and has no electronic payment endpoints. Completion alone does not record cash or create a ledger entry. An approved booking on a completed trip can receive one evidenced receipt for the exact amount already paid by the passenger to the driver. A driver records their own receipt; an active MFA-authenticated administrator can record one after reviewing evidence. Reservations without a receipt remain UNRECORDED. Receipt history distinguishes CASH_RECORDED, PARTIALLY_REFUNDED and REFUNDED.

County cash records use balanced append-only LedgerJournal entries and separate county-driver owner keys in LRD and USD. They do not mutate the existing on-demand Wallet, create electronic Payment records or qualify a referral. Administrators may record commission cash already received from a driver, refunds already paid by the driver to the passenger, and reimbursements already paid by the company to the driver. These endpoints record completed physical handovers; they do not initiate transfers. Refund direction matters: the refund ledger assumes the driver returned the passenger's cash. See [the settlement design](COUNTY_SETTLEMENT_DESIGN.md) for accounting, cumulative rounding, concurrency and repayment bounds.

All mutation paths below require a UUID Idempotency-Key except pickup confirmation, which returns an already stored confirmation without repeating its notification. Changed financial or administrative input under a reused key is rejected. Existing KYC/vehicle approval gates and the 86/14 allocation remain unchanged. Live Orange Money, Lonestar/MTN and Stripe payments remain disabled.

Paths below are relative to /api/v1/county-travel:

| Endpoint | Role | Purpose |
| --- | --- | --- |
| GET /admin/overview, /admin/trips, /admin/operators | ADMIN with MFA | County list, filtered trips and operator/compliance review |
| GET /admin/trips/:id/bookings | ADMIN with MFA | Paginated reservations and public receipt projections |
| PATCH /admin/trips/:id | ADMIN with MFA | Reviewed scheduled-trip pickup point/time or capacity change; body { reason, changes } |
| POST /admin/trips/:id/cancel | ADMIN with MFA | Cancel a scheduled/departed trip and release active reservations once; body { reason } |
| POST /admin/bookings/:id/cancel | ADMIN with MFA | Cancel a pending/approved pre-departure reservation once; body { reason } |
| POST /bookings/:id/pickup-confirmation | Owning DRIVER | Confirm agreed arrangements; changing pickup details clears confirmation |
| POST /bookings/:id/cash-receipt | Owning DRIVER | Record full cash already received; body { amountMinor, evidenceReference } |
| POST /admin/bookings/:id/cash-receipt | ADMIN with MFA | Record the driver's evidenced passenger cash receipt |
| POST /admin/receipts/:id/refunds | ADMIN with MFA | Record a driver-delivered refund; body { amountMinor, reason, evidenceReference } |
| POST /admin/drivers/:id/cash-movements | ADMIN with MFA | Record COMMISSION_COLLECTION or REIMBURSEMENT; body { type, currency, amountMinor, evidenceReference } |
| GET /driver/cash-balances | DRIVER | Own county commission/reimbursement balances by currency |
| GET /admin/drivers/:id/cash-balances | ADMIN with MFA | Reviewed driver's county balances by currency |
| GET /admin/reports/cash | ADMIN with MFA | Posted cash report by currency; bounded from/to UTC period |

Balance/report minor-unit totals are integer strings to avoid precision loss. Period cash reports are not bank reconciliations. Administrative cancellations preserve immutable action receipts and audit records. Paid completed trips use refunds rather than rewriting booking history. Current database acceptance of the new cash/administration slice remains a release gate.

## Notifications and privacy

County actions create IN_APP and PUSH records through the existing notification queue, inside the same transaction as booking state and audit. IN_APP updates are visible in both county views. Push delivery depends on configured providers and device subscriptions; unavailable push does not invalidate a durable in-app notice. The active view refreshes every 15 seconds and supports manual refresh, pagination and explicit connection errors.

County tables contain no coordinates or GPS histories. Public search projections contain driver names and vehicle details, not password hashes, tokens, government IDs or passenger lists. Driver trip history contains only their own trips and passenger request names. Existing audit immutability and on-demand GPS retention remain in place.

## Review and staging deployment

1. Review the change alongside preserved unrelated local edits. AGENTS.md requires explicit approval for Git publishing and review of database migrations. Identify the intended staging database before applying migrations. No commit, push, PR or deployment has been performed.
2. Use an isolated staging PostgreSQL database containing only synthetic data, with reviewed backups/restore and the current migration baseline. Configure TEST_DATABASE_URL and TEST_REDIS_URL privately; do not put credentials in command output or source.
3. Validate/generate the schema: pnpm --filter @libswiftride/api exec prisma validate; pnpm --filter @libswiftride/api prisma:generate.
4. After migration approval, set DATABASE_URL privately to the intended staging test database and run pnpm --filter @libswiftride/api prisma:deploy. The additive 202610100001_county_travel migration adds two tables, status enums, constraints/indexes and nullable vehicle capacity-verification columns. It does not alter existing accounting/ride records or infer passenger seats. Do not reset or use db push on a shared database.
5. Run pnpm --filter @libswiftride/api exec vitest run src/county-travel.acceptance.test.ts against that PostgreSQL database, including simultaneous last-seat requests and duplicate retries. Run the full pnpm test with the same dedicated test environment. Validate migrations both on an empty isolated database and from the approved prior baseline.
6. Run pnpm lint, pnpm typecheck, pnpm test, pnpm build and docker compose config --quiet. Browser checks: pnpm exec playwright test --config playwright.county.config.ts. Those browser tests use synthetic intercepted API responses and deny GPS; they certify UI behavior, not deployed database integration.
7. Keep PAYMENTS_ENABLED=false in the release environment. Build/deploy the reviewed API and both portals with correct VITE_API_URL, HTTPS CORS and existing auth/notification configuration. Keep electronic payment adapters disabled.
8. In the deployed portals verify a fictional verified driver, both currencies, every county selector, manual stations, Monrovia time on devices in another timezone, passenger server quote, approval/rejection, cancellation/release, pickup notifications, full-trip states and connection retries. Exercise two passengers concurrently against the final seats. Verify unauthenticated/wrong-owner denials and audited capacity verification. Completion without an explicit receipt must leave settlement unrecorded; separately exercise evidenced receipts, refund limits, commission collections, reimbursements, replay protection and currency-separated balances without changing the on-demand wallet.
9. Record exact deployed URLs/revision and test evidence. Do not label the service live until deployment succeeds and that deployed flow passes.

Rollback: restore the prior reviewed application version and leave the additive tables/columns intact. Preserve booking/audit records; do not drop them or delete records as an application rollback. Reconcile any in-progress county bookings before disabling the feature.

## Historical verification record — 10 October 2026

This historical record is retained for traceability. Subsequent isolated testing applied all 22 migrations and passed the 397-test API baseline on 20 November; that baseline predates the new cash and administration slice. Current readiness and the later WSL failure are recorded in the production readiness review linked above. No earlier result certifies a later release, and no production migration has been performed.

Local results on 2026-10-10:

| Check | Result |
| --- | --- |
| pnpm lint --concurrency=2 | Passed: 11 workspace tasks. |
| pnpm typecheck --concurrency=2 | Passed: 11 workspace tasks. |
| pnpm build | Passed: 11 workspace tasks. The final API/UI builds compiled the later history/session changes and the 16-test database acceptance suite. Vite reported large-chunk warnings; Turbo reported that the UI compiler task emits no files. |
| Focused county policy and route security tests | Passed: 8 tests. |
| SDK suite | Passed: 12 tests, including 3 County Travel tests. |
| Playwright county journeys | Passenger and Driver journeys passed with denied GPS, all 15 selectors, safe request retry, server quote, approval/rejection, pickup edits, lifecycle transitions, and no overflow at 320, 390, 412 and 1440 pixels. |
| Playwright session isolation | Passed in the targeted sign-out rerun: old booking history clears, and sign-in loads fresh history. |
| Prisma validate and client generation | Passed. |
| docker compose config --quiet | Passed; this validates configuration without requiring the unavailable Docker engine. |
| git diff --check | Passed. |
| pnpm test | Started but did not complete. It was stopped after the isolated database acceptance run confirmed that PostgreSQL at localhost:5432 was unreachable. SDK and KYC scanner tests completed; the full API suite is not certified. |
| Real PostgreSQL migration/concurrency acceptance | Blocked. The acceptance attempt failed while creating its first synthetic fixture because localhost:5432 was unreachable. The final 16-test database suite, empty-database migration, prior-baseline migration and actual staging booking flow remain unverified. |

No staging migration, deployment, Git commit, push or pull request was performed. The local URLs above require running services and are not deployed URLs. An approved, reachable synthetic staging database is needed to complete the blocked checks.
