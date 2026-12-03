import { expect, test } from "@playwright/test";
import { mockServerApi } from "./server-fixture";

const stats = { playTimeTicks: 0, deaths: 0, mobKills: 0, playerKills: 0, distanceCm: 0, blocksMined: 0 };
const players = [
  { name: "Alex", uuid: "00000000-0000-4000-8000-000000000001" },
  { name: "Steve", uuid: "00000000-0000-4000-8000-000000000002" },
].map((player) => ({
  ...player, stats, whitelisted: false, op: false, banned: false, opLevel: null, lastSeen: null, advancements: 0,
}));
const [alex, steve] = players;
const profile = (player: typeof alex) => ({
  ...player, statsByCategory: {}, advancementList: [], inventory: [], armor: [], offhand: null, enderChest: [],
  position: null, spawn: null, vitals: null, effects: [], textureVersion: null,
});

test.beforeEach(async ({ page }) => {
  await mockServerApi(page, {
    "/servers/test/players/online": { online: 2, max: 20, players: ["Alex", "Steve"], supportsRcon: true },
    "/players/test": players,
    [`/players/test/${alex.uuid}`]: profile(alex),
    [`/players/test/${steve.uuid}`]: profile(steve),
  });
});

test("moderation targets the selected player when an earlier profile response arrives last", async ({ page }) => {
  const delayed = Promise.withResolvers<void>();
  const commands: string[] = [];
  await page.route(`**/players/test/${alex.uuid}`, async (route) => {
    await delayed.promise;
    await route.fulfill({ json: profile(alex) });
  });
  await page.route("**/servers/test/command", async (route) => {
    commands.push(route.request().postDataJSON().command);
    await route.fulfill({ json: { success: true, output: "OK" } });
  });
  await page.goto("/dashboard/servers/test");
  await page.getByRole("navigation").getByRole("button", { name: "Players", exact: true }).click();
  const alexRequest = page.waitForRequest((req) => req.url().endsWith(alex.uuid));
  await page.getByRole("button", { name: /Alex/ }).click();
  await alexRequest;
  await page.getByRole("button", { name: /Steve/ }).click();
  await expect(page.getByText(steve.uuid, { exact: true })).toBeVisible();

  const delivered = page.waitForEvent("requestfinished", (req) => req.url().endsWith(alex.uuid));
  delayed.resolve();
  await delivered;
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

  await expect(page.getByText(steve.uuid, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "More actions Steve" }).click();
  await page.getByRole("menuitem", { name: "Ban", exact: true }).click();
  await expect.poll(() => commands).toEqual(["ban Steve"]);
});

test("saved players remain available when the live roster request fails", async ({ page }) => {
  await page.route("**/servers/test/players/online", (route) => route.fulfill({ status: 503 }));
  await page.goto("/dashboard/servers/test");
  await page.getByRole("navigation").getByRole("button", { name: "Players", exact: true }).click();
  await page.getByRole("button", { name: /Steve/ }).click();
  await expect(page.getByText(steve.uuid, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Online (Unknown)" })).toBeVisible();
});
