export type CountyVehicle = { make: string; model: string; year: number; color: string; plateNumber: string };
export type CountyTrip = {
  id: string; originCounty: string; destinationCounty: string; pickupPoint: string; destinationPoint: string;
  pickupAt: string; seatCapacity: number; reservedSeats: number; seatsAvailable: number; farePerSeatMinor: number;
  currency: "LRD" | "USD"; status: "SCHEDULED" | "DEPARTED" | "COMPLETED" | "CANCELLED"; updatedAt: string;
  vehicleSnapshot: CountyVehicle; driver: { id: string; user: { firstName: string; lastName: string } };
  capacityVerification: "VERIFIED" | "UNVERIFIED"; vehicle: { verifiedPassengerSeats: number | null };
  bookings?: CountyDriverRequest[];
};
export type CountyCashReceipt = { id: string; bookingId: string; amountMinor: number; driverShareMinor: number; companyShareMinor: number; currency: string; recordedAt: string; refundedMinor: number; settlementStatus: "CASH_RECORDED" | "PARTIALLY_REFUNDED" | "REFUNDED" };
export type CountyDriverRequest = { id: string; seats: number; status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED"; totalMinor: number; currency: string; pickupConfirmedAt?: string | null; cashReceipt?: CountyCashReceipt | null; passenger: { firstName: string; lastName: string } };
export type CountyBooking = Omit<CountyDriverRequest, "passenger"> & { trip: CountyTrip };
export type CountyQuote = { tripId: string; seats: number; totalMinor: number; currency: string };
export type CountyPage<T> = { data: T[]; meta: { nextCursor: string | null } };
export type CountyDriverProfile = { canPublish: boolean; vehicle: (CountyVehicle & { verifiedPassengerSeats: number | null }) | null };
export const countyTime = (iso: string) => new Intl.DateTimeFormat("en-LR", { timeZone: "Africa/Monrovia", dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
// Reports return integer strings to preserve precision beyond JavaScript's safe integers.
export function countyMoneyMinor(minor: string, currency: "LRD" | "USD") {
  if (!/^-?\d+$/.test(minor)) throw new Error("Invalid minor-unit amount");
  const amount = BigInt(minor), absolute = amount < 0n ? -amount : amount;
  return `${currency} ${amount < 0n ? "-" : ""}${(absolute / 100n).toLocaleString("en-LR")}.${(absolute % 100n).toString().padStart(2, "0")}`;
}
// County forms explicitly interpret future Liberia wall-clock time, never device local time.
export const countyPickupUtc = (input: string) => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input)) throw new Error("Enter a pickup date and time in Monrovia time");
  const date = new Date(`${input}:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 16) !== input) throw new Error("Enter a valid pickup date and time");
  return date.toISOString();
};
export const countyPickupInput = (iso: string) => new Date(iso).toISOString().slice(0, 16);
export function countyFareInput(value: string) {
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(value)) throw new Error("Enter a positive per-seat fare with at most two decimal places");
  const [whole, fraction = ""] = value.split(".");
  const minor = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (minor < 1 || minor > 35_000_000) throw new Error("Per-seat fare is outside the supported range");
  return minor;
}
export const countyBookingLabel = (status: string) => ({ PENDING: "Pending driver approval", APPROVED: "Seats confirmed", REJECTED: "Request rejected", CANCELLED: "Booking cancelled" })[status as "PENDING"] ?? status;
export type CountyIntent = { key: string; payload: Record<string, unknown>; quote?: CountyQuote };
const intentKey = (operation: string) => `lsr-county-intent:${operation}`;
export function readCountyIntent(operation: string): CountyIntent | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(intentKey(operation)) ?? "null") as CountyIntent | null;
    return value && typeof value.key === "string" && value.payload && typeof value.payload === "object" ? value : null;
  } catch { return null; }
}
export function countyIntent(operation: string, payload: Record<string, unknown>, quote?: CountyQuote): CountyIntent {
  const old = readCountyIntent(operation);
  if (old && JSON.stringify(old.payload) === JSON.stringify(payload)) return old;
  const intent = { key: crypto.randomUUID(), payload, ...(quote ? { quote } : {}) };
  try { sessionStorage.setItem(intentKey(operation), JSON.stringify(intent)); } catch { /* In-memory state preserves the key for retries within this view. */ }
  return intent;
}
export function clearCountyIntent(operation: string) {
  try { sessionStorage.removeItem(intentKey(operation)); } catch { /* Restricted browser storage. */ }
}
