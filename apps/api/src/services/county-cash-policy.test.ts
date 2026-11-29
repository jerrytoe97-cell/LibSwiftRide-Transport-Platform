import { describe, expect, it } from "vitest";
import { countyCashOwner, countyReceiptLines, countyRefundAllocation } from "./county-cash-policy.js";

describe("county cash accounting policy", () => {
  it("segregates county balances from existing on-demand wallets", () => {
    expect(countyCashOwner("driver-id")).toBe("county-driver:driver-id");
  });
  it("records the full cash receipt while preserving the 86/14 allocation", () => {
    const lines = countyReceiptLines({ bookingId: "booking-id", driverUserId: "driver-id", totalMinor: 12345, driverShareMinor: 10617, companyShareMinor: 1728 });
    expect(lines.reduce((net, line) => net + line.debitMinor - line.creditMinor, 0)).toBe(0);
    expect(lines.filter((line) => line.account === "COMPANY_COMMISSION")).toEqual([{ account: "COMPANY_COMMISSION", ownerKey: "platform", debitMinor: 0, creditMinor: 1728 }]);
    expect(lines.filter((line) => line.account === "CASH_COMMISSION_RECEIVABLE")).toEqual([{ account: "CASH_COMMISSION_RECEIVABLE", ownerKey: "county-driver:driver-id", debitMinor: 1728, creditMinor: 0 }]);
    expect(lines.filter((line) => line.account === "USER_PAYABLE").reduce((net, line) => net + line.creditMinor - line.debitMinor, 0)).toBe(0);
    expect(lines.filter((line) => line.account === "DRIVER_CASH_CLEARING").reduce((net, line) => net + line.debitMinor - line.creditMinor, 0)).toBe(0);
  });
  it.each([[1, 1, 0], [100, 86, 14], [12345, 10617, 1728], [2100000000, 1806000000, 294000000]])("handles %i minor units without changing the split", (totalMinor, driverShareMinor, companyShareMinor) => {
    const lines = countyReceiptLines({ bookingId: "booking-id", driverUserId: "driver-id", totalMinor, driverShareMinor, companyShareMinor });
    expect(lines.every((line) => Number.isSafeInteger(line.debitMinor) && Number.isSafeInteger(line.creditMinor) && line.debitMinor + line.creditMinor > 0)).toBe(true);
    expect(lines.reduce((net, line) => net + BigInt(line.debitMinor) - BigInt(line.creditMinor), 0n)).toBe(0n);
  });
  it("rejects altered snapshots and amounts outside database bounds", () => {
    for (const totalMinor of [0, -1, 1.5, 2147483648, Number.MAX_SAFE_INTEGER]) expect(() => countyReceiptLines({ bookingId: "b", driverUserId: "d", totalMinor, driverShareMinor: 86, companyShareMinor: 14 })).toThrow();
    expect(() => countyReceiptLines({ bookingId: "b", driverUserId: "d", totalMinor: 100, driverShareMinor: 85, companyShareMinor: 15 })).toThrowError(expect.objectContaining({ code: "COUNTY_ALLOCATION_INVALID" }));
  });
  it("conserves commission through arbitrarily split partial refunds", () => {
    let before = 0, company = 0;
    for (const amount of [1, 17, 55, 100, 987, 11185]) {
      const allocation = countyRefundAllocation(12345, before, amount, 999999999999999999n);
      company += allocation.companyMinor; before += amount;
      expect(allocation.reimbursementMinor).toBe(0);
    }
    expect(before).toBe(12345); expect(company).toBe(1728);
  });
  it("separates unremitted commission from company reimbursement owed to the driver", () => {
    expect(countyRefundAllocation(10000, 0, 5000, 300n)).toEqual({ companyMinor: 700, receivableReleaseMinor: 300, reimbursementMinor: 400 });
    expect(countyRefundAllocation(10000, 0, 5000, 0n)).toEqual({ companyMinor: 700, receivableReleaseMinor: 0, reimbursementMinor: 700 });
  });
  it.each([[100, 0, 101], [100, 100, 1], [100, -1, 1], [100, 0, 0], [100, 0, 0.5]])("rejects excessive or malformed refunds", (total, before, amount) => {
    expect(() => countyRefundAllocation(total, before, amount, 0n)).toThrow();
  });
});
