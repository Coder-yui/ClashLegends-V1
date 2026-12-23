// Optional workbench comparison. Run with PANTHEON_MOTION_TRACE=<dir> node web/tests/pantheon-battle.mjs.
// Add --check-continuity to enforce the seek and freeze invariants during repairs.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function auditMotion(page, dir) {
  const report = await page.evaluate(async () => {
    const { edit } = window;
    const rows = [],
      captured = [],
      resets = [];
    const samples = {
      run: [12, 16, 19, 20, 23, 31, 37, 43, 44, 45, 50, 51, 56, 74, 75, 92, 109, 170, 192, 225, 226, 227, 234],
      "q-run": [83, 89, 108, 110, 129],
      "q-idle": [82, 83, 84, 86, 87, 91, 138],
      "q-enhanced": [136, 137, 138],
      "q-fullmove": [116, 125, 147, 158],
      "a2-passive": [133, 135, 153, 170, 179, 201],
      "a1-passive": [154, 157],
      "a3-passive": [188, 198],
      "a3-stop": [127, 150, 174],
      "a3-death": [139, 140, 146, 147],
      "a1-q": [103, 104, 105],
      "a1-move": [77, 78, 85, 94],
    };
    const time = () => window.frame.tick;
    let id, dummy, scenario, team;
    const wait = () => new Promise(requestAnimationFrame);
    const round = (x) => (x === undefined ? undefined : +x.toFixed(4));
    const select = (id) => edit({ action: "select", id });
    const control = async (kind) => {
      await edit({ action: "control", kind });
      // A paused edit can change the pose without changing the host tick.
      await wait();
      await wait();
    };
    const kill = async (who) => {
      await select(who);
      await edit({ action: "kill", id: who });
      if (who !== id) await select(id);
    };
    async function start(name, side = 0, withDummy = false, withSkill = true) {
      await edit({ action: "clear" });
      scenario = name;
      team = side;
      const y = team ? 460 : 820;
      if (withDummy) {
        await edit({
          action: "deploy",
          team: 1 - team,
          card: "training_unit_dummy",
          x: 380,
          y: y + (team ? 80 : -80),
        });
        dummy = window.frame.lab.selected;
      }
      await edit({
        action: "deploy",
        team,
        card: "pantheon",
        skill: withSkill ? "pantheon.comet-spear" : undefined,
        x: 380,
        y,
      });
      id =
        window.frame.units.find((u) => u.kind === "pantheon")?.id ??
        window.frame.effectPaths.find((p) => p.kind === "pantheon").owner;
      await select(id);
    }
    const pose = () => window.paint?.actions?.find((a) => a.id === id);
    function headParts(rig) {
      const materials = [];
      rig.traverseVisible(o => {
        if (o.isSkinnedMesh && /head|helm/i.test(o.material.name)) materials.push(o.material.name);
      });
      return materials.sort().join("+");
    }
    function checkHelmet(rig, p) {
      const head = headParts(rig);
      const death = p.clip === "Death";
      const expected = death && p.time >= 77 / 30 ? "Head+Helmet" : "HeadHelmet+Helmet";
      if (head !== expected) throw Error(p.clip + " " + p.time + ": visible " + head);
      if (death) {
        rig.updateWorldMatrix(true, true);
        const helmet = rig.getObjectByName("C_Helmet").matrixWorld;
        const snap = rig.getObjectByName("C_Helmet_Snap").matrixWorld;
        if (!helmet.elements.every((n, i) => Math.abs(n - snap.elements[i]) < 1e-5))
          throw Error("Helmet did not follow Death anchor at " + p.time);
      }
      return head;
    }
    function proxyRig() {
      let proxy;
      for (const scene of window.scenes) {
        if (!scene?.visible) continue;
        scene.traverseVisible((o) => {
          if ((o.parent?.name === "pantheon/comet" && o.name === "Temp_Mesh4") ||
              (o.parent?.name === "pantheon/slide" && o.name === "PantheonSllide")) proxy = o;
        });
      }
      return proxy;
    }
    // The front skirt shares the body material with the boots. Sample both.
    const footIndices = new WeakMap();
    function footVertices(mesh) {
      const geometry = mesh.geometry;
      if (!footIndices.has(geometry)) {
        const { position, skinIndex, skinWeight } = geometry.attributes;
        const feet = new Set();
        for (let i = 0; i < position.count; i++) {
          for (let c = 0; c < 4; c++) {
            if (
              skinWeight.getComponent(i, c) > 0.5 &&
              /^[LR]_(Toe|Foot)$/i.test(mesh.skeleton.bones[skinIndex.getComponent(i, c)].name)
            )
              feet.add(i);
          }
        }
        footIndices.set(geometry, feet);
      }
      return footIndices.get(geometry);
    }
    async function sample() {
      const f = window.frame,
        t = time(),
        u = f.units.find((u) => u.id === id);
      for (let i = 0; i < 150 && (window.paint?.tick !== t || (u && t >= u.deployStart && !pose())); i++)
        await wait();
      if (window.paint.tick !== t) throw Error(scenario + " " + t + " stale");
      const p = pose(),
        rig = p && window.rig(p.rig);
      if (u && t >= u.deployStart && !rig) throw Error(scenario + " missing live model at " + t);
      const proxy = t < 45 ? proxyRig() : null;
      const events = f.presentation.events
        .filter((e) => e.tick === t)
        .filter((e) => e.fact.kind !== "health")
        .map((e) => (e.fact.kind === "damage" ? "damage" + e.fact.data.requested : e.fact.kind))
        .join("+");
      const row = {
        scenario,
        team,
        tick: t,
        activity: u?.activity,
        controls: u?.controls?.join("+"),
        energy: u?.bar?.resource?.[0],
        movementRate: u?.movementRate,
        clip: p?.clip,
        blendSource: p?.blendSource,
        blendTicks: p?.blendTicks,
        weight: round(p?.weight),
        frame: p ? round(p.time * 30) : undefined,
        event: events,
        x: round(u?.x),
        y: round(u?.y),
        angle: u ? round((180 * Math.atan2(u.facing.x, u.facing.y)) / Math.PI) : undefined,
        outgoing: p?.outgoing.map((o) => o.clip + "=" + o.weight.toFixed(2)).join("+"),
        proxy: proxy ? (proxy.name === "Temp_Mesh4" ? "fly" : "slide") : "",
        opacity: round(proxy?.material?.opacity),
        helmetGap: undefined,
        helmetAngle: undefined,
        head: undefined,
        leftFoot: undefined,
        rightFoot: undefined,
        bodyY: round(rig?.position.y),
        key: p?.motionKey,
        bodyMinY: undefined,
        footMinY: undefined,
        headGap: undefined,
        proxyZ: undefined,
      };
      if (proxy) {
        row.proxyZ = round(proxy.getWorldPosition(proxy.position.clone()).z);
      }
      if (rig) {
        const bone = (n) => rig.getObjectByName(n);
        const pos = (n) => bone(n)?.getWorldPosition(rig.position.clone());
        const a = pos("C_Helmet"),
          b = pos("C_Helmet_Snap");
        if (a && b) row.helmetGap = round(a.distanceTo(b));
        const rot = (n) => bone(n)?.getWorldQuaternion(rig.quaternion.clone()).normalize();
        if (a && b) row.helmetAngle = round((rot("C_Helmet").angleTo(rot("C_Helmet_Snap")) * 180) / Math.PI);
        row.headGap = round(pos("Head")?.distanceTo(a));
        if (["run", "q-run", "a2-passive"].includes(scenario) && p.clip !== "Death") {
          let foot = Infinity,
            low = Infinity;
          const v = rig.position.clone();
          rig.traverseVisible((o) => {
            if (!o.isSkinnedMesh || o.material.name !== "Pantheon_Base_Mat") return;
            const indices = footVertices(o);
            for (let i = 0; i < o.geometry.attributes.position.count; i++) {
              const y = o.localToWorld(o.getVertexPosition(i, v)).y;
              low = Math.min(low, y);
              if (indices.has(i)) foot = Math.min(foot, y);
            }
          });
          if (Number.isFinite(low)) row.bodyMinY = round(low);
          if (Number.isFinite(foot)) row.footMinY = round(foot);
        }
        row.head = checkHelmet(rig, p);
        row.leftFoot = round(pos("L_Foot")?.y);
        row.rightFoot = round(pos("R_Foot")?.y);
      }
      rows.push(row);
      if (samples[scenario]?.includes(t)) captured.push({ snapshot: structuredClone(f), row, id });
    }
    async function advance(to, root = false) {
      while (time() < to) {
        if (root && time() % 14 === 0) await control("root");
        await edit({ action: "step" });
        await sample();
      }
    }
    await start("run", 0, false, false);
    await advance(80);
    await control("moveSlow");
    await advance(103);
    await control("root");
    await advance(172, true);
    await advance(195);
    await control("stun");
    await advance(219);
    await kill(id);
    await advance(239);
    await start("q-run", 1);
    await advance(78);
    await edit({ action: "cast" });
    await advance(112);
    await edit({ action: "cast" });
    await advance(125);
    await control("root");
    await advance(138);
    await start("q-idle");
    await advance(77);
    await control("root");
    await advance(78);
    await edit({ action: "cast" });
    await advance(173, true);
    await start("q-fullmove", 0, true);
    await advance(114);
    await edit({ action: "cast" });
    await kill(dummy);
    await advance(149);
    await control("moveSlow");
    await advance(155);
    await control("root");
    await advance(161);
    await start("a2-passive", 1, true);
    await advance(132);
    await kill(dummy);
    await advance(157);
    await control("freeze");
    await advance(180);
    await control("stasis");
    await advance(203);
    await start("a1-passive", 0, true);
    await advance(150);
    await kill(dummy);
    await advance(155);
    await control("root");
    await advance(160);
    await start("a3-passive", 1, true);
    await advance(186);
    await kill(dummy);
    await advance(209);
    await start("a1-move", 0, true);
    await advance(78);
    await kill(dummy);
    await advance(81);
    await edit({ action: "cast" });
    await advance(83);
    await control("stun");
    await advance(106);
    await start("q-enhanced", 1, true);
    await advance(132);
    await edit({ action: "cast" });
    await kill(dummy);
    await advance(161);
    await start("a3-stop", 0, true);
    await advance(114);
    await control("root");
    await kill(dummy);
    await advance(180, true);
    // Interrupt late returns with an explicit native cut and with an
    // unlisted death edge. Both are zero, for different reasons.
    for (const [name, release] of [["a1-q", 78], ["a3-death", 114]]) {
      await start(name, 0, true);
      await advance(release);
      await control("root");
      await kill(dummy);
      await advance(release + 14);
      await control("root");
      await advance(release + 25);
      if (name === "a1-q") await edit({ action: "cast" });
      else await kill(id);
      await advance(release + 35);
    }
    await start("a2-turn", 1, true);
    await advance(132);
    await kill(dummy);
    await advance(137);
    await control("root");
    await advance(140);
    await start("a3-turn", 0, true);
    await advance(186);
    await kill(dummy);
    await advance(191);
    await control("root");
    await advance(194);
    await start("q-passive-turn", 1, true);
    await advance(114);
    await edit({ action: "cast" });
    await kill(dummy);
    await advance(125);
    await control("root");
    await advance(131);
    // A new lab epoch resets BattleClock/ActorModel, just like a replay baseline.
    // Keep exactly the captured unit, pose, and presentation window.
    let epoch = 5000;
    for (const entry of captured) {
      const { snapshot, row } = entry;
      id = entry.id;
      snapshot.lab.epoch = ++epoch;
      window.replaySnapshot(snapshot);
      for (let i = 0; i < 120 && window.paint?.tick !== snapshot.tick; i++) await wait();
      await wait();
      await wait();
      if (snapshot.units.some((u) => u.id === id && snapshot.tick >= u.deployStart)) {
        for (let i = 0; i < 120 && !pose(); i++) await wait();
        if (!pose()) throw Error("Missing isolated model " + row.scenario + " " + row.tick);
      }
      if (window.paint?.tick !== snapshot.tick) throw Error("Failed to present isolated snapshot");
      const fresh = pose();
      resets.push({
        scenario: row.scenario,
        tick: row.tick,
        live: row.clip ?? "-",
        liveFrame: row.frame ?? "",
        fresh: fresh?.clip ?? "-",
        freshFrame: fresh ? round(fresh.time * 30) : "",
        outgoing: row.outgoing ?? "",
        freshOutgoing: fresh?.outgoing.map((o) => o.clip + "=" + o.weight.toFixed(2)).join("+") ?? "",
        head: row.head ?? "",
        freshHead: fresh ? checkHelmet(window.rig(fresh.rig), fresh) : "",
      });
    }
    return { rows, resets };
  });
  await mkdir(dir, { recursive: true });
  for (const [name, records] of [
    ["动作实测", report.rows],
    ["快照对比", report.resets],
  ]) {
    const keys = Object.keys(records[0]);
    const csv = [keys.join(","), ...records.map((r) => keys.map((k) => r[k]).join(","))].join("\n") + "\n";
    await writeFile(join(dir, name + ".csv"), csv);
  }
  const missing = report.resets.filter((r) => r.live !== r.fresh);
  const phase = report.resets.filter((r) => r.live === r.fresh && Math.abs(r.liveFrame - r.freshFrame) > 0.01);
  const blends = report.resets.filter(r => r.outgoing !== r.freshOutgoing);
  const skips = [];
  for (const [i, b] of report.rows.entries()) {
    const a = report.rows[i - 1];
    if (!a || a.scenario !== b.scenario || a.clip !== b.clip || !/^Run_/.test(a.clip)) continue;
    if (!/Freeze|Stasis/.test(a.controls) || b.controls) continue;
    // Cyclic wrap is allowed. A held pose must not advance through the duration of control.
    if (b.frame - a.frame > (1.5 * b.movementRate) / 1000 + 0.01)
      skips.push([a.scenario, b.tick, a.controls, a.frame, b.frame]);
  }
  console.log({
    steps: report.rows.length,
    resets: report.resets.length,
    differentClip: missing.length,
    differentFrame: phase.length,
    differentBlend: blends.length,
    skips,
  });
  if (process.argv.includes("--check-continuity")) {
    assert.deepEqual({ missing, phase, blends, skips }, { missing: [], phase: [], blends: [], skips: [] });
    assert.ok(report.resets.every(r => r.head === r.freshHead));
    for (const [scenario, start] of [["run", 219], ["a3-death", 139]]) {
      const death = report.rows.filter(r => r.scenario === scenario && r.clip === "Death");
      assert.equal(death.find(r => r.head === "Head+Helmet")?.tick, start + 8);
      for (const r of death)
        assert.ok(Math.abs(r.frame - (r.tick - start) * 165 / 16) < .001, scenario + " Death speed");
      if (scenario === "run") assert.equal(death.at(-1).tick, start + 15);
    }
    const handoff = report.rows.filter(r => r.scenario === "q-idle" && r.tick >= 86 && r.tick <= 88);
    assert.deepEqual(handoff.map(r => [r.clip, r.blendSource, r.blendTicks, r.weight, r.outgoing]), [
      ["Idle1", "default", 2, 0, "Spell1_Hit=1.00"],
      ["Idle1", "default", 2, .5, "Spell1_Hit=0.50"],
      ["Idle1", "default", 2, 1, ""],
    ]);
    for (const [scenario, tick, old, next, source] of [
      ["a1-q", 104, "Attack1", "Spell1_Hit", "native"],
      ["a3-death", 140, "Attack3", "Death", "entry"],
    ]) {
      const before = report.rows.find(r => r.scenario === scenario && r.tick === tick - 1);
      const after = report.rows.find(r => r.scenario === scenario && r.tick === tick);
      assert.ok(before.clip === old && before.frame > 60);
      assert.deepEqual([after.clip, after.blendSource, after.blendTicks, after.weight, after.outgoing],
        [next, source, 0, 1, ""]);
    }
  }
}
