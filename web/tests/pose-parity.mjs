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
      export * from "./src/battle-motion.ts";
      export * from "./src/models/player.ts";
      export * from "./src/motion-history.ts";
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
  profileFor,
  motionFor,
  restoreMotion,
  sharedBody,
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
async function rig(u) {
  const p = profileFor(u);
  const buf = readFileSync(
    new URL("../public/media/models/" + sharedBody(p.asset) + ".glb", import.meta.url),
  );
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(() => ({
    name: "headless",
    loadTexture() {
      return Promise.resolve(null);
    },
  }));
  const { scene, animations } = await loader.parseAsync(
    buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    "",
  );
  scene.scale.setScalar(p.scale);
  const seq = new MotionSequence(p, (c) => animations.find((a) => a.name === c)?.duration);
  const player = new AnimationPlayer(scene);
  for (const clip of animations) {
    if (clip.name === p.additive) clip.blendMode = AdditiveAnimationBlendMode;
    player.actions.set(clip.name, player.mixer.clipAction(clip));
  }
  const sample = (unit, m, t, f) =>
    player.sample(m, t, f, { profile: p, sequence: seq, lastUnit: unit, applyClipVisibility() {} });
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
    seq,
    player,
    advance,
    sample,
    bones,
    view: () => [player.playing().clip, Number(player.playing().time.toFixed(5))],
  };
}

let checks = 0;
function compare(label, a, b) {
  const first = a.bones(),
    second = b.bones();
  assert.ok(first.size && first.size === second.size);
  assert.deepEqual(a.view(), b.view(), label);
  for (const [key, m] of first) {
    const other = second.get(key);
    assert.ok(
      other && m.elements.every((x, i) => Math.abs(x - other.elements[i]) <= 1e-5),
      label + " / " + key,
    );
  }
  checks++;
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
