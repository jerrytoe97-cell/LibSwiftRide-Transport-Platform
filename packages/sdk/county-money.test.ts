import { describe, expect, it } from "vitest";
import { countyMoneyMinor } from "./county-travel.js";
describe("county report amounts", () => {
  it("preserves cents beyond the safe integer range", () => expect(countyMoneyMinor("9007199254740993", "LRD")).toBe("LRD 90,071,992,547,409.93"));
  it("keeps negative refund periods and currency explicit", () => { expect(countyMoneyMinor("-1", "USD")).toBe("USD -0.01"); expect(countyMoneyMinor("0", "LRD")).toBe("LRD 0.00"); });
  it("rejects non-integer server amounts", () => expect(() => countyMoneyMinor("1.25", "USD")).toThrow());
});
