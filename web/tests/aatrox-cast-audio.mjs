// Run against a local workbench using the current web build.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const base = process.env.LOBBY_URL ?? "http://127.0.0.1:4317";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  let releaseBank;
  const gate = new Promise((resolve) => {
    releaseBank = resolve;
  });
  await page.route("**/units-aatrox-world-ender-*.flac", async (route) => {
    await gate;
    await route.continue();
  });
  await page.addInitScript(() => {
    const Socket = WebSocket;
    window.WebSocket = class extends Socket {
      constructor(...args) {
        super(...args);
        if (!String(args[0]).endsWith("/workbench/live")) return;
        window.edit = (command) => this.send(JSON.stringify(command));
        this.addEventListener("message", ({ data }) => {
          const f = JSON.parse(data);
          if (f.type === "frame") window.frame = f;
        });
      }
    };
    // Hold painting only. The socket, audio device and host clock keep advancing.
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (paint) =>
      raf((ts) => {
        if (window.holdUntil > ts)
          setTimeout(() => raf(paint), window.holdUntil - ts);
        else paint(ts);
      });
    window.starts = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.lastDuration = args[2];
      return start.apply(this, args);
    };
    document.addEventListener(
      "battle-audio",
      ({ detail: e }) => {
        if (
          e.sound?.kind === "aatrox" &&
          e.sound.phase === "transform_active:start"
        )
          window.starts.push({
            action: e.action,
            reason: e.reason,
            tick: e.tick,
            shown: e.shown,
            offset: e.offset,
            duration: window.lastDuration,
          });
      },
      true,
    );
  });
  const bankRequest = page.waitForRequest((r) =>
    r.url().includes("units-aatrox-world-ender-"),
  );
  await page.goto(base + "/play/workbench?model=aatrox&animationTrace", {
    waitUntil: "domcontentloaded",
  });
  await bankRequest;
  await page.waitForFunction(() => window.frame && !window.frame.lab.paused);
  assert.equal(
    await page.evaluate(() => frame.units.some((u) => u.kind === "aatrox")),
    false,
  );
  await page.mouse.click(10, 10);
  const opening = [];
  for (const scenario of ["cold", "warm", "stalled", "expired"]) {
    await page.evaluate(() => edit({ action: "clear" }));
    await page.waitForFunction(
      () =>
        frame.lab.selected === null &&
        frame.units.every((u) => u.kind !== "aatrox"),
    );
    await page.evaluate(() =>
      edit({
        action: "deploy",
        card: "aatrox",
        skill: "aatrox.world-ender",
        team: 0,
        x: 350,
        y: 900,
      }),
    );
    await page.waitForFunction(() =>
      frame.units.some((u) => u.kind === "aatrox" && frame.tick >= u.readyTick),
    );
    await page.evaluate((holdMs) => {
      window.starts.length = 0;
      if (holdMs) window.holdUntil = performance.now() + holdMs;
      edit({ action: "cast" });
    }, { stalled: 300, expired: 950 }[scenario] ?? 0);
    if (scenario === "cold") {
      await page.waitForFunction(() =>
        frame.presentation.events.some(
          (e) =>
            frame.tick >= e.tick + 7 &&
            e.sounds?.some((s) => s.phase === "transform_active:start"),
        ),
      );
      releaseBank();
    }
    await page.waitForFunction(() => window.starts.length);
    const events = await page.evaluate(() => window.starts);
    assert.equal(events.length, 1);
    const [event] = events;
    if (scenario === "expired") {
      assert.equal(event.action, "drop", JSON.stringify(event));
      assert.equal(event.reason, "late");
      continue;
    }
    assert.equal(event.action, "play", JSON.stringify(event));
    if (scenario !== "warm") {
      assert(
        event.offset > 0.05 && event.offset <= 0.75,
        JSON.stringify(event),
      );
      assert(Math.abs(event.offset - (event.shown - event.tick) / 20) < 1e-6);
    }
    opening.push({ scenario, ...event });
  }
  for (const e of opening) assert(Math.abs(e.duration + e.offset - 2) < 0.001);
  console.log("World Ender playback", opening);
} finally {
  await browser.close();
}
