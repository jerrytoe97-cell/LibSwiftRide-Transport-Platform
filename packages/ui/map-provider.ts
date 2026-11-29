export function resolveMapProvider(provider: string | undefined, browserKey: string | undefined, mapboxToken?: string): { provider: "google" | "mapbox" | "preview"; googleMapsBrowserKey: string | undefined; mapboxAccessToken?: string } {
  const requested = provider?.trim().toLowerCase() || "preview";
  if (requested === "mapbox" && mapboxToken?.trim()) return { provider: "mapbox", googleMapsBrowserKey: undefined, mapboxAccessToken: mapboxToken.trim() };
  const key = requested === "google" ? browserKey?.trim() : undefined;
  return { provider: requested === "google" && key ? "google" as const : "preview" as const, googleMapsBrowserKey: key || undefined };
}
