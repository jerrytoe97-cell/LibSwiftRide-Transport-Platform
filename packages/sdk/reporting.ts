export type BusinessTrip = {
  id: string;
  status: string;
  requestedAt: string;
  completedAt: string | null;
  pickupAddress: string;
  destinationAddress: string;
  fareMinor: number;
  currency: string;
  employee: { firstName: string; lastName: string };
};

export type BusinessTripPage = {
  data: BusinessTrip[];
  meta: { nextCursor: string | null; account: { id: string; name: string }; period: { from: string; to: string } };
};

// Intended for human spreadsheet review, not for importing canonical ledger data.
// Quote every field and neutralize formula/control prefixes, including full-width forms.
// https://owasp.org/attacks/CSV_Injection
export function spreadsheetCell(value: string): string {
  const unsafe = /^[=+\-@＝＋－＠]/u.test(value.trimStart()) || /^[\t\r\n]/.test(value);
  return `"${(unsafe ? `\t${value}` : value).replaceAll('"', '""')}"`;
}

function decimalMoney(minor: number): string {
  if (!Number.isSafeInteger(minor) || minor < 0) throw new Error("Invalid report amount");
  const amount = BigInt(minor);
  return `${amount / 100n}.${String(amount % 100n).padStart(2, "0")}`;
}

export function businessTripsCsv(trips: readonly BusinessTrip[]): string {
  const rows = [["Employee", "Requested at (UTC)", "Pickup", "Destination", "Status", "Fare", "Currency", "Trip ID"],
    ...trips.map((trip) => [`${trip.employee.firstName} ${trip.employee.lastName}`, trip.requestedAt, trip.pickupAddress, trip.destinationAddress, trip.status, decimalMoney(trip.fareMinor), trip.currency, trip.id])];
  return rows.map((row) => row.map(spreadsheetCell).join(",")).join("\r\n") + "\r\n";
}

// This formats user-entered policy amounts. The API remains authoritative for limits.
export function parseCurrencyInput(value: string): number {
  const text = value.trim();
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(text)) throw new Error("Enter an amount with at most two decimal places");
  const [whole, fraction = ""] = text.split(".");
  const minor = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (minor <= 0n || minor > 2_147_483_647n) throw new Error("Enter a positive amount within the supported limit");
  return Number(minor);
}

export function businessReportPeriod(month: string): { from: string; to: string } {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month)) throw new Error("Select a valid month");
  const from = new Date(`${month}-01T00:00:00.000Z`);
  const to = new Date(from);
  to.setUTCMonth(to.getUTCMonth() + 1);
  return { from: from.toISOString(), to: to.toISOString() };
}
