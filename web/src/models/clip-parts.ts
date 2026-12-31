import { Mesh, Vector3, type Object3D } from "three";
import parts from "../../../content/animation_parts.json" with { type: "json" };

type Event = {
  fps: number; start?: number; end?: number;
  joint?: string; snap?: string; show?: string[]; hide?: string[];
};
type Group = { clips: string[]; events: Event[] };
const groups: Record<string, Group[]> = parts;

// Skin0 JointSnapEventData and SubmeshVisibilityEventData use the displayed
// clip's source frames. They have no independent timer or playback cursor.
export function clipParts(root: Object3D, asset: string) {
  const rules = groups[asset === "sion-alt" || asset === "jinx-alt" ? asset.split("-")[0] : asset];
  if (!rules) return;
  const events = new Map<string, Event[]>();
  const defaults = new Map<string, boolean>();
  const joints = new Map<string, Object3D>();
  const targets = new Set<Object3D>();
  const surfaces = new Map<string, Mesh[]>();
  for (const group of rules) {
    for (const clip of group.clips)
      events.set(clip, [...(events.get(clip) ?? []), ...group.events]);
    for (const event of group.events) {
      for (const name of event.show ?? []) defaults.set(name, false);
      for (const name of event.hide ?? []) defaults.set(name, true);
      if (event.joint && event.snap) {
        const joint = root.getObjectByName(event.joint), anchor = root.getObjectByName(event.snap);
        if (!joint?.parent || !anchor) continue;
        joints.set(event.joint, joint);
        joints.set(event.snap, anchor);
        targets.add(joint);
      }
    }
  }
  if (defaults.size) root.traverse(node => {
    if (!(node instanceof Mesh)) return;
    for (const { name } of [node.material].flat()) {
      if (!defaults.has(name)) continue;
      surfaces.set(name, [...(surfaces.get(name) ?? []), node]);
      // A concealed part may first appear far from its unposed bounding sphere.
      if (!defaults.get(name)) node.frustumCulled = false;
    }
  });
  function show(name: string, visible: boolean) {
    for (const mesh of surfaces.get(name) ?? []) mesh.visible = visible;
  }
  return (clip: string, seconds: number) => {
    // Override the rendered local matrix, leaving mixer-owned TRS intact.
    // A backwards seek or a new clip immediately releases the old attachment.
    for (const joint of targets) if (!joint.matrixAutoUpdate) {
      joint.matrixAutoUpdate = true;
      joint.updateMatrix();
    }
    for (const [name, visible] of defaults) show(name, visible);
    const active = events.get(clip);
    if (!active) return;
    for (const event of active) {
      const frame = seconds * event.fps;
      if (frame + 1e-6 < (event.start ?? 0) || frame > (event.end ?? Infinity) + 1e-6) continue;
      for (const name of event.hide ?? []) show(name, false);
      for (const name of event.show ?? []) show(name, true);
      if (!event.joint || !event.snap) continue;
      const joint = joints.get(event.joint), anchor = joints.get(event.snap);
      if (!joint?.parent || !anchor) continue;
      anchor.updateWorldMatrix(true, false);
      joint.parent.updateWorldMatrix(true, false);
      joint.matrixAutoUpdate = false;
      joint.matrix.copy(joint.parent.matrixWorld).invert().multiply(anchor.matrixWorld);
      joint.matrixWorldNeedsUpdate = true;
    }
  };
}

// Spell1 moves the entire right fist underground. Flight can continue
// through Death, or finish while the arm is frozen in that hidden pose.
// Only change the displayed matrix. The mixer owns the underlying TRS.
export function rocketFist(hand: Object3D, grab: Object3D, flying: boolean) {
  if (!grab.parent) return;
  grab.matrixAutoUpdate = true;
  grab.updateMatrix();
  if (flying) {
    // The grab subtree is a separate, fully weighted group of triangles.
    grab.matrix.makeScale(0, 0, 0);
  } else {
    const wrist = grab.parent.worldToLocal(hand.getWorldPosition(new Vector3()));
    // Even between keys, Attack1 and Spell3 stay within 0.190 in the
    // grab parent's space (the skeleton has 1.25 scale). Moving from Run
    // into Attack1 can exceed that envelope at half weight.
    if (wrist.distanceToSquared(grab.position) < .2 * .2) return;
    grab.matrix.setPosition(wrist);
  }
  grab.matrixAutoUpdate = false;
  grab.matrixWorldNeedsUpdate = true;
}
