import { test, expect } from "@playwright/test";

test("operator can select, acknowledge, escalate, contact and resolve a report", async ({ page, context }) => {
  const incident = { id: "00000000-0000-4000-8000-000000000001", category: "OTHER", status: "OPEN", note: "Fictional incident report", createdAt: "2026-09-05T10:00:00Z", acknowledgedAt: null as string | null, resolvedAt: null as string | null, ride: { id: "fictional-ride", status: "IN_PROGRESS", pickupAddress: "Fictional A", destinationAddress: "Fictional B" } };
  const requests: string[] = [];
  await page.addInitScript(() => localStorage.setItem("lsr_access_token", "fictional-test-token"));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") return route.abort();
    if (!url.pathname.startsWith("/api/v1")) return route.continue();
    requests.push(`${route.request().method()} ${url.pathname}`);
    if (url.pathname.endsWith("/safety/incidents")) return route.fulfill({ json: { data: [incident] } });
    if (url.pathname.endsWith("/contact")) return route.fulfill({ json: { data: { firstName: "Fictional", lastName: "Passenger", phone: "+231770000000" } } });
    if (url.pathname.endsWith("/escalate")) return route.fulfill({ json: { data: { alreadyQueued: false } } });
    if (route.request().method() === "PATCH") {
      incident.status = route.request().postDataJSON().status;
      if (incident.status === "ACKNOWLEDGED") incident.acknowledgedAt = "2026-09-05T10:01:00Z";
      else incident.resolvedAt = "2026-09-05T10:02:00Z";
      return route.fulfill({ json: { data: incident } });
    }
    return route.fulfill({ json: { data: [] } });
  });
  await page.goto("/");
  await page.getByRole("combobox", { name: "Safety incident", exact: true }).selectOption(incident.id);
  await expect(page.getByText("Fictional incident report")).toBeVisible();
  await expect(page.getByRole("button", { name: "Resolve incident", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Acknowledge incident", exact: true }).click();
  await expect(page.getByText("Incident acknowledged.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Escalate incident", exact: true }).click();
  await expect(page.getByText(/Escalation queued for/)).toBeVisible();
  await page.getByRole("button", { name: "Contact passenger", exact: true }).click();
  await expect(page.getByRole("link", { name: /Call passenger/ })).toHaveAttribute("href", "tel:+231770000000");
  await context.setOffline(true);
  await expect(page.getByRole("button", { name: "Resolve incident", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Contact driver", exact: true })).toBeDisabled();
  await context.setOffline(false);
  await expect(page.getByRole("button", { name: "Resolve incident", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Resolve incident", exact: true }).click();
  await expect(page.getByText("Incident resolved.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Escalate incident", exact: true })).toBeDisabled();
  expect(requests.filter((entry) => entry.endsWith("/escalate"))).toHaveLength(1);
  await page.getByRole("combobox", { name: "Safety incident", exact: true }).selectOption("");
  await expect(page.getByRole("link", { name: /Call passenger/ })).toHaveCount(0);
});

test("incident request failures remain visible and offline actions are disabled", async ({ page, context }) => {
  await page.addInitScript(() => localStorage.setItem("lsr_access_token", "fictional-test-token"));
  await page.route("**/api/v1/**", (route) => route.request().url().endsWith("/safety/incidents")
    ? route.fulfill({ status: 503, json: { error: { message: "Safety service unavailable" } } })
    : route.fulfill({ json: { data: [] } }));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("Incident refresh failed");
  await context.setOffline(true);
  await expect(page.getByText("Offline. Reconnect before taking an action.")).toBeVisible();
});
