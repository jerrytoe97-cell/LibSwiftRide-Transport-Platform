# Production readiness — 28 November 2026

**API startup and hosted runtime baseline verified; commercial launch remains on hold.** Draft PR: https://github.com/jerrytoe97-cell/LibSwiftRide-Transport-Platform/pull/32 . Nothing was merged or deployed. Live Orange Money, Lonestar MTN Mobile Money and Stripe remain disabled.

## Current evidence

| Verification | Actual result |
| --- | --- |
| Hosted CI run 102, commit `2b0bd5dc0c68f555253e6dd19495c795c8d9e491` | Both jobs passed: https://github.com/jerrytoe97-cell/LibSwiftRide-Transport-Platform/actions/runs/46109892738 |
| Linux runtime in CI | Final production-mode image applied all migrations, started, reached PostgreSQL/Redis readiness, passed 300 iterations of both health endpoints over five minutes, and rejected unauthorized account, county and metrics requests |
| Other hosted validation | Audit, Prisma version guard/generation, migrations, lint, typecheck, workspace tests, isolated backup/restore validation and production builds passed |
| Local image | Build/export/unpack exit 0; manifest list `sha256:2e5273e9252362a36a610c47dc8be8d342bfd3b277b25a5335d8efe871723142` |
| Local startup smoke | Six checks passed at 04:46:58 UTC: live/ready 200, protected account/county/metrics 401, OpenAPI 200; nosniff, no x-powered-by and protected API no-store verified |
| Local stability | 120 requests over 5m40s: 119 HTTP 200, one readiness 503 at 2,473 ms; p95 950 ms. Zero-failure criterion failed; this remains a performance finding |
| Local operational security | Authorized metrics passed; untrusted-origin CORS rejected; login throttling returned ten 422 responses followed by two 429 responses |
| Shutdown | Diagnostic API stopped cleanly: process exit 0, not running, no OOM flag, 04:57:37 UTC |

The documentation publication itself triggers repository CI; its outcome is reported on the PR and must be checked separately from run 102. These are synthetic baseline checks, not production traffic or commercial capacity certification. No previously passing local business suites were needlessly repeated.

## Connection-reset diagnosis and correction

The earlier probes ran before port binding on an excessively slow local cold start. An internal-only CPU profile showed module loading/compilation and garbage collection while Node was running; available memory and the absence of an OOM flag were observed. The API subsequently bound port 10000 and passed every smoke endpoint. The earlier stop-timeout exit 137 was not evidence of a confirmed OOM failure. Temporary runner corruption was repaired separately and was not attributed to application code.

The earlier hosted workflow proved image construction without starting it. It now loads and executes the unchanged default migration/server command with disposable PostgreSQL 17/Redis, production-mode configuration, sandboxed providers, protected endpoints and a five-minute health baseline. The readiness gate runs before stability requests. This prevents a build-only CI pass from concealing startup failure. Run 101 first proved the shorter baseline; run 102 passed the full five-minute version. The earlier hosted runtime began at 04:52:52 UTC and the application logged listening at 04:52:58.968 UTC, approximately 6.6 seconds later.

No speculative application patch, authentication bypass, eligibility shortcut, transaction-timeout increase or relaxed health limit was introduced. The two-second dependency readiness deadline is unchanged. Excessive local cold-start time and the single local dependency timeout are not declared permanently eliminated; they require capacity investigation before a commercial launch decision.

## Preserved functionality and data

The prior detailed evidence remains: 438 API tests, 94 client/shared/scanner tests, 12 controlled browser cases, all 22 migrations on a fresh isolated database and a synthetic restore matching 53 public tables. See [the detailed development report](PRODUCTION_READINESS_2026-11-27.md). Hosted CI subsequently verified the full suites again on the published code.

Coverage includes passenger/driver authentication, reviewed KYC/vehicles, booking transitions, county seat capacity/idempotency, administration, cash receipts, cancellations, partial refunds, commission collection and financial authorization. The 86% driver / 14% company model is preserved. Controlled browser fixtures do not prove real hosted provider delivery or physical-device acceptance.

Docker Engine 29.8.2 responded with 1,998,585,856 bytes usable memory. Original PostgreSQL/Redis containers and volumes were retained. No database reset, volume deletion, distribution unregister or production migration was performed. The diagnostic container used only synthetic restored data and loopback HTTP; its internal diagnostic listener is gone after shutdown. Original workspace changes remain preserved separately.

Private evidence remains outside tracked source: runtime stability/probe/stop JSON, Linux build logs, database/restore metadata and earlier suite logs. Environment files, dump files, credentials and raw customer data are not committed. The credential-pattern scan found no matching patterns or leaked local test password; it is not a complete penetration test.

## Monitoring and controlled staging

Metrics authorization, structured runtime logging, security headers, CORS and rate limits were directly checked. Real alert delivery, escalation ownership, production backup recovery objectives, representative load, active-WebSocket shutdown and actual provider failure/retry acceptance are not certified.

[Deployment, rollback and device acceptance](RELEASE_AND_DEVICE_ACCEPTANCE.md) and the [controlled staging checklist](RENDER_STAGING_CHECKLIST.md) define the release sequence. `render.staging.yaml` keeps automatic deployment off, demo mode off, live payments off and fictional-only KYC testing. Reuse approved existing staging resources; do not apply a Blueprint if resource mapping would create duplicates or touch production. Verify actual service URLs before CORS/frontend builds. No staging deployment was performed.

## External intervention and remaining launch gates

1. **Render:** sign in to the owning workspace, open `libswiftride-api`, and provide the exact suspension banner, service ID, plan and latest Events message. Open the failed deploy log and capture the first substantive error before exit status 1 plus the deployed revision/branch. Remove secrets and customer information. Inspect billing/usage read-only if directed; do not change plans or recreate data resources. Public health previously returned 503 `Service Suspended`; the account-level cause remains unconfirmed.
2. **Providers:** enter approved staging routing, Zoho sender, private KYC storage/scanner and SMS/push configuration through secret management. Do not paste credentials into chat. Confirm sender DNS alignment and approve fictional test recipients. TLS connectivity alone did not certify authentication or delivery.
3. **Staging approval:** reconcile owning-account resource identities, URLs, environment presence and backups, then obtain explicit approval for an isolated staging deployment. Runtime CI success is not deployment permission.
4. **Devices:** provide physical iPhone 11 and supported Android access, confirm OS versions and follow the device checklist using fictional accounts and normal review/approval processes. Exercise background location, poor networks and all passenger/driver/admin/county cash/refund journeys.
5. **Commercial acceptance:** resolve capacity findings, run representative operational load, validate alert delivery and production backup recovery, obtain finance/support/security sign-off and review the final release revision. Live Mobile Money requires official provider approval and separate certification.

**Release verdict:** functional Linux startup, baseline runtime and hosted CI are demonstrated. Render access, real integrations, physical devices, operational readiness and capacity acceptance remain gates. Do not merge or deploy without the required approvals.
