// Measure the resting body once, before scene scale. Keep the full silhouette for framing.
import { Box3, Mesh, SkinnedMesh, Vector3, type Object3D } from "three";
import type { ModelProfile } from "../motion/index";
import shields from "../model-shields.json" with { type: "json" };
import { groundElevation } from "../geometry/model-height";

export type BodyRange = Readonly<{
  bottom: number;
  top: number;
  center: number;
  height: number;
  radius: number;
  joint?: string;
  // Root-local fallback for models without a body joint.
  restCenter: Vector3;
  source: "joints" | "statue" | "solid" | "fallback";
}>;

// Include whole joint names only. Weapon_Head, Wing_Spine etc. are accessories.
const upright = /^(?:[clr]_)?(?:head|neck|chest|spine\d*|pelvis|hip|knee(?:upper|lower)?|ankle|foot(?:_tip)?|heel|(?:inner_|outer_)?toe\d*)$/i;
const minion = /^(?:head|spine1|hood\d+|[lrfb]_skirt\d+)$/i;
const cart = /^(?:head|spine1|hood\d+|root(?:_minion)?|[lr]_wheel(?:_spin)?|m_front_wheel)$/i;
const crab = /^(?:crab|[lr]_(?:front|mid|back)_ankle)$/i;
const burrower = /^(?:head|neck|spine\d+|pelvis|[lr]_(front|back)_foot)$/i;
const fish = /^(?:head|jaw|frontspine1|backspine[12])$/i;
const turret = /^(?:root|[lrb]_(?:hip|knee|foot|toe|gear|piston\d+))$/i;
const dummy = /^(?:root|stick|body|head)$/i;
const rules: Readonly<Record<string, RegExp | undefined>> = {
  "melee-order": minion, "melee-chaos": minion,
  "ranged-order": minion, "ranged-chaos": minion,
  "siege-order": cart, "siege-chaos": cart,
  "super-order": /^(?:head|hood\d+|spine1|[lr]_(?:toe|foot|heel))$/i,
  "super-chaos": /^(?:head|hood\d+|spine1|[lr]_(?:toe|foot|heel))$/i,
  "target_dummy-blue": dummy, "target_dummy-red": dummy,
  apex_turret: turret, evolution_turret: turret,
  gold_ward: /^(?:root|ward_tip)$/i,
  jack_in_the_box: /^(?:root|spring_.|spine|head|neck)$/i,
  anivia: /^(?:hip|spine|chest|neck|head|jaw)$/i,
  aurelionsol: /^(?:neck[12]|tail[01]|[lr]_clavicle)$/i,
  belveth: /^(?:pelvis|spine1|chest|creaturespine[123]|[lr]_creature_jaw)$/i,
  corki: /^(?:root|pelvis|spine|head)$/i,
  hecarim: /^(?:head|neck|spine(?:_c)?|chest(?:_b)?|hip|[lr]_[fb]_leg_d)$/i,
  kassadin: /^(?:head|neck|spine\d+|pelvis|(?:cf|cb|[lr])_skirt\d+)$/i,
  nocturne: /^(?:hip|chest|spine|head|neck)$/i,
  pix: /^(?:hip|spine|chest|head|[lr]_(thigh|knee))$/i,
  reksai: burrower, enraged_reksai: burrower, nest_reksai: burrower,
  rift_herald: /^(?:head|neck|spine\d+|pelvis|[lr]_(?:shell\d+|foot|toe))$/i,
  scuttle_crab: crab, void_scuttle_crab: crab,
  sona: /^(?:c_(?:hip|head|neck|chest|spline)|[fb]_skirt.*)$/i,
  void_spawn: /^(?:head|thorax|crab_scale|[lr]_(?:front|back)_ankle)$/i,
  voidfish: fish, voidfish_ranged: fish,
  voidling: /^(?:head|[fb]_[lr]_[lr]eg_c)$/i, // B_L_Reg_c in the original rig
  voidmite: /^(?:lowerspine|spine\d+|head)$/i,
};

// These shapes are the body itself. Terrain hides the buried part of a base.
const solid = new Set([
  "anivia_egg", "demacian_standard", "pillar_of_ice", "powder_keg", "queen_nest",
  "soul_tentacle", "thorn_spitter", "vine_lasher", "tombstone", "void_gate",
  "sun_disc", "scuttle_crab-death", "void_scuttle_crab-death",
]);

// Horns sharing the Head joint have no independent weights. Limit their
// contribution to the crown above the resting head, measured in GLB units.
const crown: Readonly<Record<string, number | undefined>> = {
  aatrox: .27, "aatrox-alt": .27, kayn_slayer: .28,
};

export function reviewMesh(mesh: Mesh, asset?: string) {
  // The unused boomerang is parked far below the character.
  return asset !== "gnar" || [mesh.material].flat().some(m => m.name === "Gnar");
}

// Generated offline from projected silhouettes. Radius includes all clearance and
// is stored in GLB units, so changing A never requires retuning the table.
export type ShieldFit = Readonly<{ joint: string; radius: number }>;
export const shieldFits: Readonly<Record<string, ShieldFit | undefined>> = shields;

export function dynamicBodyPoint(range: BodyRange, joint: Object3D | undefined, root: Object3D, out: Vector3) {
  return joint ? joint.getWorldPosition(out) : root.localToWorld(out.copy(range.restCenter));
}

export function measureBody(scene: Object3D, profile: ModelProfile, bounds: Box3): BodyRange {
  const { asset, surfaceMode } = profile;
  const tower = surfaceMode === "tower";
  const whole = solid.has(asset) || surfaceMode === "crystal" || tower;
  const pattern = rules[asset] ?? upright;
  const point = new Vector3(), body = new Box3();
  let bottom = Infinity, top = -Infinity;
  let source: BodyRange["source"] = tower ? "statue" : whole ? "solid" : "joints";
  scene.traverseVisible(mesh => {
    if (!(mesh instanceof Mesh) || !reviewMesh(mesh, asset)) return;
    const visible = [mesh.material].flat().some(m => m.visible && m.name !== "InnerFoundation");
    const selected = visible && !whole && mesh instanceof SkinnedMesh
      ? mesh.skeleton.bones.map(b => pattern.test(b.name)) : undefined;
    const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
      bounds.expandByPoint(point);
      if (!visible) continue;
      // Both Base meshes share a single Turret joint. The helmet's highest
      // vertices are at radii 35.41–35.65, the staff above starts at 48.46.
      if (tower && point.x ** 2 + point.z ** 2 > 42 ** 2) continue;
      if (!whole) {
        if (!selected) continue;
        let weight = 0;
        for (let j = 0; j < 4; j++)
          if (selected[skinIndex.getComponent(i, j)]) weight += skinWeight.getComponent(i, j);
        if (weight < .5) continue;
      }
      body.expandByPoint(point);
      bottom = Math.min(bottom, point.y);
      top = Math.max(top, point.y);
    }
  });
  const cap = crown[asset];
  if (cap !== undefined) {
    const head = scene.getObjectByName("Head");
    if (head) top = Math.min(top, head.getWorldPosition(point).y + cap);
  }
  if (!profile.air) bottom = Math.max(bottom, -groundElevation(profile) / profile.scale);
  if (!(top > bottom)) {
    source = "fallback";
    bottom = bounds.min.y;
    top = bounds.max.y;
  }
  const center = (bottom + top) / 2;
  const midpoint = (source === "fallback" ? bounds : body).getCenter(new Vector3());
  midpoint.y = center;
  const fit = shieldFits[asset];
  return { bottom, top, center, height: top - bottom, source, restCenter: scene.worldToLocal(midpoint),
    joint: fit?.joint, radius: fit?.radius ?? (top - bottom) / 2 };
}
