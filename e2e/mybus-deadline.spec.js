// Bas Hantu — My Bus deadline bug regression test (browser, mobile).
//
// The bug: entering a PAST time (e.g. 11:30 when it's already evening)
// wrapped +24h inside the API and produced a confident "Wait" verdict
// for a deadline the rider can no longer meet. This test drives the
// exact UI flow: My Bus tab -> deadline -> Check, on both T815 and
// T789, and asserts a verdict or clear message ALWAYS appears —
// and never a green Wait for a past deadline.
//
// Run: npx playwright test   (local dev server) or
//      BASE_URL=https://bashantu-recorder... npx playwright test
import { test, expect } from "@playwright/test";

const PAST_TIME = "11:30"; // past for any afternoon/evening MYT run
const FUTURE_TIME = "23:30"; // later today, within service
const AFTER_SERVICE = "23:59"; // after the last T815 departure

async function openMyBus(page) {
  await page.goto("/");
  await page.getByRole("button", { name: "My Bus" }).click();
  // wait for the verdict card to appear (initial load)
  await expect(page.locator("#verdict")).toBeVisible({ timeout: 30_000 });
}

async function setDeadlineAndCheck(page, time) {
  const input = page.locator("#deadline");
  await input.fill(time);
  await page.locator("#go").click();
  // verdict card must settle: a verdict, a clear message, or an honest
  // error state (e.g. timetable-not-loaded on a fresh local D1) —
  // never blank, never stuck on the idle prompt, never a hang.
  await expect(page.locator("#verdict .v")).not.toContainText("Enter a deadline", {
    timeout: 30_000,
  });
  await expect(page.locator("#verdict .v")).not.toBeEmpty();
}

for (const routeKey of ["T815", "T789"]) {
  test(`${routeKey}: past deadline never yields a Wait verdict`, async ({ page }) => {
    await openMyBus(page);
    if (routeKey !== "T815") {
      await page.getByRole("button", { name: routeKey, exact: true }).click();
      await expect(page.locator("#verdict")).toBeVisible({ timeout: 30_000 });
    }
    await setDeadlineAndCheck(page, PAST_TIME);
    const verdict = await page.locator("#verdict .v").textContent();
    // the core regression: a past deadline must NOT produce "Wait"
    expect(verdict.trim()).not.toBe("Wait");
    // and it must be a clear message, not empty
    expect(verdict.trim().length).toBeGreaterThan(0);
  });

  test(`${routeKey}: future deadline always yields a verdict or clear message`, async ({ page }) => {
    await openMyBus(page);
    if (routeKey !== "T815") {
      await page.getByRole("button", { name: routeKey, exact: true }).click();
      await expect(page.locator("#verdict")).toBeVisible({ timeout: 30_000 });
    }
    await setDeadlineAndCheck(page, FUTURE_TIME);
    const verdict = await page.locator("#verdict .v").textContent();
    const reason = await page.locator("#verdict .r").textContent();
    // either a real verdict with reason, or an honest error message
    expect(verdict.trim().length + reason.trim().length).toBeGreaterThan(0);
  });
}

test("T815: after-service deadline yields a verdict (not a hang/blank)", async ({ page }) => {
  await openMyBus(page);
  await setDeadlineAndCheck(page, AFTER_SERVICE);
  const verdict = await page.locator("#verdict .v").textContent();
  expect(verdict.trim().length).toBeGreaterThan(0);
});

test("T815: no console errors during the deadline flow", async ({ page }) => {
  const errors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  await openMyBus(page);
  await setDeadlineAndCheck(page, FUTURE_TIME);
  expect(errors).toEqual([]);
});
