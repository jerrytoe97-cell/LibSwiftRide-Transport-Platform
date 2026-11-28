# Production deployment, rollback and device acceptance

Status: procedure prepared; execution requires approval. No deployment is authorized by this document.

## Release evidence and preparation

Record the reviewed commit, CI run URLs, image digest, migration list, provider checks, device results and approving operator. Require passing lint, typecheck, tests, builds, dependency audit, Compose validation, Linux startup and dependency-aware readiness. Resolve Render suspension through the owning account before staging. Confirm every portal API/WebSocket URL and exact HTTPS CORS origin; reconcile the staging workflow's legacy addresses with the actual services before running it.

Keep PAYMENTS_ENABLED=false and payment adapters sandboxed. Never place secrets in VITE variables, image layers, logs or release records. Verify distinct JWT secrets, MFA encryption, protected metrics, private storage/scanning, TLS, location retention and least-privilege database access. Confirm production forbids demo mode and uncertified payments. Validate configuration through the existing schema without printing values. Check account, KYC and vehicle eligibility through normal approval flows.

Before release, take an encrypted PostgreSQL backup using an approved operator connection and verify restoration into an isolated database. Record checksum, retention, access owner and measured recovery time. Confirm managed backups and Redis persistence policies in the owning account. Preserve all original volumes. A synthetic local restore does not certify production recovery.

## Approved staging and production sequence

1. Deploy the exact reviewed image to isolated staging with fictional data and approved test providers. Apply the checked-in forward migrations once, using the designated deployment migration step. Do not run demo seeds against hosted services.
2. Verify /health/live and /health/ready, authenticated portal requests, denied unauthenticated/admin access, protected metrics, safe error responses, rate-limit rejection and successful recovery after limits expire. Confirm logs redact credentials, identity documents and precise location histories.
3. Verify actual email delivery, notification retries, routing and private document scanning; record safe correlation identifiers. Configure and exercise uptime, error-rate, latency, database saturation and outbox-backlog alerts. Assign an alert owner and confirm receipt. Do not claim error monitoring is operational until that test passes.
4. Execute the device checklist below and finance/support acceptance. Review migration compatibility with both the previous and proposed application revisions. Obtain separate production approval, maintenance/communication plan and named rollback owner.
5. Back up production, record the previous image digest/configuration revision, apply reviewed forward-safe migrations and release the approved image. Verify readiness and critical journeys before reopening normal traffic. Observe errors, latency, failed logins, dispatch, seat capacity, journal balance and notifications. Keep live payments disabled.

## Rollback and incident procedure

Stop rollout on migration failure, unhealthy readiness, authorization regression, incorrect seat allocation, financial imbalance or sustained elevated errors. Pause new affected operations through approved operational controls; do not weaken eligibility or security to restore traffic. Preserve logs, audit events and the failed revision for diagnosis.

Roll back the application to the recorded previous image only after confirming schema compatibility. Do not reverse or edit applied migrations automatically. Prefer a reviewed forward repair for database defects. Do not delete tables, volumes or post-release records. A backup restore requires explicit incident approval, a reconciliation plan for all writes since the backup, an isolated validation restore and an agreed recovery point; it must never silently overwrite current customer records. Verify health, authentication, bookings, cash/journal integrity and notifications after recovery, then document the incident and release decision.

## End-to-end device checklist

Record model, OS/browser version, commit, URL, network, result, timestamp and safe evidence for each case. Run on physical Android Chrome, physical iPhone Safari and supported desktop Chrome/Edge/Safari as available. The reported iPhone is an iPhone 11; verify its actual iOS version. Browser emulation does not substitute for device acceptance.

- Passenger: register, verify identity/contact, log in/out, recover account, check expired/revoked sessions; book and schedule rides; check fare, pickup, dispatch, cancellation, history and receipt. Verify offline and failed-request messages and safe retries.
- County passenger: choose all 15 counties, reject identical endpoints, search schedules, review server-calculated seat prices, reserve seats, retry the same request, view approval/status/history and cancel. Run concurrent last-seat reservations and verify capacity never becomes negative. Denied GPS must not block county travel.
- Driver: complete required KYC and vehicle documents using fictional staging identities; verify pending/rejected/expired documents block eligibility. Obtain genuine reviewer approval. Create county schedules with Monrovia display time, pickup, capacity and seat price; approve reservations, confirm pickup, depart and complete. Check overlapping trips and seat/capacity bounds.
- Administrator: use normal privileged provisioning and MFA; verify permissions, KYC/vehicle review, suspension, county filters, trip edits, cancellations, seat release, reports and immutable audit events. Confirm passenger/driver accounts cannot invoke privileged actions or access another person's records.
- Cash/finance: record exact cash only for eligible completed bookings; reject duplicate/changed retries and wrong currency/amount. Check 86% driver / 14% company allocation, partial refunds, commission already remitted, collection/reimbursement limits, receipts and ledger reconciliation. Live Mobile Money must remain unavailable.
- Location/notifications: allow/deny/revoke location, background/foreground, lock screen and reconnect. Verify ride routing and authorized tracking, GPS retention, delivered notifications, retry/failure visibility and private document access denial. Do not collect real document or location evidence in test reports.
- Layout/network: small/large text, portrait/landscape, keyboard, safe areas, scrolling, focus and touch targets; Wi-Fi/cellular transitions, slow network and offline recovery. Check every portal's HTTPS API connectivity, websocket reconnect and absence of mixed content. Verify leadership/founder portrait proportions.

Release acceptance requires recorded passes, explicit waivers for noncritical findings and no unresolved security, financial, migration or overbooking defect. Provider certification and app-store publication require separate approvals.
