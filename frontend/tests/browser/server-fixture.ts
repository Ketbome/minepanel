import type { Page } from "@playwright/test";

export async function mockServerApi(page: Page, responses: Record<string, unknown>) {
  const admin = { username: "admin", role: "ADMIN", userId: 1, access: { permissions: { useConsole: true }, serverAccess: ["test"] } };
  const fixtures: Record<string, unknown> = {
    "/auth/me": admin,
    "/users/one": admin,
    "/servers": [],
    "/servers/test": { id: "test", serverName: "Test", serverType: "VANILLA", edition: "JAVA" },
    "/servers/test/status": { status: "running" },
    ...responses,
  };
  await page.route("https://**/*", (route) => route.abort());
  await page.route("**/__browser_api/**", (route) => {
    const path = new URL(route.request().url()).pathname.slice("/__browser_api".length);
    return path in fixtures ? route.fulfill({ json: fixtures[path] }) : route.fulfill({ status: 404 });
  });
}
