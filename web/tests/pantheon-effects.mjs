// Run against a workbench-enabled lobby. Exercise the real host, GLB and drawn effects.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { openMotionLab } from "./motion-lab.mjs";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const errors = await openMotionLab(page);
  const result = await page.evaluate(async () => {
    const { edit } = window;
    const tick = () => window.frame.tick;
    const effects = () => window.paint.effects.filter(e => e.system.startsWith("pantheon/"));
    const system = name => effects().filter(e => e.system === "pantheon/" + name);
    const events = () => window.frame.presentation.events.filter(e => e.tick === tick());
    const sounds = () => events().flatMap(e => e.sounds ?? []).filter(s => s.kind === "pantheon");
    const check = (ok, msg) => {
      if (!ok) throw Error(msg + " T" + tick() + " " + JSON.stringify([effects(), sounds()]));
    };
    const wait = () => new Promise(requestAnimationFrame);
    const rows = [], targets = [], captures = [];
    async function step() {
      await edit({ action: "step" });
      for (let i = 0; i < 120 && window.paint?.tick !== tick(); i++) await wait();
      check(window.paint.tick === tick(), "No draw");
      check(!system("spear").length, "Charged spear");
      check(!system("idle_cape_screenspace").length, "Idle cape");
    }
    const summary = () => effects().filter(e => /tap|enraged/.test(e.system))
      .map(e => [e.system, e.hitReceiver, e.start, e.particles,
        ...[...e.position, ...e.orientation].map(x => +x.toFixed(2))]).sort();
    function record() {
      const fx = effects();
      rows.push({ tick: tick(), systems: fx.map(e => [e.system, e.start, e.particles, e.hitReceiver]),
        sounds: sounds().map(s => [s.phase, s.position.x, s.position.y]) });
    }
    // Two bodies touch the marker. The landing sound belongs to the path,
    // while the later sweep can independently hit both recipients again.
    for (const team of [0, 1]) {
      await edit({ action: "clear" });
      const y = team ? 460 : 820;
      const ids = [];
      for (const x of [340, 420]) {
        await edit({ action: "deploy", team: 1 - team, card: "training_unit_dummy", x, y });
        ids.push(window.frame.lab.selected);
      }
      await edit({ action: "deploy", team, card: "pantheon", x: 380, y });
      const owner = window.frame.lab.selected;
      const hits = new Map(ids.map(id => [id, []]));
      while (tick() < 45) {
        await step();
        for (const { fact } of events()) {
          if (fact.kind === "damage" && fact.data.source === owner)
            hits.get(fact.data.target).push([tick(), fact.data.requested]);
        }
        if (tick() === 20) {
          check(system("spear_impact").length === 1, "Missing or duplicate spear plant");
          check(!sounds().length, "Added a recipient sound to the spear plant");
          check(!effects().some(e => e.hitReceiver !== undefined), "Spear triggered Q effects");
        }
      }
      for (const list of hits.values()) {
        check(list.length === 2 && list[0][0] === 20 && list[0][1] === 120 &&
          list[1][0] >= 31 && list[1][0] <= 44 && list[1][1] === 100,
          "Wrong deployment damage " + JSON.stringify(list));
      }
    }
    await edit({ action: "clear" });
    // Diagonal aim allows an off-axis unit on the 40-unit grid. The second
    // centre is 198 forward and 28.3 across. Its radius crosses the side.
    for (const [x, y] of [[420, 860], [540, 780]]) {
      await edit({ action: "deploy", team: 1, card: "training_unit_dummy", x, y });
      targets.push(window.frame.lab.selected);
      const dummy = window.frame.units.find(u => u.id === window.frame.lab.selected);
      check(dummy.x === x && dummy.y === y, "Dummy moved off its test cell");
    }
    // The former reach hit this unit at 226.3. It now clears the far end.
    await edit({ action: "deploy", team: 1, card: "training_unit_dummy", x: 540, y: 740 });
    await edit({ action: "deploy", team: 0, card: "pantheon", skill: "pantheon.comet-spear", x: 380, y: 900 });
    const id = window.frame.lab.selected;
    let activations = 0;
    while (tick() < 151) {
      await step();
      if (tick() < 132) {
        check(!system("enraged").length, "Premature full-stack effect");
        check(!sounds().some(s => s.phase === "resource_full"), "Premature full-stack sound");
      }
      if (tick() < 75) continue;
      const t = tick();
      activations += sounds().filter(s => s.phase === "resource_full").length;
      check(!effects().some(e => e.hitReceiver !== undefined), "Basic attack emitted hit FX");
      if ([78, 95, 115, 131].includes(t)) {
        check(system([78, 115].includes(t) ? "anim_ba_1_swipe" : "anim_ba_2_swipe").length === 1, "Missing swipe");
      }
      if (sounds().length || [95, 115, 131, 133, 149, 151].includes(t)) record();
      if (t >= 133) check(system("enraged")[0]?.start === 132, "Ready effect restarted");
      if (t === 149) {
        const root = window.scenes.map(s => s.getObjectByName("pantheon/enraged")).find(Boolean);
        const rig = window.rig(window.paint.actions.find(a => a.id === id).rig);
        const sources = new Map(), overlays = [];
        rig.traverse(o => { if (o.isSkinnedMesh) sources.set(o.geometry, o); });
        root.traverseVisible(o => {
          if (!o.isSkinnedMesh) return;
          const source = sources.get(o.geometry);
          check(source?.skeleton === o.skeleton && source.matrixWorld.equals(o.matrixWorld), "Double skin transform");
          overlays.push(source.material.name);
        });
        check(overlays.sort().join() === "Shield2,Shield2,Spear2,Spear2", "Wrong surface " + overlays);
        captures.push([structuredClone(window.frame), summary()]);
      }
    }
    check(activations === 1, "Wrong ready sound count");
    for (const suffix of ["_empowered", ""]) {
      const start = tick();
      await edit({ action: "cast" });
      const action = "spear_tap" + suffix;
      check(sounds().filter(s => s.phase === action + ":start").length === 1, "Wrong cast sound");
      for (let i = 0; i < 2; i++) await wait();
      record();
      while (tick() < start + 8) {
        await step();
        const age = tick() - start;
        check(!system("enraged").length, "Ready after spend");
        const hits = system("tap_hit" + suffix);
        const cues = sounds().filter(s => s.phase === action + ":hit");
        check(hits.length === (age >= 5 ? 2 : 0), "Hit not aligned");
        check(cues.length === (age === 5 ? 2 : 0), "Wrong recipient sound count");
        if (age === 5) {
          check(system("tap" + suffix).filter(e => e.start === start).length === 1, "Duplicate or absent strike");
          for (const receiver of targets) {
            const target = window.frame.units.find(u => u.id === receiver);
            const e = hits.find(e => e.hitReceiver === receiver);
            check(e?.start === tick() && e.position[1] > 0 && Math.abs(e.position[0] + window.frame.map.width / 2 - target.x) < .01 &&
              Math.abs(e.position[2] + window.frame.map.height / 2 - target.y) < .01 &&
              cues.some(s => s.position.x === target.x && s.position.y === target.y), "Recipient mismatch");
          }
        }
        if (age === 6) {
          const roots = [];
          for (const scene of window.scenes) scene.traverseVisible(o => {
            if (o.name === "pantheon/tap_hit" + suffix) roots.push(o);
          });
          check(roots.length === 2, "Expected two drawn hit groups");
          for (const root of roots) {
            const layer = root.getObjectByName("sword1");
            const p = layer.geometry.getAttribute("p0");
            const offset = layer.localToWorld(root.position.clone().set(p.getY(0), p.getZ(0), p.getW(0))).sub(root.position);
            // Both hits disperse along the same diagonal, including the off-axis hit.
            const axis = (suffix ? 18.07 : 20) / Math.SQRT2;
            check(Math.abs(offset.x - axis) < .02 && Math.abs(offset.z + axis) < .02,
              "Misaligned sword1 " + offset.toArray());
          }
          captures.push([structuredClone(window.frame), summary()]);
        }
        record();
      }
    }
    // A cancelled windup must disappear. A committed strike and both hits may finish.
    await edit({ action: "cast" });
    await step();
    const interrupted = tick() - 1;
    await edit({ action: "kill", id });
    check(sounds().some(s => s.phase === "death"), "Missing death event");
    for (let i = 0; i < 18; i++) {
      await step();
      check(!effects().some(e => e.start === interrupted) && !events().some(e => e.fact.kind === "skillImpact"),
        "Cancelled Q survived");
      if (i < 6) check(system("tap").length === 1, "Death cut committed Q");
      check(effects().every(e => e.start < interrupted && e.system.startsWith("pantheon/tap")),
        "Unexpected death effect");
    }
    // An empty strip still has a strike but no impact particles or impact sound.
    await edit({ action: "clear" });
    await edit({ action: "deploy", team: 1, card: "training_unit_dummy", x: 380, y: 740 });
    const dummy = window.frame.lab.selected;
    await edit({ action: "deploy", team: 0, card: "pantheon", skill: "pantheon.comet-spear", x: 380, y: 820 });
    while (tick() < 78) await step();
    await edit({ action: "cast" });
    await step();
    await edit({ action: "select", id: dummy });
    await edit({ action: "kill", id: dummy });
    while (tick() < 85) {
      await step();
      check(!system("tap_hit").length && !sounds().some(s => s.phase.endsWith(":hit")), "Phantom hit");
      if (tick() === 83) check(system("tap").length === 1, "No strike on miss");
    }
    let epoch = 8000;
    for (const [frame, expected] of captures.reverse()) {
      // Force the receiver to rebuild from retained tails alone, without old audio.
      frame.lab.epoch = ++epoch;
      frame.presentation.events = [];
      check((frame.impactTails ?? []).every(t => !t.sounds), "Audible retained hit");
      window.replaySnapshot(frame);
      for (let i = 0; i < 120 && window.paint?.tick !== frame.tick; i++) await wait();
      await wait();
      await wait();
      check(JSON.stringify(summary()) === JSON.stringify(expected), "Seek differs " + JSON.stringify(expected));
    }
    return rows;
  });
  assert.deepEqual(errors, []);
  if (process.env.PANTHEON_FX_TRACE) await writeFile(process.env.PANTHEON_FX_TRACE, JSON.stringify(result));
  console.log("Pantheon swipes, ready skin, double hits, interruption and silent seeks passed");
} finally {
  await browser.close();
}
