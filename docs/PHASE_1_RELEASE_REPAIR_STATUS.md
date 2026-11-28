# Phase 1 release repair — in progress

Date: 2026-10-16. Source integration, isolated migrations/API acceptance, backup/restore, desktop/mobile browser smoke, lint, typecheck, dependency audit and builds passed. Phase 1 remains incomplete pending Linux image verification and the private Render startup diagnosis. This is not a production-readiness approval.

## Preservation and branch comparison

Original workspace: codex/phase-1-release-repair at 1f48311a47fa7821c490eb2be79776457a54228f, with existing uncommitted website, county-travel, dispatcher and provider work preserved. Tracked baseline backup and original status are saved in the ignored .preview-runtime/phase1 directory. Do not publish that directory; it also contains private local runtime files.

Isolated integration worktree: .preview-runtime/phase1/review, branch codex/phase-1-release-review. Compared origin/main (be04a37630ce1cc03cd6dda71712ebb3fc1e5440) and origin/phase-2-development (1f48311a47fa7821c490eb2be79776457a54228f). Both remote heads were rechecked through GitHub on 2026-10-16 and still match these snapshots. They diverge from 272900a6e5940f3a2a606f8064690f900a970b80: 14 main-only commits and 18 phase-2-only commits. A no-commit merge exposed 14 conflicting files; their markers have been resolved and the index has no unmerged entries. The merge has not been committed, pushed, merged remotely, or deployed. Main removes the obsolete tracked .codex-runtime/node.exe and pnpm.cmd cache; those removals are visible in the merge diff. Application source and migrations are preserved, and the original workspace still retains its files.

All 19 committed migrations from both branches remain in the integration tree, including private profile photos and complete driver onboarding. The original workspace's uncommitted county migration and features remain preserved there and are not yet integrated into this clean Phase 1 branch.

## September 27 CI diagnosis

- Development CI run [36304551921](https://github.com/jerrytoe97-cell/LibSwiftRide-Transport-Platform/actions/runs/36304551921): dependency audit failed on critical MapLibre GL XSS (GHSA-jrc7-96c5-q579) and high Nodemailer findings. Its container job passed.
- Staging browser run [36304551904](https://github.com/jerrytoe97-cell/LibSwiftRide-Transport-Platform/actions/runs/36304551904): failed waiting for matching CI validation; browser tests did not run. This does not establish a browser or deployment failure.
- Production Dependabot run [36338321233](https://github.com/jerrytoe97-cell/LibSwiftRide-Transport-Platform/actions/runs/36338321233): Prisma generation/container build used client 7.10.0 with CLI 6.19.3 and failed loading query_engine_bg.postgresql.wasm-base64.js. Coordinating versions is required; suppressing the audit or skipping generation is not a repair.
- Development Dependabot run [36338147124](https://github.com/jerrytoe97-cell/LibSwiftRide-Transport-Platform/actions/runs/36338147124): audit and container jobs failed. Its audit still contained high/critical findings. Container job 108672857886 used Prisma CLI 7.10.0 and failed schema validation P1012 because the existing schema defines datasource url, which that major no longer supports. The coordinated 6.19.3 pin avoids an unimplemented major migration.

## Repairs prepared

- Updated MapLibre GL, Nodemailer and all workspace Vitest packages; patched vulnerable transitive packages through scoped overrides. Prisma CLI and client pinned together at 6.19.3. Dependabot groups both packages and holds unreviewed major upgrades.
- Added a pre-generation guard for installed Prisma/manifest version agreement and regression tests for the observed mismatch.
- Corrected PostgreSQL CI health checks to use the configured test user/database; added Redis readiness checks.
- Preserved SMTP TLS/STARTTLS requirements and driver identity/account locks, privileged audit events, reviewed vehicle compliance, financial transaction protections and public response projections while combining onboarding/profile-photo work.
- Reconciled Google routing credential names, retained OSRM and Mapbox, bounded Google polyline parsing, retained useful provider error handling, preserved accurate GPS/manual fallback and guarded fare booking.
- Retained the transactional eligibility predicate as the authority for ride acceptance. Removed a duplicate pre-transaction profile gate that would lock previously approved drivers out after nullable profile columns are added. Existing approvals still require active accounts, reviewed clean documents, current audited vehicle compliance and a live assigned offer; new KYC submissions/reviews require complete profiles.
- Aligned protected KYC submission/review with all seven document types and full driver/vehicle profiles. Non-rejected document types cannot be replaced during a rejected-case resubmission. Added and passed database acceptance regressions against isolated PostgreSQL.
- Retained canonical VITE_API_URL and accepted existing VITE_API_BASE_URL for compatibility. Removed duplicate Render routing keys and retained all seven frontend service definitions.
- Excluded private runtime directories, environment files and browser reports from Docker context; included required SDK manifest and Prisma guard in the API build context. Corrected native-script allowlisting for pinned pnpm 10.13.1.

## Fresh verification evidence

| Check | Result |
| --- | --- |
| Frozen dependency install | Passed; native-script allowlist corrected for pnpm 10.13.1, native packages rebuilt |
| Dependency audit | Zero info, low, moderate, high or critical advisories on final lockfile |
| Prisma generation and guard | Client/CLI 6.19.3; 3 guard regression tests passed |
| Isolated migrations | All 19 applied successfully to fresh PostgreSQL databases |
| Full workspace test command | 13/13 Turbo tasks successful; API uncached: 54 files, 349 tests passed. Unchanged client tasks reused cache |
| Final serial lint/typecheck/build | All exit 0; 11 packages, including seven frontend products, API and scanner |
| Compose configuration | docker compose config --quiet: exit 0 |
| Backup and restore | pg_dump/pg_restore of isolated journey fixtures succeeded; recovery validator exit 0, all three violation counts zero |
| Local API runtime | Live/ready HTTP 200; readiness confirmed PostgreSQL and Redis |
| Configured browser builds | All seven frontend production bundles built with explicit loopback API/websocket/portal URLs |
| Browser smoke | 35 passed, 1 expected desktop skip of a mobile-only check; exit 0, 4.4 minutes |
| Merge and patch checks | No unmerged index entries; staged/unstaged diff --check passed, only CRLF conversion warnings |
| Linux API image | NOT VERIFIED: frozen-install stage failed downloading pnpm from npm registry with UND_ERR_CONNECT_TIMEOUT |
| Live Render | NOT VERIFIED: earlier public readiness returned HTTP 502; evening recheck could not resolve hostname locally. Private startup log not supplied |

The 349 API tests include fictional passenger registration/email, staff MFA, complete driver onboarding/KYC, vehicle compliance, concurrent driver acceptance, dispatch/ride transitions, SOS, location retention, cancellations, refunds, payout concurrency, idempotency, cash accounting and role-owned dashboards. These tests do not certify real external providers.

Browser checks used production bundles, desktop Chromium and Pixel 7 mobile Chromium. They covered API live/ready, public role links, passenger/driver offline recovery, staff MFA without a password-only session, all six protected portal entry pages, navigation, login requests to the shared API origin, mobile skip links and no horizontal overflow across all seven products. Login/MFA transport responses were controlled fixtures; authenticated backend journeys are covered separately by the real isolated API tests. Temporary local servers were stopped after completion.

The restored recovery dataset contained nine rides, two payments, one refund, two wallet transactions and 30 audit events. All completed-allocation, wallet-balance and excess-refund violation counts were zero. Data was fictional and isolated; existing application databases and containers were not test targets.

## CI and environment repairs verified during testing

- Vitest 4 initially discovered compiled dist/*.test.js in addition to source tests. Restricted API discovery to src/**/*.test.ts and disabled Turbo caching for the database-dependent API test task. A clean source-only full run then passed.
- Four cases initially failed while an image dependency build competed with PostgreSQL on the constrained local VM. All four passed in a focused serial diagnostic, then all 349 API tests passed in a fresh serial run. No assertions, money rules, eligibility checks or transaction timeouts were weakened. Resource contention is a supported factor, not a proven financial defect.
- Full-suite negative fixtures intentionally leave invalid wallet states (inspection found two nonzero wallets without ledger entries). CI recovery now creates/migrates a separate recovery-source database, runs the nine valid end-to-end journeys there, dumps/restores it, then applies the unchanged integrity validator. The local successful restore used this isolation pattern; the changed GitHub workflow has not run remotely.
- Docker initially failed with Wsl/Service/AttachDisk/CreateVm/ERROR_TIMEOUT. A data-preserving WSL shutdown followed by Docker Desktop start recovered the engine for isolated testing. No VHD, image, application data or container was reset/deleted. On evening resume the engine was stopped and its first restart hit the same error; recovery was attempted again.
- Local global WSL settings are memory=1GB, processors=2, swap=1GB; host RAM is about 8 GiB. Settings were inspected, not changed. The seven-development-server attempt was stopped below 400 MiB free host RAM before browser assertions. Sequential builds plus lightweight static servers then completed the browser run successfully.
- API readiness succeeded, but transient P1001 background errors occurred during heavy earlier contention. Passing smoke readiness does not establish long-duration runtime stability.
- Linux image build reached frozen dependency installation but Corepack could not fetch pnpm-10.13.1.tgz from registry.npmjs.org. Lockfile integrity, package sources and TLS verification were not bypassed.

Large optional map chunks remain: MapLibre about 1.08 MB and Mapbox about 1.92 MB before gzip. The build warning limit was not raised. Real-device mobile performance and background location behavior remain later release checks.

## Evidence locations

Ignored local artifacts under the parent .preview-runtime/phase1 directory: serial-check-exit-codes.json; migrations-serial.log; test-serial.log; lint-serial.log; typecheck-serial.log; build-serial.log; compose-serial.log; dependency-audit-final.json; failure-diagnosis.log; recovery-validation.log; recovery-exit-codes.json; api-container-build-resumed.log. The failed mixed-fixture host recovery diagnostic reported P1001 during contention and is not a successful integrity validation.

Browser artifacts under this worktree's ignored .preview-runtime/browser-smoke directory: seven *-build.log files, browser.log, exit-code.json, health.json and local harness/configuration. Never publish private runtime directories or environment files.

## Remaining release gates

1. Complete Linux image build/runtime verification once local Docker startup and registry connectivity are reliable. No completed container build is claimed.
2. Obtain the latest failed Render API deployment's first exception and surrounding redacted startup lines. Credential aliases and Prisma mismatch are verified source issues; neither alone proves the current private deployment's exit-status-1 cause.
3. Verify actual published API/portal URLs, DNS/TLS, CORS, authenticated websocket behavior, SMTP delivery, secrets and sustained readiness through approved account access. libswiftride.com is registered with GoDaddy; no hosting account was supplied. No live DNS, provider, billing or production setting was changed.
4. Deliberately integrate the preserved original-workspace county/website/portrait changes in later work. Complete county settlement via the existing ledger and test 86% driver / 14% platform, including platform-funded referral rewards. County/operator workflows and mobile-store readiness are not certified by this Phase 1 report.
5. Keep Orange Money, MTN and Stripe disabled. Cash remains the initial payment method. No production deployment, remote merge or app-store publication.
6. Prepare a reviewable pull request after the integrated patch and limitations are concrete. No commit, push or PR has been created at this checkpoint.

Final checkpoint 2026-10-17: saved serial check exit codes and browser exit code re-read successfully. CI, Dependabot and both Render YAML files parsed successfully using the installed Prettier YAML parser via Node CLI (exit 0). Staged/unstaged whitespace checks passed and no unmerged index entries remained. The latest Docker recovery attempt did not yield a healthy engine (engine API returned HTTP 500); Linux image verification remains blocked. No production deployment or live setting change was made.
