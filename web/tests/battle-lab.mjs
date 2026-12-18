// Real seats in a disposable lobby. Each player has its own guest cookie.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const base = process.env.LOBBY_URL ?? "http://127.0.0.1:4317";
export const launchLobby = () => chromium.launch({
  channel: "chrome",
  args: [
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
  ],
});
export async function seat(browser, errors, mobile = false) {
  const ctx = await browser.newContext({
    baseURL: base,
    hasTouch: mobile,
    viewport: mobile ? { width: 390, height: 844 } : { width: 800, height: 900 },
  });
  await ctx.addCookies([{ name: "clash_account", value: "guest", url: base }]);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (
      /Battle model unavailable|战场使用几何视图|THREE.WebGLProgram/.test(
        m.text(),
      )
    )
      errors.push(m.text());
  });
  await page.addInitScript(() => {
    window.renderFrames = [];
    document.addEventListener(
      "battle-render",
      (e) => window.renderFrames.push({ ...e.detail, time: performance.now() }),
      true,
    );
  });
  await page.request.get("/api/session");
  return page;
}
export async function api(page, path, body) {
  const res = body
    ? await page.request.post("/api/" + path, { data: body })
    : await page.request.get("/api/" + path);
  assert.ok(res.ok(), await res.text());
  return res.json();
}
export async function act(page, id, action, fields) {
  const r = await api(page, "rooms/" + id);
  return api(page, "rooms/" + id, {
    round: r.round,
    deckVersion: r.deckVersion,
    settingsVersion: r.settingsVersion,
    action,
    ...fields,
  });
}
export function observe(page) {
  const frames = [];
  page.on("websocket", (ws) => {
    if (!ws.url().endsWith("/live") || !ws.url().includes("/matches/")) return;
    ws.on("framereceived", ({ payload }) => {
      const f = JSON.parse(payload);
      if (f.type === "frame" && frames.at(-1)?.tick !== f.tick) frames.push(f);
    });
  });
  return frames;
}
