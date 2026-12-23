import type { Page } from "@playwright/test";
import {
  ACCESS_TOKEN,
  E2E_EMAIL,
  E2E_PASSWORD,
  REFRESH_TOKEN,
  SESSION_STORAGE_KEY,
  SUPABASE_ANON_KEY,
  USER_ID,
} from "./support/data";
import { test, expect, signIn } from "./support/fixtures";

/** The fixture account's cash; it must only ever appear because the server returned it for this session. */
const FIXTURE_CASH = "₹10,00,000.00 cash";

/** Every Supabase session key in this page's localStorage. */
function storedSessions(page: Page) {
  return page.evaluate(() =>
    Object.keys(localStorage).filter((key) => key === "supabase.auth.token" || key.endsWith("-auth-token")),
  );
}

async function submitSignIn(page: Page, email: string, password: string) {
  const form = page.getByRole("region", { name: "Account" });
  await form.getByRole("textbox", { name: "Email" }).fill(email);
  await form.getByLabel("Password").fill(password);
  await form.getByRole("button", { name: "Sign in", exact: true }).click();
}

test("sign-in: a correct password stores the session and returns to the page that asked", async ({ page, api }) => {
  await page.goto("/portfolio");
  await page.getByRole("banner").getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/login\?redirect=%2Fportfolio$/);

  await submitSignIn(page, E2E_EMAIL, E2E_PASSWORD);

  await expect(page).toHaveURL(/\/portfolio$/);
  await expect(page.getByText(FIXTURE_CASH, { exact: true })).toBeVisible();
  await expect(page.getByRole("banner").getByRole("button", { name: "Account menu" })).toBeVisible();

  const [grant] = api.authRequests;
  expect(grant?.url.pathname + grant?.url.search).toBe("/auth/v1/token?grant_type=password");
  expect(grant?.headers.apikey).toBe(SUPABASE_ANON_KEY);
  expect(grant?.body).toEqual({ email: E2E_EMAIL, password: E2E_PASSWORD });
  // Stored as supabase-js stores it, so the tRPC and SSE clients use it unchanged.
  const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), SESSION_STORAGE_KEY);
  expect(stored).toMatchObject({ access_token: ACCESS_TOKEN, refresh_token: REFRESH_TOKEN, user: { id: USER_ID, email: E2E_EMAIL } });
  expect(api.trpcCalls("paperTrading.getState").at(-1)?.headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
});

test("sign-in: a wrong password is reported and nothing is stored", async ({ page, api }) => {
  await page.goto("/login");
  await submitSignIn(page, E2E_EMAIL, "not the password");

  await expect(page.getByRole("alert")).toHaveText("Incorrect email or password.");
  await expect(page).toHaveURL(/\/login$/);
  expect(await storedSessions(page)).toEqual([]);
  expect(api.trpcCalls()).toEqual([]);
  // The form is usable again for a second attempt.
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled();
});

async function submitSignUp(page: Page, email: string, password: string) {
  await page.getByRole("button", { name: "Create an account", exact: true }).click();
  const form = page.getByRole("region", { name: "Account" });
  await form.getByRole("textbox", { name: "Email" }).fill(email);
  await form.getByLabel("Password").fill(password);
  await form.getByRole("button", { name: "Create account", exact: true }).click();
}

test("sign-up: a new account is created through the backend and lands signed in where it was going", async ({ page, api }) => {
  await page.goto("/login?redirect=%2Fportfolio");
  await submitSignUp(page, "New.Trader@maet.test", "a-new-password");

  await expect(page).toHaveURL(/\/portfolio$/);
  await expect(page.getByRole("banner").getByRole("button", { name: "Account menu" })).toBeVisible();

  const signup = api.requests.find(({ url }) => url.pathname === "/api/auth/signup");
  expect(signup?.method).toBe("POST");
  expect(signup?.body).toEqual({ email: "New.Trader@maet.test", password: "a-new-password" });
  // The browser never asks GoTrue to sign up (its confirmation mail would not arrive); it signs in.
  expect(api.authRequests.map(({ url }) => url.pathname + url.search)).toEqual(["/auth/v1/token?grant_type=password"]);
  expect(api.authRequests[0]?.body).toEqual({ email: "New.Trader@maet.test", password: "a-new-password" });
  expect(await storedSessions(page)).toEqual([SESSION_STORAGE_KEY]);
});

test("sign-up: an email that already has an account says to sign in instead", async ({ page, api }) => {
  await page.goto("/login");
  await submitSignUp(page, E2E_EMAIL, "a-new-password");

  await expect(page.getByRole("alert")).toHaveText("An account with this email already exists. Sign in instead.");
  await expect(page).toHaveURL(/\/login$/);
  expect(api.authRequests).toEqual([]);
  expect(await storedSessions(page)).toEqual([]);
});

test("sign-out: clears the session, revokes it and drops the account data cached for it", async ({ page, api }) => {
  await signIn(page);
  await page.goto("/portfolio");
  await expect(page.getByText(FIXTURE_CASH, { exact: true })).toBeVisible();

  await page.getByRole("banner").getByRole("button", { name: "Account menu" }).click();
  await expect(page.getByRole("menu")).toContainText(E2E_EMAIL);
  await page.getByRole("menuitem", { name: "Sign out" }).click();

  await expect(page.getByRole("banner").getByRole("link", { name: "Sign in", exact: true })).toBeVisible();
  await expect(page.getByText("Portfolio returns and tax estimates require a signed-in account.")).toBeVisible();
  await expect(page.getByText(FIXTURE_CASH, { exact: true })).toHaveCount(0);
  expect(await storedSessions(page)).toEqual([]);
  await expect.poll(() => api.authRequests.map(({ url }) => url.pathname)).toEqual(["/auth/v1/logout"]);
  expect(api.authRequests[0]?.headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);

  // Signing in again while the backend is down must not resurface the previous session's
  // cached balances: the account is reported unavailable instead.
  api.failProcedure("paperTrading.getState", { code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  await page.getByRole("banner").getByRole("link", { name: "Sign in", exact: true }).click();
  await submitSignIn(page, E2E_EMAIL, E2E_PASSWORD);
  await expect(page).toHaveURL(/\/portfolio$/);
  await expect(page.getByRole("status").filter({ hasText: "Paper account unavailable" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(FIXTURE_CASH, { exact: true })).toHaveCount(0);
});

test("session expiry: an expired access token is refreshed through GoTrue before the API call", async ({ page, api }) => {
  await page.addInitScript(
    ([key, refreshToken, userId]) => {
      localStorage.setItem(
        key,
        JSON.stringify({ access_token: "expired-access-token", refresh_token: refreshToken, expires_at: 1_700_000_000, user: { id: userId } }),
      );
    },
    [SESSION_STORAGE_KEY, REFRESH_TOKEN, USER_ID] as const,
  );
  await page.goto("/portfolio");

  await expect(page.getByText(FIXTURE_CASH, { exact: true })).toBeVisible();
  expect(api.authRequests[0]?.url.search).toBe("?grant_type=refresh_token");
  expect(api.authRequests[0]?.body).toEqual({ refresh_token: REFRESH_TOKEN });
  expect(api.trpcCalls().every(({ headers }) => headers.authorization === `Bearer ${ACCESS_TOKEN}`)).toBe(true);
  const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), SESSION_STORAGE_KEY);
  expect(stored.access_token).toBe(ACCESS_TOKEN);
  expect(stored.expires_at).toBeGreaterThan(Date.now() / 1000);
});

test("session expiry: a revoked refresh token signs the browser out and says the session expired", async ({ page, api }) => {
  api.validRefreshTokens.clear();
  await page.addInitScript(
    ([key, refreshToken]) => {
      localStorage.setItem(key, JSON.stringify({ access_token: "expired-access-token", refresh_token: refreshToken, expires_at: 1_700_000_000 }));
    },
    [SESSION_STORAGE_KEY, REFRESH_TOKEN] as const,
  );
  await page.goto("/portfolio");

  // The server render is signed out anyway; wait for the browser to try the refresh and drop the session.
  await expect.poll(() => api.authRequests.map(({ url }) => url.pathname + url.search)).toEqual(["/auth/v1/token?grant_type=refresh_token"]);
  await expect.poll(() => storedSessions(page)).toEqual([]);
  await expect(page.getByText("Portfolio returns and tax estimates require a signed-in account.")).toBeVisible();
  await expect(page.getByRole("banner").getByRole("link", { name: "Sign in", exact: true })).toBeVisible();
  // No API call carried the dead token.
  expect(api.trpcCalls().some(({ headers }) => headers.authorization?.includes("expired-access-token"))).toBe(false);

  await page.getByRole("banner").getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your session expired. Sign in again to continue." })).toBeVisible();
});

test("email link: landing with the session in the fragment signs in and leaves a clean URL", async ({ page, api }) => {
  const fragment = new URLSearchParams({
    access_token: ACCESS_TOKEN,
    refresh_token: REFRESH_TOKEN,
    expires_in: "3600",
    token_type: "bearer",
    type: "signup",
  });
  await page.goto(`/#${fragment}`);

  await expect.poll(() => storedSessions(page)).toEqual([SESSION_STORAGE_KEY]);
  await expect(page).toHaveURL(/\/$/);
  expect(await page.evaluate(() => window.location.hash)).toBe("");
  // GoTrue vouched for the token before it was stored.
  expect(api.authRequests.map(({ url }) => url.pathname)).toEqual(["/auth/v1/user"]);
  expect(api.authRequests[0]?.headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
  const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), SESSION_STORAGE_KEY);
  expect(stored).toMatchObject({ access_token: ACCESS_TOKEN, refresh_token: REFRESH_TOKEN, user: { id: USER_ID, email: E2E_EMAIL } });

  // Signed in for the app: the portfolio loads the account.
  await page.goto("/portfolio");
  await expect(page.getByText(FIXTURE_CASH, { exact: true })).toBeVisible();
  // The history entry the link created no longer carries the tokens.
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  expect(await page.evaluate(() => window.location.href)).not.toContain("access_token");
});

test("email link: an expired link lands on /login with the reason and no tokens in the URL", async ({ page, api }) => {
  await page.goto("/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired");

  await expect(page).toHaveURL(/\/login\?authError=/);
  await expect(page.getByRole("alert")).toHaveText(
    "This email link is invalid or has expired. Sign in, or sign up again to get a new link.",
  );
  expect(await page.evaluate(() => window.location.hash)).toBe("");
  expect(api.authRequests).toEqual([]);
  expect(await storedSessions(page)).toEqual([]);
});

test("email link: a token GoTrue does not recognise is not stored", async ({ page, api }) => {
  await page.goto("/#access_token=forged-token&refresh_token=forged-refresh&expires_in=3600&type=signup");

  await expect(page).toHaveURL(/\/login\?authError=/);
  await expect(page.getByRole("alert")).toHaveText("This sign-in link is no longer valid. Sign in with your email and password.");
  expect(api.authRequests.map(({ url }) => url.pathname)).toEqual(["/auth/v1/user"]);
  expect(await storedSessions(page)).toEqual([]);
  expect(await page.evaluate(() => window.location.href)).not.toContain("forged");
});

test("email link: free text in the URL is never shown as the sign-in error", async ({ page }) => {
  await page.goto(`/login?authError=${encodeURIComponent("Your account is locked. Call +1-555-0100 to restore it.")}`);
  await expect(page.getByRole("alert")).toHaveText(
    "This sign-in link could not be used. Sign in with your email and password, or request a new link.",
  );

  await page.goto("/#error=server_error&error_description=Your+account+is+locked.+Call+%2B1-555-0100");
  await expect(page).toHaveURL(/\/login\?authError=server_error$/);
  await expect(page.getByRole("alert")).toHaveText("The sign-in service could not complete this link. Try again later.");
  await expect(page.getByText("+1-555-0100")).toHaveCount(0);
});

test("email link: a link for another account does not replace the signed-in session", async ({ page, api }) => {
  const other = { access_token: "other-access-token", refresh_token: "other-refresh", token_type: "bearer", expires_at: 4_102_444_800, user: { id: "other-user", email: "other@maet.test" } };
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [SESSION_STORAGE_KEY, JSON.stringify(other)] as const);
  const fragment = new URLSearchParams({ access_token: ACCESS_TOKEN, refresh_token: REFRESH_TOKEN, expires_in: "3600", token_type: "bearer", type: "magiclink" });
  await page.goto(`/login#${fragment}`);

  await expect(page).toHaveURL(/\/login\?authError=other_account$/);
  await expect(page.getByRole("alert")).toHaveText("You're signed in as other@maet.test. Sign out first to use a link for a different account.");
  expect(api.authRequests.map(({ url }) => url.pathname)).toEqual(["/auth/v1/user"]);
  const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), SESSION_STORAGE_KEY);
  expect(stored).toMatchObject({ access_token: "other-access-token", user: { id: "other-user" } });
  expect(await page.evaluate(() => window.location.href)).not.toContain("access_token");
});

test("password reset: ?setPassword=1 without a reset link goes to the signed-in destination", async ({ page }) => {
  await signIn(page);
  await page.goto("/login?setPassword=1");

  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { name: "Set a new password" })).toHaveCount(0);
});

test("password reset: 'Forgot password?' emails a link without revealing whether the account exists", async ({ page, api }) => {
  await page.goto("/login");
  const form = page.getByRole("region", { name: "Account" });
  await form.getByRole("button", { name: "Forgot password?" }).click();
  await expect(form.getByRole("heading", { name: "Reset your password" })).toBeVisible();

  await form.getByRole("textbox", { name: "Email" }).fill("someone@example.com");
  await form.getByRole("button", { name: "Send reset link" }).click();

  await expect(form.getByRole("status")).toContainText("If someone@example.com has an account, we sent it a link");
  const recover = api.authRequests.find(({ url }) => url.pathname === "/auth/v1/recover");
  expect(recover?.body).toEqual({ email: "someone@example.com" });
  expect(recover?.url.searchParams.get("redirect_to")).toMatch(/\/login$/);
  await form.getByRole("button", { name: "Back to sign in" }).click();
  await expect(form.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("password reset: the emailed link asks for a new password and saves it", async ({ page, api }) => {
  const fragment = new URLSearchParams({ access_token: ACCESS_TOKEN, refresh_token: REFRESH_TOKEN, expires_in: "3600", token_type: "bearer", type: "recovery" });
  await page.goto(`/login#${fragment}`);

  const form = page.getByRole("region", { name: "Account" });
  await expect(form.getByRole("heading", { name: "Set a new password" })).toBeVisible();
  expect(await page.evaluate(() => window.location.href)).not.toContain("access_token");

  await form.getByLabel("New password", { exact: true }).fill("a-new-passw0rd");
  await form.getByLabel("Confirm new password").fill("something-else");
  await form.getByRole("button", { name: "Save new password" }).click();
  await expect(form.getByRole("alert")).toHaveText("The two passwords do not match.");

  await form.getByLabel("New password", { exact: true }).fill(E2E_PASSWORD);
  await form.getByLabel("Confirm new password").fill(E2E_PASSWORD);
  await form.getByRole("button", { name: "Save new password" }).click();
  await expect(form.getByRole("alert")).toHaveText("Choose a password different from your current one.");

  await form.getByLabel("New password", { exact: true }).fill("a-new-passw0rd");
  await form.getByLabel("Confirm new password").fill("a-new-passw0rd");
  await form.getByRole("button", { name: "Save new password" }).click();
  await expect(form.getByRole("heading", { name: "Password updated" })).toBeVisible();
  const update = api.authRequests.filter(({ method, url }) => method === "PUT" && url.pathname === "/auth/v1/user").at(-1);
  expect(update?.body).toEqual({ password: "a-new-passw0rd" });
  expect(update?.headers.authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
});
