import type { Unit } from "../battle-frame.ts";
import { type Motion } from "./timing.ts";

const swordFoldClips = {
  moving: "Aatrox_ReSheath_fullbody_anm",
  standing: "Idle_in_sheath",
  passiveStanding: "Resheath_To_Idle",
};
const swordDrawClips = { ordinary: "Aatrox_unsheath_anm", passive: "Unsheath_to_Passive" };

export function walking(u: Unit) {
  // The host publishes a pursuit decision. Position deltas include contact
  // correction, knockback and fields, none of which can start a gait.
  return (u.activity === "Chase" || u.activity === "March") &&
    !u.inFlight && !u.knockedBack && u.movementRate !== 0 &&
    !u.controls.some(c => c === "Root" || c === "Stun" || c === "Freeze" || c === "Stasis");
}

export function aatroxSwordMotion(u: Unit, tick: number, ended = false): Motion {
  const state = u.visual;
  const deadline = state?.swordDrawnUntil ?? 0;
  const fold = state?.swordFold;
  const folding = fold && tick >= deadline && tick < fold[1];
  const held = tick < deadline || folding;
  const idle = held ? "Idle1" : "Aatrox_Idle1_anm";
  if (ended)
    return { clip: u.alternateForm ? "Aatrox_ULT_Idle_anm" : idle, key: "battle-ended", start: tick };
  if (u.inFlight || u.controls.includes("Stun"))
    return { clip: idle, key: "sword:" + idle, start: u.since };
  if (folding)
    return { clip: swordFoldClips[fold[0]], key: "fold:" + deadline, start: deadline, end: fold[1] };
  const draw = state?.swordDraw;
  if (draw && tick >= draw[1] && tick < draw[2])
    return { clip: swordDrawClips[draw[0]], key: "draw:" + draw[1], start: draw[1], end: draw[2] };
  const move = walking(u);
  const run = !held ? "Aatrox_sheath_run01_anm" : state?.deathbringerReady ? "Passive_Run" : "Run_Base";
  const clip = move ? run : idle;
  return { clip, key: "sword:" + clip, start: Math.max(u.since, state?.swordLanding ?? 0, fold?.[1] ?? 0),
    rate: move ? u.movementRate / 1000 : 1 };
}
