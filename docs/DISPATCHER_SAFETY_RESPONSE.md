# Dispatcher safety response

The dispatcher now lists the latest 100 safety reports instead of sample alerts.
Select a report to view its route, report note, status, and actual incident timestamps
in Africa/Monrovia. This is a recent-report view, not a complete historical archive.

## Response contract

- Administrator, support, and dispatcher roles may respond; existing authentication
  and staff MFA checks apply to every endpoint.
- A report moves from OPEN to ACKNOWLEDGED to RESOLVED. Resolution requires prior
  acknowledgement. A resolved report cannot reopen or receive a new escalation.
- Repeating the current status preserves the original actor and timestamp and does
  not create another audit event.
- Escalation queues IN_APP and PUSH notifications for other active administrators
  and support users. One escalation is recorded per incident, including concurrent
  retries. If no such responder exists, the request fails without recording success.
- An incident row lock serializes status changes and escalation. Audit records,
  escalation ride events, and notification queue entries commit atomically. No
  provider network call occurs inside these transactions.
- Contact lookup returns only the selected participant's name and phone number,
  with `Cache-Control: no-store`. Access is audited without storing the phone in
  audit metadata. The operator must follow the displayed telephone link to call.
  An unassigned driver returns a clear not-found response.
- The screen disables actions offline and during requests, shows failures, and
  prevents older polling responses from overwriting completed local actions.

## Limits and remaining production work

Queued escalation is not evidence of notification delivery or human response.
Provider delivery, staffed response procedures, and emergency call handling still
need operational validation. Escalation does not call emergency services.

Payment-provider work remains separate: approved refund execution and driver payout
disbursement still require a verified provider contract, idempotent execution, signed
webhook handling, and reconciliation tests. Existing generic adapters are not proof
of a certified live integration. No live provider settings were enabled here.

## Verification

API regression suite: `apps/api/src/safety.acceptance.test.ts` covers status guards,
replays, concurrent escalation, contact projection and auditing, authorization, and
missing/invalid incidents. Route security tests also cover all responder endpoints.

Local browser suite: `pnpm exec playwright test --config playwright.dispatcher.config.ts`.
It uses fictional API responses and exercises report selection, acknowledgement,
escalation, telephone links, resolution, offline controls, and refresh errors.
It sends no notifications and makes no telephone calls.

### Local results, 2026-09-06

- `pnpm lint`, `pnpm typecheck`, and `pnpm build`: passed across 11 packages.
- `docker compose config --quiet`: passed configuration validation; this does not
  establish that the Docker engine or database is healthy.
- Local dispatcher Playwright suite: 2 passed. Earlier attempts exposed a cold
  navigation timeout and an incorrect test locator; the final run uses the
  rendered combobox's accessible role and name.
- `pnpm test`: database acceptance setup fails because local PostgreSQL is
  unreachable; Redis connection errors also occur. The five new safety acceptance
  cases could not execute. A targeted safety run failed for the same reason.
  Docker Desktop start reported already running, but engine inspection reported
  unable to start; a restart did not restore the Linux engine pipe.
- `git diff --check`: passed.

Restore the existing local PostgreSQL and Redis test services, then rerun the full
workspace tests before approving these database-backed responder changes for
release. Concurrency and transaction behavior remain unverified by execution.

The build retains large map bundle warnings. Browser startup also emitted a Vite
warning about a missing optimized `maplibre-gl-worker.mjs`; map rendering is outside
the incident browser suite and still needs a separate development-map check.
