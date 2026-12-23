// Public workbench command stream + final skinned mesh at the host's damage tick.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";

import { openMotionLab } from "./motion-lab.mjs";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 840 } });
  const errors = await openMotionLab(page);
  const report = await page.evaluate(async () => {
    const { edit } = window;
    const unit = () => window.frame.units.find(u => u.kind === "pantheon");
    const pose = () => window.paint?.actions?.find(a => a.id === unit()?.id);
    const tick = () => window.frame.tick;
    const check = (value, why) => {
      if (!value) throw Error(why + " " + JSON.stringify({ tick: tick(), unit: unit(), pose: pose() }));
    };
    const rows = [], releases = [], casts = [];
    const markers = { Attack1: 8.97, Attack2: 7.8, Attack3: 7.8 };
    let scenario = "normal";
    const events = kind => window.frame.presentation.events.filter(e => e.tick === tick() && e.fact.kind === kind)
      .map(e => e.fact.data).filter(d => (d.source ?? d.caster) === unit().id);
    const select = id => edit({ action: "select", id });
    async function step() {
      await edit({ action: "step" });
      if (tick() < unit().deployStart) {
        if (scenario !== "normal") return;
        const u = unit();
        check(u.deployStart === 45 && u.readyTick === 75 && !u.attack, "early deployment");
        check(events("damage").map(d => d.requested).join() === (tick() === 42 ? "100" : ""), "sweep contact");
        // Paint traces only contain drawn particles. Check the creation step, the midpoint and the dummy's contact step.
        if (![31, 37, 42].includes(tick())) return;
        const part = name => window.paint?.effects.find(e => e.system === "pantheon/" + name);
        for (let i = 0; i < 180 && (window.paint?.tick !== tick() || !part("damage") || !part("slide")); i++)
          await new Promise(requestAnimationFrame);
        check(!pose() && window.paint?.tick === tick(), "body visible during sweep");
        check(!window.paint.effects.some(e => e.system.startsWith("pantheon/") && e.hitReceiver !== undefined),
          "sweep damage emitted a contact particle");
        const slam = 1.55;
        const age = tick() / 20 - slam;
        const behind = 240 * (1 - age * (3400 - 2000 * age) / 1350);
        const z = u.y - window.frame.map.height / 2 + (u.team ? -behind : behind);
        for (const name of ["damage", "slide"]) {
          const effect = part(name);
          check(effect && Math.abs(effect.start - slam * 20) < 1e-6 && Math.abs(effect.position[2] - z) < .01,
            name + " expected Z " + z + " at T" + tick() + ", got " + JSON.stringify(effect));
        }
        return;
      }
      for (let i = 0; i < 180 && (window.paint?.tick !== tick() || !pose()); i++)
        await new Promise(requestAnimationFrame);
      check(window.paint.tick === tick() && pose(), "missing paint");
      const p = pose(), u = unit();
      const rig = window.rig(p.rig);
      check(u.radius === 22 && Math.abs(rig.scale.x * .0105 - .4) < 1e-6, "wrong radius or A");
      const clock = u.visual.swingPlayback;
      const attack = u.attack ?? clock;
      const damage = events("damage").map(d => d.requested);
      const strike = events("attackReleased");
      const impact = u.skill === "pantheon.comet-spear" && tick() === u.impactTick;
      const tap = p.clip === "Spell1_Hit";
      const enhanced = u.visual?.castAction === "spear_tap_empowered";
      const system = enhanced ? "pantheon/tap_empowered" : "pantheon/tap";
      const spear = tap && window.paint.effects.find(e => e.system === system && e.start === u.castStart);
      check(!window.paint.effects.some(e => e.system === "pantheon/spear"), "thrown spear during melee");
      const thrust = spear ? (spear.position[0] - rig.position.x) * u.facing.x +
        (spear.position[2] - rig.position.z) * u.facing.y : undefined;
      const point = rig.getObjectByName("Buffbone_Glb_Spear_Loc").getWorldPosition(rig.position.clone()).sub(rig.position);
      const row = { team: u.team, tick: tick(), activity: u.activity, clip: p.clip, seconds: +p.time.toFixed(6),
        start: attack?.start, release: attack?.release, end: attack?.end, damage: damage.join("+"),
        event: strike.length ? "attackReleased" : impact ? "Q damage" : "",
        forward: +(point.x * u.facing.x + point.z * u.facing.y).toFixed(3), height: +point.y.toFixed(3),
        blendSource: p.blendSource, blendTicks: p.blendTicks, weight: p.weight,
        outgoing: p.outgoing.map(o => o.clip + "=" + o.weight.toFixed(2)).join("+"),
        scenario, frame: +(p.time * 30).toFixed(4), rate: clock?.rate, progress: u.attack?.progress,
        cast: tap ? u.visual.castAction : undefined, castStart: tap ? u.castStart : undefined,
        impactTick: tap ? u.impactTick : undefined, castEnd: tap ? u.castEnd : undefined,
        thrust: thrust === undefined ? undefined : +thrust.toFixed(3),
        maxMarkerError: strike.length ? window.paint.maxMarkerError : undefined };
      rows.push(row);
      if (clock && markers[p.clip]) {
        const elapsed = clock.elapsed + (tick() - clock.tick) * clock.rate;
        check(clock.windup === 3426 && Math.abs(p.time * 30 - markers[p.clip] * (1 + elapsed / 3426)) < .001,
          "incorrect animation speed after release");
      }
      if (scenario === "reacquire" && strike.length) {
        check(!p.outgoing.length && damage.length === 1, "mixed release or duplicate hit after reacquisition");
      } else if (strike.length || impact) {
        check(!p.outgoing.length && damage.length === 1, "mixed contact or duplicate damage");
        const target = window.frame.units.find(v => v.kind === "training_unit_dummy");
        check(Math.abs(Math.hypot(target.x - u.x, target.y - u.y) - 80) < .01, "not at range boundary");
        // Closest point of any projected triangle edge to the dummy's ground centre.
        const name = p.clip === "Attack2" ? "Shield2" : "Spear2";
        let mesh;
        rig.traverse(o => { if (o.material?.name === name && o.isSkinnedMesh) mesh = o; });
        check(mesh?.visible, "missing " + name);
        const vertices = [], { index, attributes } = mesh.geometry;
        for (let i = 0; i < attributes.position.count; i++) {
          const v = mesh.localToWorld(mesh.getVertexPosition(i, point)).sub(rig.position);
          vertices.push([v.x + u.x - target.x, v.z + u.y - target.y]);
        }
        let nearest = Infinity;
        for (let i = 0; i < index.count; i++) {
          const [x, z] = vertices[index.getX(i)], [b, c] = vertices[index.getX(i % 3 === 2 ? i - 2 : i + 1)];
          const dx = b - x, dz = c - z;
          const t = Math.min(1, Math.max(0, -(x * dx + z * dz) / (dx * dx + dz * dz || 1)));
          nearest = Math.min(nearest, Math.hypot(x + dx * t, z + dz * t));
        }
        row.meshDistance = +nearest.toFixed(2);
        // The first and third authored markers precede contact at maximum range.
        // Record that discrepancy without moving the source marker.
        const distance = { Attack1: 45.23, Attack2: .75, Attack3: 39.25, Spell1_Hit: 1.65 }[p.clip];
        check(Math.abs(nearest - distance) < .1, name + " projection " + nearest);
      }
      if (strike.length) {
        const expected = markers[p.clip];
        check(window.paint.meleeContacts > 0 && window.paint.maxMarkerError < .001,
          "event pose differs from displayed pose " + window.paint.maxMarkerError);
        check(strike.length === 1 && damage[0] === 72 && attack.release === tick() &&
          Math.abs(p.time * 30 - expected) < .001, "wrong strike");
        releases.push(row);
      }
      if (tap) {
        const age = tick() - u.castStart;
        check(u.impactTick === u.castStart + 5 && u.castEnd === u.castStart + 8, "wrong tap deadlines");
        check(events("skillImpact").length === Number(impact), "wrong number of Q impacts");
        check(damage.length === Number(impact), "missing, early or duplicate Q damage");
        const expectedFrame = age <= 5 ? age * 1.5 : 7.5 + (age - 5) * 3.5 / 3;
        check(Math.abs(p.time * 30 - expectedFrame) < .001, "wrong Q animation phase");
      }
      if (impact) {
        check(tap && Math.abs(p.time - .25) < 1e-6 && p.weight === 1, "wrong Q pose");
        check(Math.abs(thrust) < .01, "Q did not start on the caster " + thrust);
        check(spear.scale.every((v, i) => Math.abs(v - [1/3, .4, 1/3][i]) < 1e-6), "wrong Q scale");
        casts.push(row);
      }
    }
    async function until(ok, limit = 150) {
      for (let i = 0; i < limit && !ok(); i++) await step();
      check(ok(), "timeout: " + ok);
    }
    async function deploy(team, withFlag = false) {
      await edit({ action: "clear" });
      const y = team ? 460 : 820;
      if (withFlag)
        await edit({ action: "deploy", team, card: "demacian_standard", skill: "demacian_standard.golden-aegis", x: 500, y });
      await edit({ action: "deploy", team: 1 - team, card: "training_unit_dummy", x: 380, y: y + (team ? 80 : -80) });
      const dummy = window.frame.lab.selected;
      await edit({ action: "deploy", team, card: "pantheon", skill: "pantheon.comet-spear", x: 380, y });
      return dummy;
    }
    for (const team of [0, 1]) {
      const dummy = await deploy(team);
      const start = releases.length;
      const firstRow = rows.length;
      await until(() => releases.length === start + 4);
      const hits = releases.slice(start);
      const clips = rows.slice(firstRow).filter((r, i, list) => r.clip !== list[i - 1]?.clip);
      check(clips.map(r => r.clip).join() === "Spell4_Hit,Spell4_Hit_ToIdle,Attack1,Attack2,Attack3,Attack2",
        "unexpected transition in deployment or rotation");
      check(clips.slice(0, 3).map(r => r.tick).join() === "45,51,75", "deployment duration");
      check(hits.map(h => h.clip).join() === "Attack1,Attack2,Attack3,Attack2", "wrong rotation");
      check(hits.every((h, i) => h.tick === hits[0].tick + 18 * i), "wrong cadence");
      check(hits.every(h => h.tick - h.start === 3), "wrong windups");
      check(unit().visual.full, "missing resource");
      for (const [i, h] of hits.slice(0, -1).entries()) {
        const recovery = rows.slice(firstRow).filter(r => r.tick >= h.tick && r.tick < hits[i + 1].start);
        check(recovery.length === 15 && recovery.every(r => r.clip === h.clip &&
          Math.abs(r.frame - markers[h.clip] * (1 + (r.tick - h.tick) / 3.426)) < .001),
          "truncated or overextended recovery");
      }
      if (!team) {
        // Four stacks, then an ordinary cast. Step past the unlock of each.
        for (const damage of [240, 120]) {
          await edit({ action: "cast" });
          const at = tick();
          await until(() => tick() === at + 8);
          const hit = casts.at(-1);
          check(hit?.tick === at + 5 && hit.damage === String(damage), "Q impact");
          check(hit.cast === (damage === 240 ? "spear_tap_empowered" : "spear_tap"), "wrong Q variant");
          check(pose().clip !== "Spell1_Hit", "cast lock");
        }
      }
      if (!team) await until(() => unit().attack?.released && unit().attack.release === tick());
      // Pin in place as the target disappears. Renew Root through the entire
      // recovery, then let the unit walk again.
      const last = releases.at(-1);
      await edit({ action: "control", kind: "root" });
      await select(dummy);
      await edit({ action: "kill", id: dummy });
      await select(unit().id);
      const settle = [];
      while (tick() < last.end + 45) {
        if ((tick() - last.tick) % 15 === 14) await edit({ action: "control", kind: "root" });
        await step();
        check(!unit().attack && unit().visual.swingPlayback?.start === last.start, "lost standing recovery");
        if (settle.at(-1) !== pose().clip) settle.push(pose().clip);
        if (tick() === last.tick + 22) check(pose().time > last.seconds * 7 && pose().clip === last.clip, "truncated return");
      }
      check(settle.join() === [last.clip, "Idle1"].join(), "wrong idle path: " + settle);
      await until(() => pose().clip === (unit().visual.full ? "Run_Passive" : "Run_Base"));
      check(!unit().visual.swingPlayback, "stale recovery on movement");
    }
    scenario = "attackSlow";
    await deploy(0);
    const start = releases.length;
    await until(() => unit().activity === "Windup");
    check(unit().attack.release === 78, "initial deadline");
    await edit({ action: "control", kind: "attackSlow" });
    await step();
    check(unit().attack.release === 80, "revised deadline");
    await until(() => releases.length === start + 2);
    const [slowed, normal] = releases.slice(start);
    check(slowed.tick === 80 && slowed.rate === 500 && normal.rate === 1000 &&
      normal.tick - normal.start === 3, "slow and recovery");
    const segment = rows.filter(r => r.scenario === scenario && r.tick >= slowed.start && r.tick < normal.start);
    check(segment.every((r, i) => !i || r.frame > segment[i - 1].frame), "frame reversed on speed change");
    const delta = t => segment.find(r => r.tick === t + 1).frame - segment.find(r => r.tick === t).frame;
    check(Math.abs(delta(96) - delta(89) * 2) < .001, "rate did not double after slow expired");
    scenario = "hasteAura";
    await deploy(0, true);
    const boosted = releases.length;
    await until(() => releases.length === boosted + 4);
    const fast = releases.slice(boosted);
    check(fast.every((h, i) => h.rate === 1250 && h.tick === h.start + 2 &&
      h.tick === fast[0].tick + i * 15), "wrong cadence in the 25% haste aura");
    check(fast.map(h => h.clip).join() === "Attack1,Attack2,Attack3,Attack2", "wrong boosted rotation");
    scenario = "reacquire";
    const victim = await deploy(0);
    await until(() => releases.at(-1)?.scenario === scenario);
    const first = tick();
    await select(victim);
    await edit({ action: "kill", id: victim });
    await step();
    check(pose().clip === "Run_Base" && !unit().attack, "no movement after losing target");
    await edit({ action: "deploy", team: 1, card: "training_unit_dummy", x: 380, y: 740 });
    await step();
    const stop = [unit().x, unit().y];
    while (tick() < first + 15) {
      check(unit().activity === "WaitingToAttack" && !unit().attack && !unit().visual.swingPlayback,
        "old attack returned");
      check(pose().clip === "Idle1" && unit().x === stop[0] && unit().y === stop[1],
        "expected stationary direct idle");
      await step();
    }
    check(unit().activity === "Windup" && pose().clip === "Attack2", "late or wrong second swing");
    await until(() => releases.at(-1).tick !== first, 4);
    check(tick() === first + 18, "changed attack interval after reacquisition");

    // Let each timer expire while stationary, then acquire a new target
    // during the return inside the same ANM. No extra idle or recovery step.
    for (const [i, next] of ["Attack2", "Attack3", "Attack2"].entries()) {
      scenario = "interruptReturn" + (i + 1);
      const victim = await deploy(0);
      const count = releases.length + i + 1;
      await until(() => releases.length === count);
      const last = releases.at(-1);
      check(last.clip === "Attack" + (i + 1) && last.tick === 78 + i * 18, "wrong segment before return");
      await edit({ action: "control", kind: "root" });
      await select(victim);
      await edit({ action: "kill", id: victim });
      await select(unit().id);
      while (tick() < last.tick + 25) {
        if (tick() === last.tick + 14) await edit({ action: "control", kind: "root" });
        await step();
        check(!unit().attack && pose().clip === last.clip && !rows.at(-1).damage,
          "stationary tail restarted the attack or dealt damage");
      }
      check(tick() > last.end && pose().time * 30 > 60 && pose().time * 30 < (i === 2 ? 82 : 80),
        "not in late return");
      await edit({ action: "deploy", team: 1, card: "training_unit_dummy", x: 380, y: 740 });
      await step();
      check(unit().attack?.start === last.tick + 26 && pose().clip === next && !unit().visual.swingPlayback,
        "return delayed or replaced the next swing");
      check(pose().blendSource === "native" && pose().blendTicks === 1 && pose().weight === 0 &&
        rows.at(-1).outgoing === last.clip + "=1.00", "wrong outgoing return");
      await step();
      check(pose().weight === 1 && !pose().outgoing.length, "return still weighted after native blend");
      await until(() => releases.length === count + 1, 2);
      check(tick() === last.tick + 29 && releases.at(-1).clip === next, "wrong release after return");
    }
    return { rows, releases, casts };
  });
  if (process.env.PANTHEON_MOTION_TRACE) {
    const { auditMotion } = await import("./pantheon-motion.mjs");
    await auditMotion(page, process.env.PANTHEON_MOTION_TRACE);
  }
  assert.deepEqual(errors, []);
  if (process.env.PANTHEON_TRACE) {
    const keys = [...Object.keys(report.rows[0]), "meshDistance"];
    await writeFile(process.env.PANTHEON_TRACE,
      [keys.join(","), ...report.rows.map(row => keys.map(k => row[k]).join(","))].join("\n") + "\n");
  }
  console.log("Both teams completed the rotation and returned to idle.", [...report.releases, ...report.casts]
    .map(r => [r.team, r.tick, r.clip, r.seconds, r.damage, r.meshDistance]));
} finally {
  await browser.close();
}
