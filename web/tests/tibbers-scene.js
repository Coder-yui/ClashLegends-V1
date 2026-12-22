import { Color, OrthographicCamera, Scene, Vector3, WebGLRenderTarget } from "three";
import { GroundMarks } from "../src/models/unit-ground-marks";
import battleRules from "../../content/battle_rules.json";

// Skin0 idleParticlesEffects. The head has no emitters.
const bearSockets = {
  body: ["spine1"], arm: ["R_Elbow", "L_Elbow"],
  hand: ["R_Buffbone_Glb_hand_Loc", "L_Buffbone_Glb_hand_Loc"],
  leg: ["R_KneeLower", "L_KneeLower"], foot: ["R_foot", "L_foot"],
  aura: ["Buffbone_Glb_Ground_Loc"],
};

export function checkBearWarning(view, seat, frame, spell, tick, audit) {
  const ground = view.ground.mesh, marks = ground.geometry.getAttribute("mark");
  const warnings = Array.from({ length: ground.count }, (_, i) => i).filter(i => marks.getW(i) < 0);
  const active = tick >= audit.cast && tick < spell.impact;
  if (warnings.length !== Number(active)) throw Error("Bear warning count at " + tick);
  if (!active) return;
  const i = warnings[0], matrix = ground.instanceMatrix.array, sign = seat ? -1 : 1;
  const left = spell.impact - tick, duration = battleRules.airdrop_bear.duration * 20;
  const inner = left > duration ? 0 : spell.radius * left / duration;
  const style = ground.geometry.getAttribute("spellStyle");
  if (style.getX(i) !== (spell.enhanced ? -1 : 0) || Math.abs(style.getY(i) - (1 - left / duration)) > 1e-5)
    throw Error("Bear claws variant or fall progress at " + tick);
  if (marks.getX(i) !== spell.radius || Math.abs(marks.getY(i) - inner) > 1e-5 ||
      marks.getZ(i) !== Number((spell.team === "Red") === Boolean(seat)) ||
      Math.abs(matrix[i*16+12] - sign * (spell.position.x - frame.map.width/2)) > 0.01 ||
      Math.abs(matrix[i*16+14] - sign * (spell.position.y - frame.map.height/2)) > 0.01)
    throw Error("Bear outer boundary, sweep or position at " + tick);
  if (left <= duration + 1) audit.warning[tick] = [marks.getX(i), marks.getY(i)];
}

// Dummies can cover the claw marks. Isolate the actual ground pass to check
// the slashes and fire independently of actor occlusion and the landing VFX.
export function bearClawPixels(renderer, spell, seat, born) {
  const marks = new GroundMarks(1), scene = new Scene();
  scene.background = new Color(0);
  scene.add(marks.mesh);
  const camera = new OrthographicCamera(-110, 110, 110, -110, 1, 500);
  camera.position.y = 300;
  camera.up.set(0, 0, -1);
  camera.lookAt(0, 0, 0);
  const target = new WebGLRenderTarget(220, 220), previous = renderer.getRenderTarget();
  const team = Number(spell.team === "Red");
  const sample = (tick, enhanced = spell.enhanced) => {
    marks.update([], [{ ...spell, team, born, enhanced }], seat, spell.position.x * 2, spell.position.y * 2, tick);
    const pixels = new Uint8Array(220 * 220 * 4);
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, 220, 220, pixels);
    return pixels;
  };
  try {
    renderer.setRenderTarget(target);
    const idle = sample(born + 5), flash = sample(spell.impact - .25), off = sample(spell.impact);
    const base = spell.enhanced ? sample(born + 5, false) : idle;
    const center = 4 * (110 * 220 + 110);
    if (team === seat ? idle[center+2] <= idle[center] : idle[center] <= idle[center+2])
      throw Error("Bear claws have wrong team color");
    if (flash[center+1] <= idle[center+1] + 30) throw Error("Missing bear claw mark flash");
    if (team !== seat && idle[center] < 1.6 * idle[center+1]) throw Error("Red bear claw mark lost its red base");
    const moving = sample(born + 9);
    // The three slashes cross the horizontal midline. Ignore the outer ring.
    let cuts = 0, inside = false;
    for (let x = 40; x < 180; x++) {
      const i = 4 * (110 * 220 + x);
      const bright = Math.max(idle[i], idle[i+2]) > 150;
      if (bright && !inside) cuts++;
      inside = bright;
    }
    if (cuts !== 3) throw Error("Expected three bear claw marks, got " + cuts);
    let flames = 0, motion = 0;
    for (let i = 0; i < off.length; i += 4) {
      if (off[i] || off[i+1] || off[i+2]) throw Error("Bear warning persisted on impact");
      if (idle[i+1] > base[i+1] + 30) flames++;
      if (Math.abs(idle[i+1] - moving[i+1]) > 20) motion++;
    }
    if (spell.enhanced ? !flames || !motion : motion)
      throw Error("Wrong bear flame variant " + [flames, motion]);
    return { cuts, center: [...idle.slice(center, center+3)], flash: [...flash.slice(center, center+3)], flames, motion };
  } finally {
    renderer.setRenderTarget(previous);
    marks.dispose();
    target.dispose();
  }
}

export function checkBearFire(body, flames, audit) {
  for (const [part, bones] of Object.entries(bearSockets)) {
    const matches = flames.filter(e => e.name === "airdrop_bear/" + part);
    for (const bone of bones) {
      const node = body.socket(bone);
      if (!node) throw Error("Missing bear bone " + bone);
      const position = node.getWorldPosition(new Vector3());
      const rotation = node.getWorldQuaternion(body.root.quaternion.clone()).normalize();
      const i = matches.findIndex(e => {
        const root = e.actor?.root;
        return root?.visible && root.position.distanceTo(position) < 0.001 &&
          rotation.angleTo(root.quaternion.clone().normalize()) < 0.001;
      });
      if (i < 0) throw Error("Bear fire pose " + part + "/" + bone);
      matches.splice(i, 1);
      audit.sockets[bone] = (audit.sockets[bone] ?? 0) + 1;
    }
  }
}

// Project the SCB in the same order as the particle vertex shader. The flame
// travels along increasing U. Sample the arc away from its narrow end caps.
function measureArc(mesh, origin, forward, side) {
  const { position, uv, p0 } = mesh.geometry.attributes, row = p0.data.array;
  const samples = [[], [], []], heights = [[], [], []], point = new Vector3();
  for (let i = 0; i < position.count; i++) {
    const band = [0.2, 0.5, 0.8].findIndex(u => Math.abs(uv.getX(i) - u) <= 0.05);
    if (band < 0) continue;
    const x = position.getX(i) * row[4], y = position.getY(i) * row[5], z = position.getZ(i) * row[6];
    const project = j => row[1+j] + row[12+3*j]*x + row[13+3*j]*y + row[14+3*j]*z;
    mesh.localToWorld(point.set(project(0), project(1), project(2))).sub(origin);
    samples[band].push(point.dot(band === 1 ? forward : side));
    heights[band].push(point.y);
  }
  const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
  const [from, front, to] = samples.map(mean);
  return { vertices: position.count, from, front, to, fromY: mean(heights[0]), toY: mean(heights[2]) };
}

export function checkBearEffect(view, fx, spell, frame, audit) {
  const { tick } = frame;
  const { actor, owner } = view.effects.instances.get(fx.key);
  if (fx.system.startsWith("airdrop_bear/swipe")) {
    const first = fx.system === "airdrop_bear/swipe1";
    const clip = first ? "annietibbers_attack1" : "annietibbers_attack2";
    if (!fx.key.includes("/Root/") || !fx.key.includes("/" + clip + "/"))
      throw Error("Bear claw on wrong animation " + fx.key);
    const body = view.actors.get(owner);
    const root = body.socket("Root");
    const position = root.getWorldPosition(new Vector3());
    const rotation = root.getWorldQuaternion(actor.root.quaternion.clone()).normalize();
    if (actor.root.position.distanceTo(position) > 0.001 ||
        rotation.angleTo(actor.root.quaternion.clone().normalize()) > 0.001)
      throw Error("Bear swipe detached from Root " + fx.key);
    // The trail starts at frame 9, while the right paw is still rising.
    // Compare both claws across the actual release (frame 11) and follow-through.
    const attack = frame.units.find(u => u.id === owner)?.attack;
    const swipe = audit.swipes[clip] ??= {
      system: fx.system, key: fx.key, first: tick, release: attack?.release,
    };
    if (tick > swipe.release + 1) return;
    if (!attack || attack.release !== swipe.release || fx.key !== swipe.key)
      throw Error("Bear swipe changed attack or instance " + fx.key);
    if (tick < swipe.release) return;
    const origin = body.root.getWorldPosition(new Vector3());
    const forward = body.root.getWorldDirection(new Vector3());
    const side = new Vector3(forward.z, 0, -forward.x);
    const bone = (first ? "R" : "L") + "_Buffbone_Glb_hand_Loc";
    const paw = body.socket(bone).getWorldPosition(new Vector3()).sub(origin);
    const hand = paw.dot(side);
    const arcs = [...actor.batches.values()].filter(b => b.mesh.visible)
      .map(b => measureArc(b.mesh, origin, forward, side));
    if (tick === swipe.release) {
      const pose = body.playing();
      if (!attack.released || pose.clip !== clip || !(Math.abs(pose.time - 11 / 30) < 1e-5))
        throw Error("Bear swipe missed the release pose " + fx.key);
      Object.assign(swipe, { root: position.toArray(), bone, hand, handY: paw.y, arcs });
    } else {
      Object.assign(swipe, { nextHand: hand, nextHandY: paw.y, nextArcs: arcs });
    }
  }
  if (fx.system === "airdrop_bear/impact" && tick === spell.impact + 1) {
    const rays = actor.track.layers.flatMap((l, i) => {
      if (!l.ray) return [];
      const mesh = actor.batches.get(i)?.mesh;
      if (!mesh?.visible || mesh.material.depthTest) throw Error("Missing bear ray " + l.name);
      return [{ name: l.name, pass: l.pass, blend: l.blendMode, count: mesh.geometry.instanceCount, order: mesh.renderOrder }];
    });
    audit.rays = rays.sort((a, b) => a.order - b.order);
  }
}
