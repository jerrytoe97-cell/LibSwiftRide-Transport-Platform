# Platform improvement review — 20 November 2026

Working branch: `codex/platform-hardening`.

This isolated checkout combines the existing county travel and public website work with the earlier Phase 1 repairs. The original working directory and earlier review checkout were preserved. No changes have been committed, pushed, merged, deployed, or applied to a production database. All 20 migration directories are retained.

## Changes in this review

- Updated vulnerable dependency paths, including Nodemailer, Vite, Vitest, Zod, proxy-addr, source-map-js, qs, ip-address, body-parser, and Effect. The refreshed scan found [GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw) in Prisma's tooling; the lockfile now selects its patched Effect 3.22.1 release. Prisma CLI and client remain paired at 6.19.3; the existing version guard remains in place. Node now requires at least 22.12.0, matching the selected Vite release.
- Added an authenticated, account-scoped corporate trip report. Business managers can read only their managed account; administrators retain authorized access. The report bounds date ranges, limits page sizes, validates cursors within the selected account and period, projects only required fields, and disables HTTP caching.
- Business now displays account budget and employee data, real trip history, selected-month reports, paging, CSV export of visible rows, and employee limit updates through the existing API. Booked fares are labelled as usage rather than collected money or an invoice. Money inputs convert decimal strings to integer minor units; the API remains authoritative.
- CSV fields are quoted and dangerous formula prefixes are neutralized for human spreadsheet review. Exports are not canonical ledger imports.
- Admin now displays actual active rides, refund and payout queues, dependency observations, and configured adapters. Sample ride names, sample payment confirmations, invented queue counts, and unconditional healthy status were removed. Configuration selection is explicitly distinguished from verified provider delivery.
- The existing Admin map is retained as a geographic reference alongside the actual trip list. It is not represented as a live vehicle-location feed.
- The Admin captured-payment figure is explicitly LRD, with a matching API currency filter and regression assertion. Amounts in different currencies are not summed into that figure.
- Dashboard refreshes expose errors, hide unavailable Admin figures, and ignore stale responses after session changes. Shared portal footer text no longer claims sandbox status independently of actual configuration.
- Fresh phone-width regressions exposed grid and header overflow at 320px. Shared grid tracks now stay within the viewport, headings and billing contacts wrap, and the compact header retains its menu, theme control and accessible Account button. Tables scroll within their own containers.
- Existing onboarding, vehicle compliance, reviews, passenger management, promotions, commission controls, county travel, GPS adapters, financial endpoints, and migrations remain present. County acceptance fixtures now include the seven onboarding document types.
- The CEO portrait is byte-for-byte identical to the supplied `IMG_9112.jpeg`; the existing proportions-preserving `object-fit: contain` rule remains present.

## Focused evidence

- Before implementation, all six new operational dashboard security cases failed because the report route and operational snapshot were absent.
- After implementation, the focused API command passed 40 tests across the new security suite and existing route permission contracts.
- Reporting helpers passed 21 tests covering exact minor-unit conversion, invalid amount rejection, month boundaries, CSV quoting, and formula prefixes.
- Dependency resolution, installation, Prisma generation, and lockfile finalization completed successfully. The first updated audit reported zero known vulnerabilities across all severity levels (397 dependencies). A final audit is recorded with the broad checks below.

## Verification results

Typecheck passed all 11 packages (seven fresh executions, four cache hits). The full `pnpm test` run completed with API totals of 274 passed, 75 failed and 48 skipped across 59 files. Thirteen API files failed because PostgreSQL at `127.0.0.1:15432` was unavailable; Redis at `127.0.0.1:16379` also refused connections. The client/scanner suites passed 91 tests: SDK 34, shared UI 4, Passenger 22, Driver 10, public website 13 and scanner 8. Portals without unit test files are not counted as tested journeys.

- `pnpm lint --concurrency=1`: all 11 packages passed (five fresh executions, six cache hits). Shared UI type/lint checking passed again after the final mobile header change.
- `pnpm build`: all 11 packages passed (nine fresh executions, two cache hits). Admin and Business both rebuilt successfully after the mobile style repair. The final Admin map-preservation pass also passed its own lint, three-width browser case and production build.
- `docker compose config --quiet`: passed. This validates configuration; it does not establish that containers or dependencies are healthy. Container image builds were not run because the Docker engine was unavailable.
- After installing the final locked dependency patch, Prisma Client generation at 6.19.3 and `prisma validate` both passed. The three independent Prisma version-guard tests also passed. Neither command executes database migrations.
- Fresh non-database API run: 46 files, 273 tests passed. This includes the corporate permission boundaries, private projections, currency filter, cash-rollout guards, finance calculations, routing adapters and onboarding rules. Client/scanner rerun also passed; these are the same 91 client tests, not additional cases to add to the earlier total.
- Fresh Admin and Business browser cases both passed at 320px, 390px and 1440px. Checks cover truthful empty queues, dependency failure display, refresh failure/recovery, real trip rows, visible-row CSV downloads, exact employee-limit updates, menu/account access and absence of page-wide horizontal overflow. These cases use fictional API responses and do not establish real database or provider behavior.
- Final installed-dependency audit: zero known vulnerabilities at all severity levels, 397 dependencies. A preceding retry hit registry DNS failure; a subsequent successful scan confirmed the result. The earlier clean lockfile scan alone was not treated as proof of the installed state.
- Source review found no unresolved Git conflicts, no deleted tracked files and no whitespace errors after accounting for Windows CRLF endings. No history changes or publishing actions were performed.

Local evidence is retained beside this checkout in `final-checks.json`, `post-checks.json`, `mobile-final-exits.json`, `affected-final-exits.json`, `admin-preservation-exits.json`, `source-review.json`, `docker-start-check.json`, `audit-installed-retry.json` and the corresponding logs. In `post-checks.json`, the earlier browser failures and registry DNS error are superseded by the successful mobile, preservation and installed-audit records; the failures remain recorded for traceability. Earlier audit results in `FULL_PLATFORM_AUDIT_2026-11-19.md` describe the baseline, not proof of this checkout.

## Remaining release gates

1. Local Docker Linux engine remains unavailable. Docker Desktop was located in the user's application installation and started once after the builds completed. Eight bounded engine probes failed. The current backend log identifies the cause as a virtual-disk attachment failure: `Wsl/Service/AttachDisk/CreateVm/ERROR_TIMEOUT`, followed by a WSL execution error. No storage resets or Docker/WSL configuration edits were performed. Docker/WSL recovery is needed before fresh PostgreSQL migrations, Redis integration, transactional overbooking/cancellation checks, ledger persistence and complete real API passenger/driver journeys can be verified.
2. The previously checked Render API returned the provider's “Service Suspended” page rather than application health JSON. Provider account logs and authorization are needed to establish and address the suspension reason. No public testing URL is certified by this source change.
3. County settlement still needs a reviewed implementation using the financial ledger, currency-safe accounting, cancellation/retry rules, and database acceptance evidence. Expected commission figures alone are not settlement.
4. County administration still needs the remaining operator, trip, reservation, cancellation, and reporting interfaces.
5. Real Zoho email, SMS/push, map provider credentials, object storage and malware-scanner delivery require isolated integration checks with authorized credentials.
6. Native Passenger and Driver apps, background-location behavior, device testing and store preparation remain future work; the current web apps are not certified native releases.
7. Production monitoring, restore exercises, load checks, distributed rate limiting and effective branch protection require further verification.
8. Builds still warn about large optional map bundles (the Mapbox chunk is approximately 541 kB compressed). Slow-network performance, physical-device behavior and accessibility need further testing; build success does not certify these.

The 86% driver / 14% company model remains unchanged. Orange Money, MTN and Stripe activation is outside this change. No live billing or production settings were changed.

This is a reviewable source improvement, not production release approval. The full database-dependent test suite remains red and no pull request, commit, push, merge or deployment has been performed.
