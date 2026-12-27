// Compare the final weighted pose, not just clip selection. Omit only textures.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
const res = await build({
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  stdin: {
    contents: `
      export * from "./src/motion/index.ts";
      export * from "./src/models/player.ts";
      export { modelSurfaces } from "./src/models/surfaces.ts";
      export * from "./src/motion/history.ts";
      export { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
      export { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
      export { AdditiveAnimationBlendMode } from "three";`,
    resolveDir: fileURLToPath(new URL("../", import.meta.url)),
  },
});
const {
  GLTFLoader,
  MeshoptDecoder,
  AdditiveAnimationBlendMode,
  MotionSequence,
  AnimationPlayer,
  modelSurfaces,
  profileFor,
  motionFor,
  restoreMotion,
  sharedBody,
  castPack,
  skillPacks,
} = await import(
  "data:text/javascript;base64," + Buffer.from(res.outputFiles[0].contents).toString("base64")
);

function unit(kind) {
  return {
    id: 1,
    kind,
    team: 0,
    hp: 100,
    maxHp: 100,
    activity: "Idle",
    attack: null,
    controls: [],
    since: 0,
    deployStart: 0,
    readyTick: 0,
    movementRate: 1000,
    visual: {},
  };
}
globalThis.self = globalThis;
async function rig(u, withSkills = false) {
  const p = profileFor(u);
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(() => ({
    name: "headless",
    loadTexture() {
      return Promise.resolve(null);
    },
  }));
  function load(stem) {
    const buf = readFileSync(new URL("../public/media/models/" + stem + ".glb", import.meta.url));
    return loader.parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "");
  }
  const { scene, animations } = await load(sharedBody(p.asset));
  if (withSkills) {
    for (const pack of new Set(skillPacks(p).map(skill => castPack(p, skill)))) {
      for (const clip of (await load(pack)).animations)
        if (!animations.some(a => a.name === clip.name)) animations.push(clip);
    }
  }
  scene.scale.setScalar(p.scale);
  const seq = new MotionSequence(p, (c) => animations.find((a) => a.name === c)?.duration);
  const player = new AnimationPlayer(scene);
  for (const clip of animations) {
    if (clip.name === p.additive) clip.blendMode = AdditiveAnimationBlendMode;
    player.actions.set(clip.name, player.mixer.clipAction(clip));
  }
  const surfaces = modelSurfaces(scene, p);
  const sample = (unit, m, t, f) =>
    player.sample(m, t, f, { profile: p, sequence: seq, lastUnit: unit,
      applyClipVisibility(clip, time) { surfaces?.(clip, time); } });
  const advance = (unit, t, held = false) =>
    sample(unit, seq.resolve(motionFor(unit, p, t), t, held), t, held);
  const bones = () => {
    scene.updateMatrixWorld(true);
    const out = new Map();
    scene.traverse((o) => {
      if (o.isBone) out.set(o.name, o.matrixWorld.clone());
    });
    return out;
  };
  return {
    p,
    scene,
    seq,
    player,
    advance,
    sample,
    bones,
    view: () => [player.playing().clip, Number(player.playing().time.toFixed(5))],
  };
}

// Drive the real mixer through the calibrated windup, including speed changes
// and the case where the entire cost is covered by the first step.
const content = name => JSON.parse(readFileSync(new URL("../../content/" + name + ".json", import.meta.url)));
const catalog = content("attack_nodes"), costs = content("attack_timing"), rules = content("battle_rules");
const speeds = [[500], [1000], [1250], [1500], [2000], [1000, 500, 500, 1500], [500, 1250, 2000]];
let releases = 0;
for (const [kind, forms] of Object.entries(catalog.units)) {
  if (kind === "princess_tower") continue; // Static body with no attack track.
  for (const [form, asset] of Object.entries(forms)) {
    const base = { ...unit(kind), team: Number(form === "red"), alternateForm: form === "alternate" };
    const rigged = await rig(base, true);
    const stats = base.alternateForm ? rules[kind].transformed_stats : rules[kind];
    const timing = costs[kind][base.alternateForm ? "alternate" : "base"];
    let start = 10;
    for (const [role, list] of Object.entries(catalog.profiles[asset])) {
      for (const [segment, node] of list.entries()) {
        const interval = Math.ceil(20 * (stats.attack_pattern?.[segment] ?? stats.interval));
        const windup = Math.round(interval * timing[role][segment % timing[role].length] / 1000);
        const { roles, timing: ranges } = rigged.p;
        const split = (role === "empowered_attack" && roles?.empowered_attack_hit || roles?.attack_hit)?.[segment];
        const marker = split ? (ranges?.attack_hit_clip_ranges?.[segment]?.[0] ?? 0) : node.markerUs / 1e6;
        for (const rates of speeds) {
          const label = [kind, form, role, segment, rates].join("/");
          start += 100;
          const cue = { nocturne: "effect_shield:start", sion: "shield:explode" }[kind];
          const visual = cue && !base.alternateForm ? { action: [cue, start - 2, start + 8] } : {};
          rigged.advance(base, start - 4);
          rigged.advance({ ...base, visual }, start - 1);
          let left = windup, last = 0;
          for (let tick = start; left > 0; tick++) {
            const rate = rates[Math.min(tick - start, rates.length - 1)];
            left = Math.max(0, left - rate);
            const release = tick + Math.ceil(left / rate);
            const attack = { start, role, segment, cycle: segment + 1, release, released: !left,
              end: release + 1 + Math.ceil(Math.max(0, interval * 1000 - Math.max(rate, windup)) / rate),
              phaseTick: tick, progress: Math.floor(1000 * (1 - left / Math.max(1, windup - rates[0]))),
              first: role === "first_strike_attack", empowered: role === "empowered_attack",
              hyperCharge: role === "active_buff_attack" };
            const pose = kind === "pantheon" && !left
              ? { swingPlayback: { segment, start, tick, release, elapsed: 0, rate, windup } } : visual;
            rigged.advance({ ...base, activity: left ? "Windup" : "Recover", attack,
              visual: pose, since: left ? start : tick }, tick);
            const shown = rigged.player.playing(true);
            if (left) {
              assert.equal(shown.clip, node.clip, label);
              assert.ok(shown.time >= last - 1e-5, label);
              last = shown.time;
            } else {
              assert.equal(shown.clip, split ?? node.clip, label);
              assert.ok(Math.abs(shown.time - marker) < 0.001, label);
              assert.ok(shown.weight > .999 && shown.outgoing.every(o => o.weight < .001), label);
              if (kind === "soul_tentacle") {
                // The graph's ground sound starts while the arm still winds up.
                // Measure the mixed pose independently of the configured marker.
                const bones = rigged.bones();
                for (const n of ["Tentacle7", "Tentacle10", "Tentacle13"]) {
                  const [, y, z] = bones.get(n).elements.slice(12);
                  assert.ok(Math.abs(y) < 30 * rigged.p.scale && z > 400 * rigged.p.scale, label + "/" + n);
                }
              }
              releases++;
            }
          }
        }
      }
    }
    rigged.player.mixer.stopAllAction();
  }
}
console.log(releases, "weighted GLB releases at constant and changing attack speeds");

for (const kind of ["void_spawn", "void_spawn_single"]) {
  const { p, player } = await rig(unit(kind));
  const duration = player.actions.get(p.death.clip).getClip().duration;
  assert.ok(p.death.holdEnd && p.death.ticks === Math.ceil(duration * 20),
    kind + " ordinary death keeps the native body time, independent of particle tails");
}

let checks = 0;
function compareBones(label, first, second) {
  assert.ok(first.size && first.size === second.size);
  for (const [key, m] of first) {
    const other = second.get(key);
    assert.ok(
      other && m.elements.every((x, i) => Math.abs(x - other.elements[i]) <= 1e-5),
      label + " / " + key,
    );
  }
  checks++;
}
function compare(label, a, b) {
  assert.deepEqual(a.view(), b.view(), label);
  compareBones(label, a.bones(), b.bones());
}

// Rek'Sai stays locked for one second, but the emergence clip runs at 1x.
// Seeking into the idle fill must also restore the final blend from W.
{
  const start = 21, readyTick = start + rules.reksai.deploy_time * 20;
  assert.equal(readyTick, start + 20);
  const base = { ...unit("reksai"), activity: "Deploying", since: 5, deployStart: start, readyTick };
  const live = await rig(base);
  for (const offset of [0, 5, 10, 17, 17.25, 17.5, 18, 19, 19.75]) {
    const tick = start + offset;
    live.advance(base, tick);
    const pose = live.player.playing(true);
    const age = offset / 20, clipEnd = 26 / 30;
    assert.equal(pose.clip, age < clipEnd ? "Spell2_Knockup" : "Idle1_Base");
    assert.ok(Math.abs(pose.time - (age < clipEnd ? age : age - clipEnd)) < 1e-5);
    if (offset === 19.75) assert.equal(pose.weight, 1);
    if (offset === 10 || offset === 18 || offset === 19) {
      const seek = await rig(base);
      restoreMotion({ keys: [[start, base]] }, base, tick, seek.p, seek.seq, seek.sample);
      seek.advance(base, tick);
      compare("emergence / seek " + offset, live, seek);
    }
  }
  live.advance({ ...base, activity: "March", since: readyTick }, readyTick);
  assert.equal(live.view()[0], "Run1");
}

// The host owns all three phases. Only the attack after a full wake
// responds to attack speed. Test both a direct fold-to-wake and a long sleep.
for (const [wake, windup] of [[50, 2], [66, 3], [120, 4], [66, 9]]) {
  const base = { ...unit("evolution_turret"), readyTick: 20 };
  const live = await rig(base);
  const start = wake + 20, release = start + windup;
  const attack = { start, release, cycle: 1, end: release + 12, released: false };
  const keys = [
    [0, { activity: "Deploying", since: 0 }],
    [20, { activity: "Idle", since: 20 }],
    [30, { activity: "Folding", since: 30 }],
    ...(wake > 50 ? [[50, { activity: "Dormant", since: 50, dormant: true }]] : []),
    [wake, { activity: "Waking", since: wake }],
    [start, { activity: "Windup", since: start, attack }],
    [release, { activity: "Recover", since: release, attack: { ...attack, released: true } }],
  ];
  for (let t = 0; t <= release + 1; t++) {
    const u = { ...base, ...keys.findLast(([at]) => at <= t)[1] };
    live.advance(u, t);
    const pose = live.player.playing(true);
    if (t >= 30 && t < 50) {
      assert.equal(pose.clip, "Deactivate");
      assert.ok(Math.abs(pose.time - (t - 30) / 20) < 1e-6);
    }
    if (t >= 50 && t < wake) assert.equal(pose.clip, "Deactivate_Idle");
    if (t >= wake && t < start) {
      assert.equal(pose.clip, "Activate");
      assert.ok(Math.abs(pose.time - (t - wake) / 20 * 32 / 30) < 1e-6);
      if (t === wake + 8) {
        const root = live.scene.getObjectByName("Root");
        assert.ok(root.getWorldPosition(root.position.clone()).y > 65, "full launch arc");
      }
    }
    if (t === release) {
      assert.equal(pose.clip, "Attack1");
      assert.equal(pose.weight, 1);
      assert.ok(Math.abs(pose.time - 12.775 / 30) < 1e-6);
    }
    if ([30, 31, 49, 50, 51, wake, wake + 1, wake + 8, start - 1, start, start + 1, release, release + 1].includes(t)) {
      const seek = await rig(u);
      restoreMotion({ keys }, u, t, seek.p, seek.seq, seek.sample);
      seek.advance(u, t);
      compare("turret wake / seek " + [wake, windup, t], live, seek);
    }
  }
}

// Skin0 Death snaps the helmet on entry, then swaps heads at source frame
// 77. Check the same poses at native speed and in the battle removal window.
{
  const u = unit("pantheon");
  const native = await rig(u), live = await rig(u);
  const { death } = live.p;
  const duration = live.player.actions.get(death.clip).getClip().duration;
  assert.ok(Math.abs(duration - 5.5) < 1e-5);
  assert.equal(death.ticks, 16);
  function heads(r) {
    const parts = [];
    r.scene.traverseVisible(o => {
      if (o.isSkinnedMesh && /head|helm/i.test(o.material.name)) parts.push(o.material.name);
    });
    return parts.sort();
  }
  const covered = ["HeadHelmet", "Helmet"];
  const exposed = ["Head", "Helmet"];
  for (const r of [native, live]) {
    r.advance(u, 0);
    assert.deepEqual(heads(r), covered);
  }
  for (const frame of [0, 22, 36, 76.99, 77, 82.5, 154, 164.99, 50, 100]) {
    for (const [r, span] of [[native, duration * 20], [live, death.ticks]]) {
      r.sample(u, { ...death, key: "death", start: 0, end: span }, frame / 30 / duration * span, false);
      assert.deepEqual(heads(r), frame >= 77 ? exposed : covered, "head at " + frame);
      const pose = r.bones();
      const expected = pose.get("C_Helmet_Snap").elements;
      assert.ok(pose.get("C_Helmet").elements.every((n, i) => Math.abs(n - expected[i]) < 1e-5));
    }
    compare("Pantheon Death frame " + frame, native, live);
  }
  const fresh = await rig(u);
  for (const r of [live, fresh]) r.sample(u, { key: "idle", clip: r.p.idle, start: 20 }, 23, false);
  assert.deepEqual(heads(live), covered);
  compare("Pantheon restored after Death", fresh, live);
}

// Compare against an uninterrupted sample at the same instant. Skip a
// render step, then interrupt the fade again while both poses contribute.
for (const segment of [0, 1, 2]) {
  const base = unit("pantheon");
  const swingPlayback = { segment, start: 0, release: 3, tick: 3, elapsed: 0, windup: 3426, rate: 1000 };
  const tail = { ...base, visual: { swingPlayback } };
  const run = { ...base, activity: "March", since: 28 };
  const hit = { ...base, activity: "Windup", since: 29,
    attack: { segment: segment + 1, start: 29, release: 32, end: 47 } };
  const reference = await rig(base), live = await rig(base);
  const pose = () => live.player.playing(true);
  for (const r of [reference, live]) r.advance(tail, 26);
  reference.advance(tail, 28);
  const clip = "Attack" + (segment + 1);
  assert.equal(reference.view()[0], clip);
  assert.ok(reference.view()[1] * 30 > 60);
  live.advance(run, 28);
  assert.deepEqual([pose().clip, pose().blendSource, pose().blendTicks], ["Run_Base", "default", 2]);
  compareBones(clip + " return to run", reference.bones(), live.bones());
  reference.advance(run, 28);
  reference.advance(run, 29);
  live.advance(hit, 29);
  assert.deepEqual(pose().outgoing, [{ clip, weight: .5 }, { clip: "Run_Base", weight: .5 }]);
  compareBones(clip + " interrupted run to attack", reference.bones(), live.bones());
  live.advance(hit, 29.5);
  assert.deepEqual([pose().blendSource, pose().blendTicks, pose().weight], ["native", 1, .5]);
  live.advance(hit, 30);
  assert.equal(pose().weight, 1);
  assert.deepEqual(pose().outgoing, []);
}
for (const [kind, name, clip] of [
  ["void_gate", "summon", "Spit"],
  ["target_dummy", "hit", "Hit"],
  ["powder_keg", "hit", "Timer"],
]) {
  const u = unit(kind),
    v = { ...u, bodyAction: [name, 10, 5] };
  const a = await rig(u),
    b = await rig(u),
    late = await rig(u);
  const keys = [
    [0, u],
    [10, v],
  ];
  for (let t = 0; t <= 12; t++) a.advance(t < 10 ? u : v, t);
  restoreMotion({ keys }, v, 12, b.p, b.seq, b.sample);
  b.advance(v, 12);
  late.advance(v, 12);
  assert.equal(a.view()[0], clip);
  compare("live / seek " + kind, a, b);
  compare("live / late model " + kind, a, late);
  const frozen = await rig(u);
  a.advance(v, 13, true);
  restoreMotion(
    { keys: [...keys, [13, { ...v, frozenAt: 13 }]] },
    v,
    21,
    frozen.p,
    frozen.seq,
    frozen.sample,
  );
  frozen.advance(v, 13, true);
  compare("frozen " + kind, a, frozen);
  for (let t = 22; t <= 65; t++) a.advance(u, t);
  const repeated = await rig(u);
  for (let t = 0; t <= 65; t++) repeated.advance(t < 10 ? u : v, t);
  assert.notEqual(repeated.view()[0], clip, kind + " event must expire");
}
for (const kind of ["ashe", "melee_minion", "aurelionsol", "jinx", "sett"]) {
  const u = { ...unit(kind), activity: "March" },
    v = { ...u, movementRate: 500, rateSince: 30 };
  const results = [];
  for (const sub of [1, 3, 6, 0, -1]) {
    const a = await rig(u);
    if (sub > 0) for (let t = 0; t <= 40 * sub; t++) a.advance(t / sub < 30 ? u : v, t / sub);
    else if (sub === 0) {
      restoreMotion(
        {
          keys: [
            [0, u],
            [30, v],
          ],
        },
        v,
        40,
        a.p,
        a.seq,
        a.sample,
      );
      a.advance(v, 40);
    } else {
      for (let t = 0; t < 29; t++) a.advance(u, t);
      for (let t = 32; t <= 40; t++) a.advance(v, t);
    }
    results.push(a);
  }
  for (const [index, other] of results.slice(1).entries())
    compare(kind + " / " + ["60 Hz", "120 Hz", "seek", "skipped speed change"][index], results[0], other);
  if (kind === "ashe") assert.deepEqual(results[0].view(), ["Run", 1.75]);
}
const u = unit("ashe"),
  v = { ...u, activity: "March", since: 10 };
for (const cadence of [1, 3, 6]) {
  const a = await rig(u),
    b = await rig(u);
  for (let i = 0; i < 10 * cadence; i++) a.advance(u, i / cadence);
  b.advance(u, 9);
  for (let i = 10 * cadence; i <= 11 * cadence; i++) a.advance(v, i / cadence);
  b.advance(v, 11);
  assert.equal(b.player.playing(true).outgoing[0].weight, 0.5);
  compare("skipped transition", a, b);
  const idle = { ...u, since: 11 };
  a.advance(idle, 11);
  b.advance(idle, 11);
  a.advance(idle, 12);
  b.advance(idle, 12);
  compare("interrupted transition", a, b);
}
// Freezing a stable loop should not replay a run entrance on thaw. The
// capture tick and the first free tick are consecutive in animation time.
for (const kind of ["ashe", "jinx", "gwen", "aurelionsol", "gnar"]) {
  const run = { ...unit(kind), activity: "March" };
  const reference = await rig(run), resumed = await rig(run), restored = await rig(run);
  for (let t = 0; t <= 40; t++) {
    reference.advance(run, t);
    resumed.advance(run, t, t === 40);
  }
  const keys = [[0, run], [40, { ...run, frozenAt: 40 }], [50, run]];
  restoreMotion({ keys }, run, 51, restored.p, restored.seq, restored.sample);
  for (let t = 41; t <= 42; t++) {
    reference.advance(run, t);
    resumed.advance(run, t + 9);
  }
  restored.advance(run, 51);
  compare(kind + " / resumed run", reference, resumed);
  compare(kind + " / restored run", resumed, restored);
}
console.log(checks, "GLB pose comparisons at speed changes, blends, event reactions, freeze and seek");
