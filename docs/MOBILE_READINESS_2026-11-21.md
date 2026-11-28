# Mobile preparation and physical-device acceptance

Status: preparation only. No native release, app-store submission or physical-device pass is asserted. The existing websites remain the current delivery surface.

## Available device and prerequisites

The user reported an **iPhone 11 running iOS 26.5**. The model/version have not been independently inspected. No physical Android device has been identified. Automated viewport checks do not certify a physical phone, camera, GPS, push delivery, battery behavior or background execution.

Physical testing requires a verified HTTPS staging deployment, isolated PostgreSQL/Redis, fictional accounts, approved test vehicles and known staging notification adapters. Record the tested commit, deployment URL, browser/OS versions, timestamp, network and actual result. Do not save credentials, government documents or precise location histories in evidence. No cross-network staging URL is currently certified.

## Location behavior to preserve

County Travel uses manually entered stations, landmarks and pickup arrangements. Searching, reserving seats, approvals, cancellations, cash records and history must work with location permission denied. Internet is required for authoritative mutations and refreshes; an offline form must not imply that a seat has been reserved.

For on-demand web tracking, use a secure context, distinguish permission denial/unavailable location/timeouts, show the last successful observation time, and recover explicitly after backgrounding or reconnecting. Do not advertise uninterrupted background tracking from Safari. The [W3C Geolocation specification](https://www.w3.org/TR/geolocation/#request-a-position) rejects insecure contexts and waits for a hidden document to become visible before continuing position requests. This is a web-platform limitation that native preparation must account for.

Future native Driver location collection must be justified by an active on-demand trip, clearly disclosed, and stopped when no longer needed. County scheduled-seat travel must not inherit that requirement. Preserve the existing API retention/access controls; separately verify that expired location data is actually removed in staging.

On iPhone, design permission and lifecycle handling using the selected deployment target's Core Location APIs. Account for suspension, queued updates, authorization changes and relaunch. Apple documents background activity/service sessions and emphasizes requesting background updates only when the feature needs them. Native implementation and device tests are still required. See [Apple background location guidance](https://developer.apple.com/documentation/corelocation/handling-location-updates-in-the-background) and [energy guidance](https://developer.apple.com/documentation/xcode/accessing-the-device-s-location-efficiently).

On Android, choose permissions for the actual target SDK and handle approximate location, foreground/background differences and user refusal. Background access must be essential and clearly disclosed; following platform guidance does not guarantee store approval. See [Android background permission guidance](https://developer.android.com/develop/sensors-and-location/location/permissions/background) and [background location guidance](https://developer.android.com/develop/sensors-and-location/location/background). No Android manifest or store declaration is certified by this review.

## Physical acceptance record

Every row below is **not run on a physical device** until an actual outcome is recorded.

| Case | Procedure and required observation | Current status |
| --- | --- | --- |
| Authentication | Register a fictional passenger; sign in/out, expire/refresh the session, verify account isolation | Not run |
| Driver onboarding | Upload fictional documents using camera and file picker; verify review failures and approval gates | Not run |
| County search | Select two different counties; inspect prices, currency, Monrovia departure time and seat count with GPS denied | Not run |
| Reservation | Request individual seats, observe pending status, approve as driver and confirm passenger history | Not run |
| Last seat | Use two accounts/devices against the same last seat; exactly one authoritative reservation may succeed | Not run |
| Offline retry | Interrupt the response after submission, reconnect and retry; verify one booking/receipt and the original request key | Not run |
| Pickup changes | Confirm arrangements, change station/time, verify confirmation clears and affected passengers receive updates | Not run |
| Cancellation | Cancel before departure, repeat the request and verify seats release once; departed restrictions remain enforced | Not run |
| Cash and refunds | Complete an approved trip, record evidenced cash, inspect receipt and partial/full refund status in the correct currency | Not run |
| Administration | Test privileged MFA, passenger denial, suspension, capacity review, filtered trips and cash controls | Not run |
| On-demand GPS | Allow/deny location, revoke permission, lock/unlock the phone, background/restore and reconnect; show stale status truthfully | Not run |
| Notifications | Verify actual authorized-recipient delivery separately for email and each enabled mobile channel | Not run |
| Layout and input | Portrait/landscape, keyboard open, text zoom, accessible names, tap targets, long receipts and no page-wide overflow | Not run |
| Performance | Record cold/warm loads, slow-network operation, retry behavior, memory and battery observations | Not run |
| Payment safety | Confirm Orange Money, Lonestar/MTN and Stripe cannot initiate live charges; county remains cash only | Not run |

## Native release work remaining

Select and review the native packaging approach without replacing the working websites. Preserve the API as the authority for money, state transitions and permissions. Review secure token storage, verified deep links, permission descriptions, camera uploads, offline retry identity, account deletion, notification registration, crash reporting and accessible navigation in native clients. App signing, store accounts, privacy disclosures, provider certification and external release approvals are still required. Do not purchase services or publish either app without approval.
