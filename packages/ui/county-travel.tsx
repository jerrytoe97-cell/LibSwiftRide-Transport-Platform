import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiRequestError, apiClient, clearCountyIntent, countyBookingLabel, countyFareInput, countyIntent, countyPickupInput, countyPickupUtc, countyTime, money, readCountyIntent, type CountyBooking, type CountyDriverProfile, type CountyIntent, type CountyPage, type CountyQuote, type CountyTrip } from "@libswiftride/sdk";
import "./county-travel.css";
import { CountyDriverGps, CountyGpsViewer } from "./county-gps.js";

export function useCountyTravelRoute() {
  const [county, setCounty] = useState(() => window.location.hash === "#county-travel");
  useEffect(() => { const changed = () => setCounty(window.location.hash === "#county-travel"); window.addEventListener("hashchange", changed); return () => window.removeEventListener("hashchange", changed); }, []);
  return county;
}
export function TravelServiceNav({ county }: { county: boolean }) {
  return <nav className="county-service-nav" aria-label="Travel services"><a href="#on-demand" aria-current={!county ? "page" : undefined}>On-demand rides</a><a href="#county-travel" aria-current={county ? "page" : undefined}>County Travel</a></nav>;
}
function countyRequest<T>(path: string, init: RequestInit & { idempotencyKey?: string } = {}) {
  return apiClient.request<T>(path, { ...init, signal: init.signal ?? AbortSignal.timeout(15_000) });
}
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "Unable to reach LibSwiftRide. Check your connection and retry.";
const definitiveFailure = (error: unknown) => error instanceof ApiRequestError && error.status !== undefined && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status);
function CountySelect({ label, counties, value, onChange, disabled = false }: { label: string; counties: string[]; value: string; onChange: (value: string) => void; disabled?: boolean }) {
  return <label>{label}<select required value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>{counties.map((county) => <option key={county}>{county}</option>)}</select></label>;
}
function TripDetails({ trip }: { trip: CountyTrip }) {
  return <><div className="county-card-title"><h3>{trip.originCounty} → {trip.destinationCounty}</h3><span className="county-badge">{trip.status.toLowerCase()}</span></div>
    <dl className="county-details"><div><dt>Pickup</dt><dd>{trip.pickupPoint}</dd></div><div><dt>Destination</dt><dd>{trip.destinationPoint}</dd></div><div><dt>Pickup time · Africa/Monrovia</dt><dd>{countyTime(trip.pickupAt)}</dd></div><div><dt>Driver</dt><dd>{trip.driver.user.firstName} {trip.driver.user.lastName}</dd></div><div><dt>Vehicle</dt><dd>{trip.vehicleSnapshot.color} {trip.vehicleSnapshot.make} {trip.vehicleSnapshot.model} · {trip.vehicleSnapshot.plateNumber}</dd></div><div><dt>Fare per seat · cash</dt><dd>{money(trip.farePerSeatMinor, trip.currency)}</dd></div><div><dt>Seats available</dt><dd>{trip.seatsAvailable} of {trip.seatCapacity} passenger seats</dd></div></dl>
    <p className={trip.capacityVerification === "VERIFIED" ? "county-hint" : "county-warning"}>{trip.capacityVerification === "VERIFIED" ? `Vehicle passenger capacity verified: ${trip.vehicle.verifiedPassengerSeats} seats, excluding driver.` : "Vehicle passenger seat capacity has not been verified. Offered seats are driver-declared."}</p></>;
}

export function CountyTravel({ mode }: { mode: "PASSENGER" | "DRIVER" }) {
  const [sessionRevision, setSessionRevision] = useState(0);
  const authenticated = useRef(apiClient.hasSession());
  useEffect(() => {
    const changed = (event: Event) => {
      const next = (event as CustomEvent<{ authenticated: boolean }>).detail?.authenticated ?? apiClient.hasSession();
      if (authenticated.current !== next) {
        authenticated.current = next;
        setSessionRevision((revision) => revision + 1);
      }
    };
    window.addEventListener("lsr-session-changed", changed);
    return () => window.removeEventListener("lsr-session-changed", changed);
  }, []);
  return <CountyTravelSession key={sessionRevision} mode={mode} />;
}
function CountyTravelSession({ mode }: { mode: "PASSENGER" | "DRIVER" }) {
  const [counties, setCounties] = useState<string[]>([]);
  const [bookings, setBookings] = useState<CountyBooking[]>([]);
  const [trips, setTrips] = useState<CountyTrip[]>([]);
  const [profile, setProfile] = useState<CountyDriverProfile | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [notices, setNotices] = useState<Array<{ id: string; title: string; body: string }>>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [ready, setReady] = useState(false);
  const latestLoad = useRef(0);
  const historyExpanded = useRef(false);
  async function refresh(visible = false) {
    const generation = ++latestLoad.current;
    if (visible) { setLoading(true); historyExpanded.current = false; }
    try {
      if (!navigator.onLine) throw new Error("You are offline. Internet is needed to refresh and submit county bookings. Your form is preserved.");
      const [history, inbox, countyNames, driverProfile] = await Promise.all([
        mode === "PASSENGER" ? countyRequest<CountyPage<CountyBooking>>("/county-travel/bookings") : countyRequest<CountyPage<CountyTrip>>("/county-travel/driver/trips"),
        countyRequest<{ data: Array<{ id: string; template: string; title: string; body: string }> }>("/notifications?limit=25"),
        countyRequest<{ data: string[] }>("/county-travel/counties"),
        mode === "DRIVER" ? countyRequest<{ data: CountyDriverProfile }>("/county-travel/driver/profile") : Promise.resolve(null)
      ]);
      if (generation !== latestLoad.current) return;
      if (mode === "PASSENGER") setBookings((old) => historyExpanded.current ? [...(history.data as CountyBooking[]), ...old.filter((b) => !history.data.some((fresh) => fresh.id === b.id))] : history.data as CountyBooking[]);
      else setTrips((old) => historyExpanded.current ? [...(history.data as CountyTrip[]), ...old.filter((t) => !history.data.some((fresh) => fresh.id === t.id))] : history.data as CountyTrip[]);
      if (!historyExpanded.current) setNextCursor(history.meta.nextCursor);
      setNotices(inbox.data.filter((n) => n.template.startsWith("county-")));
      setCounties(countyNames.data);
      setProfile(driverProfile?.data ?? null);
      setError(""); setReady(true);
    } catch (err) { if (generation === latestLoad.current) setError(errorMessage(err)); }
    finally { if (generation === latestLoad.current) setLoading(false); }
  }
  useEffect(() => {
    void refresh(true);
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 15_000);
    const connected = () => { setOnline(true); void refresh(); };
    const disconnected = () => { setOnline(false); setError("You are offline. Reconnect and retry; county bookings do not require GPS."); };
    const focused = () => void refresh();
    window.addEventListener("online", connected); window.addEventListener("offline", disconnected); window.addEventListener("focus", focused);
    return () => { ++latestLoad.current; window.clearInterval(timer); window.removeEventListener("online", connected); window.removeEventListener("offline", disconnected); window.removeEventListener("focus", focused); };
  }, [mode]);
  async function more() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const response = await countyRequest<CountyPage<CountyBooking | CountyTrip>>(`/county-travel/${mode === "PASSENGER" ? "bookings" : "driver/trips"}?cursor=${encodeURIComponent(nextCursor)}`);
      if (mode === "PASSENGER") setBookings((old) => [...old, ...(response.data as CountyBooking[])].filter((b, index, list) => list.findIndex((x) => x.id === b.id) === index));
      else setTrips((old) => [...old, ...(response.data as CountyTrip[])].filter((b, index, list) => list.findIndex((x) => x.id === b.id) === index));
      historyExpanded.current = true;
      setNextCursor(response.meta.nextCursor);
    } catch (err) { setError(errorMessage(err)); } finally { setLoadingMore(false); }
  }
  return <div className="county-travel"><header className="county-header"><div><span className="eyebrow">Scheduled seats across Liberia</span><h1>County Travel</h1><p>Book individual seats between counties. Enter stations, towns and landmarks manually. No GPS or location permission needed.</p></div><button type="button" disabled={loading || !online} onClick={() => void refresh(true)}>Refresh status</button></header>
    <p className="county-cash-note">Cash only. Electronic payments are disabled. After completion, the driver records cash actually received for each approved booking. Completing a trip alone does not record payment.</p>
    <p className="county-hint">Pickup times use Africa/Monrovia on every device. Internet is needed to submit and refresh. Status refreshes every 15 seconds while this view is open.</p>
    {error && <div className="notice error" role="alert">{error} <button type="button" disabled={loading || !online} onClick={() => void refresh(true)}>Retry refresh</button></div>}
    {loading && <p role="status">Loading County Travel…</p>}
    {ready && (mode === "PASSENGER" ? <PassengerCounty counties={counties} bookings={bookings} online={online} onChanged={() => refresh()} /> : <><PublishTrip counties={counties} profile={profile} online={online} onCreated={() => refresh()} /><section aria-label="Your county trips"><h2>Your county trips and seat requests</h2>{trips.length === 0 ? <p className="panel">You have no county trips yet. Publish your first scheduled trip above after verification.</p> : <div className="county-grid">{trips.map((trip) => <DriverTrip key={trip.id} trip={trip} online={online} onChanged={() => refresh()} />)}</div>}</section></>)}
    {mode === "PASSENGER" && ready && <section aria-label="County booking history"><h2>Your county booking history</h2>{bookings.length === 0 ? <p className="panel">No county bookings yet. Search a route and request seats to start.</p> : <div className="county-grid">{bookings.map((b) => <PassengerBooking key={b.id} booking={b} online={online} onChanged={() => refresh()} />)}</div>}</section>}
    {nextCursor && <button type="button" disabled={loadingMore || !online} onClick={() => void more()}>{loadingMore ? "Loading…" : "Load older records"}</button>}
    <section className="panel county-inbox"><h2>County updates</h2>{notices.length ? notices.map((n) => <article key={n.id}><strong>{n.title}</strong><p>{n.body}</p></article>) : <p>No recent county notifications. Refresh status to check requests, approvals and pickup changes.</p>}</section>
  </div>;
}

function PassengerCounty({ counties, bookings, online, onChanged }: { counties: string[]; bookings: CountyBooking[]; online: boolean; onChanged: () => Promise<void> }) {
  const [origin, setOrigin] = useState("Montserrado"), [destination, setDestination] = useState("Bong");
  const [trips, setTrips] = useState<CountyTrip[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function search(append = false) {
    const params = new URLSearchParams({ originCounty: origin, destinationCounty: destination });
    if (append && cursor) params.set("cursor", cursor);
    setBusy(true); setError("");
    try {
      const result = await countyRequest<CountyPage<CountyTrip>>(`/county-travel/trips?${params}`);
      setTrips((old) => append ? [...(old ?? []), ...result.data] : result.data); setCursor(result.meta.nextCursor); setQuery(`${origin}:${destination}`);
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }
  async function changed() { await onChanged(); }
  useEffect(() => { if (online && query === `${origin}:${destination}`) void search(); }, [bookings]);
  const matches = query === `${origin}:${destination}`;
  return <section aria-label="Search county trips"><form className="panel county-form" onSubmit={(e) => { e.preventDefault(); void search(); }}><h2>Find a scheduled trip</h2><div className="county-form-grid"><CountySelect label="Origin county" counties={counties} value={origin} onChange={setOrigin} disabled={busy} /><CountySelect label="Destination county" counties={counties} value={destination} onChange={setDestination} disabled={busy} /></div><button type="submit" disabled={busy || !online || origin === destination}>{busy ? "Searching…" : "Search scheduled trips"}</button>{origin === destination && <p>Choose two different counties.</p>}</form>
    {error && <p className="notice error" role="alert">{error} Search again to retry.</p>}
    {trips === null || !matches ? <p>Select two counties and search to see available schedules.</p> : trips.length === 0 ? <p className="panel">No scheduled trips on this route. Try another county or check again later.</p> : <div className="county-grid">{trips.map((trip) => <article className="panel county-card" key={trip.id}><TripDetails trip={trip} />{bookings.some((b) => b.trip.id === trip.id && ["PENDING", "APPROVED"].includes(b.status)) ? <p className="notice">You already have a request here. Check your booking history for its status.</p> : <SeatRequest trip={trip} online={online} onCreated={changed} />}</article>)}</div>}
    {matches && cursor && <button type="button" disabled={busy || !online} onClick={() => void search(true)}>More scheduled trips</button>}
  </section>;
}
function SeatRequest({ trip, online, onCreated }: { trip: CountyTrip; online: boolean; onCreated: () => Promise<void> }) {
  const operation = `book:${trip.id}`;
  const [intent, setIntent] = useState<CountyIntent | null>(() => readCountyIntent(operation));
  const [seats, setSeats] = useState(() => Number(intent?.payload.seats ?? 1));
  const [quote, setQuote] = useState<CountyQuote | null>(intent?.quote ?? null);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  async function price() {
    setBusy(true); setMessage("");
    try { const result = await countyRequest<{ data: CountyQuote }>(`/county-travel/trips/${trip.id}/quote`, { method: "POST", body: JSON.stringify({ seats }) }); setQuote(result.data); }
    catch (err) { setMessage(errorMessage(err)); } finally { setBusy(false); }
  }
  async function submit() {
    if ((!quote && !intent) || busy) return;
    const request = intent ?? countyIntent(operation, { seats }, quote ?? undefined);
    setIntent(request); setBusy(true); setMessage("");
    try {
      const result = await countyRequest<{ data: CountyBooking }>(`/county-travel/trips/${trip.id}/bookings`, { method: "POST", idempotencyKey: request.key, body: JSON.stringify(request.payload) });
      clearCountyIntent(operation); setIntent(null); setConfirmed(true);
      setMessage(`${countyBookingLabel(result.data.status)}. ${result.data.seats} seat(s), ${money(result.data.totalMinor, result.data.currency)}. A pending request reserves seats but needs driver approval.`);
      await onCreated();
    } catch (err) { setMessage(errorMessage(err)); if (definitiveFailure(err)) { clearCountyIntent(operation); setIntent(null); setQuote(null); } } finally { setBusy(false); }
  }
  if (confirmed) return <p className="notice" role="status">{message}</p>;
  if (trip.seatsAvailable === 0 && !intent) return <p className="county-warning">Trip full — all passenger seats are reserved.</p>;
  return <div className="county-seat-request"><label>Seats to request<input type="number" min="1" max={trip.seatsAvailable || 60} value={seats} disabled={busy || intent !== null} onChange={(e) => { setSeats(Number(e.target.value)); setQuote(null); }} /></label>
    {intent && <p className="county-warning">A previous submission needs confirmation. Retry submits the same seat request with the same key.</p>}
    {!intent && <button type="button" disabled={busy || !online || !Number.isInteger(seats) || seats < 1 || seats > trip.seatsAvailable} onClick={() => void price()}>{busy ? "Working…" : "Get total price"}</button>}
    {quote && <p className="county-price">Total: <strong>{money(quote.totalMinor, quote.currency)}</strong> for {quote.seats} seat(s) · Cash on arrival</p>}
    {(quote || intent) && <button type="button" disabled={busy || !online} onClick={() => void submit()}>{busy ? "Submitting…" : intent ? "Retry seat request" : "Request seats — pending approval"}</button>}
    {message && <p className="notice error" role="alert">{message}</p>}
  </div>;
}
function PassengerBooking({ booking, online, onChanged }: { booking: CountyBooking; online: boolean; onChanged: () => Promise<void> }) {
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  async function cancel() {
    setBusy(true);
    try { await countyRequest(`/county-travel/bookings/${booking.id}/cancel`, { method: "POST" }); setMessage("Booking cancelled. Seats released and driver notified."); await onChanged(); }
    catch (err) { setMessage(errorMessage(err)); } finally { setBusy(false); }
  }
  return <article className="panel county-card"><TripDetails trip={booking.trip} />{booking.status === "APPROVED" && booking.trip.status === "DEPARTED" && <CountyGpsViewer tripId={booking.trip.id} />}<p className="county-status"><strong>{countyBookingLabel(booking.status)}</strong></p><p>{booking.seats} seat(s) · Total {money(booking.totalMinor, booking.currency)} · Cash</p>{booking.status === "PENDING" && <p>Seats reserved, awaiting the driver&apos;s decision.</p>}
    <p>Pickup arrangements: {booking.pickupConfirmedAt ? `Confirmed ${countyTime(booking.pickupConfirmedAt)}` : "Awaiting driver confirmation"}</p><CountyReceipt booking={booking} />
    {booking.trip.status === "SCHEDULED" && ["PENDING", "APPROVED"].includes(booking.status) && <button type="button" disabled={busy || !online} onClick={() => void cancel()}>{busy ? "Cancelling…" : "Cancel county booking"}</button>}{message && <p role="status">{message}</p>}</article>;
}

function PublishTrip({ counties, profile, online, onCreated }: { counties: string[]; profile: CountyDriverProfile | null; online: boolean; onCreated: () => Promise<void> }) {
  const [intent, setIntent] = useState<CountyIntent | null>(() => readCountyIntent("publish"));
  const saved = intent?.payload;
  const [origin, setOrigin] = useState(String(saved?.originCounty ?? "Montserrado")), [destination, setDestination] = useState(String(saved?.destinationCounty ?? "Bong"));
  const [pickup, setPickup] = useState(String(saved?.pickupPoint ?? "")), [dropoff, setDropoff] = useState(String(saved?.destinationPoint ?? ""));
  const [time, setTime] = useState(saved?.pickupAt ? countyPickupInput(String(saved.pickupAt)) : "");
  const [capacity, setCapacity] = useState(Number(saved?.seatCapacity ?? 3)), [fare, setFare] = useState(saved?.farePerSeatMinor ? String(Number(saved.farePerSeatMinor) / 100) : "");
  const [currency, setCurrency] = useState(String(saved?.currency ?? "LRD"));
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  async function publish(e: FormEvent) {
    e.preventDefault(); if (busy) return;
    setBusy(true); setMessage("");
    let request = intent;
    try {
      request ??= countyIntent("publish", { originCounty: origin, destinationCounty: destination, pickupPoint: pickup, destinationPoint: dropoff, pickupAt: countyPickupUtc(time), seatCapacity: capacity, farePerSeatMinor: countyFareInput(fare), currency });
      setIntent(request);
      const response = await countyRequest<{ data: CountyTrip }>("/county-travel/trips", { method: "POST", idempotencyKey: request.key, body: JSON.stringify(request.payload) });
      clearCountyIntent("publish"); setIntent(null); setPickup(""); setDropoff(""); setTime(""); setFare("");
      setMessage(`County trip published: ${response.data.originCounty} → ${response.data.destinationCounty}.`);
      await onCreated();
    } catch (err) { setMessage(errorMessage(err)); if (definitiveFailure(err)) { clearCountyIntent("publish"); setIntent(null); } } finally { setBusy(false); }
  }
  if (!profile?.canPublish && !intent) return <section className="panel"><h2>Publish a county trip</h2><p>Complete driver registration, KYC approval and vehicle compliance review first. Only verified, active drivers can publish.</p><a href="#on-demand">Open driver verification</a></section>;
  const locked = busy || intent !== null;
  return <form className="panel county-form" onSubmit={(e) => void publish(e)}><h2>Publish a scheduled county trip</h2>
    {profile?.vehicle && <p>Assigned vehicle: {profile.vehicle.color} {profile.vehicle.make} {profile.vehicle.model} ({profile.vehicle.year}) · {profile.vehicle.plateNumber}</p>}
    <p className={profile?.vehicle?.verifiedPassengerSeats ? "county-hint" : "county-warning"}>{profile?.vehicle?.verifiedPassengerSeats ? `Verified passenger capacity: ${profile.vehicle.verifiedPassengerSeats} seats, excluding you.` : "Passenger capacity has not been verified. Your offered seats will be clearly marked as driver-declared until an administrator verifies them."}</p>
    {intent && <p className="county-warning">A previous publish submission needs confirmation. Retry preserves the original trip and request key.</p>}
    <div className="county-form-grid"><CountySelect label="Origin county" counties={counties} value={origin} onChange={setOrigin} disabled={locked} /><CountySelect label="Destination county" counties={counties} value={destination} onChange={setDestination} disabled={locked} />
      <label>Pickup station, town or landmark<input required minLength={3} maxLength={200} value={pickup} disabled={locked} onChange={(e) => setPickup(e.target.value)} /></label><label>Destination town or station<input required minLength={3} maxLength={200} value={dropoff} disabled={locked} onChange={(e) => setDropoff(e.target.value)} /></label>
      <label>Pickup date and time · Monrovia<input type="datetime-local" required value={time} disabled={locked} onChange={(e) => setTime(e.target.value)} /></label><label>Passenger seats offered (excluding driver)<input required type="number" min="1" max={profile?.vehicle?.verifiedPassengerSeats ?? 60} value={capacity} disabled={locked} onChange={(e) => setCapacity(Number(e.target.value))} /></label>
      <label>Fare per seat<input required inputMode="decimal" placeholder="e.g. 1500.00" value={fare} disabled={locked} onChange={(e) => setFare(e.target.value)} /></label><label>Currency<select value={currency} disabled={locked} onChange={(e) => setCurrency(e.target.value)}><option>LRD</option><option>USD</option></select></label></div>
    <button type="submit" disabled={busy || !online || origin === destination}>{busy ? "Publishing…" : intent ? "Retry publishing same trip" : "Publish county trip"}</button>{message && <p role="status">{message}</p>}</form>;
}
function DriverTrip({ trip, online, onChanged }: { trip: CountyTrip; online: boolean; onChanged: () => Promise<void> }) {
  const [pickup, setPickup] = useState(trip.pickupPoint), [time, setTime] = useState(countyPickupInput(trip.pickupAt)), [capacity, setCapacity] = useState(trip.seatCapacity);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const [cancelPrompt, setCancelPrompt] = useState(false);
  useEffect(() => { setPickup(trip.pickupPoint); setTime(countyPickupInput(trip.pickupAt)); setCapacity(trip.seatCapacity); }, [trip.pickupPoint, trip.pickupAt, trip.seatCapacity]);
  async function mutate(path: string, method: string, payload: unknown) {
    if (busy) return;
    setBusy(true); setMessage("");
    try { await countyRequest(path, { method, body: JSON.stringify(payload) }); setMessage("Change saved. Affected passengers have been notified."); setCancelPrompt(false); await onChanged(); }
    catch (err) { setMessage(errorMessage(err)); } finally { setBusy(false); }
  }
  function update(e: FormEvent) {
    e.preventDefault();
    try { void mutate(`/county-travel/trips/${trip.id}`, "PATCH", { pickupPoint: pickup, pickupAt: countyPickupUtc(time), seatCapacity: capacity }); } catch (err) { setMessage(errorMessage(err)); }
  }
  return <article className="panel county-card"><TripDetails trip={trip} />{trip.status === "DEPARTED" && <><CountyDriverGps tripId={trip.id} /><CountyGpsViewer tripId={trip.id} /></>}<p><strong>{trip.reservedSeats} seats reserved</strong> (pending and approved requests)</p>
    {trip.status === "SCHEDULED" && <><form className="county-form" onSubmit={update}><h4>Update pickup and seats</h4><label>Pickup point<input required minLength={3} maxLength={200} value={pickup} disabled={busy} onChange={(e) => setPickup(e.target.value)} /></label><label>Pickup time · Monrovia<input type="datetime-local" required value={time} disabled={busy} onChange={(e) => setTime(e.target.value)} /></label><label>Passenger seat capacity<input type="number" required min={Math.max(1, trip.reservedSeats)} max={trip.vehicle.verifiedPassengerSeats ?? 60} value={capacity} disabled={busy} onChange={(e) => setCapacity(Number(e.target.value))} /></label><button type="submit" disabled={busy || !online}>Save pickup / capacity</button></form>
      <div className="county-actions"><button type="button" disabled={busy || !online} onClick={() => void mutate(`/county-travel/trips/${trip.id}/transitions`, "POST", { status: "DEPARTED" })}>Mark departed</button><button type="button" disabled={busy || !online} onClick={() => setCancelPrompt(true)}>Cancel trip</button></div><p className="county-hint">Departure closes requests and rejects any requests still pending. Approve your passengers first.</p>
      {cancelPrompt && <div className="county-warning"><p>Cancel this trip and release every passenger reservation?</p><button type="button" disabled={busy || !online} onClick={() => void mutate(`/county-travel/trips/${trip.id}/transitions`, "POST", { status: "CANCELLED" })}>Confirm trip cancellation</button><button type="button" onClick={() => setCancelPrompt(false)}>Keep trip</button></div>}</>}
    {trip.status === "DEPARTED" && <button type="button" disabled={busy || !online} onClick={() => void mutate(`/county-travel/trips/${trip.id}/transitions`, "POST", { status: "COMPLETED" })}>Mark completed — settlement unrecorded</button>}
    <h4>Passenger requests</h4>{trip.bookings?.length ? trip.bookings.map((b) => <div className="county-driver-request" key={b.id}><strong>{b.passenger.firstName} {b.passenger.lastName}</strong><p>{b.seats} seat(s) · {money(b.totalMinor, b.currency)} · {countyBookingLabel(b.status)}</p>{trip.status === "SCHEDULED" && b.status === "PENDING" && <div className="county-actions"><button type="button" disabled={busy || !online} onClick={() => void mutate(`/county-travel/bookings/${b.id}/decision`, "POST", { status: "APPROVED" })}>Approve seats</button><button type="button" disabled={busy || !online} onClick={() => void mutate(`/county-travel/bookings/${b.id}/decision`, "POST", { status: "REJECTED" })}>Reject request</button></div>}</div>) : <p>No passenger requests yet.</p>}
    {trip.bookings?.filter((booking) => booking.status === "APPROVED").map((booking) => <div className="county-driver-request" key={`cash-${booking.id}`}><strong>{booking.passenger.firstName} {booking.passenger.lastName}</strong><p>Pickup: {booking.pickupConfirmedAt ? `Confirmed ${countyTime(booking.pickupConfirmedAt)}` : "Not confirmed"}</p>{["SCHEDULED", "DEPARTED"].includes(trip.status) && !booking.pickupConfirmedAt && <button type="button" disabled={busy || !online} onClick={() => void mutate(`/county-travel/bookings/${booking.id}/pickup-confirmation`, "POST", {})}>Confirm pickup arrangements agreed with passenger</button>}<CountyReceipt booking={booking} />{trip.status === "COMPLETED" && !booking.cashReceipt && <CountyCashForm booking={booking} online={online} onChanged={onChanged} />}</div>)}
    {busy && <p role="status">Saving…</p>}{message && <p role="status">{message}</p>}
  </article>;
}

function CountyReceipt({ booking }: { booking: Pick<CountyBooking, "cashReceipt"> }) {
  const receipt = booking.cashReceipt;
  return receipt ? <div className="county-hint"><p>Cash recorded: {money(receipt.amountMinor, receipt.currency)} · {countyTime(receipt.recordedAt)}</p><p>Receipt: {receipt.id}</p>{receipt.refundedMinor > 0 && <p>Cash refunded: {money(receipt.refundedMinor, receipt.currency)} · {receipt.settlementStatus === "REFUNDED" ? "Fully refunded" : "Partially refunded"}</p>}</div> : <p className="county-hint">Cash payment has not been recorded.</p>;
}
function CountyCashForm({ booking, online, onChanged }: { booking: Pick<CountyBooking, "id" | "totalMinor" | "currency">; online: boolean; onChanged: () => Promise<void> }) {
  const operation = `cash-receipt:${booking.id}`;
  const [intent, setIntent] = useState<CountyIntent | null>(() => readCountyIntent(operation));
  const [evidence, setEvidence] = useState(String(intent?.payload.evidenceReference ?? ""));
  const [confirmed, setConfirmed] = useState(false), [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault(); if (busy || !confirmed) return;
    const request = intent ?? countyIntent(operation, { amountMinor: booking.totalMinor, evidenceReference: evidence });
    setIntent(request); setBusy(true); setMessage("");
    try { await countyRequest(`/county-travel/bookings/${booking.id}/cash-receipt`, { method: "POST", idempotencyKey: request.key, body: JSON.stringify(request.payload) }); clearCountyIntent(operation); setIntent(null); setMessage("Cash receipt recorded."); await onChanged(); }
    catch (error) { setMessage(errorMessage(error)); if (definitiveFailure(error)) { clearCountyIntent(operation); setIntent(null); } } finally { setBusy(false); }
  }
  return <form className="county-form" onSubmit={(event) => void submit(event)}><h4>Record cash received</h4><p>Booking total: {money(booking.totalMinor, booking.currency)}. Record only money already received.</p><label>Paper receipt or evidence reference<input required minLength={8} maxLength={200} value={evidence} disabled={busy || !!intent} onChange={(event) => setEvidence(event.target.value)} /></label><label><input type="checkbox" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.target.checked)} />I received the full booking amount in cash.</label><button type="submit" disabled={busy || !online || !confirmed}>{busy ? "Recording…" : intent ? "Retry same cash receipt" : "Record cash receipt"}</button>{message && <p role="status">{message}</p>}</form>;
}
