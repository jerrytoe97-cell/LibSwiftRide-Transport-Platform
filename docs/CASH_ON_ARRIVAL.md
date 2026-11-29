# Cash on arrival rollout

Electronic payment certification is paused by the owner's decision. Keep `PAYMENTS_ENABLED=false` in the API environment and restart the API after changing it. No deployment is implied by local configuration.

Passengers book with cash and pay the driver on arrival at the destination. The driver selects **Cash received — complete ride** after collecting the fare. New electronic and wallet payment requests are rejected by the API while payments are disabled; historical records remain available.

The driver holds the collected cash. Completion therefore debits the company commission from the driver's wallet instead of crediting driver earnings a second time. For a fare of 1,000 minor units, the driver holds 1,000 and owes 140 to the company, retaining 860. A negative wallet balance represents commission owed. Existing referral and incentive rules remain in place; the first-ride referral reward is funded from the platform share.

Before operating with real money, operators must establish a documented, audited process for collecting and reconciling company commission. The application records the debt; this change does not add a commission-remittance workflow. Review any historical cash rides and wallet credits before approving payouts: this change does not automatically repair earlier ledger entries.

Verification includes cash-only API tests, settlement arithmetic tests, a browser check of the passenger payment selector, and the database acceptance test for the completed ride ledger entry. Database acceptance requires working PostgreSQL and Redis services.
