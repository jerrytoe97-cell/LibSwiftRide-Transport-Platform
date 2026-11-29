# LibSwiftRide development and deployment readiness — 27 November 2026

## Current verified release decision

**Local regression passed; hold production deployment.** The full workspace test command, fresh database migrations, required static checks, synthetic backup/restore verification and all twelve local browser cases passed. Render remains suspended. Linux container startup, hosted staging, real provider delivery and physical-device acceptance remain unverified. No production deployment, live payment activation, billing change, merge or authorization bypass was performed.

This current section supersedes the earlier diagnostic snapshot retained below. Working branch: `codex/platform-hardening`. Original workspaces, database volumes, migrations and original PostgreSQL/Redis containers were preserved. All acceptance and restore data below are synthetic. No database was reset or dropped.

| Verification on 27 November | Current result | Evidence in the private parent runtime directory |
| --- | --- | --- |
| Fresh isolated database | All **22 migrations** applied successfully to a newly created database | `full-readiness-migrations-20261127.log` |
| Full `pnpm test` | Exit 0; **API 438 tests / 63 files passed**; SDK 37, UI 4, Passenger 22, Driver 10, Web 13 and scanner 8 tests passed; some non-API Turbo results cached | `full-readiness-tests-20261127.log`, `full-readiness-20261127.json` |
| Focused county/eligibility integration | **43 tests / 4 files passed**, including eight new eligibility cases; 264.90 seconds overall | `county-eligibility-optimized-20261127.log` and exit metadata |
| `pnpm lint`, `pnpm typecheck`, `pnpm build` | Each exit 0 after the eligibility repair | `full-readiness-{lint,typecheck,build}-20261127.log` |
| Compose configuration | Standalone installed Compose validator exit 0; configuration validation only | `full-readiness-compose-20261127.log` |
| Dependency audit | Exit 0; **zero reported vulnerabilities**, 397 dependencies | `audit-20261127.json`, exit metadata |
| Backup/restore | New restore database; **53 public tables** matched source row counts and deterministic row digests; source stable | `restore-readiness-20261127.json`, restore verification JSON |
| Browser regression | **12 cases passed**: public 3, county portals 3, Admin 1, county administration 1, Business 1, cash 1, Dispatcher 2 | `browser-regression-20261127.json`, seven browser logs |
| Linux API image | Exit 1 before building: Docker Linux engine pipe missing at 18:55 UTC | `linux-image-20261127.log`, exit metadata |
| Render API health | Both endpoints HTTP 503 HTML `Service Suspended` at 19:03:54 UTC | `provider-connectivity-final-20261127.json` |
| Final source scan | 353 text files scanned; no matching credential patterns or local test password; pattern scan is not a complete security audit | `final-source-scan-20261127.json` |
| Prisma version guard | Three tests passed, including rejection of the historical CI mismatch | `node --test infra/verify-prisma-versions.test.mjs` |

Database/static verification finished at 12:48:47 UTC; browser regression finished at 18:54:51 UTC. Browser checks use controlled API interception and a 390 × 844 Chromium viewport; public website cases use the current production build. They verify client behavior, responsive layout and request contracts, not real hosted journeys or physical iPhone compatibility. Packages without unit tests are not represented as independently unit-tested journeys. Private evidence, passwords, environment files and database dumps remain outside the source checkout and must not be committed.

### Repair and security evidence

Docker Engine 29.8.2 recovered with **1,998,585,856 bytes usable memory and two processors**, confirming the 2 GB WSL allocation took effect. The previous configuration was backed up. Original volumes and distributions were retained. Isolated PostgreSQL/Redis health checks passed, and initial database probes completed in 81, 34 and 14 ms. The engine pipe disappeared again at the later image attempt; lifecycle stability and production Linux startup remain open. Earlier passing database tests are evidence of that run, not proof of continuing engine availability.

Read-only profiling traced county transaction failures to repeated driver-document eligibility joins: one sample took **3,750.26 ms planning / 2.734 ms execution**. The repaired, bound point query aggregates distinct qualifying document types once and retains the normal ORM result lookup. The follow-up sample took **18.377 ms planning / 597 ms client elapsed**, versus 4,140 ms client elapsed before. These are diagnostic samples, not load certification.

The helper retains active account/driver role, driver verification and suspension restrictions, approved KYC case, all five existing movement-eligibility document types with clean scan and verification, active vehicle, paired compliance attestation and expiry boundaries. Onboarding requirements remain unchanged. The original atomic eligibility/status claim remains in the departure path. No database constraint, authorization gate, transaction timeout or rate limit was relaxed. Eight new database cases verify valid identities, individual document requirements, account/role/KYC/vehicle/compliance restrictions and exact expiry boundaries. Test adapters explicitly select sandbox payments/notifications and hook email, avoiding inherited real-provider settings.

Earlier failing runs, interrupted downloads and the initial compliance-fixture failure are historical diagnostics superseded by the passing focused and full runs. All existing migrations remain present. Dependency hardening preserves paired Prisma CLI/client versions and the version guard. The earlier September 27 CI investigation identified audit failures and Prisma mismatch; local success does not establish that a new hosted CI run passed.

### Workflow status

| Area | Implemented and locally checked | Remaining acceptance |
| --- | --- | --- |
| Authentication | Passenger/driver registration, sessions, role and privileged-action boundaries | Hosted session/CORS configuration and real portal journeys |
| KYC/vehicles | Approved cases, private documents, clean/verified scans, vehicle approval, compliance and expiry rejection | Real private storage/scanner, reviewer process and retention settings |
| Rides/dispatch | Booking, scheduling, acceptance, state transitions, cancellations, receipts and GPS privacy rules retained | Approved routing, live location/background behavior and representative load |
| County travel | Scheduled seats across all 15 counties; cash-first; no continuous GPS; transactional capacity, idempotency, operator eligibility, pickup and completion | Hosted concurrent journeys with approved operators and real schedules |
| County administration | County filters, trips/bookings, cancellation/seat release, pickup/capacity edits, approval controls, audit and reports | Operations review of stations, schedules and support procedures |
| Cash/settlement/refunds | Integer minor units; **86% driver / 14% company**; separate currencies and county ledger owners; immutable journal/audit; receipt evidence; partial refunds, commission reversal, bounded collection/reimbursement and concurrency checks | Finance sign-off and reconciliation against real operations; no electronic refund certification claimed |
| Notifications | Outbox and notification business behavior with controlled adapters | Authenticated Zoho delivery, sender DNS alignment, SMS/push and failure paths |
| Browser/mobile | All twelve local cases passed, including leadership/founder CEO portrait proportions and mobile cropping | Physical iPhone 11 (user reports iOS 26.5), Android, accessibility and hosted network tests |

The one-time first-ride referral reward remains funded from the platform share without reducing driver earnings. County settlement does not repurpose existing ride wallets. Production financial records were not changed. **Orange Money, Lonestar MTN Mobile Money and Stripe live payments remain disabled.** Cash is the current supported model. No app-store submission or live webhook/provider certification is claimed.

Backup/restore covered synthetic local data only; it does not certify production backups, recovery objectives or reconciliation of real records. All 53 tables matched and no original database was deleted.

### Render, providers and deployment status

Both public health requests to `https://libswiftride-api.onrender.com` returned HTTP 503 `Service Suspended`. The owning account's suspension banner, Events, live environment, billing state and deployed revision remain unavailable for authenticated inspection. Do not infer that a source repair clears a provider suspension. No billing, DNS, production security setting or data-resource change was made.

Certificate-validated TLS connections to Zoho SMTP port 465 and Google Routes port 443 succeeded. No SMTP authentication, email delivery, route request, real KYC upload, SMS/push delivery or electronic payment was performed. GoDaddy registration of `libswiftride.com` does not itself supply hosting. The hosted staging browser suite has not passed, and no public test URL is certified healthy by this report.

### Intervention and launch gates

1. Provide the exact Render suspension banner/latest Events, or authenticated read-only access to the owning account. Billing/plan changes and production settings require approval.
2. Restore stable Docker Linux-engine availability if normal startup cannot recover it. Complete the Linux image and isolated API startup/health/authentication smoke test without resetting volumes or databases.
3. Configure approved staging routing, Zoho, private KYC storage/scanner and SMS/push through secret management. Do not paste keys in chat. Verify delivery and failure paths with fictional data.
4. After container/configuration checks pass, approve isolated staging deployment and run real passenger, driver, KYC review, seat booking, cash/refund and administrator journeys. Production deployment requires separate approval.
5. Complete physical iPhone/Android testing, permission/background/poor-network checks, representative load/security testing and finance/support sign-off.
6. Review the code/report in a pull request, record hosted CI and release revision, and keep live electronic payments disabled pending official approval.

**Launch readiness: not approved.** Local regression and synthetic recovery are green. Docker runtime stability, Render suspension, hosted integration, real providers, physical devices and operational sign-off remain gates. This report does not claim every possible security/performance issue has been eliminated.


Earlier diagnostic logs remain preserved outside the checkout. See also [the earlier readiness report](PRODUCTION_READINESS_2026-11-20.md) for the historical CI investigation and initial release work.
