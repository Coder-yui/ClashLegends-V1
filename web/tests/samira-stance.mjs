// Keep the last released weapon through an idle snapshot, even after attack is cleared.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { openMotionLab } from "./motion-lab.mjs";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 840 } });
  const errors = await openMotionLab(page);
  const samples = await page.evaluate(async () => {
    const { edit } = window;
    const samples = [];
    let epoch = 7000;
    for (const [distance, weapon] of [[75, "Sword"], [155, "Gun"]]) {
      await edit({ action: "clear" });
      for (const u of window.frame.units.filter(u => u.team === 1)) {
        await edit({ action: "select", id: u.id });
        await edit({ action: "kill", id: u.id });
      }
      await edit({ action: "deploy", card: "training_unit_dummy", team: 1, x: 380 + distance, y: 820 });
      const dummy = window.frame.lab.selected;
      await edit({ action: "deploy", card: "samira", team: 0, x: 380, y: 820 });
      const unit = () => window.frame.units.find(u => u.kind === "samira");
      const pose = () => window.paint?.actions?.find(a => a.id === unit()?.id);
      async function painted(old) {
        for (let i = 0; i < 150; ++i) {
          await new Promise(requestAnimationFrame);
          if (window.paint?.tick === window.frame.tick && pose() && pose().rig !== old) return;
        }
        throw Error("missing pose at " + window.frame.tick);
      }
      for (let i = 0; i < 100 && !unit()?.attack?.released; ++i) {
        await edit({ action: "step" });
        if (unit() && window.frame.tick >= unit().deployStart) await painted();
      }
      if (!unit()?.attack?.released || !pose()?.clip.includes(weapon)) throw Error("wrong release " + pose()?.clip);
      const released = window.frame.tick;
      await edit({ action: "select", id: dummy });
      await edit({ action: "kill", id: dummy });
      const captures = [];
      for (let i = 1; i <= 90; i++) {
        await edit({ action: "step" });
        await painted();
        if (![5, 83].includes(i)) continue;
        if (unit().attack) throw Error("attack is still live");
        if (unit().visual?.stance?.[1] !== released)
          throw Error("weapon anchor missing or drifted: " + JSON.stringify(unit().visual?.stance));
        captures.push({ live: pose(), snapshot: structuredClone(window.frame), i });
      }
      for (const { live, snapshot, i } of captures) {
        const oldRig = pose().rig;
        snapshot.lab.epoch = ++epoch;
        window.replaySnapshot(snapshot);
        await painted(oldRig);
        const fresh = pose();
        const read = p => [p.clip, +p.time.toFixed(5), p.outgoing.map(o => [o.clip, +o.weight.toFixed(3)])];
        samples.push({ weapon, released, tick: snapshot.tick, i, live: read(live), fresh: read(fresh) });
      }
    }
    return samples;
  });
  for (const sample of samples) {
    console.log(sample);
    assert.deepEqual(sample.fresh, sample.live);
    assert.equal(sample.live[0], sample.i === 5 ? "Idle_" + sample.weapon + "_anm" : "Sheath_" + sample.weapon + "_Idle_anm");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
