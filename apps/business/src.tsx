import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { apiClient, businessReportPeriod, businessTripsCsv, money, parseCurrencyInput, type BusinessTrip, type BusinessTripPage } from "@libswiftride/sdk";
import { Shell, Stat } from "@libswiftride/ui";
import "@libswiftride/ui/styles.css";

type Employee = { id: string; active: boolean; monthlyLimitMinor: number; user: { firstName: string; lastName: string; email: string | null; status: string } };
type Account = { id: string; name: string; billingEmail: string; monthlyBudgetMinor: number; employees: Employee[]; currentMonth: { rides: number; spendMinor: number; remainingBudgetMinor: number; currency?: string; periodFrom?: string } };
const currentMonth = () => new Date().toISOString().slice(0, 7);
const monthName = (month: string) => new Intl.DateTimeFormat("en-LR", { month: "long", year: "numeric", timeZone: "Africa/Monrovia" }).format(new Date(month + "-01T00:00:00Z"));
const time = (value: string) => new Intl.DateTimeFormat("en-LR", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Monrovia" }).format(new Date(value));
const errorMessage = (error: unknown) => error instanceof Error ? error.message : "The request could not be completed";

function LimitEditor({ employee, busy, onSave }: { employee: Employee; busy: boolean; onSave: (employee: Employee, amount: string) => Promise<void> }) {
  const [amount, setAmount] = useState((employee.monthlyLimitMinor / 100).toFixed(2));
  useEffect(() => setAmount((employee.monthlyLimitMinor / 100).toFixed(2)), [employee.monthlyLimitMinor]);
  return <form onSubmit={(event) => { event.preventDefault(); void onSave(employee, amount); }}>
    <label>Monthly limit (LRD)<input aria-label={`Monthly limit for ${employee.user.firstName} ${employee.user.lastName}`} inputMode="decimal" required maxLength={12} value={amount} disabled={busy} onChange={(event) => setAmount(event.target.value)} /></label>
    <button className="link-button" type="submit" disabled={busy}>Save limit</button>
  </form>;
}

function App() {
  const [account, setAccount] = useState<Account | null>(null);
  const [trips, setTrips] = useState<BusinessTrip[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [reportMonth, setReportMonth] = useState(currentMonth);
  const [draftMonth, setDraftMonth] = useState(currentMonth);
  const monthRef = useRef(reportMonth);
  const epoch = useRef(0);
  const [userId, setUserId] = useState("");
  const [monthlyLimit, setMonthlyLimit] = useState("500.00");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [loading, setLoading] = useState(false);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [moreBusy, setMoreBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);

  async function fetchTrips(owner: Account, month: string, cursor?: string) {
    const period = businessReportPeriod(month);
    const query = new URLSearchParams({ accountId: owner.id, ...period, limit: "25", ...(cursor ? { cursor } : {}) });
    const result = await apiClient.request<BusinessTripPage>(`/corporate/rides?${query}`);
    if (result.meta.account.id !== owner.id) throw new Error("The report does not match this business account");
    return result;
  }

  async function load(month = monthRef.current) {
    const requestEpoch = ++epoch.current;
    if (!apiClient.hasSession()) { setAccount(null); setTrips([]); setLoading(false); return; }
    setLoading(true); setError(""); setHistoryError(""); setHistoryLoaded(false); setTrips([]); setNextCursor(null);
    try {
      const response = await apiClient.request<{ data: Account }>("/corporate/account");
      if (requestEpoch !== epoch.current || !apiClient.hasSession()) return;
      setAccount(response.data);
      try {
        const report = await fetchTrips(response.data, month);
        if (requestEpoch !== epoch.current || !apiClient.hasSession()) return;
        setTrips(report.data); setNextCursor(report.meta.nextCursor); setHistoryLoaded(true); setUpdatedAt(new Date().toISOString());
      } catch (failure) { if (requestEpoch === epoch.current) setHistoryError(errorMessage(failure)); }
    } catch (failure) {
      if (requestEpoch === epoch.current) { setAccount(null); setError(errorMessage(failure)); }
    } finally { if (requestEpoch === epoch.current) setLoading(false); }
  }

  useEffect(() => {
    const changed = () => {
      ++epoch.current; setAccount(null); setTrips([]); setNextCursor(null); setMessage(""); setError(""); setHistoryError(""); setHistoryLoaded(false); setUpdatedAt(null); setUserId(""); setActionBusy(false); setMoreBusy(false);
      void load();
    };
    if (apiClient.hasSession()) void load();
    window.addEventListener("lsr-session-changed", changed);
    return () => { ++epoch.current; window.removeEventListener("lsr-session-changed", changed); };
  }, []);

  async function loadMore() {
    if (!account || !nextCursor || moreBusy) return;
    const requestEpoch = epoch.current;
    setMoreBusy(true); setHistoryError("");
    try {
      const result = await fetchTrips(account, monthRef.current, nextCursor);
      if (requestEpoch !== epoch.current || !apiClient.hasSession()) return;
      setTrips((previous) => [...new Map([...previous, ...result.data].map((trip) => [trip.id, trip])).values()]);
      setNextCursor(result.meta.nextCursor);
    } catch (failure) { if (requestEpoch === epoch.current) setHistoryError(errorMessage(failure)); }
    finally { if (requestEpoch === epoch.current) setMoreBusy(false); }
  }

  async function employeeAction(operation: () => Promise<unknown>, success: string, onSuccess?: () => void) {
    if (!account || actionBusy) return;
    const requestEpoch = epoch.current;
    setActionBusy(true); setMessage(""); setError("");
    try {
      await operation();
      if (requestEpoch !== epoch.current || !apiClient.hasSession()) return;
      onSuccess?.(); setMessage(success); await load();
    } catch (failure) { if (requestEpoch === epoch.current) setError(errorMessage(failure)); }
    finally { setActionBusy(false); }
  }

  async function addEmployee() {
    if (!account) return;
    try {
      const monthlyLimitMinor = parseCurrencyInput(monthlyLimit);
      await employeeAction(() => apiClient.request("/corporate/employees", { method: "POST", body: JSON.stringify({ accountId: account.id, userId: userId.trim(), monthlyLimitMinor }) }), "Employee added.", () => setUserId(""));
    } catch (failure) { setError(errorMessage(failure)); }
  }

  async function saveLimit(employee: Employee, amount: string) {
    try {
      const monthlyLimitMinor = parseCurrencyInput(amount);
      await employeeAction(() => apiClient.request(`/corporate/employees/${employee.id}`, { method: "PATCH", body: JSON.stringify({ monthlyLimitMinor }) }), "Employee travel limit updated.");
    } catch (failure) { setError(errorMessage(failure)); }
  }

  function exportTrips() {
    if (!account || !trips.length || loading || historyError) return;
    const url = URL.createObjectURL(new Blob(["\uFEFF", businessTripsCsv(trips)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url; link.download = `libswiftride-${account.id}-${reportMonth}-trips.csv`;
    document.body.append(link); link.click(); link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const budgetMonth = account?.currentMonth.periodFrom?.slice(0, 7) ?? currentMonth();
  return <Shell product="Business" demoRole="BUSINESS_MANAGER">
    <div className="toolbar"><div><span className="eyebrow">Corporate travel</span><h1>{account?.name ?? "Business account"}</h1></div><button className="action secondary" disabled={loading || actionBusy} onClick={() => void load()}>Refresh account</button></div>
    {loading && <p className="notice" role="status">Loading business account and trip report…</p>}
    {error && <p className="notice error" role="alert">{error}</p>}
    {message && <p className="notice" role="status">{message}</p>}
    <div className="grid">
      <Stat label="Booked fares this month" value={account ? money(account.currentMonth.spendMinor) : "—"} detail={account ? `${account.currentMonth.rides} non-cancelled bookings` : "Awaiting account data"} />
      <Stat label="Available monthly budget" value={account ? money(account.currentMonth.remainingBudgetMinor) : "—"} detail={account ? `of ${money(account.monthlyBudgetMinor)}` : "Awaiting account data"} />
      <Stat label="Enabled employee policies" value={account ? String(account.employees.filter((employee) => employee.active).length) : "—"} />
    </div>
    {account && <>
      <section className="split">
        <article className="panel"><span className="eyebrow">Current budget period</span><h2>{monthName(budgetMonth)}</h2>
          <progress aria-label="Current month budget usage" max={Math.max(1, account.monthlyBudgetMinor)} value={Math.max(0, Math.min(account.currentMonth.spendMinor, account.monthlyBudgetMinor))} />
          <p>Booked fares include non-cancelled requests. This usage summary is not an invoice or confirmation of cash collection.</p>
        </article>
        <article className="panel"><span className="eyebrow">Account summary</span><h2>Company travel</h2>
          <div className="mini-row"><span>Billing contact</span><strong>{account.billingEmail}</strong></div>
          <div className="mini-row"><span>Monthly budget</span><strong>{money(account.monthlyBudgetMinor)}</strong></div>
          <button className="action secondary" disabled={loading || !historyLoaded || Boolean(historyError)} onClick={() => window.print()}>Print usage summary</button>
        </article>
      </section>
      <section className="panel"><h2>Add employee</h2>
        <form onSubmit={(event) => { event.preventDefault(); void addEmployee(); }}>
          <div className="form-row"><label>Passenger account ID<input required value={userId} disabled={actionBusy} onChange={(event) => setUserId(event.target.value)} /></label><label>Monthly limit (LRD)<input inputMode="decimal" required maxLength={12} value={monthlyLimit} disabled={actionBusy} onChange={(event) => setMonthlyLimit(event.target.value)} /></label></div>
          <button className="action" type="submit" disabled={actionBusy || !userId.trim()}>Add employee</button>
        </form>
      </section>
      <section className="panel" aria-busy={loading || actionBusy}><h2>Employee travel policy</h2>
        <div style={{ overflowX: "auto" }}><table><thead><tr><th>Employee</th><th>Email</th><th>Monthly limit</th><th>Travel policy</th><th>Action</th></tr></thead><tbody>
          {account.employees.map((employee) => <tr key={employee.id}><td>{employee.user.firstName} {employee.user.lastName}</td><td>{employee.user.email ?? "—"}</td><td><LimitEditor employee={employee} busy={actionBusy} onSave={saveLimit} /></td><td>{employee.active ? "Enabled" : "Disabled"} · {employee.user.status}</td><td><button className="link-button" disabled={actionBusy} onClick={() => void employeeAction(() => apiClient.request(`/corporate/employees/${employee.id}`, { method: "PATCH", body: JSON.stringify({ active: !employee.active }) }), employee.active ? "Employee travel disabled." : "Employee travel enabled.")}>{employee.active ? "Disable" : "Enable"}</button></td></tr>)}
        </tbody></table></div>
        {!account.employees.length && <p>No employees have been added.</p>}
      </section>
      <section className="panel" aria-busy={loading || moreBusy}><span className="eyebrow">Company travel report</span><h2>Employee trip history</h2>
        <form className="toolbar" onSubmit={(event) => { event.preventDefault(); try { businessReportPeriod(draftMonth); monthRef.current = draftMonth; setReportMonth(draftMonth); void load(draftMonth); } catch (failure) { setHistoryError(errorMessage(failure)); } }}>
          <label>Report month<input type="month" required value={draftMonth} disabled={loading || moreBusy} onChange={(event) => setDraftMonth(event.target.value)} /></label>
          <button className="action secondary" type="submit" disabled={loading || moreBusy}>Show report</button>
          <button className="action secondary" type="button" disabled={loading || moreBusy || !trips.length || Boolean(historyError)} onClick={exportTrips}>Export visible trips (CSV)</button>
        </form>
        <p>{monthName(reportMonth)} · Displayed times: Africa/Monrovia. Exports use UTC. Ride fares are not payment or settlement confirmations.</p>
        {historyError && <p className="notice error" role="alert">{historyError}</p>}
        <div style={{ overflowX: "auto" }}><table><thead><tr><th>Employee</th><th>Requested</th><th>Route</th><th>Fare</th><th>Status</th></tr></thead><tbody>
          {trips.map((trip) => <tr key={trip.id}><td>{trip.employee.firstName} {trip.employee.lastName}</td><td>{time(trip.requestedAt)}</td><td>{trip.pickupAddress} → {trip.destinationAddress}</td><td>{money(trip.fareMinor, trip.currency)}</td><td>{trip.status}</td></tr>)}
        </tbody></table></div>
        {historyLoaded && !trips.length && !historyError && <p>No corporate trips in this period.</p>}
        {nextCursor && <button className="action secondary" disabled={loading || moreBusy} onClick={() => void loadMore()}>Load more trips</button>}
        {updatedAt && <p className="notice">Report refreshed {time(updatedAt)}. CSV includes only the {trips.length} visible trip(s).</p>}
      </section>
    </>}
  </Shell>;
}
createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
