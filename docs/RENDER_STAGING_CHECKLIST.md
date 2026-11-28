# Controlled Render staging deployment

Updated 2026-10-03. Fictional test data only. This is preparation, not proof of a successful deployment. Live Render settings, migrations, deployment and Git publishing require explicit approval. Use the existing **LibSwiftRide Staging** project and **Staging** environment. Keep production unchanged.

## Existing resources and release

| Resource | Existing identity | Verification needed |
| --- | --- | --- |
| PostgreSQL | `libswiftride-staging-postgres` | Confirm internal connection and staging ownership |
| Key Value | `libswiftride-staging-redis` | Confirm internal connection and staging ownership |
| API | `LibSwiftRide-Transport-Platform-1`, `srv-daii2f1594qs738rq5d0` | Confirm current revision/settings after Render sign-in |
| API origin | https://libswiftride-transport-platform-1.onrender.com | Previously observed; current health unverified |
| Seven static sites | Proposed names in `render.staging.yaml` | Confirm actual URLs before setting CORS or building |

The local branch was inspected at `1f48311` (Google Routes support), with additional uncommitted work. The latest previously observed staging failure was `e0b1dfa`; refresh this information in Render. Do not infer deployed content from local branch state.

- [ ] Review only intended staging changes and preserve unrelated work. Run repository checks on the exact release candidate.
- [ ] Inspect the September 14 deployment-specific build/runtime log pages after signing in. Application log retention does not prove build logs are unavailable.
- [ ] Reuse existing resources. Do not create replacement PostgreSQL, Redis, API, project or environment resources.
- [ ] Treat `render.staging.yaml` as the desired configuration for review. Matching a resource name does not establish Blueprint adoption. Before applying anything, inspect Render's resource mapping and stop if it proposes duplicates or production changes.
- [ ] Keep automatic deployments off. Verify every service attached to the branch before approving a push. A Blueprint application can itself trigger deployment.
- [ ] Do not apply `render.yaml` or `render.production.yaml` to staging. Their routing/provider choices are independent.

## API configuration and names-only inventory

The contract is `apps/api/src/config.ts`. Check key presence without showing values. Presence does not prove validity, nonempty contents, privileges or connectivity. Enter all credentials directly in Render only; never copy them into Git, commands, logs or chat.

| Variables | Required staging configuration |
| --- | --- |
| `DATABASE_URL`, `REDIS_URL` | Internal connections to the existing staging PostgreSQL/Key Value services; Blueprint references are provided |
| `NODE_ENV`, `API_PORT` | `production`, `10000` |
| `CORS_ORIGINS` | Actual staging frontend HTTPS origins, comma-separated; no paths, wildcard, duplicates or localhost |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `MFA_ENCRYPTION_KEY`, `PAYMENT_WEBHOOK_SECRET`, `METRICS_TOKEN` | Independent strong staging-only values in Render; preserve existing valid values across restarts |
| `PAYMENTS_ENABLED`, `PAYMENT_PROVIDER`, `DEMO_MODE` | `false`, `sandbox`, `false` |
| `NOTIFICATION_PROVIDER`, `EMAIL_PROVIDER` | `hooks`, `zoho`; hooks selects the delivery adapter, while zoho selects SMTP |
| `EMAIL_FROM`, `EMAIL_REPLY_TO` | `support@libswiftride.com` |
| `ZOHO_SMTP_USER`, `ZOHO_SMTP_HOST` | `admin@libswiftride.com`, `smtppro.zoho.com` |
| `ZOHO_SMTP_PORT`, `ZOHO_SMTP_SECURE` | `587`, `false`; existing adapter requires STARTTLS and certificate verification |
| `ZOHO_SMTP_APP_PASSWORD` | Owner enters directly into Render; required for Zoho delivery |
| `ROUTING_PROVIDER`, `ROUTING_API_URL`, `MAPBOX_ROUTING_TOKEN` | `mapbox`, `https://api.mapbox.com/directions/v5/mapbox/driving`, dedicated server token |
| `GEOCODING_ENABLED`, `SURGE_PRICING_ENABLED` | `false`; no geocoding token needed for this configuration |
| `ROUTE_POINT_RETENTION_DAYS` | `7` |
| `ACCESS_TOKEN_TTL`, `REFRESH_TOKEN_TTL_DAYS` | `15m`, `7` |
| `KYC_STORAGE_PROVIDER`, `KYC_SCANNER_PROVIDER`, `KYC_FICTIONAL_ONLY` | `s3`, `sandbox`, `true`; no real identity documents |
| `KYC_S3_BUCKET`, `KYC_S3_REGION` | Dedicated private staging bucket and its provider's actual region |
| `KYC_S3_ACCESS_KEY_ID`, `KYC_S3_SECRET_ACCESS_KEY` | Paired credentials scoped to the staging bucket, entered in Render |
| `KYC_S3_ENDPOINT`, `KYC_S3_FORCE_PATH_STYLE` | Provider-specific endpoint/path style; endpoint can be omitted for standard AWS S3 |
| `KYC_S3_SERVER_SIDE_ENCRYPTION`, `KYC_S3_KMS_KEY_ID` | Verify bucket encryption; KMS key required only with `aws:kms` |
| `KYC_UPLOAD_MAX_BYTES` | `5242880` |

Mapbox remains the requested staging provider. The current branch also supports Google through `GOOGLE_ROUTES_API_KEY`, but no Google credential is needed for Mapbox staging. Do not substitute a key name from another revision.

No Resend key or email-hook URL/token is required for Zoho. External SMS/push are not configured. No Orange Money, Lonestar/MTN Mobile Money or Stripe credentials are needed; all live electronic payments remain disabled.

### Zoho verification

- [ ] Verify the paid Zoho account authorizes `admin@libswiftride.com` to send as `support@libswiftride.com` (mailbox/alias or approved send-as identity).
- [ ] Verify domain ownership, SPF and DKIM status in Zoho and review DMARC alignment.
- [ ] Have the owner enter the app password directly in Render. Never reveal it to verify presence.
- [ ] Obtain an explicit test recipient; the previous placeholder is not an address. Use only approved test mailboxes in fixtures.
- [ ] After an approved deployment, check sanitized SMTP verification results and send a staging verification/reset email. Confirm inbox delivery, sender and reply-to. Transport verification alone is not delivery proof.

### Storage and frontend routing

- [ ] Obtain the dedicated private bucket's provider, bucket name, region, endpoint if needed, path-style requirement and encryption mode. Enter credentials directly in Render.
- [ ] Block public bucket access. Configure exact staging upload origins, permitted methods and signed-upload headers in bucket CORS. Test authorized upload/download and expiry.
- [ ] Obtain a dedicated API Mapbox token and separate public browser token restricted to actual staging origins. Set `VITE_MAP_PROVIDER=mapbox` and `VITE_MAPBOX_ACCESS_TOKEN` on the static sites; never put the server token there.
- [ ] Confirm actual frontend hostnames. The seven names in the Blueprint are proposals, not verified deployments.
- [ ] Set every static site's `VITE_API_URL=https://libswiftride-transport-platform-1.onrender.com/api/v1` and `VITE_WS_URL=wss://libswiftride-transport-platform-1.onrender.com/ws`, after confirming the existing API hostname.
- [ ] Align all frontend navigation URLs, API CORS, bucket CORS and browser-token restrictions. Rebuild frontends only after approved configuration is final.

## Validation, migration approval and health

- [ ] Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` and `docker compose config --quiet`. Record cached vs fresh results and exact failures. Use isolated local test dependencies; never target live databases.
- [ ] Validate the Docker image when the local engine is available. Do not launch its default command: it automatically runs migrations.
- [ ] The staging Blueprint sets `dockerCommand: node apps/api/dist/server.js` and intentionally has no automatic migration hook. This local setting does not change existing Render settings or clear an existing pre-deploy command.
- [ ] Before deployment approval, inspect Render's actual Docker command and pre-deploy command. Review pending migrations and staging backup needs. No migration is authorized by this checklist.
- [ ] Only after explicit migration approval, configure/run `node apps/api/node_modules/prisma/build/index.js migrate deploy --schema apps/api/prisma/schema.prisma` against staging. Verify migration status. Never run reset, migrate dev or demo seeds on staging.
- [ ] Obtain separate approval for Git publishing and deployment of the reviewed revision. Deploy only after required schema/configuration is ready.
- [ ] Verify `/health/live` returns 200, `/health/ready` returns 200 and unauthenticated `/metrics` returns 401. Readiness checks database/Redis; it does not prove email, storage or routing works.
- [ ] Record the release SHA, test results and actual service URLs in `STAGING_DEPLOYMENT_STATUS.md`, without secrets.

## Test administrator and account creation

- [ ] Use the existing audited provisioning workflow; no default passwords. Generate unique passwords of at least 16 characters containing uppercase, lowercase, number and symbol.
- [ ] For a fresh staging DB only, temporarily set `PRIVILEGED_PROVISIONING_CONFIRM=PROVISION_STAGING_PRIVILEGED_ACCOUNTS` and `PRIVILEGED_ACCOUNTS_JSON` in Render secrets. JSON is an array of objects with `phone`, `email`, `password`, `firstName`, `lastName`, `role`; fleet/business managers additionally need `organisationName`.
- [ ] Provision one ADMIN, one DISPATCHER, two FLEET_MANAGER accounts with separate fictional organizations; optionally BUSINESS_MANAGER. Use user-approved staging test mailboxes and synthetic phone identifiers accepted by the validation format; never send SMS to them. Do not paste credentials in Git, tickets or logs.
- [ ] Restart once, confirm provisioning count/audit events, then remove both bootstrap variables from Render and restart. The startup audit marker prevents replay and existing accounts are never overwritten. For later additional accounts use the existing compiled `node apps/api/dist/provision-privileged-accounts.js` with those temporary environment values in a controlled shell; do not change the permanent startup marker.
- [ ] Enroll MFA and store recovery codes privately for all privileged roles. Confirm invalid MFA and suspended-account denial.
- [ ] Register at least two passengers and two drivers through their portals using fictional identities; test verification/reset through Zoho to user-approved test recipients. Do not disable verification or MFA to get a pass.
- [ ] Upload all five required fictional KYC documents through signed upload, submit, then approve as administrator. Use visibly marked TEST ONLY files, never government IDs.
- [ ] Assign fleet membership through the ADMIN workflow with evidence, then provision vehicle through `/admin/drivers/:id/vehicle` or admin UI. Include required documents, future compliance/insurance/registration dates and evidence reference. Fleet membership changes invalidate old attestation, so perform final vehicle review afterward.
- [ ] Confirm both drivers can go online only after all checks pass; invalidate one expiry and confirm online/matching/assignment/acceptance denial. Restore via the audited provisioning workflow.
- [ ] Keep wallets initially zero. Generate balances through fictional cash rides and documented accounting operations, never unbacked balance updates.

## Deployed smoke and two-phone acceptance

- [ ] Set **all eight** `STAGING_API_URL`, `STAGING_WEB_URL`, `STAGING_PASSENGER_URL`, `STAGING_DRIVER_URL`, `STAGING_DISPATCHER_URL`, `STAGING_FLEET_URL`, `STAGING_ADMIN_URL`, `STAGING_BUSINESS_URL` to the actual staging origins before `pnpm test:browser:staging --workers=1`. The existing test defaults target older shared hosts; never run with missing overrides. `STAGING_API_URL` is the origin without `/api/v1`.
- [ ] Existing browser tests include mocked authentication cases; they do not prove the following real backend journey. Record manual results separately.
- [ ] Phone A passenger, phone B driver, separate browser admin/dispatcher. Allow HTTPS geolocation. Book via map pins, inspect fare, select cash; dispatch offer, accept, arrive, pickup, start, complete, record cash, receipt and rating. Verify active trip location/chat updates across devices.
- [ ] Verify expired/revoked sessions, other passenger ride, other driver trip, other fleet reports, private chat/location and administrative financial endpoints are denied. Check allowed CORS preflight and absence of allow-origin for an unknown origin; test unauthenticated WebSocket rejection and authenticated scoped subscriptions. WebSocket credentials use the existing subprotocol, not URL query tokens.
- [ ] Verify balanced cash journals, 86/14 allocation and one-time company-funded 2% referral, duplicate request behavior, commission collection, payable-limited payout, partial/full refund, adjustment/reversal and reconciliation differences without balance changes. Follow `CASH_ACCOUNTING.md`, using only fictional evidence and money.
- [ ] Verify electronic options cannot initiate payments. No provider credentials or real payment tests.
- [ ] Review API logs for errors and accidental personal/secret data. Check routing, KYC signed URL expiry, Zoho verification/reset/receipt delivery, and service restart recovery.
- [ ] Stop acceptance on any financial imbalance, unauthorized exposure or unsafe workflow. Record the failing request and test identifier without secrets; do not weaken checks.

## Rollback and production boundary

If deployment fails, stop manual testing and select the last known compatible staging release. Do not reverse the append-only ledger migration or drop data to make a build pass. Back up staging before subsequent schema changes. Production still requires its own infrastructure/security/restore/load and end-to-end acceptance; mobile money and Stripe remain deferred.

Before any approved Blueprint adoption, check syntax and resource choices against [Render's Blueprint reference](https://render.com/docs/blueprint-spec). Run Render's authenticated Blueprint validator before creating resources; local syntax validation alone does not prove account-level availability, cost or deployability.
