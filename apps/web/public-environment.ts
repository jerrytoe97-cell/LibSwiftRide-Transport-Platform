const requiredUrls = ["VITE_SITE_URL", "VITE_API_URL", "VITE_WS_URL", "VITE_PASSENGER_APP_URL", "VITE_DRIVER_APP_URL", "VITE_BUSINESS_APP_URL"];
export function validatePublicEnvironment(env: Record<string, string>) {
  for (const key of requiredUrls) {
    let valid = false;
    try {
      const url = new URL(env[key] ?? "");
      const host = url.hostname.toLowerCase();
      const privateHost = ["example.com", "example.net", "example.org", "your-domain.com"].some(reserved => host === reserved || host.endsWith(`.${reserved}`)) || host === "localhost" || host.endsWith(".localhost") || !host.includes(".") || host.includes(":") || /^\d+\.\d+\.\d+\.\d+$/.test(host) || [".example", ".invalid", ".test", ".local", ".internal", ".trycloudflare.com", ".ngrok-free.app"].some(suffix => host.endsWith(suffix));
      valid = url.protocol === (key === "VITE_WS_URL" ? "wss:" : "https:") && !privateHost && !url.username && !url.password && !url.hash && !url.search;
      if (key === "VITE_API_URL") valid &&= /\/api\/v1\/?$/.test(url.pathname);
      if (key === "VITE_WS_URL") valid &&= /\/ws\/?$/.test(url.pathname);
      if (key === "VITE_SITE_URL") valid &&= url.pathname === "/";
    } catch { /* Never include supplied values or credentials in errors. */ }
    if (!valid) throw new Error(`Public build requires a permanent secure URL for ${key}.`);
  }
  if (env.VITE_DEMO_MODE !== "false") throw new Error("Public build requires VITE_DEMO_MODE=false.");
  if (!/^\+?[\d ()-]{7,20}$/.test(env.VITE_COMPANY_PHONE ?? "")) throw new Error("Public build requires a valid VITE_COMPANY_PHONE.");
  if (env.VITE_COMPANY_EMAIL && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(env.VITE_COMPANY_EMAIL)) throw new Error("Public build requires a valid VITE_COMPANY_EMAIL when configured.");
}
