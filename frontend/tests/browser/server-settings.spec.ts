import { expect, test } from "@playwright/test";
import { mockServerApi } from "./server-fixture";

test("saves edited settings, shows the assigned port and retains edits made during a save", async ({ page }) => {
  const original = { id: "test", serverType: "VANILLA", edition: "JAVA", serverName: "Original", port: "25565", minecraftVersion: "1.20.4", dockerImage: "latest", rconPassword: "fixture" };
  await mockServerApi(page, { "/servers/test": original, "/servers/test/status": { status: "stopped" } });
  const persisted = { ...original };
  const submitted: Record<string, unknown>[] = [];
  const firstResponse = Promise.withResolvers<void>();
  await page.route("**/__browser_api/servers/test", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    const patch = route.request().postDataJSON();
    submitted.push(patch);
    if (submitted.length === 1) await firstResponse.promise;
    // Another admin renamed the server, and the requested port was already occupied.
    Object.assign(persisted, patch, { port: "25571", serverName: "Remote rename" });
    await route.fulfill({ json: persisted });
  });

  await page.goto("/dashboard/servers/test");
  const nav = page.getByRole("navigation");
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  await nav.getByRole("button", { name: "Network", exact: true }).click();
  const port = page.locator("#serverPort");
  await port.fill("25570");
  const save = page.getByRole("button", { name: "Save Changes", exact: true });
  await save.click();
  await expect.poll(() => submitted).toEqual([{ port: "25570", dockerImage: "java17" }]);

  await nav.getByRole("button", { name: "Game", exact: true }).click();
  await page.locator("#motd").fill("Typed during save");
  firstResponse.resolve();
  await expect(page.locator("#serverName")).toHaveValue("Remote rename");
  await expect(page.locator("#motd")).toHaveValue("Typed during save");
  await nav.getByRole("button", { name: "Network", exact: true }).click();
  await expect(port).toHaveValue("25571");
  await save.click();
  await expect.poll(() => submitted).toEqual([{ port: "25570", dockerImage: "java17" }, { motd: "Typed during save" }]);
  await expect(save).toBeHidden();
});

test("saving ordinary settings preserves the stored image without version permission", async ({ page }) => {
  const original = { id: "test", serverType: "VANILLA", edition: "JAVA", minecraftVersion: "1.20.4", dockerImage: "latest" };
  const user = { username: "operator", role: "USER", userId: 2, access: { permissions: { changeServerVersion: false }, serverAccess: ["test"] } };
  await mockServerApi(page, { "/auth/me": user, "/users/one": user, "/servers/test": original, "/servers/test/status": { status: "stopped" } });
  await page.route("**/__browser_api/servers/test", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    await route.fulfill({ json: { ...original, ...route.request().postDataJSON() } });
  });
  await page.goto("/dashboard/servers/test");
  await page.getByRole("navigation").getByRole("button", { name: "Game", exact: true }).click();
  await page.locator("#motd").fill("Hello players");
  const request = page.waitForRequest((req) => req.method() === "PUT" && req.url().endsWith("/servers/test"));
  await page.getByRole("button", { name: "Save Changes", exact: true }).click();
  expect((await request).postDataJSON()).toEqual({ motd: "Hello players" });
});
