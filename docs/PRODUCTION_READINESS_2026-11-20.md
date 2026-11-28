# Production readiness review — updated 27 November 2026

Status: **hold production release**. This is a development verification record, not deployment approval. Working branch: `codex/platform-hardening`. No production migrations, billing changes, live payment activation, store publication or merge are authorized by this report.

The [27 November readiness report](PRODUCTION_READINESS_2026-11-27.md) contains the latest completed run (**1 passed, 34 failed / 35**), renewed Render probes, fresh zero-finding audit, and the backed-up 2 GB WSL memory setting awaiting a normal restart. It takes precedence over historical observations below.

## Current review and verification history

### Resumed review — 27 November

The completed post-restart county acceptance result is **20 passed, 15 failed across 35 tests / three files**, exit 1 (`post-restart-county-tests.log`, `post-restart-county-tests-exits.json`). County travel: 8/16 passed; county cash: 11/12 passed; county administration: 1/7 passed. The failure traces show expired/closed Prisma transactions, including fixture setup and an administrative pickup edit. The run took 803.56 seconds; the host sample during that run was 98% CPU. This supports resource-contention investigation but does not clear the failures or establish performance readiness. The partial-refund case failed during trip completion before its refund assertions. Production transaction timeouts and security controls were not relaxed.

The 22 November migration recheck passed against the isolated schema. That remains historical migration evidence. On 27 November, the Docker Linux engine pipe was initially unavailable. Supported `docker desktop start --timeout 60` exited 1 with a startup deadline error (`docker-start-20261127.log`, `docker-start-20261127-exits.json`). Backend logs showed repeated daemon ping timeouts, but a subsequent check returned Engine 29.8.2 and the original PostgreSQL/Redis containers running: startup completed after the command deadline. The isolated test services and a local Linux acceptance image are being prepared to investigate the Windows transaction-expiry results. Existing volumes, original services and database records have not been reset or deleted. No fresh full database suite, recovery/restore rehearsal or live API runtime certification is claimed.

Browser inventory access timed out on 27 November, leaving Render's owning account uninspected. A fresh credential-free probe at `2026-11-27T02:26:01Z` confirmed HTTP 503 HTML `Service Suspended` on both health paths (`provider-connectivity-20261127.json`). Zoho SMTP and Google Routes TLS connections validated their certificates; real service delivery remains unverified. The suspension cause still requires the owning account's banner or Events entry. No service resume, deployment, billing change or live payment activation has occurred.

### Post-restart verification

After the user restarted Windows, an authorized local-engine check reported Docker Engine 29.8.2. The original PostgreSQL and Redis containers were healthy and left untouched. Only the existing `libswiftride-hardening-test` services were started, using their existing volumes and loopback ports 25432/26379. Both became healthy; isolated Redis returned `PONG`. PostgreSQL completed automatic crash recovery and reported readiness. A first Prisma status check failed around recovery; the subsequent check exited 0: all 22 migrations are present and the schema is up to date (`post-restart-migrations-recheck.log`, `post-restart-migrations-recheck-exits.json`). No migration reset or production database operation occurred.

The focused county database acceptance run subsequently completed with the 20-pass/15-fail result recorded above. The broader database suite and recovery validation remain pending resolution of those failures and reliable engine recovery.

Credential-free public probes at `2026-11-22T04:36:35Z` still returned HTTP 503 HTML `Service Suspended` for both Render health paths. Zoho SMTP and Google Routes TLS connections validated their certificates; no authentication, route request or email delivery was tested (`provider-connectivity-post-restart.json`). Render's [deployment troubleshooting guide](https://render.com/docs/troubleshooting-deploys) distinguishes suspension, idle spin-up and maintenance among 503 causes. Its [free-service restrictions](https://render.com/docs/free) include usage-related suspension and blocked SMTP ports 465/587 on free web services. The reviewed production blueprint requests Starter, but the actual account plan, suspension reason and effective environment remain unconfirmed. Do not infer billing failure or change plans from the public notice. The owning-account suspension banner or Events entry has been requested; no resume, billing change or deployment was attempted.

This paragraph records the successful 22 November recovery. The current 27 November observations above take precedence. Earlier observations below are retained as history.

Render account investigation checklist (read-only until separately approved):

1. Confirm the service ID, owning workspace, current instance plan and linked branch for `libswiftride-api`; do not assume the local blueprint is deployed.
2. Capture the suspension banner and latest Events entry. Distinguish manual suspension, usage/plan restrictions, billing restrictions and platform action before proposing a remedy. Review billing status without changing payment details or plans.
3. Inspect the last deploy/runtime logs for the original exit-status-1 failure separately from suspension. Check the first startup error, migration result, required-secret presence without revealing values, internal PostgreSQL/Redis connectivity, and `/health/ready` configuration.
4. If the actual service is Free, record that direct Zoho SMTP delivery is incompatible with its blocked SMTP egress. The checked-in production blueprint requests Starter; switching plan or email delivery transport requires a reviewed staging plan and any necessary billing approval.
5. Do not resume, redeploy or run production migrations merely to clear the notice. Prepare the exact remedy for review after the account cause and local test evidence are established.

The fresh dependency audit completed with exit 0 and zero reported vulnerabilities across 397 dependencies (`audit-20261122.json`, `audit-20261122-exits.json`). Compose configuration validation passed through the installed standalone `docker-compose.exe config --quiet` with exit 0 and no timeout (`compose-standalone-20261122-exits.json`). The normal `docker compose config --quiet` invocation timed out; the successful offline validator does not establish engine health.

The final workspace lint, typecheck and build commands each reported success across all 11 packages. The subsequent Admin-only lint and production build also passed after the final financial-view repair. The client/scanner run passed 94 tests; the focused county policy/permission run passed 22 tests. The Prisma CLI/client guard passed its three cases. These counts describe separate checks and must not be added to the historical 397-test database baseline as though they were new database journeys.

Both Admin browser cases passed using fictional intercepted API responses: the existing operational dashboard regression and the county administration case. The latter checks cash retry identity, explicit driver-received cash confirmation, all 15 county choices, failed balance refreshes, report-period changes and layouts at 320px, 390px and 1440px. A new negative case first reproduced two stale currency balances remaining visible after HTTP 503. After repair, unavailable balances and prior report figures clear, date inputs lock during report loading, and obsolete responses cannot overwrite a newer financial view. The final county case passed in 28.7 seconds overall. These cases do not establish real provider delivery or physical iPhone behavior.

Receipt/refund posting now updates booking and trip activity inside the same financial transaction so older records resurface in paged passenger, driver and administrative histories. Administrative booking lists use activity order; open booking details refresh without being discarded. A database regression covers receipt/refund resurfacing and unchanged replay timestamps. That new regression remains unverified while Docker is unavailable.

Source review found no unresolved conflicts, deleted tracked files or whitespace-check failures, and no recognized credential patterns in the scanned source. All original migration SQL content is preserved. Three files had different byte hashes across workspaces because of line endings; normalized content matches both the original workspace and committed versions. The current schema has 22 migration directories. The CEO portrait remains byte-identical to the attachment, measures 640×641, and has no known EXIF GPS tags in the metadata check. No image pixels or proportions were changed.

Docker Desktop still failed its controlled restart with a startup deadline error. The Linux engine pipe was unavailable on the bounded probe. Database integration, recovery/restore, full real API journeys and isolated API runtime startup therefore remain release gates. No fresh database success is asserted. Both Render health paths were probed again at `2026-11-22T01:12:01Z` and still returned HTTP 503 `Service Suspended`; the owning-account reason remains uninspected. Zoho SMTP and Google routing TLS connections validated their certificates, without authentication or message delivery. Mail DNS queries were refused, so mail DNS configuration remains unassessed.

No commit, push, pull request or deployment has been performed. Publication of the financial changes remains held until the new database-dependent behavior is verified. No payment adapter was enabled; tests use `PAYMENTS_ENABLED=false`. The suspended Render account's effective environment has not been inspected.

Latest local evidence includes `lint-final-20261122-exits.json`, `typecheck-final-20261122-exits.json`, `build-final-20261122-exits.json`, `admin-final-lint-20261122-exits.json`, `admin-final-build-20261122-exits.json`, `admin-browser-20261122-exits.json`, `county-financial-views-red-20261122.log`, `county-financial-views-green-20261122.log`, `source-review-normalized-20261122.json`, `migration-comparison-20261122.json`, `portrait-metadata-20261122.json`, `docker-health-20261122.json`, `docker-restart-20261122.log` and `provider-connectivity-20261122.json`, alongside the earlier client, policy, migration and baseline API records. Evidence and generated local test credentials remain outside the checkout; credentials are not part of the report.

## Resumed verification — 21 November

Docker was no longer running when work resumed. A focused county run completed with 34 connection-related failures because the isolated PostgreSQL service was unavailable; this is not a business-rule test result. The engine startup log again reported `Wsl/Service/AttachDisk/CreateVm/ERROR_TIMEOUT`, followed by a VPNKit bridge-handshake failure. WSL shutdown returned zero without a volume reset. Restarting the WSL service was denied by Windows service permissions. An administrator-assisted WSL recovery or Windows restart is now needed before fresh database acceptance results can be established.

The Linux acceptance image failed before test execution because `registry.npmjs.org` DNS resolution returned `EAI_AGAIN`. The host uses a hotspot network; a possible Docker subnet overlap remains unconfirmed because network inspection could not reach a healthy engine. No global DNS or Docker network settings were changed.

Browser access also timed out again, leaving the owning Render account uninspected. The 20 November baseline successes below remain valid historical evidence, but do not establish that Docker, the latest financial integration, Render or physical iPhone testing is healthy on 21 November. Live payments and production deployment remain on hold.

Fresh independent verification on 21 November passed lint across all 11 packages, 94 client/scanner tests (SDK 37, shared UI 4, Passenger 22, Driver 10, public website 13, scanner 8), and 22 county financial-policy, capacity-policy and route-permission tests. Admin, Business, Fleet and Dispatcher packages with no unit test files are not counted as tested journeys. Production builds and browser checks are recorded separately; no physical-device success follows from these unit results. The user paused OneDrive for two hours and approved opening the Windows administrator prompt for a guarded WSL restart. That approval does not itself establish successful recovery.

The approved administrator process reached the WSL service, but a subsequent observation showed it in `StopPending` without a completed repair result. Docker's supported restart command also ended with a startup deadline failure. No force termination of the WSL service, virtual-disk deletion, distribution unregister or storage reset was attempted. A controlled Windows restart is the remaining local recovery step; finish independent verification and save other applications first.

Credential-free connectivity probes at `2026-11-21T19:38:25Z` established valid TLS connections to `smtppro.zoho.com:465` and `routes.googleapis.com:443`. They did not authenticate, send messages or calculate a route. Both Render `/health/live` and `/health/ready` returned HTTP 503 HTML containing `Service Suspended`. This confirms the current provider-facing symptom, not the owning account's suspension reason. Evidence: `provider-connectivity-20261121.json`.

The [mobile preparation and physical-device plan](MOBILE_READINESS_2026-11-21.md) records the user's iPhone and the remaining real-device checks, with current Apple, Android and web-platform references. It preserves county booking without GPS and does not certify a native app or uninterrupted web background tracking.

## Scope and preservation

The isolated review checkout combines the existing public website and county booking work with the prepared Phase 1 repair. The original workspace and earlier review checkout remain intact. Existing migrations are retained; county cash settlement and administration add forward migrations. The driver/company model remains 86%/14%. Existing on-demand referral eligibility and wallet reconciliation remain unchanged. County reservations require internet when submitted or refreshed, but do not require continuous GPS.

## Historical infrastructure recovery — 20 November

Docker Desktop's Linux engine recovered after a WSL shutdown and restart of the installed desktop application. No database volumes were deleted or reset. The existing local PostgreSQL and Redis containers were preserved.

A separate `libswiftride-hardening-test` project uses PostgreSQL 17 and Redis 7, loopback-only ports 25432 and 26379, a new named database volume, and generated local-only credentials stored outside this checkout. Database mutations were restricted to `libswiftride_test_hardening`.

All original 20 migrations applied successfully. The baseline full API run passed **397 tests across 59 files**, including real database passenger/driver journeys, financial rules, KYC, vehicle approval, booking concurrency and county reservations. This result predates the new cash/administration implementation and does not certify that newer code.

The new cash migration initially failed because of a PostgreSQL CASE-expression syntax error. Its transaction rolled back completely; absence of its tables and columns was checked before marking only that failed test migration rolled back and retrying the corrected migration. No database reset was used. All **22 migrations** subsequently applied successfully in the isolated database.

## County cash and administration implementation

- A receipt requires an approved booking on a completed trip, exact server-calculated booking amount, active authorized actor, evidence, and an idempotency key. Completion alone never records payment.
- Receipts, partial/full refunds, company commission collections and driver reimbursements use balanced append-only journals and immutable evidence records. Refunds cannot exceed receipts; commission reversals use cumulative rounding. Collections and reimbursements are bounded by outstanding balances and currency. Reimbursements also check recorded company cash.
- County balances use separate owner keys for LRD and USD. Existing single-currency on-demand wallets are not credited or rewritten by county cash operations.
- Administrative trip and booking cancellations release seats once, retain immutable retry receipts and audit events, and queue notifications inside the transaction. Published fares and currencies cannot be edited through administration routes.
- Administrators can filter trips across all 15 counties, review bookings, manage cancellations and pickup stations, inspect operators, attest vehicle passenger capacity, record reviewed physical cash handovers, and generate currency-separated cash reports. Existing KYC and vehicle compliance approvals remain required; no separate shortcut grants operator eligibility.
- Drivers can confirm pickup arrangements and record completed-booking cash receipts. Changing pickup details clears previous pickup confirmation. Passengers can view receipt and refund status.
- Every county endpoint requires authentication and an explicit role. Private responses disable caching. Privileged sessions continue to require MFA. Financial actions retain their request key across uncertain responses.

Implementation details and accounting rationale are in [COUNTY_SETTLEMENT_DESIGN.md](COUNTY_SETTLEMENT_DESIGN.md). New source is not release-ready until integration, browser and recovery checks are green.

## Evidence and current limits

Evidence files are retained outside this checkout in its parent runtime directory; credentials are excluded from the repository.

| Check | Evidence | Result |
| --- | --- | --- |
| Original migration sequence | `migrations-isolated.log` | 20 migrations passed |
| Baseline real API suite | `api-all-database-baseline.log`, `api-all-database-baseline-exits.json` | 397 passed / 59 files |
| Focused county and ride journeys | `baseline-focused-database.log` | 25 passed |
| New financial policy | `county-cash-policy-green.log` | 14 passed |
| Cash/admin migrations | `county-cash-migration-retry.log`, `county-admin-migrate.log` | 22 migrations applied |
| Integrated typecheck | `county-typecheck-serial.log`, `county-typecheck-serial-exits.json` | 11 packages passed |
| Focused cash/role suite | `county-cash-retest-access.log` | 24 passed, 3 failed; failures were transaction expiry during fixture creation |
| Later Windows full run | `county-full-tests.log` | Interrupted after further transaction expiry; not a successful full run |
| Linux acceptance image | `acceptance-image-build.log`, `acceptance-image-build-exits.json` | Failed during dependency installation: registry DNS returned EAI_AGAIN; no Linux acceptance run completed |

Windows measurements showed CPU saturation, heavy paging and high OneDrive/antimalware activity. PostgreSQL showed client waits rather than a blocking server lock in the sampled interval. This supports investigating host contention; it does not justify ignoring failed tests or increasing the existing transaction timeout. Verification commands now run one package at a time. An isolated Linux acceptance image is being evaluated to avoid Windows source scanning during execution.

## September CI investigation

The repository's September 27 runs were inspected through the connected GitHub account. The phase-2 [validation run](https://github.com/jerrytoe97-cell/LibSwiftRide-Transport-Platform/actions/runs/36304551921) stopped at dependency audit (one critical and one high finding); its container job passed. The matching [staging smoke run](https://github.com/jerrytoe97-cell/LibSwiftRide-Transport-Platform/actions/runs/36304551904) stopped while waiting for that failed validation, before browser checks. This is not evidence of an executed failing browser journey.

The [production dependency update](https://github.com/jerrytoe97-cell/LibSwiftRide-Transport-Platform/actions/runs/36338321233) combined Prisma Client 7.10.0 with CLI 6.19.3 and failed client generation in both validation and container jobs. The [development dependency update](https://github.com/jerrytoe97-cell/LibSwiftRide-Transport-Platform/actions/runs/36338147124) also failed audit; its container used Prisma CLI 7.10.0 against the existing version-6 datasource schema and failed P1012. Keeping CLI and client paired at 6.19.3, checking that pair before generation, and resolving audited dependency paths address those mechanisms without an unreviewed major database-client migration. These local repairs do not retroactively turn old GitHub runs green.

The fresh remote branch comparison was diverged: `phase-2-development` was 18 commits ahead and 14 behind `main`, with merge base `272900a6e5940f3a2a606f8064690f900a970b80`. The safe branch preserves prepared repairs and existing local features; no automatic merge or history rewrite was performed.

Before the new county financial work, installed dependency audit reported zero known vulnerabilities across 397 dependencies; the earlier lint/build and 91 client/scanner tests also passed. Those historical results are not substitutes for fresh post-integration checks. The source preserves the paired Prisma CLI/client guard and patched dependency resolutions, including Nodemailer and the MapLibre dependency tree.

## External release gates

1. Complete the final integrated test, lint, build, database recovery and browser runs; investigate every remaining failure. New cash, administrator MFA/permissions, pickup reset and retry/browser cases must all pass.
2. Both Render health paths returned HTTP 503 `Service Suspended` on 22 November. Account navigation timed out. The actual suspension reason remains unconfirmed. An owning-account event/log review is needed; no paid service, billing or production settings have been changed.
3. Validate Zoho email, SMS/push, routing, storage and malware scanning using identified staging services and approved recipients. Adapter unit tests and configuration selection do not prove real delivery. Provider names and staging credentials have not been confirmed by the user's general account-availability response.
4. Physical device supplied by the user: **iPhone 11, iOS 26.5**. Physical Safari authentication, seat request/retry, driver approval, camera upload, location permission/recovery and slow-network checks are not yet performed. Browser emulation does not establish physical-device success. A verified HTTPS staging address is required for remote device and real location testing.
5. Orange Money and Lonestar/MTN live payments remain disabled pending official provider approval. Stripe remains disabled pending configuration and certification. County cash recording does not enable a payment provider.
6. Native Android/iPhone release preparation, background location and store requirements remain unverified. Do not publish apps without approval.
7. Commit/push are explicitly authorized for verified changes. No successful commit, push, pull request, merge or production deployment is asserted in this snapshot. Secret review and fresh verification must precede publication.

`libswiftride.com` is registered through GoDaddy with domain registration only. Domain ownership by itself does not establish hosting or a working test deployment. Loopback preview links are usable only on this computer and are not cross-network testing links.

## Physical iPhone acceptance record to complete

Use a dedicated fictional passenger and driver in HTTPS staging. Record actual outcomes and timestamps for sign-in/out, session expiry, county search, pending/approved reservation, pickup changes, cancellation, full/last-seat contention, offline retry, completed-booking receipt visibility, camera/document upload, location allow/deny and recovery after backgrounding. Confirm no live electronic payment option is available. Record provider notification delivery separately. Do not include passwords, identity documents or precise location histories in evidence.
