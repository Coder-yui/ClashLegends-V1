import type { Frame } from "./battle-field";
import type { BattleSound, Point } from "./presentation";
import { clipSlice, profileForSound } from "./reference-audio";
import { nexusFragmentEvents } from "./structure-effects";

export type LayerSound = BattleSound & { loop: boolean; restoreTail?: boolean };
export type FragmentPosition = (owner: number, bone: string) => Point | undefined;

export function nexusFragmentSounds(frame: Pick<Frame, "effectPaths">, shown: number, position?: FragmentPosition) {
  const sounds: LayerSound[] = [];
  for (const path of frame.effectPaths ?? []) {
    if (path.kind !== "nexus" || !path.path.length) continue;
    for (const [frame30, bone] of nexusFragmentEvents) {
      const start = path.start + frame30 * 20 / 30;
      // The three one-shot media all finish within the Troy's 2.29 s lifetime.
      if (shown < start || shown >= start + 2.29 * 20) continue;
      sounds.push({ kind: "nexus", phase: "fragment:trail", team: Number(path.team === "Red"),
        owner: path.owner, key: start, position: position?.(path.owner, bone) ?? path.path[0], loop: false });
    }
  }
  return sounds;
}

// Resolve a snapshot at the presentation clock without touching the mixer.
// A seek can revisit a natural release that no longer has a live spell.
export function frameLayerSounds(
  frame: Pick<Frame, "effectPaths" | "soundLayers" | "shots" | "areas" | "spells" | "spellTails">,
  shown: number,
  restoreTails = false,
  position?: FragmentPosition,
) {
  const requested = nexusFragmentSounds(frame, shown, position);
  for (const path of frame.effectPaths ?? []) {
    if (path.kind === "inhibitor_reinforcements" && path.path.length && shown >= path.start && shown < path.end)
      requested.push({ kind: "inhibitor", team: Number(path.team === "Red"), owner: path.owner,
        phase: "activation", key: path.start, position: path.path[0], loop: false });
  }
  for (const sound of frame.soundLayers ?? []) {
    // The T0 event is already in the connection baseline. Recover the opening
    // audio at its current sample on start, unpause or seek, once per nexus.
    if (sound.kind === "nexus" && sound.phase === "idle:sustain" && sound.key === 0) {
      const opening = profileForSound("nexus", sound.team).events?.["spawn:start"];
      if (opening && shown < clipSlice(opening.pool[0], opening).duration * 20)
        requested.push({ ...sound, phase: "spawn", loop: false });
    }
    if (sound.kind === "stasis" && sound.phase === "stasis_target:sustain") {
      // Without a recorded expiry both stems start together as in the original event.
      const target = { ...sound, loop: false };
      requested.push(target, { ...target, phase: "stasis_target:resonance" });
    } else requested.push(sound);
  }
  for (const shot of frame.shots) {
    if (
      !shot.volley &&
      profileForSound(shot.sourceKind, shot.team, shot.form)
        .attack_launch_until_impact
    )
      requested.push({
        kind: shot.sourceKind,
        form: shot.form,
        cycle: shot.cycle,
        team: shot.team,
        owner: shot.id,
        phase: "projectileFlight",
        position: shot.position,
        key: shot.born,
        loop: false,
      });
  }
  for (const area of frame.areas) {
    if (!area.audio) continue;
    const [origin, phase, start] = area.audio;
    requested.push({
      kind: origin.kind,
      team: origin.team === "Blue" ? 0 : 1,
      form: origin.form,
      owner: area.id,
      phase,
      position: area.position,
      key: start,
      loop: true,
    });
  }
  // On a discontinuity resume only the remaining samples of natural
  // releases. The live path already handed these voices to tails at expiry.
  const releases = restoreTails ? frame.spellTails?.filter(s =>
    (s.key === "heal" || s.key === "corrosion") && shown >= s.end &&
    !frame.spells.some(active => active.id === s.id)) : undefined;
  for (const spell of releases?.length ? [...frame.spells, ...releases] : frame.spells) {
    const flight = shown < spell.impact;
    const restoreTail = !flight && shown >= spell.end;
    if (restoreTail && !(restoreTails && (spell.key === "heal" || spell.key === "corrosion"))) continue;
    if (spell.key === "heal") {
      // Redemption casts at a fixed ground point. Both lead-in layers can
      // resume mid-clip after a seek, then finish their tails over impact.
      const warning = { kind: spell.key, team: spell.team, owner: spell.id, position: spell.position,
        phase: "spell:warning", key: spell.born, loop: false, release: spell.impact, restoreTail };
      requested.push(warning);
      const descent = Math.max(spell.born, spell.impact - 6);
      if (shown >= descent) requested.push({ ...warning, phase: "spell:descent", key: descent });
      continue;
    }
    const phase = flight ? "spell:flight" : "spell:zone_sustain";
    // Tower disable hum belongs to each affected tower.
    if (spell.key === "medium_lightning") continue;
    const progress = flight
      ? Math.max(
          0,
          Math.min(
            1,
            (shown - spell.born) / Math.max(1, spell.impact - spell.born),
          ),
        )
      : 1;
    const pos = flight
      ? {
          x: spell.origin.x + (spell.position.x - spell.origin.x) * progress,
          y: spell.origin.y + (spell.position.y - spell.origin.y) * progress,
        }
      : spell.position;
    requested.push({
      kind: spell.key,
      team: spell.team,
      owner: spell.id,
      phase,
      position: pos,
      key: flight ? spell.born : spell.impact,
      loop: true, restoreTail,
    });
  }
  return requested;
}
