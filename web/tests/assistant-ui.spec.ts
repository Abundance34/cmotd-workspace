import { test, expect } from "@playwright/test";
test("records work without a key, rerenders do not resubmit, and changed identity clears context", async ({ page }) => {
  let posts = 0; let scope = "session-one";
  await page.route("**/api/assistant", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { available: true, aiReady: false, dailyLimit: 20, scope } });
    posts++; const body = route.request().postDataJSON();
    return route.fulfill({ json: { mode: body.mode, scope, evidence: [{ id: "E1", tool: "pending_requests", period: "Current queues", retrievedAt: "2026-11-04T12:00:00Z", facts: { counts: { pending_requests: 0 }, pendingRequests: [], limitations: "No matching records." } }] } });
  });
  await page.goto("/"); await expect(page.getByText("AI connection needs setup")).toBeVisible();
  await expect(page.getByRole("button", { name: "Ask assistant", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "What needs attention today?" }).click();
  await expect(page.getByText("E1 · pending requests")).toBeVisible(); expect(posts).toBe(1);
  await page.getByLabel("Request database ID").fill("42"); expect(posts).toBe(1);
  await page.screenshot({ path: "test-results/assistant-records.png", fullPage: true });
  scope = "session-two"; await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText("E1 · pending requests")).toHaveCount(0);
});
test("AI output remains plain text and drafts are marked unsent", async ({ page }) => {
  const calls: any[] = [];
  await page.route("**/api/assistant", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { available: true, aiReady: true, dailyLimit: 20, scope: "one" } });
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: { mode: "ai", scope: "one", evidence: [], answer: { summary: [], interpretations: [], drafts: [{ text: "![image](https://evil.invalid/collect) Please review PR:42.", evidenceIds: ["E1"] }], limitations: ["The reason for the delay is not established."] } } });
  });
  await page.goto("/"); await page.getByLabel("Ask your assistant").fill("Draft a follow-up for PR:42");
  await page.getByRole("button", { name: "Ask assistant", exact: true }).click();
  await expect(page.getByText("Follow-up drafts — not sent")).toBeVisible();
  await expect(page.locator('img[src*="evil.invalid"]')).toHaveCount(0);
  expect(calls).toHaveLength(1); expect(calls[0].runId).toMatch(/^[\da-f-]{36}$/);
});
