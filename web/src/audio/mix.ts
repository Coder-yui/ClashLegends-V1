import type { BattleSound } from "../battle/presentation";
import type { Selection } from "./catalog";

export interface PendingSound {
  selection: Selection;
  family: string;
  deadline: number;
  seq: number;
  tick: number;
  sound: BattleSound;
  leadTicks?: number;
  contact?: string;
}

// Pool identity survives random variant selection and is shared by units that
// inherit the same audio. Named layers of a single cue can still play together.
export function soundFamily({ name, spec }: Selection) {
  return name + "/" + spec.pool.join(",");
}

export const simultaneousVoices = 2;

// A spell owner is a cast instance. A melee contact belongs to an attack
// cycle. Multiple missiles fired by the same unit have independent impacts.
export function contactKey(sound: BattleSound, family: string, tick: number) {
  if (
    (sound.phase === "spell:hit" && sound.kind !== "tidal_wave") ||
    (sound.phase === "hit" && sound.projectile === undefined)
  )
    return [
      "contact",
      tick,
      family,
      sound.kind,
      sound.team,
      sound.owner,
      sound.key,
      sound.cycle,
      sound.segment,
      sound.hitIndex,
    ].join("/");
}

export function mixOneShots(
  ready: PendingSound[],
  suppress: (
    item: PendingSound,
    reason: "shared-impact" | "same-sound-limit",
  ) => void,
) {
  if (ready.length < 2) return ready;
  const contacts = new Map<string, { lead: PendingSound; count: number }>();
  const batches = new Map<string, PendingSound[]>();
  const skipped = new Set<PendingSound>();
  for (const item of ready) {
    const { sound } = item;
    const batch = item.tick + "/" + item.family;
    if (item.contact) {
      const contact = contacts.get(item.contact);
      if (contact) {
        const lead = contact.lead;
        const position = lead.sound.position;
        contact.count++;
        lead.sound = {
          ...lead.sound,
          position: {
            x: position.x + (sound.position.x - position.x) / contact.count,
            y: position.y + (sound.position.y - position.y) / contact.count,
          },
        };
        skipped.add(item);
        suppress(item, "shared-impact");
        continue;
      }
      contacts.set(item.contact, { lead: item, count: 1 });
    }
    const group = batches.get(batch);
    if (group) group.push(item);
    else batches.set(batch, [item]);
  }
  for (const group of batches.values()) {
    if (group.length <= simultaneousVoices) continue;
    // Keep the most widely separated stereo positions. Play surviving cues
    // in their original event order so global priority arbitration stays stable.
    group.sort((a, b) => a.sound.position.x - b.sound.position.x);
    for (const item of group.slice(1, -1)) {
      skipped.add(item);
      suppress(item, "same-sound-limit");
    }
  }
  return ready.filter((item) => !skipped.has(item));
}
