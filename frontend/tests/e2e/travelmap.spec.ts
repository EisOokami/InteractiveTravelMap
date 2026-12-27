import { expect, test } from "@playwright/test";

test.describe("InteractiveTravelMap E2E smoke & auth flows", () => {
    test("renders home page and navigates to map view", async ({ page }) => {
        const homeResponse = await page.goto("/");

        expect(homeResponse?.status()).toBeLessThan(500);
        await expect(page.locator("body")).toBeVisible();

        const mapResponse = await page.goto("/map");

        expect(mapResponse?.status()).toBeLessThan(500);
        await expect(page.locator("body")).toBeVisible();
    });

    test("renders signIn, signUp, and forgotPassword forms", async ({
        page,
    }) => {
        await page.goto("/signIn");

        await expect(
            page.locator("input[type='email'], input[name='email']").first(),
        ).toBeVisible();
        await expect(
            page.locator("input[type='password']").first(),
        ).toBeVisible();

        await page.goto("/signUp");

        await expect(
            page.locator("input[type='email'], input[name='email']").first(),
        ).toBeVisible();

        await page.goto("/forgotPassword");

        await expect(
            page.locator("input[type='email'], input[name='email']").first(),
        ).toBeVisible();
    });

    test("renders legal pages /privacy and /terms cleanly", async ({
        page,
    }) => {
        const privacyResponse = await page.goto("/privacy");

        expect(privacyResponse?.status()).toBe(200);
        await expect(page.locator("body")).toContainText(/privacy|prywatno/i);

        const termsResponse = await page.goto("/terms");

        expect(termsResponse?.status()).toBe(200);
        await expect(page.locator("body")).toContainText(/terms|regulamin/i);
    });

    test("handles forgotPassword unknown email with generic success feedback", async ({
        page,
    }) => {
        await page.goto("/forgotPassword");

        const emailInput = page
            .locator("input[type='email'], input[name='email']")
            .first();

        await emailInput.fill("nonexistent-e2e@example.test");
        await page.locator("button[type='submit']").first().click();
        await page.waitForTimeout(500);

        await expect(page.locator("body")).not.toContainText(/Invalid email/i);
    });
});
