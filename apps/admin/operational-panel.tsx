import React from "react";
import { money } from "@libswiftride/sdk";

type Person = { firstName: string; lastName: string };
export type OperationalSnapshot = {
  asOf: string;
  activeRides: Array<{ id: string; status: string; pickupAddress: string; destinationAddress: string; fareMinor: number; currency: string; passenger: Person; driver: Person | null }>;
  refunds: Array<{ id: string; rideId: string; amountMinor: number; currency: string; method: string | null; status: string }>;
  payouts: Array<{ id: string; amountMinor: number; currency: string; status: string; driver: Person }>;
  queues: { refundRequests: number; payoutRequests: number; failedPayments: number };
  dependencies: { postgres: "ok" | "unavailable"; redis: "ok" | "unavailable" };
  configuration: { paymentsEnabled: boolean; notificationProvider: string; emailProvider: string; demoMode: boolean };
};
const name = (person: Person) => `${person.firstName} ${person.lastName}`;

export function OperationalPanel({ snapshot }: { snapshot: OperationalSnapshot | undefined }) {
  if (!snapshot) return <p className="notice error" role="alert">The API did not return an operations snapshot. Refresh after updating the API.</p>;
  return <>
    <section className="panel">
      <h2>Active ride monitoring</h2>
      <p>Latest 50 active rides. Refresh the dashboard for updates. This list does not provide continuous vehicle tracking.</p>
      {!snapshot.activeRides.length ? <p>No active rides returned.</p> : <div style={{ overflowX: "auto" }}><table><thead><tr><th>Ride</th><th>Route</th><th>Driver</th><th>Passenger</th><th>Status</th><th>Fare</th></tr></thead><tbody>
        {snapshot.activeRides.map((ride) => <tr key={ride.id}><td>{ride.id}</td><td>{ride.pickupAddress} → {ride.destinationAddress}</td><td>{ride.driver ? name(ride.driver) : "Awaiting assignment"}</td><td>{name(ride.passenger)}</td><td>{ride.status}</td><td>{money(ride.fareMinor, ride.currency)}</td></tr>)}
      </tbody></table></div>}
    </section>
    <section className="panel">
      <h2>Financial review queues</h2>
      <div className="mini-row"><span>Refund requests</span><strong>{snapshot.queues.refundRequests} awaiting review</strong></div>
      <div className="mini-row"><span>Driver payouts</span><strong>{snapshot.queues.payoutRequests} pending or processing</strong></div>
      <div className="mini-row"><span>Failed payments</span><strong>{snapshot.queues.failedPayments}</strong></div>
      <p>Latest 25 open refunds and 25 pending payouts. These records do not confirm that cash has changed hands.</p>
      <h3>Open refunds</h3>
      {!snapshot.refunds.length ? <p>No open refunds returned.</p> : <div style={{ overflowX: "auto" }}><table><thead><tr><th>Reference</th><th>Ride</th><th>Amount</th><th>Method</th><th>Status</th></tr></thead><tbody>{snapshot.refunds.map((refund) => <tr key={refund.id}><td>{refund.id}</td><td>{refund.rideId}</td><td>{money(refund.amountMinor, refund.currency)}</td><td>{refund.method ?? "Unspecified"}</td><td>{refund.status}</td></tr>)}</tbody></table></div>}
      <h3>Pending payouts</h3>
      {!snapshot.payouts.length ? <p>No pending payouts returned.</p> : <div style={{ overflowX: "auto" }}><table><thead><tr><th>Reference</th><th>Driver</th><th>Amount</th><th>Status</th></tr></thead><tbody>{snapshot.payouts.map((payout) => <tr key={payout.id}><td>{payout.id}</td><td>{name(payout.driver)}</td><td>{money(payout.amountMinor, payout.currency)}</td><td>{payout.status}</td></tr>)}</tbody></table></div>}
    </section>
    <section className="panel">
      <h2>Configuration and dependency checks</h2>
      <div className="mini-row"><span>Database read</span><strong>{snapshot.dependencies.postgres === "ok" ? "Responding" : "Unavailable"}</strong></div>
      <div className="mini-row"><span>Redis connection</span><strong>{snapshot.dependencies.redis === "ok" ? "Responding" : "Unavailable"}</strong></div>
      <div className="mini-row"><span>Payment processing</span><strong>{snapshot.configuration.paymentsEnabled ? "Enabled in API configuration" : "Disabled in API configuration"}</strong></div>
      <div className="mini-row"><span>Notification adapter</span><strong>{snapshot.configuration.notificationProvider}</strong></div>
      <div className="mini-row"><span>Email adapter</span><strong>{snapshot.configuration.emailProvider}</strong></div>
      <div className="mini-row"><span>Demo mode</span><strong>{snapshot.configuration.demoMode ? "Enabled" : "Disabled"}</strong></div>
      <p>Adapter selection does not verify delivery or provider certification.</p>
      <p>Snapshot: <time dateTime={snapshot.asOf}>{new Intl.DateTimeFormat("en-LR", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Monrovia" }).format(new Date(snapshot.asOf))}</time> (Monrovia)</p>
    </section>
  </>;
}
