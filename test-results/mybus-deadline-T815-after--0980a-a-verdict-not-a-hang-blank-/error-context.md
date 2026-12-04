# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: mybus-deadline.spec.js >> T815: after-service deadline yields a verdict (not a hang/blank)
- Location: e2e\mybus-deadline.spec.js:67:1

# Error details

```
Error: expect(locator).not.toContainText(expected) failed

Locator: locator('#verdict .v')
Expected substring: not "Enter a deadline"
Received string: "Enter a deadline to get a verdict"
Timeout: 30000ms

Call log:
  - Expect "not toContainText" locator('#verdict .v') with timeout 30000ms
  - waiting for locator('#verdict .v')
    63 × locator resolved to <div class="v">Enter a deadline to get a verdict</div>
       - unexpected value "Enter a deadline to get a verdict"

```

```yaml
- text: Enter a deadline to get a verdict
```

# Test source

```ts
  1  | // Bas Hantu — My Bus deadline bug regression test (browser, mobile).
  2  | //
  3  | // The bug: entering a PAST time (e.g. 11:30 when it's already evening)
  4  | // wrapped +24h inside the API and produced a confident "Wait" verdict
  5  | // for a deadline the rider can no longer meet. This test drives the
  6  | // exact UI flow: My Bus tab -> deadline -> Check, on both T815 and
  7  | // T789, and asserts a verdict or clear message ALWAYS appears —
  8  | // and never a green Wait for a past deadline.
  9  | //
  10 | // Run: npx playwright test   (local dev server) or
  11 | //      BASE_URL=https://bashantu-recorder... npx playwright test
  12 | import { test, expect } from "@playwright/test";
  13 | 
  14 | const PAST_TIME = "11:30"; // past for any afternoon/evening MYT run
  15 | const FUTURE_TIME = "23:30"; // later today, within service
  16 | const AFTER_SERVICE = "23:59"; // after the last T815 departure
  17 | 
  18 | async function openMyBus(page) {
  19 |   await page.goto("/");
  20 |   await page.getByRole("button", { name: "My Bus" }).click();
  21 |   // wait for the verdict card to appear (initial load)
  22 |   await expect(page.locator("#verdict")).toBeVisible({ timeout: 30_000 });
  23 | }
  24 | 
  25 | async function setDeadlineAndCheck(page, time) {
  26 |   const input = page.locator("#deadline");
  27 |   await input.fill(time);
  28 |   await page.locator("#go").click();
  29 |   // verdict card must settle: a verdict, a clear message, or an honest
  30 |   // error state (e.g. timetable-not-loaded on a fresh local D1) —
  31 |   // never blank, never stuck on the idle prompt, never a hang.
> 32 |   await expect(page.locator("#verdict .v")).not.toContainText("Enter a deadline", {
     |                                                 ^ Error: expect(locator).not.toContainText(expected) failed
  33 |     timeout: 30_000,
  34 |   });
  35 |   await expect(page.locator("#verdict .v")).not.toBeEmpty();
  36 | }
  37 | 
  38 | for (const routeKey of ["T815", "T789"]) {
  39 |   test(`${routeKey}: past deadline never yields a Wait verdict`, async ({ page }) => {
  40 |     await openMyBus(page);
  41 |     if (routeKey !== "T815") {
  42 |       await page.getByRole("button", { name: routeKey, exact: true }).click();
  43 |       await expect(page.locator("#verdict")).toBeVisible({ timeout: 30_000 });
  44 |     }
  45 |     await setDeadlineAndCheck(page, PAST_TIME);
  46 |     const verdict = await page.locator("#verdict .v").textContent();
  47 |     // the core regression: a past deadline must NOT produce "Wait"
  48 |     expect(verdict.trim()).not.toBe("Wait");
  49 |     // and it must be a clear message, not empty
  50 |     expect(verdict.trim().length).toBeGreaterThan(0);
  51 |   });
  52 | 
  53 |   test(`${routeKey}: future deadline always yields a verdict or clear message`, async ({ page }) => {
  54 |     await openMyBus(page);
  55 |     if (routeKey !== "T815") {
  56 |       await page.getByRole("button", { name: routeKey, exact: true }).click();
  57 |       await expect(page.locator("#verdict")).toBeVisible({ timeout: 30_000 });
  58 |     }
  59 |     await setDeadlineAndCheck(page, FUTURE_TIME);
  60 |     const verdict = await page.locator("#verdict .v").textContent();
  61 |     const reason = await page.locator("#verdict .r").textContent();
  62 |     // either a real verdict with reason, or an honest error message
  63 |     expect(verdict.trim().length + reason.trim().length).toBeGreaterThan(0);
  64 |   });
  65 | }
  66 | 
  67 | test("T815: after-service deadline yields a verdict (not a hang/blank)", async ({ page }) => {
  68 |   await openMyBus(page);
  69 |   await setDeadlineAndCheck(page, AFTER_SERVICE);
  70 |   const verdict = await page.locator("#verdict .v").textContent();
  71 |   expect(verdict.trim().length).toBeGreaterThan(0);
  72 | });
  73 | 
  74 | test("T815: no console errors during the deadline flow", async ({ page }) => {
  75 |   const errors = [];
  76 |   page.on("console", (msg) => {
  77 |     if (msg.type() === "error") errors.push(msg.text());
  78 |   });
  79 |   await openMyBus(page);
  80 |   await setDeadlineAndCheck(page, FUTURE_TIME);
  81 |   expect(errors).toEqual([]);
  82 | });
  83 | 
```