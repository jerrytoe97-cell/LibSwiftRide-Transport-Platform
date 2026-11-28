# Public website launch readiness

The website now exposes `/county-travel` from the main navigation, homepage and footer. Passenger authentication, server quotes, multiple-seat requests, retry keys, pending driver approval and cancellations reuse the County Travel implementation. No booking is confirmed until the driver approves it. Payment is cash on arrival.

## Hosting configuration

Build from the repository root using `pnpm --filter @libswiftride/web build:public`; publish `apps/web/dist`. Configure the hosting service to rewrite unknown frontend paths to `/index.html` with HTTP 200 so direct links to `/county-travel` and leadership pages load. `_redirects` is included for hosts that support it; Render requires a dashboard rewrite rule.

Set these public build variables on the host (or in repository-root `.env.public.local`):

- `VITE_API_URL`: verified HTTPS API URL ending `/api/v1`.
- `VITE_WS_URL`: verified WSS endpoint ending `/ws`.
- `VITE_PASSENGER_APP_URL`, `VITE_DRIVER_APP_URL`, `VITE_BUSINESS_APP_URL`: verified HTTPS portal URLs.
- `VITE_DEMO_MODE=false`.
- `VITE_COMPANY_PHONE`: approved public support number.
- Optional `VITE_COMPANY_EMAIL`: monitored company email. No email link appears when unset.

The public build rejects missing or insecure URLs, loopback addresses, `.example` hostnames and enabled demo mode. A successful build does not verify that an endpoint is healthy. Build environment variables are public; never put credentials in VITE variables.

## Launch blockers

No public frontend domain is verified in this task. Local preview: `http://127.0.0.1:3000/county-travel`.

The API and PostgreSQL are unavailable locally. Before accepting public seat orders, complete the forward migration review, apply the County Travel migration to the approved environment, verify API readiness, configure exact HTTPS CORS origins, disable backend demo mode, and run the real PostgreSQL acceptance tests documented in `COUNTY_TRAVEL.md`. Verify account creation, phone verification, login, driver eligibility, publication, quote, approval, cancellation and simultaneous final-seat requests against that environment. Browser fixtures do not certify real bookings.

Review and approve final privacy, passenger and driver policies and operating support arrangements before launch. Existing marketing and illustrative previews still require content review. Investor enquiries link to the company contact page; no form claims to send a message without a delivery service. County financial settlement is not implemented and must not be presented as a settled payment or earnings ledger. No public deployment, Git commit or push was performed by this task.

## Verification record

- Public website browser seat-order check: passed with synthetic API responses, including all 15 counties, two-seat server quotes, safe retries, pending approval, cancellation, no GPS calls and widths 320/390/412/1440.
- Homepage County Travel link, signed-out authentication boundary and direct page reload: passed in Chromium.
- Public-build guard: correctly rejected the local API URL (`VITE_API_URL`). A public release build requires the configured secure production endpoints.
- Repository lint: all 11 packages passed after these changes.
- Real County Travel PostgreSQL test: failed during synthetic fixture creation because `localhost:5432` is unreachable; the remaining acceptance cases were not executed. Full database-backed tests are not certified.
- Repository typecheck: all 11 packages passed after these changes.
- Repository production build: all 11 packages passed. Compose configuration and git diff whitespace validation passed. Existing large-chunk and UI no-output warnings remain.

## Production preparation — 13 October 2026

Requested production website domain: `https://libswiftride.com`. Domain reachability, ownership of the hosting account, API and portal endpoints have not been verified. The domain name alone does not establish a working deployment.

The website removes the simulated GPS animation, fake fare-estimate form, fictional testimonials, business totals and driver earnings/status figures. Tracking links open the authenticated passenger app; no precise driver location is published on the homepage. County seat ordering and the supplied CEO portrait are preserved. Draft policy summaries remain explicitly marked pending review and excluded from the sitemap.

Release configuration is in `apps/web/production.env.example`. Copy the public variables to root `.env.public.local` or the hosting build environment. Replace the API and portal placeholders with verified permanent HTTPS addresses. `build:public` rejects insecure, local, reserved, temporary-tunnel and credential-bearing URLs, wrong API/WebSocket paths, and demo mode. Normal workspace builds remain available for development checks.

A public build emits canonical/social metadata, `robots.txt`, `sitemap.xml`, `_redirects` and `_headers`. Unknown frontend routes need a SPA rewrite. Hosts that do not read `_headers` must configure its security and cache headers in their dashboard or reverse proxy. Only hashed `/assets/*` files receive long-lived immutable caching; HTML must revalidate. Source maps are disabled in release bundles.

Before going live: connect the permanent domain to the chosen host, verify TLS and all API/portal endpoints, run the public build with those endpoints, verify exact API CORS origins and production authentication, complete the approved database migration/deployment process, and approve operational support and final legal policies. County cash settlement remains a separate implementation requirement. No Git commit, push or production deployment is included in these preparation changes.

## GoDaddy domain and Render website

The owner confirmed GoDaddy holds the domain registration only. `render.production-web.yaml` prepares a static website service for `libswiftride.com`, with SPA rewrites, security headers and explicit API/portal configuration. It does not create an API/database or activate automatic deployments. It has not been applied to a Render account.

Use the existing Render account or connect a hosting account, then create this website service using the blueprint after repository publication is approved. Set the verified public API, WSS and portal addresses before building. Add the custom domain in Render and copy the DNS records shown for that exact service to GoDaddy. Do not guess a service hostname or change unrelated MX/TXT email records. Verify both apex and www routing and TLS after propagation; use `https://libswiftride.com` as canonical.

Configuration reference: https://render.com/docs/blueprint-spec. Domain-only registration does not host the React app or Node API. The existing domain returned HTTP 200 with the title `libswiftride.com` during inspection; that does not verify this platform has been deployed there.

## Fresh verification on 13 October 2026

- `pnpm lint` and `pnpm typecheck`: passed for all 11 workspace packages after correcting NodeNext imports and URL typing.
- Website release configuration unit tests: 13 passed.
- Guarded public build: passed in an isolated validation directory. Robots, sitemap and hosting headers were generated for libswiftride.com. API and portal subdomains used in this build are fixture addresses, not verified live services; do not deploy that validation artifact.
- Stable Chromium website run: all 3 checks passed. Covers county search/quotes/two-seat retries/approval/cancellation with synthetic API responses, signed-out account access, homepage mobile widths, and the 640×641 CEO portrait with object-fit contain in leadership, profile and founder sections.
- `pnpm test`: database-backed County Travel and ledger cases failed because localhost:5432 is unavailable. The full run was interrupted after confirming that environment blocker. Docker Desktop startup was attempted, but the Linux engine pipe remained unavailable. These tests are not certified.
- `docker compose config --quiet`: passed without exposing resolved environment secrets.
- Additional compiled-release browser verification and the full workspace build are being recorded in the local validation logs; final outcomes must be checked before release.

The earlier browser attempt was invalidated by a Vite configuration restart; a concurrent portrait attempt lost its development server. The fresh sequential run passed all three checks. The release-browser configuration uses a separate port and the compiled validation output to avoid development reloads.
- Full `pnpm build`: passed all workspace packages after the final source changes. Compose configuration and `git diff --check` passed. Vite large-chunk warnings remain.
- Compiled release: homepage/authentication and portrait checks passed. The county scenario initially ran with navigator.onLine=false on the host; the application correctly paused submissions and refresh. The synthetic online-booking fixture now explicitly sets the browser context online. The focused compiled county rerun is recorded separately.
- Focused compiled County Travel rerun: passed (1 test) after explicitly setting the synthetic browser context online. Together with the preceding compiled homepage/authentication and portrait passes, all release scenarios are verified with API fixtures. Backend readiness and real GPS/device testing remain unverified.

Prepared source is reviewable locally. GoDaddy DNS has not been changed, no Render service has been created, and no commit or push has been performed. Public launch still requires a connected hosting account, verified permanent API/portal endpoints, approval of final policies and operating support, successful database-backed acceptance tests, and completion of County Travel cash settlement before it is represented as a settled financial service.
