// A late melee cue must not rewind the live mixer even for one render.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const { outputFiles } = await build({
  write: false, bundle: true, platform: "node", format: "esm",
  stdin: {
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
    contents: `
      export { BattleModels } from "./models/scene";
      export { AnimationPlayer } from "./models/player";
      export { profileFor, motionFor } from "./battle-motion";
      export { Object3D, AnimationClip, NumberKeyframeTrack } from "three";
    `,
  },
});
const { BattleModels, AnimationPlayer, profileFor, motionFor, Object3D, AnimationClip, NumberKeyframeTrack } =
  await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

function sample(collect) {
  const u = { id: 1, kind: "melee_minion", team: 0, controls: [], activity: "Recover",
    attack: { start: 1, release: 10, end: 25, cycle: 1, released: true, segment: 0 } };
  const profile = profileFor(u);
  const root = new Object3D();
  const player = new AnimationPlayer(root);
  const motion = motionFor(u, profile, 13);
  const track = new NumberKeyframeTrack(".position[x]", [0, 2], [0, 20]);
  const clip = new AnimationClip(motion.clip, 2, [track]);
  player.actions.set(clip.name, player.mixer.clipAction(clip));
  const actor = { profile, actions: player.actions, hands: [], applyClipVisibility() {},
    sample(m, tick, frozen) { player.sample(m, tick, frozen, actor); } };
  actor.sample(motion, 13, false);
  const metrics = { meleeContacts: 0, maxMarkerError: 0, maxDisplayDelayMs: 0 };
  const scene = { actors: new Map([[1, actor]]), seq: 0, collect, metrics };
  const cues = [{ seq: 1, tick: 10, fact: { kind: "attackReleased", data: { source: 1 } } }];
  BattleModels.prototype.consumeEvents.call(scene, { cues }, 13, new Map([[1, u]]));
  assert.equal(metrics.meleeContacts, Number(collect));
  assert.ok(metrics.maxMarkerError < .00001);
  const result = [player.playing(true), root.position.x];
  player.dispose();
  return result;
}
assert.deepEqual(sample(true), sample(false));
console.log("Late melee diagnostics preserve the mixer and sampled position");
