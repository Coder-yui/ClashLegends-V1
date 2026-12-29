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
      export { placementLift } from "./src/motion/deployment.ts";
      export { clipEmissions } from "./src/effects/bindings/animation-effects.ts";
      export { sampleInstances } from "./src/effects/sampling.ts";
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
  placementLift,
  clipEmissions,
  sampleInstances,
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
      // The ice pillar preview animates meshes directly without a skeleton.
      if (o.isBone || (u.kind === "pillar_of_ice" && o.isMesh)) out.set(o.name, o.matrixWorld.clone());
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

// The server can change since on the step after placement. Neither the
// original pose nor the source clock used by the SFX bank should move with it.
const fitted = content("deployment_frames");
for (const kind of [...Object.keys(fitted.endFrame), ...Object.keys(fitted.approved), ...Object.keys(fitted.cuts),
  "void_spawn_single", "voidmite", "apex_turret",
  "jax", "powder_keg", "vine_lasher", "sion", "sivir",
  "ornn", "tristana", "sun_disc"]) {
  const start = 5, ticks = (rules[kind].deploy_time ?? 1) * 20;
  const base = { ...unit(kind), activity: "Deploying", since: start, deployStart: start, readyTick: start + ticks };
  const later = { ...base, since: start + 1 };
  const live = await rig(base);
  live.advance(base, start);
  const { clip, clipDuration: length, time } = live.player.playing();
  const cut = fitted.cuts[kind];
  const from = cut ? cut.startFrame / fitted.fps : 0;
  const to = cut ? cut.endFrame / fitted.fps : length;
  if (cut) {
    assert.equal(clip, cut.clip, kind);
    assert.ok(0 <= from && from < to && to <= length + 1e-5, kind);
    if (kind === "samira") assert.ok(Math.abs(to - length) < 1e-5, "Samira ends on the last frame");
    if (kind === "kayn_assassin") assert.ok(!live.player.actions.has("Deploy_Assassin"));
  }
  assert.equal(time, from, kind);
  const approval = fitted.approved[kind];
  const frames = approval?.endFrame ?? fitted.endFrame[live.p.asset === "void_spawn" ? "void_spawn" : kind];
  if (approval) {
    assert.equal(ticks, approval.seconds * 20, kind);
    assert(length >= 2 * approval.seconds, kind);
    assert.equal(clip, kind === "scarecrow" ? "fiddlesticks_respawn" :
      kind === "soul_tentacle" ? "illaoiminion_spawn" : "Respawn", kind);
  }
  if (frames) assert.ok(Math.abs(length - frames / fitted.fps) < 1e-5, kind);
  const landing = kind === "daisy" ? [18.84, 18.86] : [];
  for (const dt of [.5, 1, 1.25, ticks / 2, ...landing, ticks - .25]) {
    const u = dt < 1 ? base : later, tick = start + dt;
    live.advance(u, tick);
    const pose = live.player.playing();
    assert.equal(pose.clip, clip, kind);
    assert.ok(Math.abs(pose.time - (from + (to - from) * dt / ticks)) < 1e-5, kind + " / deployment " + dt);
    if (clip === "Crab_Spawn") {
      const [dust] = clipEmissions(u, pose, tick);
      assert.ok(dust.mark.scaleTime && Math.abs(dust.sampleRate - length * 20 / ticks) < 1e-5);
      assert.equal(dust.elapsed, pose.time);
    }
    if (kind === "daisy" || kind === "voidmite") {
      const marks = clipEmissions(u, pose, tick);
      const expected = kind === "voidmite" ? ["voidmite/hatch"] : dt < 18.85
        ? ["daisy/spawn"] : ["daisy/spawn", "daisy/ready_flash", "ivern/spawn"];
      assert.deepEqual(marks.map(e => e.mark.system), expected);
      for (const event of marks) {
        const offset = (event.mark.frame ?? 0) * ticks / 40;
        assert(event.mark.scaleTime);
        assert.ok(Math.abs(event.born - start - offset) < 1e-5);
        assert.ok(Math.abs(event.elapsed - (dt - offset) * 40 / ticks / 30) < 1e-5);
        if (event.mark.finish) assert.ok(Math.abs(event.sampleRate - 40 / 30 * 20 / ticks) < 1e-5);
      }
    }
    if (kind === "scarecrow") {
      const [soul] = clipEmissions(u, pose, tick);
      assert.equal(soul.mark.system, "fiddlesticks/respawn_soul");
      assert.equal(soul.born, start);
      assert(soul.mark.scaleTime && Math.abs(soul.elapsed - dt / 20 * 2.15) < 1e-5);
    }
  }
  const seek = await rig(base), tick = start + ticks - .25;
  restoreMotion({ keys: [[start, base], [start + 1, later]] }, later, tick, seek.p, seek.seq, seek.sample);
  seek.advance(later, tick);
  compare(kind + " / fitted deployment", live, seek);
  if (cut) {
    // The outgoing pose must stop at the cut, even if the render skips readiness.
    const ready = start + ticks, idle = { ...later, activity: "Idle", since: ready };
    live.advance(idle, ready + .25);
    assert.equal(live.player.playing().clip, live.p.idle, kind);
    const outgoing = live.player.actions.get(clip);
    if (outgoing.getEffectiveWeight() > 0) assert.ok(Math.abs(outgoing.time - to) < 1e-5, kind);
    const replay = await rig(base);
    restoreMotion({ keys: [[start, base], [start + 1, later], [ready, idle]] },
      idle, ready + .25, replay.p, replay.seq, replay.sample);
    replay.advance(idle, ready + .25);
    compare(kind + " / deployment exit", live, replay);
  }
}

// Readiness releases gameplay, not the pose. Compare a first-step exit
// against an idle opening that can reach late, frame-bound effects.
for (const [kind, clip] of Object.entries(fitted.interruptible)) {
  const start = 5, ready = start + (rules[kind].deploy_time ?? 1) * 20;
  const base = { ...unit(kind), activity: "Deploying", deployStart: start, since: start, readyTick: ready };
  const waiting = { ...base, activity: "Idle", since: ready, hidden: kind === "twitch" };
  const live = await rig(base);
  const length = live.player.actions.get(clip).getClip().duration;
  assert(length > (ready - start) / 20, kind);
  if (kind.startsWith("kayn")) assert(![...live.player.actions.keys()].some(name => name.startsWith("Deploy_")));
  const end = start + length * 20;
  for (const tick of [start, start + 1, ready - .25, ready, ready + .5, end - .25]) {
    live.advance(tick < ready ? base : waiting, tick);
    const pose = live.player.playing();
    assert.equal(pose.clip, clip, kind);
    assert(Math.abs(pose.time - (tick - start) / 20) < 1e-5, kind + " / unscaled " + tick);
  }
  const seek = await rig(base);
  restoreMotion({ keys: [[start, base], [ready, waiting]] }, waiting, end - .25, seek.p, seek.seq, seek.sample);
  seek.advance(waiting, end - .25);
  compare(kind + " / still waiting", live, seek);
  live.advance(waiting, end + .5);
  assert.deepEqual(live.view(), [waiting.hidden ? "Idle_Stealth" : live.p.idle, .025], kind);
  const moving = { ...base, activity: "March", since: ready };
  const run = await rig(base);
  run.advance(base, ready - .25);
  run.advance(moving, ready);
  assert.notEqual(run.player.playing().clip, clip, kind + " / walk immediately");
  run.advance({ ...waiting, since: ready + 3 }, ready + 3);
  assert.notEqual(run.player.playing().clip, clip, kind + " / never resume");
  if (kind === "kayn") {
    const combat = await rig(base, true);
    combat.advance(base, ready - .5);
    const attack = { role: "attack", cycle: 1, segment: 0, start: ready, release: ready + 5, end: ready + 20 };
    combat.advance({ ...waiting, activity: "Windup", attack }, ready);
    assert.equal(combat.player.playing().clip, "Attack1");
    const castStart = ready + 2;
    combat.advance({ ...waiting, skill: "kayn.reaping-slash", activity: "Channeling",
      since: castStart, castStart, castEnd: castStart + 20 }, castStart);
    assert.equal(combat.player.playing().clip, "Spell1_Dash");
  }
  if (kind === "aurelionsol" || kind === "sett") {
    const check = await rig(base);
    for (const [dt, n] of kind === "sett" ? [[33, 0], [34, 1]] : [[31, 0], [32, 1], [40, 2]]) {
      check.advance(waiting, start + dt);
      const marks = clipEmissions(waiting, check.player.playing(), start + dt);
      assert.equal(marks.length, n, kind + " / particle marker " + dt);
      assert(marks.every(e => e.mark.finish && e.mark.fullEmission));
    }
  }
}

// A finite cutoff makes a bound quad disappear, even when set in the future.
// Interrupt before the first visible flash. Its own two-second lifetime wins.
{
  const flash = { name: "sett/gleam", start: 34, sampleAge: .05, persistent: true, seen: false,
    animation: { lastTick: 35, finish: "natural" }, scale: .4, dimensions: {}, calibratedScale: .4 };
  const scene = { instances: new Map([["flash", flash]]), tracks: new Map() };
  const sample = tick => sampleInstances(scene, { tick, frame: {}, units: new Map() });
  sample(37);
  assert.equal(flash.cutoff, undefined);
  assert(Math.abs(flash.sampleAge - .15) < 1e-5 && scene.instances.has("flash"));
  sample(75);
  assert(!scene.instances.has("flash"));
}

// The hand-placed cards count backwards from readiness on the regular idle.
// Two short loops wrap during the first step. Height is independent of clip time.
for (const kind of [
  "anivia", "ashe", "darius", "olaf", "pix", "sona", "tryndamere", "blitzcrank",
  "corki", "graves", "hecarim", "jayce", "lulu", "malphite", "malzahar", "nocturne", "ziggs",
  "olaf_single", "pix_single", "anivia_egg",
]) {
  const start = 5, readyTick = start + 20;
  const base = { ...unit(kind), activity: "Deploying", deployStart: start, since: start, readyTick };
  const later = { ...base, since: start + 1 };
  const live = await rig(base);
  const idle = live.p.idle, length = live.player.actions.get(idle).getClip().duration;
  assert.equal(live.p.deploy, idle, kind);
  assert.deepEqual([0, 3, 6, 19].map(t => placementLift(base, start + t)), [80, 40, 0, 0]);
  let height = Infinity;
  for (const dt of [0, .5, 1, 2.75, 5.75, 6, 7, 15, 19.75]) {
    const tick = start + dt, u = dt < 1 ? base : later;
    live.advance(u, tick);
    const pose = live.player.playing();
    const expected = length ? (length * Math.ceil(1 / length) - 1 + dt / 20) % length : 0;
    assert.equal(pose.clip, idle, kind);
    assert.ok(Math.abs(pose.time - expected) < 1e-5, kind + " / idle tail " + dt);
    const lift = placementLift(u, tick);
    assert.ok(dt < 6 ? lift > 0 && lift < height : lift === 0, kind);
    height = lift;
    if (dt === 2.75 || dt === 15) {
      const seek = await rig(base);
      restoreMotion({ keys: [[start, base], [start + 1, later]] }, u, tick, seek.p, seek.seq, seek.sample);
      seek.advance(u, tick);
      compare(kind + " / placement seek " + dt, live, seek);
    }
  }
  live.advance({ ...base, activity: "Idle", since: readyTick }, readyTick);
  assert.deepEqual(live.view(), [idle, 0], kind);
}
// In-place rebirth and arriving companions must never gain a second drop.
for (const [kind, delay] of [["anivia", 0], ["anivia_egg", 1], ["pix", 0], ["pix_single", 0]]) {
  const u = { ...unit(kind), deployStart: 5, readyTick: 5 + delay };
  assert.equal(placementLift(u, 5), 0, kind);
  assert.ok(!motionFor(u, profileFor(u), 5).tail, kind);
}
for (const kind of ["voidfish", "voidfish_ranged_single", "demacian_standard", "jack_in_the_box",
  "melee_minion", "ranged_minion", "siege_minion", "super_minion", "voidfish_ranged",
  "voidfish_ranged_army", "gold_ward", "ekko"]) {
  const u = { ...unit(kind), activity: "Deploying", readyTick: 20 };
  assert.equal(placementLift(u, 0), 0, kind);
  assert.ok(!motionFor(u, profileFor(u), 0).tail, kind);
}

// The host lock contains a complete 1x deployment followed by ordinary idle.
// Up and Spawn leave less than one simulation step for the blend before ready.
for (const [kind, clip, frames] of [
  ["gold_ward", "sightward_base_idlein", 12], ["queen_nest", "reksaitunnel_spawn", 15],
  ["ekko", "Idle_In", 25], ["garen", "Respawn_Base", 28], ["thorn_spitter", "Up", 29],
  ["void_gate", "Spawn", 50], ["reksai", "Spell2_Knockup", 26], ["pillar_of_ice", "Rise", 11],
]) {
  const start = 21, readyTick = start + (rules[kind].deploy_time ?? 1) * 20;
  assert.equal(readyTick, start + (kind === "void_gate" ? 34 : 20));
  const base = { ...unit(kind), activity: "Deploying", deployStart: start, since: start, readyTick };
  const later = { ...base, since: kind === "reksai" ? 5 : start + 1 };
  const live = await rig(base);
  const cut = start + frames / 30 * 20;
  const keys = [[start, base], [start + 1, later]];
  async function compareSeek(tick, u) {
    const seek = await rig(base);
    restoreMotion({ keys }, u, tick, seek.p, seek.seq, seek.sample);
    seek.advance(u, tick);
    compare(kind + " / deploy seek " + tick, live, seek);
  }
  const boundary = Number.isInteger(cut) ? [cut] : [];
  for (const tick of [start, start + 1, start + 5, cut - .1, ...boundary, cut + .25, readyTick - .25]) {
    live.advance(tick === start ? base : later, tick);
    const pose = live.player.playing(true);
    const idle = tick >= cut;
    assert.equal(pose.clip, idle ? live.p.idle : clip, kind);
    const seconds = pose.clipDuration ? (tick - (idle ? cut : start)) / 20 % pose.clipDuration : 0;
    assert.ok(Math.abs(pose.time - seconds) < 1e-5, kind + " / " + tick);
    if (tick === cut + .25) {
      if (kind === "ekko") {
        assert.deepEqual([pose.blendSource, pose.blendTicks, pose.weight], ["native", 0, 1]);
      } else {
        assert.ok(pose.weight > 0 && pose.weight < 1 && pose.outgoing.some(o => o.clip === clip), kind);
      }
      await compareSeek(tick, later);
    }
    if (tick === start + 5) await compareSeek(tick, later);
    if (kind === "reksai" && tick === readyTick - .25) assert.equal(pose.weight, 1);
  }
  const march = ["garen", "ekko", "reksai"].includes(kind);
  const ready = { ...base, activity: march ? "March" : "Idle", since: readyTick,
    bodyAction: kind === "void_gate" ? ["summon", readyTick, 1] : undefined };
  keys.push([readyTick, ready]);
  live.advance(ready, readyTick);
  if (kind === "reksai") assert.equal(live.view()[0], "Run1");
  if (kind === "void_gate") assert.deepEqual(live.view(), ["Spit", 0]);
  if (!march) {
    const body = live.player.current;
    assert.equal(body.getClip().name, live.p.idle);
    if (body.getClip().duration) assert.ok(Math.abs(body.time - (readyTick - cut) / 20) < 1e-5, kind);
  }
  await compareSeek(readyTick, ready);
  live.advance(ready, readyTick + .5);
  await compareSeek(readyTick + .5, ready);
  const sparse = await rig(base);
  sparse.advance(later, start + 5);
  sparse.advance(ready, readyTick + .5);
  compare(kind + " / skipped idle", live, sparse);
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
