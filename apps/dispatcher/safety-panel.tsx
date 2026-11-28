import React, { useEffect, useRef, useState } from "react";
import { apiClient } from "@libswiftride/sdk";

type Incident = { id: string; status: "OPEN" | "ACKNOWLEDGED" | "RESOLVED"; category: string; note: string | null; createdAt: string; acknowledgedAt: string | null; resolvedAt: string | null; ride: { id: string; status: string; pickupAddress: string; destinationAddress: string } };
type Contact = { firstName: string; lastName: string; phone: string };
const time = (value: string) => new Date(value).toLocaleString("en-GB", { timeZone: "Africa/Monrovia" });

export function SafetyPanel() {
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [contact, setContact] = useState<(Contact & { target: string }) | null>(null);
  const working = useRef(false);
  const revision = useRef(0);
  const selected = incidents.find((incident) => incident.id === selectedId);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);

  useEffect(() => {
    if (!apiClient.hasSession()) return;
    let active = true;
    let refreshing = false;
    const refresh = async () => {
      if (refreshing || working.current || !navigator.onLine) return;
      refreshing = true;
      const requestedRevision = revision.current;
      try {
        const result = await apiClient.request<{ data: Incident[] }>("/safety/incidents");
        if (active && !working.current && requestedRevision === revision.current) setIncidents(result.data);
      } catch (failure) { if (active) setError(`Incident refresh failed: ${(failure as Error).message}`); }
      finally { refreshing = false; if (active) setLoading(false); }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 10_000);
    window.addEventListener("online", refresh);
    return () => { active = false; clearInterval(timer); window.removeEventListener("online", refresh); };
  }, []);

  async function act(action: "ACKNOWLEDGED" | "RESOLVED" | "escalate" | "driver" | "passenger") {
    if (!selected || working.current || !navigator.onLine) return;
    working.current = true;
    revision.current += 1;
    setBusy(true); setError(""); setNotice(""); setContact(null);
    try {
      if (action === "driver" || action === "passenger") {
        const result = await apiClient.request<{ data: Contact }>(`/safety/incidents/${selected.id}/contact`, { method: "POST", body: JSON.stringify({ target: action }) });
        setContact({ ...result.data, target: action });
      } else if (action === "escalate") {
        await apiClient.request(`/safety/incidents/${selected.id}/escalate`, { method: "POST" });
        setNotice("Escalation queued for administrator and support review. Notification delivery is not confirmed.");
      } else {
        const result = await apiClient.request<{ data: Omit<Incident, "ride"> }>(`/safety/incidents/${selected.id}`, { method: "PATCH", body: JSON.stringify({ status: action }) });
        setIncidents((current) => current.map((incident) => incident.id === selected.id ? { ...incident, ...result.data } : incident));
        setNotice(action === "ACKNOWLEDGED" ? "Incident acknowledged." : "Incident resolved.");
      }
    } catch (failure) { setError((failure as Error).message); }
    finally { working.current = false; setBusy(false); }
  }

  return <section className="panel" aria-label="Safety incident response">
    <span className="eyebrow">Incident response</span><h2>Recent safety incidents</h2>
    <p>Latest 100 reports. Times shown in Monrovia. Select a report to respond.</p>
    {!online && <p role="status">Offline. Reconnect before taking an action.</p>}
    {loading && <p role="status">Loading incidents…</p>}
    {error && <p className="notice error" role="alert">{error}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {!loading && !incidents.length && !error && <p>No recent safety incidents.</p>}
    <label>Safety incident <select value={selectedId} disabled={busy} onChange={(event) => { setSelectedId(event.target.value); setContact(null); setNotice(""); setError(""); }}>
      <option value="">Select incident</option>
      {incidents.map((incident) => <option key={incident.id} value={incident.id}>{incident.category} · {incident.status} · {time(incident.createdAt)} · {incident.id.slice(0, 8)}</option>)}
    </select></label>
    {selected && <>
      <h3>{selected.category} · {selected.status}</h3>
      <p>{selected.ride.pickupAddress} → {selected.ride.destinationAddress}</p>
      <p>Ride {selected.ride.id.slice(0, 8)} · {selected.ride.status.replaceAll("_", " ")}</p>
      {selected.note && <p>{selected.note}</p>}
      <ol aria-label="Incident timeline">
        <li>Reported · {time(selected.createdAt)}</li>
        {selected.acknowledgedAt && <li>Acknowledged · {time(selected.acknowledgedAt)}</li>}
        {selected.resolvedAt && <li>Resolved · {time(selected.resolvedAt)}</li>}
      </ol>
      <div className="page-actions">
        <button className="action" disabled={busy || !online || selected.status !== "OPEN"} onClick={() => void act("ACKNOWLEDGED")}>Acknowledge incident</button>
        <button className="action secondary" disabled={busy || !online || selected.status !== "ACKNOWLEDGED"} onClick={() => void act("RESOLVED")}>Resolve incident</button>
        <button className="action danger" disabled={busy || !online || selected.status === "RESOLVED"} onClick={() => void act("escalate")}>Escalate incident</button>
        <button className="action secondary" disabled={busy || !online} onClick={() => void act("driver")}>Contact driver</button>
        <button className="action secondary" disabled={busy || !online} onClick={() => void act("passenger")}>Contact passenger</button>
      </div>
      {busy && <p role="status">Saving request…</p>}
      {contact && <p>{contact.firstName} {contact.lastName} · {/^[+]?[0-9]{7,15}$/.test(contact.phone)
        ? <a href={`tel:${contact.phone}`}>Call {contact.target}: {contact.phone}</a>
        : "No callable phone number is available."}</p>}
    </>}
  </section>;
}
