// Browser-only offline pass. No effect meshes, HUD, terrain or unit collision radii.
import { HemisphereLight, OrthographicCamera, Scene, Vector3, WebGLRenderer, WebGLRenderTarget } from "three";
import { ModelResources, ActorModel } from "../src/models/index";
import { modelProfiles, followupProfile } from "../src/motion/index";
import { rigFor } from "../src/motion/rig";
import maps from "../../content/maps.json";
import shieldBases from "./shield-bases.json";

const width = 320,
  directions = 8;
const projection = maps[0].projection;
const elevation = Math.sqrt(1 - projection * projection);
const bodyJoint =
  /^(?:c_)?(?:buffbone_glb_(?:chest|center)_loc|chest(?:_b)?|hip|pelvis|spine\d*|spine_c|crab|shell\d*|thorax|lowerspine|creaturespine\d+|tail[01]|neck\d*|backspine\d*|body)$/;
const mean = (list) => list.reduce((sum, n) => sum + n, 0) / list.length;
const median = (list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];
const round = (n) => +n.toFixed(6);

function silhouette(renderer, scene, target, camera, pixels, extent) {
  // Some poses extend well beyond the idle frame. Never count a cropped outline.
  for (let pass = 0; pass < 6; pass++, extent *= 2) {
    camera.top = camera.right = extent;
    camera.left = camera.bottom = -extent;
    camera.updateProjectionMatrix();
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, width, width, pixels);
    const x = [],
      y = [],
      step = (2 * extent) / width;
    let cropped = false;
    for (let j = 0; j < pixels.length; j += 4) {
      if (pixels[j + 3] <= 85) continue;
      const col = (j / 4) % width,
        row = Math.floor(j / 4 / width);
      if (!col || !row || col === width - 1 || row === width - 1) cropped = true;
      x.push((col + 0.5 - width / 2) * step);
      y.push((row + 0.5 - width / 2) * step);
    }
    if (!cropped && x.length > 20) {
      return {
        x,
        y,
        step,
        right: new Vector3().setFromMatrixColumn(camera.matrixWorld, 0),
        up: new Vector3().setFromMatrixColumn(camera.matrixWorld, 1),
      };
    }
  }
  throw Error("Empty or cropped silhouette");
}

function fit(model, profile, capture) {
  const { asset, scale } = profile;
  const candidates = [...model.sockets].filter(([key]) => bodyJoint.test(key));
  const ref = model.root.localToWorld(model.bodyRange.restCenter.clone());
  const views = [],
    poses = [];
  for (const [clip, time] of [
    [profile.idle, 0],
    [profile.idle, 0.8],
    [profile.run, 0.42],
    [profile.attacks[0]?.clip, 0.52],
  ]) {
    if (!clip) continue;
    const action = model.actions.get(clip);
    if (!action) throw Error("Missing clip " + clip);
    const period = action.getClip().duration * 20;
    model.sample(
      { key: clip, clip, start: 0, end: period, blend: 0 },
      period ? (time * 20) % period : 0,
      false,
    );
    model.root.updateMatrixWorld(true);
    const center = new Vector3();
    const joints = new Map(
      candidates.map(([name, bone]) => [name, bone.getWorldPosition(new Vector3()).sub(ref)]),
    );
    // Combine horizontal medians in opposing views. The depth component of the
    // vertical median cancels between opposite headings.
    for (let i = 0; i < directions; i++) {
      const view = capture(ref, (i * 2 * Math.PI) / directions, model.bodyRange.height * scale * 1.55);
      center.addScaledVector(view.right, (2 * median(view.x.slice())) / directions);
      center.y += median(view.y.slice()) / (directions * elevation);
      views.push({ ...view, joints });
    }
    poses.push({ clip, time, center, joints });
  }
  const choices = candidates
    .map(([name]) => ({
      name,
      error: mean(poses.map((p) => p.center.distanceTo(p.joints.get(name)))),
    }))
    .sort((a, b) => a.error - b.error);
  const manual = shieldBases[asset];
  const joint = manual?.joint ?? choices[0]?.name ?? "";
  if (joint && !poses[0].joints.has(joint)) throw Error("Unknown joint " + joint);
  const masks = views.map(({ x, y, right, up, joints, step }) => {
    const origin = joints.get(joint) ?? new Vector3();
    const dx = origin.dot(right),
      dy = origin.dot(up);
    const distances = x.map((v, i) => Math.hypot(v - dx, y[i] - dy)).sort((a, b) => a - b);
    return { distances, pixelArea: step * step, area: x.length * step * step };
  });
  const equivalent = Math.sqrt(median(masks.map((m) => m.area)) / Math.PI);
  const p90 = median(masks.map((m) => m.distances[Math.floor(m.distances.length * 0.9)]));
  // Bound the empty area for thin/long shapes and leave a rim on dense shapes.
  const automatic = Math.min(1.55 * equivalent, Math.max(1.18 * equivalent, p90 * 1.06));
  // Always start from the input calibration, never the generated radius.
  const baseRadius = manual?.baseRadius ?? round(automatic / scale);
  const baseCoverage = mean(
    masks.map(({ distances }) => distances.filter((d) => d <= baseRadius * scale).length / distances.length),
  );
  return {
    asset,
    joint,
    scale,
    bodyHeight: model.bodyRange.height * scale,
    baseRadius,
    baseCoverage,
    autoJoint: choices[0]?.name ?? "",
    autoRadius: round(automatic / scale),
    views: masks.length,
    poses: poses.map(({ clip, time }) => [clip, time]),
    masks,
  };
}

// Both inputs are in field units at normal size. Use the larger allowance for
// visible rims on small bodies and leg coverage on tall ones, then taper it off.
function clearanceRatio(outlineRadius, bodyHeight) {
  const rim = 0.07 + Math.max(0, 40 - outlineRadius) * 0.01;
  const height = (0.51 * bodyHeight) / outlineRadius - 1;
  const weight = Math.min(1, Math.max(0, (80 - outlineRadius) / (80 - 48)));
  return Math.min(0.38, Math.max(rim, height)) * weight;
}

function finish({ masks, ...sample }, coverage = sample.baseCoverage) {
  const correction = Math.min(0.14, Math.max(0, 0.88 - coverage) * 0.9);
  const outlineRadius = sample.baseRadius * (1 + correction) * sample.scale;
  const allowance = clearanceRatio(outlineRadius, sample.bodyHeight);
  const radius = round((outlineRadius * (1 + allowance)) / sample.scale);
  const world = radius * sample.scale;
  const covered = masks.map((m) => m.distances.filter((d) => d <= world).length);
  return {
    ...sample,
    bodyHeight: round(sample.bodyHeight),
    outlineRadius: round(outlineRadius),
    radius,
    world: round(world),
    baseCoverage: round(sample.baseCoverage),
    coverage: round(mean(masks.map((m, i) => covered[i] / m.distances.length))),
    fill: round(mean(masks.map((m, i) => (covered[i] * m.pixelArea) / (Math.PI * world * world)))),
  };
}

export async function measure() {
  const renderer = new WebGLRenderer({ alpha: true });
  renderer.localClippingEnabled = true;
  const target = new WebGLRenderTarget(width, width);
  const pixels = new Uint8Array(width * width * 4);
  const scene = new Scene(),
    camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 12000);
  scene.add(new HemisphereLight(0xffffff, 0xaec6db, 1.6));
  const capture = (ref, azimuth, extent) => {
    camera.position
      .set(Math.sin(azimuth) * elevation, projection, Math.cos(azimuth) * elevation)
      .multiplyScalar(3000)
      .add(ref);
    camera.lookAt(ref);
    return silhouette(renderer, scene, target, camera, pixels, extent);
  };
  const profiles = new Map(
    [...modelProfiles, ...modelProfiles.map(followupProfile)].filter(Boolean).map((p) => [p.asset, p]),
  );
  const rows = [],
    swaps = new Map();
  const resources = new ModelResources();
  try {
    for (const [asset, p] of profiles) {
      let data = asset === "aatrox-alt" ? await resources.worldEnder() : await resources.body(p);
      if (asset === "jinx-alt")
        data = { ...data, animations: [...data.animations, ...(await resources.pack("jinx-switcheroo"))] };
      const model = new ActorModel(p, data);
      model.root.position.y = model.elevation;
      scene.add(model.root);
      try {
        const sample = fit(model, p, capture);
        const rig = rigFor(asset);
        if (rig.mode === "weapon-swap") {
          if (!swaps.has(rig.body)) swaps.set(rig.body, []);
          swaps.get(rig.body).push(sample);
        } else rows.push(finish(sample));
      } catch (e) {
        throw Error(asset + " " + e.message);
      } finally {
        scene.remove(model.root);
        model.dispose();
      }
    }
    // Switching weapons keeps a single size. Use the more exposed stance.
    for (const group of swaps.values()) {
      const coverage = Math.min(...group.map((s) => s.baseCoverage));
      for (const sample of group) rows.push(finish(sample, coverage));
    }
    return rows;
  } finally {
    resources.dispose();
    target.dispose();
    renderer.dispose();
  }
}
