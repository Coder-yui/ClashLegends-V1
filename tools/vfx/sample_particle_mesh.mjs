// Bake a single-particle skinned emitter at its ANM key times. The renderer
// shares these poses across casts and interpolates in the particle's own clock.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(new URL("../../web/package.json", import.meta.url));
const { GLTFLoader } = await import(require.resolve("three/addons/loaders/GLTFLoader.js"));
const { AnimationMixer, LoopOnce, Vector3 } = require("three");
const bytes = readFileSync(process.argv[2]);
const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "");
const meshes = [];
gltf.scene.traverse(object => { if (object.isSkinnedMesh) meshes.push(object); });
if (meshes.length !== 1 || gltf.animations.length !== 1) throw Error("Expected one particle mesh and clip");
const [mesh] = meshes, [clip] = gltf.animations;
const times = [...new Set(clip.tracks.flatMap(track => Array.from(track.times)))].sort((a, b) => a - b);
const mixer = new AnimationMixer(gltf.scene);
const action = mixer.clipAction(clip).setLoop(LoopOnce, 1).play();
action.clampWhenFinished = true;
const point = new Vector3();
const poses = times.map(time => {
  mixer.setTime(time);
  gltf.scene.updateMatrixWorld(true);
  const positions = [];
  for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
    mesh.getVertexPosition(i, point);
    positions.push(...point.toArray().map(v => Math.round(v * 10000) / 10000));
  }
  return positions;
});
process.stdout.write(JSON.stringify({vertices: poses[0], uv: Array.from(mesh.geometry.attributes.uv.array),
  indices: Array.from(mesh.geometry.index.array), times, poses}));
