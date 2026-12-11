// Run against an isolated lobby. Exercise icon → hall → AI match in the same tab.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const baseURL = process.env.LOBBY_URL ?? "http://127.0.0.1:4317";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ baseURL });
  await page.context().addCookies([{ name: "clash_account", value: "guest", url: baseURL }]);
  const catalog = await (await page.request.get("/api/battle/catalog")).json();
  const common = catalog.startup.models.map(name =>
    "/play/media/models/" + name + ".glb?v=" + catalog.startup.assetVersion);
  const files = [];
  page.on("request", request => {
    const { pathname, search } = new URL(request.url());
    if (pathname.startsWith("/play/media/")) files.push(pathname + search);
  });
  await page.goto("/play/");
  await page.getByRole("heading", { name: "对战大厅" }).waitFor();
  const hallMs = await page.evaluate(() => Math.round(performance.now()));
  assert.deepEqual(files.filter(path => path.includes("/models/")).sort(), [...common].sort());
  assert.ok(!files.some(path => /\/media\/(audio|vfx)\//.test(path)));
  files.length = 0;

  await page.getByRole("button", { name: "对战电脑玩家" }).click();
  await page.getByRole("button", { name: "进入备战" }).click();
  const start = page.getByRole("button", { name: "开始游戏" });
  await start.evaluate(button => button.addEventListener("click", () => {
    performance.mark("start-game-click");
  }, { once: true }));
  await start.click();
  await page.waitForSelector(".battle-hand button:enabled");
  const matchMs = await page.evaluate(() =>
    Math.round(performance.measure("start-to-hand", "start-game-click").duration));
  assert.deepEqual(files.filter(path => common.includes(path)), []);
  assert.ok(files.some(path => path.includes("/vfx/")));
  assert.ok(files.some(path => path.includes("/audio/")));
  console.log({ publicModels: common.length, hallMs, startToHandMs: matchMs });
  await page.close();

  const mobile = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true });
  const failingUrl = new URL(common[0], baseURL).href;
  await mobile.route(failingUrl, route => route.abort(), { times: 1 });
  await mobile.goto("/play/");
  await mobile.getByRole("heading", { name: "暂时无法进入游戏" }).waitFor();
  await mobile.getByRole("button", { name: "重新加载资源" }).tap();
  await mobile.getByRole("heading", { name: "对战大厅" }).waitFor();
} finally {
  await browser.close();
}
