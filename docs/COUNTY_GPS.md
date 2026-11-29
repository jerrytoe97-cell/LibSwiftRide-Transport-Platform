# Optional County Travel GPS

County booking, seat approval, departure and completion never require GPS. On a departed trip, the eligible owning driver may explicitly start sharing from the Driver County Travel screen. Approved passengers and active administrators can opt in to view the latest position. Administrators use the county trip card. Search results, unapproved passengers and other drivers cannot access it. Existing authentication, MFA for administrators, KYC and vehicle compliance gates remain in force.

Sharing uses real browser geolocation on HTTPS with user permission, sending at most one fix every 15 seconds. The page must remain visible and online. Hiding/leaving it, losing connection, a tracking error, explicit stop or trip completion stops the local watcher. Background/mobile-app GPS is not provided or certified. The server independently rejects sharing outside departed trips or when driver eligibility has been revoked.

Only the latest fix is cached in Redis. Session and position keys expire after 120 seconds; fixes older than 45 seconds are hidden. No GPS history table, migration, public tracking link or precise-location audit event is created. Redis backup/AOF retention and access must be reviewed before deployment: logical key expiry is not a claim that historical infrastructure backups are erased within two minutes. Positions are never used to calculate seat prices, commissions or trip transitions.

Each sharing attempt receives an opaque session ID. Atomic Redis updates reject old sessions and non-increasing capture timestamps. Stopping deletes only the matching session, so a queued update cannot recreate a stopped session and an old tab cannot stop its replacement. Offline stop is best-effort; previously submitted fixes age out even if deletion cannot reach the server. GPS is unavailable by default if Redis fails.

API routes, under `/api/v1/county-travel`, inherit no-store responses and county rate limits:

| Method/path | Permission |
| --- | --- |
| `POST /trips/:id/tracking/session` | Eligible trip owner; returns sessionId |
| `PUT /trips/:id/tracking` | Eligible trip owner with matching sessionId; latitude, longitude, accuracy and capture timestamp |
| `DELETE /trips/:id/tracking/session` | Trip owner; sessionId in the body; may stop after completion or compliance revocation |
| `GET /trips/:id/tracking` | Owner, approved passenger or active administrator; returns live/latest position or unavailable |

Coordinates must be finite and within world bounds, accuracy at most 500 metres, and capture time no more than 30 seconds old or 5 seconds ahead. No session ID is returned by the viewer route. Selecting the external-map link explicitly sends the displayed coordinates to OpenStreetMap; no third-party map request occurs automatically.

Acceptance includes PostgreSQL/Redis authorization, stopped-session fencing, ordering, freshness, retention, suspension/compliance revocation and trip completion, plus browser opt-in, denied permission, stop cleanup and passenger viewing. Real physical-device GPS and hosted cross-network tracking require approved healthy staging; no production deployment is implied.
