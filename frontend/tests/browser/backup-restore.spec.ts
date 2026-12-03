import { expect, test } from "@playwright/test";
import { mockServerApi } from "./server-fixture";

test("restores the confirmed snapshot and reports where the previous data was kept", async ({ page }) => {
  const id = "a".repeat(64);
  const shortId = id.slice(0, 8);
  await mockServerApi(page, {
    "/servers/test": { id: "test", serverType: "VANILLA", edition: "JAVA", enableBackup: true, backupMethod: "restic" },
    "/servers/test/status": { status: "stopped" },
    "/servers/test/backups/snapshots": { success: true, snapshots: [{ id, shortId, time: "", paths: ["/data"], tags: [] }] },
  });
  const methods: string[] = [];
  await page.route(`**/servers/test/backups/snapshots/${id}/restore`, async (route) => {
    methods.push(route.request().method());
    await route.fulfill({ json: { previousData: "mc-data.before-test" } });
  });

  await page.goto("/dashboard/servers/test#backups");
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  const restore = page.getByRole("button", { name: "Restore", exact: true });
  page.once("dialog", (dialog) => dialog.dismiss());
  await restore.click();
  expect(methods).toEqual([]);

  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain(shortId);
    await dialog.accept();
  });
  await restore.click();
  await expect(page.getByText(/Previous data is in mc-data\.before-test/)).toBeVisible();
  expect(methods).toEqual(["POST"]);
});
