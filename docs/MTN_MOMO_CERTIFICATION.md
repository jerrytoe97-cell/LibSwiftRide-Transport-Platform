# Lonestar Cell MTN Mobile Money integration

Certification is paused by the owner's subsequent decision to launch with [cash on arrival](CASH_ON_ARRIVAL.md). The preparation below is retained for future use; keep electronic payments disabled.

Selected by the project owner on 2026-09-06 as the first payment provider to prepare
for certification. Production activation is pending; this change does not enable
external payments or alter provider configuration.

## Current implementation boundary

The owner reports merchant, developer sandbox, and approved production access.
The corresponding protected credentials and account-specific contract have not yet
been inspected or exercised by this workspace.

### Native sandbox client and read-only status probe

`apps/api/src/services/mtn-sandbox.ts` implements native sandbox request-to-pay and
authenticated status lookup. It fixes the host to MTN's sandbox, uses EUR for its
two-decimal sandbox ledger conversion, preserves caller-owned UUID references,
refuses redirects, and does not retry uncertain submissions. A duplicate reference
requires status reconciliation. A successful status must match expected money,
currency, external ID, and payer before it is returned to the caller.

This client does not generate access tokens, provision accounts, invoke production,
receive unsigned callbacks, or update the application ledger. Production routing
still uses the existing gateway adapter; durable submission and settlement workers
remain required before connecting the native client to bookings.

To check an existing sandbox collection, provide these values through the protected
local environment (the root `.env` is also loaded):

- `MTN_SANDBOX_COLLECTION_SUBSCRIPTION_KEY` — sandbox Collection subscription key.
- `MTN_SANDBOX_ACCESS_TOKEN` — current sandbox Collection bearer token.
- `MTN_SANDBOX_REFERENCE_ID` — the original transaction UUID v4.
- `MTN_SANDBOX_EXTERNAL_ID` — the original external operation identifier.
- `MTN_SANDBOX_AMOUNT_MINOR` — the original EUR amount in integer cents.
- `MTN_SANDBOX_TEST_MSISDN` — the original fictional sandbox payer, digits only.

Run `pnpm --filter @libswiftride/api mtn:sandbox:status` from the repository root.
It only queries status and prints the reference/status after validation. Missing or
invalid settings fail without printing secret values. A 404 or mismatched response
does not prove payment failure. Use only sandbox credentials and fictional payers.
The probe is disabled when `NODE_ENV=production`.

Native request/status flow follows the
[official collection use cases](https://momodeveloper.mtn.com/content/html_widgets/v98wn.html)
and [collection API reference](https://momodeveloper.mtn.com/API-collections#api=collection&operation=requesttopay-referenceId-GET).

### Existing gateway

`MTN_MOMO_API_URL` currently identifies a LibSwiftRide-compatible payment gateway,
not a native MTN Open API endpoint. The existing adapter sends bearer-authenticated
JSON with integer minor units. Merely placing an MTN native URL in that variable
does not implement MTN authentication, subscriptions, payloads, or reconciliation.

Refund submission now requires an idempotency key, retains it across HTTP retries,
validates the amount against the integer ledger limit, and returns PENDING after
provider acceptance. Cash and sandbox adapters refuse to report a provider refund
as executed. No refund execution worker or driver disbursement connector is enabled
by this change. The gateway must bind each key to the original request and reject
reuse with different details.

## Official protocol evidence

MTN publishes distinct Collection and Disbursements products. Its request-to-pay
example uses a subscription key, bearer token, target environment, UUID reference,
and a decimal-string amount/currency payload. A gateway must translate the ledger's
minor units using the approved currency scale without floating-point arithmetic.
The sandbox example uses EUR; that does not certify LRD or USD for the Liberia account.
See the [API catalogue](https://momodeveloper.mtn.com/apis) and
[official use cases](https://momodeveloper.mtn.com/content/html_widgets/v98wn.html).

MTN's callback documentation describes asynchronous acceptance and a single callback
attempt, and recommends a status-polling fallback. Production callback hosts require
HTTPS and registration. Therefore an accepted request must remain pending until a
verified terminal result is obtained; a missing callback must trigger status lookup,
not another financial operation with a new reference.
See [MTN callback requirements](https://momodeveloper.mtn.com/content/html_widgets/nqxho.html).

Lonestar advertises collections and bulk disbursements through MoMo Business. This
does not establish this project's account approval or product entitlements.
See [Lonestar MoMo Business](https://lonestarcell.com/momo-business/).

## Information required from the approved account

The local `.env` has no populated `MTN_MOMO_API_URL` or `MTN_MOMO_API_TOKEN`.
This was checked without displaying protected values. Remote deployment settings
and the owner's MTN account entitlements have not been verified.

- Confirm sandbox versus production access and Collection/Disbursements entitlements.
- Obtain the exact Liberia base URL, target-environment identifier, supported
  currencies and scales, MSISDN format, refund product/version, and settlement rules.
- Store subscription/API credentials in the protected runtime secret manager.
  Do not paste them into chat, source files, fixtures, or browser configuration.
- Confirm callback authentication, approved HTTPS host, timeout/retry rules,
  duplicate-reference responses, and status-query/settlement report access.

The provider's callback authentication scheme must be confirmed. Preserve the
existing internal signed webhook boundary. If native callbacks cannot establish
authenticity, the gateway must verify status through an authenticated provider lookup
before producing a signed internal event. An unsigned callback alone cannot change
payment, refund, payout, wallet, or ride state.

## Completion sequence and evidence

1. Restore PostgreSQL and Redis and pass the pending financial/safety acceptance suites.
2. Implement the native MTN translation gateway or approved direct adapter using the
   confirmed account contract. Persist one UUID reference per financial operation.
3. Add durable submission and status-polling jobs with leases, bounded backoff,
   terminal-state guards, atomic audit events, and reconciliation for unknown outcomes.
4. Verify collection success/rejection, timeout after acceptance, duplicate submission,
   invalid signature, missing/duplicate/out-of-order callbacks, full/partial refunds,
   and payout failure/recovery using official sandbox evidence.
5. Reconcile provider reports against payments, refund reservations, payout wallet
   debits, and the 86%/14% allocation before any live activation.

Mocked adapter tests prove local request behavior only. They are not provider
certification, notification delivery evidence, or proof that money moved.

## Local recovery evidence, 2026-09-06

Docker Desktop could not start while `WslService` remained `STOP_PENDING` with no
checkpoint progress. A normal service start failed because the session could not
open the service. No database volumes were removed and no WSL distribution was
unregistered. Windows/WSL recovery by the workstation owner is needed before the
database-backed acceptance suite can run.

## Verification of this increment

- Baseline regression reproduced a missing refund idempotency header on a retry.
- Final `pnpm test`: 163 API tests passed, including 9 new refund-adapter cases;
  24 acceptance cases were skipped after three suite setup failures caused by the
  unavailable PostgreSQL service. Redis connection failures were also observed.
  The overall command exited 1; this is not a fully passing acceptance run.
- `pnpm lint`, `pnpm typecheck`, and `pnpm build`: all 11 workspace packages passed.
- `docker compose config --quiet` and `git diff --check`: passed.
- Provider requests in these tests were mocked with fictional data. No MTN account
  was provisioned, live payment submitted, credential changed, or notification sent.

After workstation recovery, open Docker Desktop and rerun the database acceptance
tests before release. The native MTN connector, provider-backed certification,
refund/payout execution workers, and notification delivery verification remain open.

### Native sandbox client follow-up

The final native-client run passed all 16 new tests. The full API suite passed
179 tests; 24 acceptance cases could not run after PostgreSQL setup failed in three
suites. `pnpm test` exited 1. Final lint, typecheck, and build passed across all 11
packages, and Compose configuration validation passed. The read-only probe was
also exercised with deliberately invalid fictional credentials: it exited 1 with
a generic configuration error before reaching the network.

On the 2026-09-07 continuation, Docker's Linux engine pipe remained unavailable and
`WslService` still reported `STOP_PENDING`. The native sandbox client is implemented;
remote certification and database-backed settlement are still unverified. Protected
sandbox credentials plus an existing sandbox transaction's expected details are
required to run the read-only probe against MTN.
