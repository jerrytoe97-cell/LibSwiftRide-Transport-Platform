import { describe, expect, it } from "vitest";
import { businessReportPeriod, businessTripsCsv, parseCurrencyInput, spreadsheetCell } from "./reporting.js";

describe("spreadsheet exports", () => {
  it.each(["=1+2", "+SUM(A1)", "-1+2", "@SUM(A1)", "＝1+2", " \t=1+2", "\r=1+2"])("neutralizes an untrusted formula cell: %s", (value) => {
    expect(spreadsheetCell(value)).toBe(`"\t${value.replaceAll('"', '""')}"`);
  });
  it("quotes separators, quotes and newlines inside a single cell", () => {
    expect(spreadsheetCell('Fictional ",=1\nOffice')).toBe('"Fictional "",=1\nOffice"');
  });
  it("exports only visible report fields and preserves money and UTC time", () => {
    const csv = businessTripsCsv([{ id: "fictional-trip", status: "COMPLETED", requestedAt: "2026-11-02T10:00:00.000Z", completedAt: "2026-11-02T11:00:00.000Z", pickupAddress: "Fictional station", destinationAddress: "Fictional office", fareMinor: 12345, currency: "LRD", employee: { firstName: "=1+2", lastName: "Employee" } }]);
    expect(csv).toContain('"\t=1+2 Employee"');
    expect(csv).toContain('"123.45","LRD"');
    expect(csv).toContain('"2026-11-02T10:00:00.000Z"');
    expect(csv).not.toMatch(/password|phone|provider|department/i);
    expect(csv.endsWith("\r\n")).toBe(true);
  });
});

describe("business budget input", () => {
  it.each([["0.29", 29], ["123.4", 12340], ["500", 50000], ["21474836.47", 2147483647]])("converts %s to exact minor units", (value, expected) => {
    expect(parseCurrencyInput(value as string)).toBe(expected);
  });
  it.each(["", "0", "-1", "1e3", "4.456", "21474836.48", "Infinity"])("rejects invalid policy amount %s", (value) => {
    expect(() => parseCurrencyInput(value)).toThrow();
  });
  it("uses UTC month boundaries across a year change", () => {
    expect(businessReportPeriod("2026-12")).toEqual({ from: "2026-12-01T00:00:00.000Z", to: "2027-01-01T00:00:00.000Z" });
    expect(() => businessReportPeriod("2026-13")).toThrow();
  });
});
