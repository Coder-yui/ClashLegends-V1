// Load every native system through the same inspector used for manual review.
// Sample the densest active frame on the appropriate host, then verify rewind from the end.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { prepareLive } from "../src/generated/ltk-particles.js";
import { voidlingBirth } from "../src/effects/bindings/voidling.ts";
import { chromium } from "playwright-core";
import { inspectorGroups, members, rules, previewEmissionEnd, systems, workbenchEffectRange } from "./effect-hosts.mjs";

// These two VFX are Wwise triggers. Their sole additive black quad must
// stay invisible. audio-roster.mjs checks both attack slots on both units.
const soundCarriers = new Map([
  ["sand_soldier/anim_soldier_cast1_sound", "Play_sfx_Azir_AzirBasicAttackSoldier_cast1"],
  ["sand_soldier/anim_soldier_cast2_sound", "Play_sfx_Azir_AzirBasicAttackSoldier_cast2"],
]);

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 720 } });
  const errors = [];
  page.on("console", (m) => {
    if (/THREE.WebGLProgram|GL_INVALID|特效资源载入失败/i.test(m.text())) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  // Exercise every imported resource, including ones without a selectable card.
  // The regular workbench passes only the selected object's systems to this inspector.
  const bundle = await build({
    stdin: {
      contents: `import {createRoot} from "react-dom/client";
        import {EffectInspector} from "./src/workbench/effects";
        const root = createRoot(document.querySelector("main"));
        window.inspect = ({kind, members, names}) => root.render(
          <EffectInspector key={kind} kind={kind} members={members} groups={[{name:"全部", systems:names}]} />
        );`,
      loader: "tsx",
      resolveDir: fileURLToPath(new URL("../", import.meta.url)),
    },
    jsx: "automatic",
    bundle: true,
    write: false,
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  await page.route("**/test-effect-inspector", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<main></main><script src="/test-effect-inspector.js"></script>',
    }),
  );
  await page.route("**/test-effect-inspector.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: bundle.outputFiles[0].text,
    }),
  );
  if (!process.env.LOBBY_URL) {
    await page.route("**/play/media/**", (route) => {
      const path = new URL(route.request().url()).pathname.slice("/play/".length);
      return route.fulfill({
        path: fileURLToPath(new URL("../public/" + path, import.meta.url)),
      });
    });
  }
  await page.goto((process.env.LOBBY_URL ?? "http://127.0.0.1:4432") + "/test-effect-inspector");
  await page.addStyleTag({
    content:
      ".wb-fx canvas {width:480px;height:320px} .choice-list {position:absolute;max-height:200px;overflow:auto;background:white;} .choice-list button {display:block;}",
  });
  const pick = page.getByLabel("原生特效"),
    slider = page.getByLabel("特效时间");
  let withPixels = 0,
    attachmentOnly = 0;
  let checked = 0, soundOnly = 0;
  for (const [kind, names] of inspectorGroups()) {
    await page.evaluate((input) => window.inspect(input), { kind, names, members: members[kind] ?? [] });
    for (const id of names) {
      const s = systems[id];
      if (checked++ % 50 === 0) console.log("Inspecting", checked, id);
      const b = gunzipSync(readFileSync(new URL("../public/media/vfx/" + s.file, import.meta.url)));
      const n = b.readUInt32LE(8),
        h = JSON.parse(b.subarray(12, 12 + n));
      assert.equal(b.length, 12 + 4 * Math.ceil(n / 4));
      const live = prepareLive(h.definition, h.layers, h, s.sizeLayers)(79);
      const stopAt = previewEmissionEnd(id, workbenchEffectRange(kind, id, false)) ?? Infinity;
      // Find the peak inside the actual playback window. An unbounded portal
      // peaks after the door has already closed and its native linger has ended.
      const advance = frame => {
        const time = frame / h.liveHz;
        const age = ["anivia/storm","anivia/storm_red","anivia/egg_timer","anivia/rebirth","anivia/storm_hit"].includes(id)
          ? time + 1 / h.liveHz :
          id === voidlingBirth.flash ? Math.max(time, 1 / h.liveHz) + voidlingBirth.flashDelay : time;
        live.advanceTo(age, id === "malzahar/portal_start" ? voidlingBirth.portalSeconds : undefined);
      };
      let peakRows;
      let max = 0,
        t = 0;
      for (let f = 0; f <= Math.ceil(h.duration * h.liveHz); f++) {
        advance(f);
        // A raw emitter can keep spawning long after the preview missile has landed.
        if ((f + 0.5) / h.liveHz >= stopAt) continue;
        let count = 0;
        for (let i = 0; i < h.layers.length; i++) {
          const particles = live.offsets[i + 1] - live.offsets[i];
          count += [4, 5].includes(h.layers[i].quadType) && particles < 2 ? 0 : particles;
        }
        if (count > max) {
          max = count;
          t = f;
          peakRows = live.rows.slice(0, live.offsets.at(-1) * h.width);
        }
      }
      if (peakRows) {
        advance(t);
        assert.deepEqual(live.rows.subarray(0, live.offsets.at(-1) * h.width), peakRows, id + " rewind");
      }
      if (id !== names[0]) {
        await pick.click();
        await page
          .getByRole("listbox", { name: "原生特效" })
          .locator('[data-value="' + id + '"]')
          .click();
      }
      try {
        await page.waitForFunction(
          (k) => document.querySelector(".wb-fx canvas")?.dataset.system === k,
          id,
        );
      } catch (cause) {
        const inspector = await page.locator("body").innerText();
        throw new Error([id, ...errors.slice(-5), inspector.slice(-500)].join("\n"), { cause });
      }
      const speed = id === "anivia/egg_timer" ? h.duration / rules.anivia_egg.timed_revival_delay : 1;
      await slider.fill(String(Math.min(h.duration, (t + 0.5) / h.liveHz) / speed));
      if (soundCarriers.has(id)) {
        const sound = h.definition.root.fields.find(field => field.hash === "0xe0c375ae");
        assert.equal(sound?.value.value, soundCarriers.get(id), id + " soundOnCreate");
        assert.deepEqual(h.layers.map(l => [l.name, l.quadType, l.blendMode]), [["empty", 0, 0]]);
        const emitter = h.definition.root.fields.find(field => field.hash === "0x868eb76a").value.items[0];
        const black = "ASSETS/Shared/Particles/black.tex";
        assert.deepEqual(emitter.fields.filter(f => f.value.type === "asset").map(f => f.value.path), [black, black]);
        assert.ok(max > 0, id + " still has an active emitter clock");
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
        assert.equal(await page.locator(".wb-fx canvas").getAttribute("data-particles"), "0", id);
        soundOnly++;
      } else if (max) {
        try {
          await page.waitForFunction(
            () => Number(document.querySelector(".wb-fx canvas").dataset.particles) > 0,
            null,
            { timeout: 2500 },
          );
        } catch {
          errors.push(
            id +
              " produced no submitted geometry at " +
              t +
              "/" +
              h.liveHz +
              ", slider " +
              (await slider.inputValue()),
          );
        }
        if (h.layers.every((l) => l.quadType === 11)) attachmentOnly++;
        else withPixels++;
      } else errors.push(id + " has no drawable frame");
    }
  }
  assert.equal(checked, Object.keys(systems).length);
  assert.equal(soundOnly, soundCarriers.size);
  console.log(
    JSON.stringify({
      systems: checked,
      withStandaloneGeometry: withPixels,
      attachmentOnly,
      soundOnly,
      errors,
    }),
  );
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
