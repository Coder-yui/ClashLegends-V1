import rules from "../../../content/battle_rules.json" with { type: "json" };
import type { Frame } from "../battle/frame";
import { ticksAt } from "../battle/time.ts";
import type { Skill } from "../platform/api";
import { cardArt } from "./card-art.ts";

const { kayn } = rules;
const slash = kayn.active_skills[0].id;
export const kaynForms = [
  { id: kayn.growth_ranged_id, name: rules.kayn_assassin.name, icon: "/play/media/battle/kayn_q_ass.png",
    count: "ranged", limit: kayn.growth_ranged_hits, label: "远程", color: "#2eadff" },
  { id: kayn.growth_melee_id, name: rules.kayn_slayer.name, icon: "/play/media/battle/kayn_q_slay.png",
    count: "melee", limit: kayn.growth_melee_hits, label: "近战", color: "#ff3d47" },
] as const;
export const kaynImages = kaynForms.flatMap(form => [cardArt({ id: form.id, image: "" }), form.icon]);

export function kaynNotice(frame: Frame, tick = frame.tick) {
  const unlocked = frame.kaynGrowth?.unlocked;
  if (!unlocked || tick < unlocked[1] || tick >= unlocked[1] + ticksAt(2)) return;
  const form = kaynForms.find(f => f.id === unlocked[0]);
  if (form) return { text: "凯隐已经升级为" + form.name, color: form.color };
}

export function kaynProgress(frame: Frame, id: string) {
  return id === "kayn" && !frame.kaynGrowth?.unlocked ? frame.kaynGrowth : undefined;
}

// A mirror keeps its copied form. The next real deployment may already
// have upgraded while the caster on the field still has the original Q.
export function kaynFace(form?: string | null) {
  const entry = kaynForms.find(f => f.id === form);
  if (entry) return { name: entry.name, image: cardArt({ id: entry.id, image: "" }) };
}

export function formSkill(skill?: Skill, form?: string | null) {
  if (!skill || skill.id !== slash) return skill;
  const asset = kaynForms.find(f => f.id === form);
  return asset ? { ...skill, image: asset.icon } : skill;
}

export function casterSkill(frame: Frame, slot: number, skill?: Skill) {
  if (skill?.id !== slash) return skill;
  const caster = frame.active[slot]?.caster;
  return formSkill(skill, caster === undefined ? undefined : frame.units.find(u => u.id === caster)?.kind);
}

// skillUses is public, even when a cast is concealed. Only the visible
// event (or its silent baseline copy) can select a different portrait.
export function noticeSkill(frame: Frame, use: NonNullable<Frame["skillUses"]>[number], skill?: Skill) {
  if (use[2] !== slash) return skill;
  let index = 0;
  for (const other of frame.skillUses ?? []) {
    if (other === use) break;
    if (other.every((v, i) => v === use[i])) index++;
  }
  const seen = new Set<number>();
  for (const events of [frame.presentation?.contactTails, frame.cues ?? frame.presentation?.events]) {
    for (const event of events ?? []) {
      if (event.tick !== use[0] || event.fact.kind !== "cast" || seen.has(event.seq)) continue;
      seen.add(event.seq);
      const cast = event.fact.data as { caster: number; skill: string; source_kind?: string; sourceTeam?: number };
      if (cast.skill !== slash) continue;
      const sound = event.sounds?.find(s => s.owner === cast.caster && s.phase === "active:cast");
      if ((cast.sourceTeam ?? sound?.team) === use[1] && index-- === 0)
        return formSkill(skill, cast.source_kind ?? sound?.kind);
    }
  }
  return skill;
}
