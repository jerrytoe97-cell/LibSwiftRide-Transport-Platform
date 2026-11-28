# Production readiness — 28 November 2026

Launch remains on hold. This update supplements the detailed 27 November report; previously passing local suites were not unnecessarily repeated. **Hosted CI run 100 passed both container and validation jobs for commit `c7ee23986e516ecd7be8135f089076e489309661`: https://github.com/jerrytoe97-cell/LibSwiftRide-Transport-Platform/actions/runs/46102773863 .** Validation included audit, Prisma guard/generation, migrations, lint, typecheck, full tests, isolated backup/restore validation and production builds. The subsequent runtime CI addition requires verification on its own commit.

## Later runtime diagnosis and recovery

The synthetic API eventually logged `API listening` on port 10000. All six probes then passed at 04:46:58 UTC: liveness/readiness 200, both protected account/county endpoints 401, metrics without credentials 401, OpenAPI 200, with nosniff headers, no x-powered-by header and no-store on protected API responses. The earlier resets occurred before port binding. An internal-only CPU profile showed module loading/compilation and garbage collection during initialization; Node was running, memory available and no OOM flag was recorded. Excessive local cold-start duration is still an operational performance concern; this evidence does not establish that every startup-performance issue is permanently resolved.

The local stability/security run completed at 04:54:06 UTC: 120 requests over 5 minutes 40 seconds, 119 HTTP 200 and one readiness HTTP 503 at 2,473 ms; p95 950 ms. Its zero-failure criterion **failed**. Authorized metrics, untrusted-origin CORS rejection and login rate limiting passed (ten 422 responses followed by two 429 responses). The two-second dependency health limit was preserved. This is a low-rate synthetic baseline, not commercial capacity certification. The isolated database/cache resource inspection found no CPU quota; no unproven resource-limit remedy was applied.

CI run 101 passed both jobs for `5b3fa3e8879a1bc0130e986d0a0e2ed2afe9aa02`: https://github.com/jerrytoe97-cell/LibSwiftRide-Transport-Platform/actions/runs/46109462849 . The new runtime step applied all migrations, started the unchanged production-mode default image command, passed dependency-aware readiness, sampled both health endpoints for 30 iterations and rejected unauthorized account/county/metrics requests. The CI step is now extended to a five-minute baseline (300 iterations) with a 15-minute job ceiling; that extension requires its own run result. No production resource or provider is accessed. This closes the former gap where CI proved image construction without executing API startup.

The immediate connection-reset reproduction is explained by probes preceding port binding on the slow local cold start. A successful hosted startup and steady-state API responses establish functional recovery; excessive local initialization time and the isolated readiness timeout remain performance findings requiring further capacity investigation. Do not describe this as permanent elimination of every runtime risk. No application authorization, financial rule, health threshold or production setting was weakened.

## Completed

- Docker Engine 29.8.2 connectivity recovered; actual allocation 1,998,585,856 bytes. Original PostgreSQL and Redis containers were healthy. No container, volume or database was deleted.
- Source credential-pattern scan covered 354 text files with no findings. This does not constitute a complete security audit. Staged whitespace review found and corrected one trailing blank line.
- Reviewed changes were committed as `4fe43e1e586855f28ddb4c391a8d076eed43c3a1` and pushed to `codex/platform-hardening`. Draft PR: https://github.com/jerrytoe97-cell/LibSwiftRide-Transport-Platform/pull/32 (base `phase-2-development`). Original workspace changes remain preserved separately.
- GitHub CI run 99 started: https://github.com/jerrytoe97-cell/LibSwiftRide-Transport-Platform/actions/runs/46102333243 . Its final outcome must be checked; starting a run is not a pass.
- Deployment, rollback, monitoring and physical-device procedures are in [RELEASE_AND_DEVICE_ACCEPTANCE.md](RELEASE_AND_DEVICE_ACCEPTANCE.md).
- Previous direct evidence remains: 438 API tests, 94 client/shared/scanner tests, 12 controlled browser cases, 22 fresh migrations, 53-table synthetic restore, lint/typecheck/build/Compose and zero reported dependency vulnerabilities. See [the detailed report](PRODUCTION_READINESS_2026-11-27.md) for scope and limitations.

## Pending verification

GitHub run 99 passed the Linux image build, audit, migrations, lint, typecheck and full workspace tests. Its restore step failed because the runner's dump included `SET transaction_timeout = 0`, which PostgreSQL 16 cannot accept. CI's disposable PostgreSQL service is now aligned with the existing PostgreSQL 17 deployment/local verification target. No production database version or data was changed. The corrected workflow requires a new hosted run.

The local Linux image build, export and unpack completed with exit 0 at 03:32:41 UTC (manifest list `sha256:2e5273e9252362a36a610c47dc8be8d342bfd3b277b25a5335d8efe871723142`). **Runtime verification failed:** migration startup confirmed all 22 migrations up to date, but six HTTP probes failed with connection resets. A controlled restart and a separate attempt with Render's direct server command also failed their startup probe windows. No API startup success is claimed. The observed container state did not report OOM; the exact startup cause remains unresolved. Temporary runner corruption was repaired before executing these probes and was not treated as an application failure. Test containers use only the synthetic restored database, bind HTTP to loopback, disable live payments and are stopped after probes. No production health timeout or security control was changed.

Evidence: `linux-image-final-20261128.log`, `linux-image-retry-20261127-exits.json`, `container-probe-20261127.json`, `container-smoke-20261127.json`, `runtime-reprobe-20261128.json` and captured runtime logs in the private parent directory. Docker connectivity recovery and image build success do not establish API runtime readiness. Further process/startup diagnosis is required before staging approval. The latest local report update records these results; hosted CI applies to the published code commit identified above.

Hosted CI completion, real hosted portal journeys, actual provider delivery, physical devices, load testing, production backup validation and monitoring alert delivery remain release gates. Controlled browser fixtures do not prove hosted connectivity. No production deployment or merge occurred. Orange Money and Lonestar MTN live payments remain disabled.

## Exact Render intervention

Public health endpoints most recently returned HTTP 503 `Service Suspended`. The exact account-level cause is **unconfirmed**; do not infer billing or application failure solely from that response.

1. Sign in to the Render account that owns `libswiftride-api` and select the owning workspace.
2. Open the service and copy the exact suspension banner, service ID, current plan and latest Events message. Share these descriptions only; omit credentials and connection strings.
3. Open the failed deploy's logs and record the first substantive error preceding exit status 1, with secrets and customer information removed. Record the deployed commit and linked branch.
4. Inspect Billing/usage notices read-only if the banner directs you there. Do not change plans or payment settings without separate approval.
5. Confirm PostgreSQL/Redis resource status and required environment-variable presence without exposing values. Compare the actual service URLs with staging workflow configuration before deployment.
6. Supply the sanitized cause/evidence for a specific remediation. Resume/redeploy, configuration changes and paid resource changes require review and approval; never recreate data resources to clear suspension.

For device acceptance, provide access to the physical iPhone 11 and a supported Android device after an approved isolated staging URL is available. Verify the actual OS versions. Follow the release checklist using fictional identities and normal administrator approvals. Provider credentials must be entered through secret management, never chat.
