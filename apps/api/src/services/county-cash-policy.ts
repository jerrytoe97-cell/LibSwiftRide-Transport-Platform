import { calculateSplit } from "../lib.js";
import { FinancialOperationError } from "./financial-error.js";
import { credit, debit } from "./ledger.js";

export const countyCashOwner = (driverUserId: string) => `county-driver:${driverUserId}`;
function integer(value: number, positive = false) {
  if (!Number.isSafeInteger(value) || value < (positive ? 1 : 0) || value > 2_147_483_647) throw new FinancialOperationError(422, "COUNTY_AMOUNT_INVALID", "Use an integer amount within the supported minor-unit range");
}
export function countyReceiptLines(input: { bookingId: string; driverUserId: string; totalMinor: number; driverShareMinor: number; companyShareMinor: number }) {
  integer(input.totalMinor, true); integer(input.driverShareMinor); integer(input.companyShareMinor);
  const split = calculateSplit(input.totalMinor);
  if (split.driverEarningsMinor !== input.driverShareMinor || split.companyCommissionMinor !== input.companyShareMinor) throw new FinancialOperationError(409, "COUNTY_ALLOCATION_INVALID", "Booking allocations need review before recording cash");
  const owner = countyCashOwner(input.driverUserId);
  return [
    debit("DRIVER_CASH_CLEARING", owner, input.totalMinor), credit("PASSENGER_PAYMENT_CLEARING", input.bookingId, input.totalMinor),
    debit("PASSENGER_PAYMENT_CLEARING", input.bookingId, input.totalMinor), credit("USER_PAYABLE", owner, input.driverShareMinor), credit("COMPANY_COMMISSION", "platform", input.companyShareMinor),
    debit("USER_PAYABLE", owner, input.driverShareMinor), credit("DRIVER_CASH_CLEARING", owner, input.driverShareMinor),
    debit("CASH_COMMISSION_RECEIVABLE", owner, input.companyShareMinor), credit("DRIVER_CASH_CLEARING", owner, input.companyShareMinor)
  ].filter((line) => line.debitMinor + line.creditMinor > 0);
}
export function countyRefundAllocation(totalMinor: number, refundedBeforeMinor: number, amountMinor: number, receivableMinor: bigint) {
  integer(totalMinor, true); integer(refundedBeforeMinor); integer(amountMinor, true);
  if (receivableMinor < 0n) throw new FinancialOperationError(409, "COUNTY_LEDGER_REVIEW_REQUIRED", "County cash balances need review");
  if (refundedBeforeMinor + amountMinor > totalMinor) throw new FinancialOperationError(422, "COUNTY_REFUND_EXCEEDS_RECEIPT", "Refund exceeds recorded cash");
  const companyMinor = calculateSplit(totalMinor - refundedBeforeMinor).companyCommissionMinor - calculateSplit(totalMinor - refundedBeforeMinor - amountMinor).companyCommissionMinor;
  const receivableReleaseMinor = Number(receivableMinor < BigInt(companyMinor) ? receivableMinor : BigInt(companyMinor));
  return { companyMinor, receivableReleaseMinor, reimbursementMinor: companyMinor - receivableReleaseMinor };
}
