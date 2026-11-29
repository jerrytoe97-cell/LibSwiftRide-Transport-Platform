# County cash settlement design

The scheduled-seat service reuses the append-only financial ledger. Trip completion alone does not assert payment. A driver, or an active administrator acting on reviewed evidence, records a cash receipt against an approved booking on a completed trip. The exact booking amount and protected 86/14 snapshot are checked by the API and database. Electronic payment adapters remain disabled.

County ledger balances use `county-driver:<user UUID>` owner keys, separately for LRD and USD. This deliberately preserves the existing single-currency on-demand Wallet and its reconciliation rules. A county receipt records cash held by the driver and the 14% company receivable; it does not credit the gross fare to a wallet. Driver allocation remains 86%. Existing on-demand referral eligibility is unchanged.

Administrators may record evidenced company commission collections, driver-delivered passenger refunds, and company reimbursements owed after previously remitted commission is refunded. These operations record physical cash evidence; they do not initiate transfers. Refund commission reversals use cumulative rounding, and cannot exceed the original receipt. Collections cannot exceed receivables. Reimbursements cannot exceed the county payable or available recorded company cash. Currency is never converted or combined into an unlabelled total.

Receipt, refund and cash movement records are immutable and refer to balanced ledger journals. Mutations use the existing serializable financial transaction/retry helper, scoped locks, UUID retry keys, canonical request hashes and append-only audit events. Notifications are queued inside the transaction. A replay returns the original result; changed input under the same key is rejected. Pre-departure cancellations release reservations once; paid completed bookings use refunds rather than rewriting reservation history.

County administration reuses existing driver KYC and vehicle-compliance approvals, adds passenger-capacity attestation, and supplies filtered route/trip/booking monitoring across all 15 counties, audited cancellations, cash reconciliation and currency-separated reports. No separate approval shortcut bypasses the existing onboarding requirements.

Implementation and database acceptance evidence are required before this design is treated as release-ready. Production migrations and deployment remain outside the development test workflow.
