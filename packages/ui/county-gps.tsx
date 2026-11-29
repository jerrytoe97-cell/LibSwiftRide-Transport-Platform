import { useEffect, useRef, useState } from "react";
import { apiClient } from "@libswiftride/sdk";

type Fix = { latitude: number; longitude: number; accuracy: number; updatedAt: number };
type Tracking = { status: string; location: Fix | null };
const endpoint = (tripId: string) => `/county-travel/trips/${tripId}/tracking`;
async function request<T>(path: string, init: RequestInit = {}) {
  const controller = new AbortController(), parent = init.signal;
  const cancel = () => controller.abort();
  if (parent?.aborted) cancel(); else parent?.addEventListener("abort", cancel, { once: true });
  const timer = window.setTimeout(cancel, 10_000);
  try { return await apiClient.request<T>(path, { ...init, signal: controller.signal }); }
  finally { clearTimeout(timer); parent?.removeEventListener("abort", cancel); }
}

export function CountyGpsViewer({ tripId }: { tripId: string }) {
  const [enabled, setEnabled] = useState(false), [tracking, setTracking] = useState<Tracking | null>(null), [error, setError] = useState("");
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController(); let pending = false;
    async function refresh() {
      if (pending || document.hidden) return;
      pending = true;
      try { const result = await request<{ data: Tracking }>(endpoint(tripId), { signal: controller.signal }); if (!controller.signal.aborted) { setTracking(result.data); setError(""); } }
      catch { if (!controller.signal.aborted) { setTracking(null); setError("GPS is unavailable. Your booking remains valid."); } }
      finally { pending = false; }
    }
    void refresh(); const timer = window.setInterval(() => void refresh(), 15_000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [enabled, tripId]);
  const fix = tracking?.location;
  return <section aria-label="County trip GPS"><h4>County trip GPS</h4><button type="button" onClick={() => { setEnabled(!enabled); setTracking(null); setError(""); }}>{enabled ? "Hide GPS" : "View trip GPS"}</button>
    {enabled && <p role="status">{error || (fix ? `Last shared ${new Date(fix.updatedAt).toLocaleTimeString("en-LR", { timeZone: "Africa/Monrovia" })} · accuracy about ${Math.round(fix.accuracy)} m` : "The driver is not sharing a recent GPS position.")}</p>}
    {enabled && fix && <a href={`https://www.openstreetmap.org/?mlat=${fix.latitude}&mlon=${fix.longitude}#map=14/${fix.latitude}/${fix.longitude}`} target="_blank" rel="noreferrer">Open latest position in external map</a>}
  </section>;
}

export function CountyDriverGps({ tripId }: { tripId: string }) {
  const [sharing, setSharing] = useState(false), [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const current = useRef<{ sessionId: string; watch: number | null; controller: AbortController; lastSent: number; pending: boolean } | null>(null);
  const generation = useRef(0);
  function stop() {
    generation.current++;
    const session = current.current; current.current = null;
    if (session) {
      if (session.watch !== null) navigator.geolocation.clearWatch(session.watch);
      session.controller.abort();
      void request(`${endpoint(tripId)}/session`, { method: "DELETE", keepalive: true, body: JSON.stringify({ sessionId: session.sessionId }) }).catch(() => undefined);
    }
  }
  useEffect(() => {
    const pause = () => { if (document.hidden || !navigator.onLine) { stop(); setSharing(false); setBusy(false); setMessage("GPS paused. Keep this page open and restart sharing when connected."); } };
    document.addEventListener("visibilitychange", pause); window.addEventListener("offline", pause);
    return () => { stop(); document.removeEventListener("visibilitychange", pause); window.removeEventListener("offline", pause); };
  }, [tripId]);
  async function start() {
    if (!window.isSecureContext || !navigator.geolocation || !navigator.onLine) { setMessage("GPS needs HTTPS, location permission and an internet connection. County travel can continue without GPS."); return; }
    const attempt = ++generation.current;
    setBusy(true); setMessage("Waiting for GPS permission…");
    try {
      const response = await request<{ data: { sessionId: string } }>(`${endpoint(tripId)}/session`, { method: "POST" });
      if (attempt !== generation.current) { void request(`${endpoint(tripId)}/session`, { method: "DELETE", body: JSON.stringify({ sessionId: response.data.sessionId }) }).catch(() => undefined); return; }
      const session = { sessionId: response.data.sessionId, watch: null as number | null, controller: new AbortController(), lastSent: 0, pending: false };
      current.current = session; setSharing(true); setMessage("GPS enabled. Waiting for an accurate position…");
      session.watch = navigator.geolocation.watchPosition((position) => {
        if (current.current !== session || session.pending || Date.now() - session.lastSent < 15_000) return;
        if (position.coords.accuracy > 500 || Date.now() - position.timestamp > 30_000) { setMessage("Waiting for a more accurate, recent GPS reading…"); return; }
        session.pending = true; session.lastSent = Date.now();
        void request(endpoint(tripId), { method: "PUT", signal: session.controller.signal, body: JSON.stringify({ sessionId: session.sessionId, latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy: position.coords.accuracy, capturedAt: Math.round(position.timestamp) }) })
          .then(() => { if (current.current === session) setMessage(`GPS last shared ${new Date().toLocaleTimeString("en-LR", { timeZone: "Africa/Monrovia" })}.`); })
          .catch(() => { if (current.current === session) { stop(); setSharing(false); setMessage("GPS sharing stopped. Refresh the trip and check your connection before restarting."); } })
          .finally(() => { session.pending = false; });
      }, () => { if (current.current === session) { stop(); setSharing(false); setMessage("Location permission or GPS signal is unavailable. Travel can continue without GPS."); } }, { enableHighAccuracy: true, maximumAge: 5_000, timeout: 20_000 });
    } catch { if (attempt === generation.current) { stop(); setSharing(false); setBusy(false); setMessage("Unable to start GPS sharing. County travel can continue without GPS."); } }
    finally { if (attempt === generation.current) setBusy(false); }
  }
  return <section aria-label="Share county trip GPS"><h4>Optional GPS sharing</h4><p>Share your latest position with approved passengers and administrators during this trip. Keep this page visible; background tracking is not supported. Positions expire after two minutes.</p>
    <button type="button" disabled={busy} onClick={() => { if (sharing) { stop(); setSharing(false); setMessage("GPS sharing stopped."); } else void start(); }}>{sharing ? "Stop county GPS" : "Start county GPS"}</button>{message && <p role="status">{message}</p>}
  </section>;
}
