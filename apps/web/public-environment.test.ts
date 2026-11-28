import { describe, expect, it } from "vitest";
import { validatePublicEnvironment } from "./public-environment.js";
const release = {
  VITE_SITE_URL: "https://www.libswiftride.com", VITE_API_URL: "https://api.libswiftride.com/api/v1",
  VITE_WS_URL: "wss://api.libswiftride.com/ws", VITE_PASSENGER_APP_URL: "https://passenger.libswiftride.com",
  VITE_DRIVER_APP_URL: "https://driver.libswiftride.com", VITE_BUSINESS_APP_URL: "https://business.libswiftride.com",
  VITE_DEMO_MODE: "false", VITE_COMPANY_PHONE: "0779614995"
};
describe("public release configuration", () => {
  it("accepts complete secure configuration without requiring an email address", () => { expect(() => validatePublicEnvironment(release)).not.toThrow(); });
  it.each(["http://api.libswiftride.com/api/v1", "https://localhost/api/v1", "https://127.0.0.1/api/v1", "https://192.168.1.2/api/v1", "https://[::1]/api/v1", "https://api.example.com/api/v1", "https://api.test/api/v1", "https://test.trycloudflare.com/api/v1", "https://user:private-password@api.libswiftride.com/api/v1", "https://api.libswiftride.com/api/v1?token=private-token", "https://api.libswiftride.com/wrong"]) ("rejects unsuitable API endpoints without echoing their value", (url) => {
    expect(() => validatePublicEnvironment({ ...release, VITE_API_URL: url })).toThrow("Public build requires a permanent secure URL for VITE_API_URL.");
  });
  it("rejects demo mode, insecure sockets and missing production origin", () => {
    expect(() => validatePublicEnvironment({ ...release, VITE_DEMO_MODE: "true" })).toThrow("VITE_DEMO_MODE=false");
    expect(() => validatePublicEnvironment({ ...release, VITE_WS_URL: "ws://api.libswiftride.com/ws" })).toThrow("VITE_WS_URL");
    expect(() => validatePublicEnvironment({ ...release, VITE_SITE_URL: "" })).toThrow("VITE_SITE_URL");
  });
});
