// Sample a published ANM marker in rig space; detached effects retain this pose
// even when a replay seeks past the source actor or its animation.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("../web/", import.meta.url));
const require = createRequire(join(web, "package.json"));
const { AnimationMixer, Quaternion, Vector3 } = require("three");
const { GLTFLoader } = await import(
  require.resolve("three/addons/loaders/GLTFLoader.js")
);
const { MeshoptDecoder } = await import(
  require.resolve("three/addons/libs/meshopt_decoder.module.js")
);
const [rig, pack, clip, socket, seconds] = process.argv.slice(2);
if (!seconds || !Number.isFinite(Number(seconds)))
  throw Error(
    "Pass body name, animation pack name, clip name, bone name and source time in seconds.",
  );
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
async function skeleton(name) {
  const bytes = readFileSync(join(web, "public/media/models", name + ".glb"));
  const jsonLength = bytes.readUInt32LE(12);
  const data = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString());
  for (const node of data.nodes) {
    delete node.mesh;
    delete node.skin;
  }
  for (const key of ["meshes", "skins", "materials", "textures", "images"])
    delete data[key];
  const json = Buffer.from(JSON.stringify(data)),
    padded = Math.ceil(json.byteLength / 4) * 4;
  const body = bytes.subarray(20 + jsonLength);
  const result = Buffer.alloc(20 + padded + body.byteLength, 32);
  bytes.copy(result, 0, 0, 20);
  result.writeUInt32LE(result.byteLength, 8);
  result.writeUInt32LE(padded, 12);
  json.copy(result, 20);
  body.copy(result, 20 + padded);
  return loader.parseAsync(result.buffer, "");
}
const model = await skeleton(rig);
const animation = (pack === rig ? model : await skeleton(pack)).animations.find(
  (a) => a.name === clip,
);
let node;
model.scene.traverse((o) => {
  if (o.name.toLowerCase() === socket.toLowerCase()) node = o;
});
if (!node || !animation)
  throw Error("Bone or clip absent from the published model.");
const mixer = new AnimationMixer(model.scene);
const action = mixer.clipAction(animation).play();
action.paused = true;
action.time = Number(seconds);
mixer.update(0);
console.log(
  JSON.stringify({
    clipDuration: animation.duration,
    position: node.getWorldPosition(new Vector3()).toArray(),
    rotation: node.getWorldQuaternion(new Quaternion()).toArray(),
  }),
);
