import { burrowRoute } from "../bindings/reksai";
import { ticksPerSecond } from "../battle/time";
import {
  arrivalScale, dive, diveTick, shockBehind, shockSoundTick, spear, spearLaunchTick, spearTick, sweep, sweepDistance, sweepTick,
} from "../bindings/pantheon-arrival";
import { tidalDistance } from "../bindings/tidal-wave";
import type { Frame } from "../battle/frame";
import type { BattleSound, Point } from "../battle/presentation";
import { clipSlice, profileForSound } from "./catalog";
import { nexusFragmentEvents } from "../bindings/nexus-fragments";

export type LayerSound = BattleSound & { loop: boolean };
export type FragmentPosition = (owner: number, bone: string) => Point | undefined;

export function nexusFragmentSounds(frame: Pick<Frame, "effectPaths">, shown: number, position?: FragmentPosition) {
  const sounds: LayerSound[] = [];
  for (const path of frame.effectPaths ?? []) {
    if (path.kind !== "nexus" || !path.path.length) continue;
    for (const [frame30, bone] of nexusFragmentEvents) {
      const start = path.start + frame30 * ticksPerSecond / 30;
      // The three one-shot media all finish within the Troy's 2.29 s lifetime.
      if (shown < start || shown >= start + 2.29 * ticksPerSecond) continue;
      sounds.push({ kind: "nexus", phase: "fragment:trail", team: Number(path.team === "Red"),
        owner: path.owner, key: start, position: position?.(path.owner, bone) ?? path.path[0], loop: false });
    }
  }
  return sounds;
}

// Only active state can start a layer. Visual tails carry no audio on seek.
export function frameLayerSounds(
  frame: Pick<Frame, "effectPaths" | "soundLayers" | "shots" | "areas" | "spells">,
  shown: number,
  position?: FragmentPosition,
  viewer = 0,
) {
  const requested = nexusFragmentSounds(frame, shown, position);
  for (const path of frame.effectPaths ?? []) {
    if (path.kind === "pantheon" && path.path.length && shown >= path.start && shown < path.end) {
      const elapsed = shown - path.start;
      const owner = { kind: "pantheon", team: Number(path.team === "Red"), owner: path.owner, loop: false };
      const { x, y } = path.path[0];
      const cue = (phase: string, tick: number, behind = 0) => {
        if (elapsed < tick) return;
        requested.push({ ...owner, phase, key: path.start + tick, position: { x, y: y + (owner.team ? -behind : behind) } });
      };
      const remaining = (motion: typeof sweep, tick: number) =>
        (motion.range - motion.distance((elapsed - tick) / ticksPerSecond)) * arrivalScale;
      // Both warning variants share one soundOnCreateDefault at T0.
      cue("arrival:indicator", 0, sweepDistance);
      cue("arrival_spear:flight", spearLaunchTick, remaining(spear, spearLaunchTick));
      cue("arrival_spear:impact", spearTick);
      cue("arrival:dive", diveTick, sweepDistance + remaining(dive, diveTick));
      cue("arrival:impact", sweepTick, sweepDistance);
      cue("arrival:slide", sweepTick, remaining(sweep, sweepTick));
      cue("arrival:shock", shockSoundTick, shockBehind);
    }
    if (path.kind === "mirror" && path.path.length && shown >= path.start && shown < path.end) {
      // Keep the onset's natural tail across the release and when seeking.
      const suffix = path.sourceKind === "mirror_enhanced" ? "_enhanced" : "";
      const source = { kind: "mirror", team: Number(path.team === "Red"), owner: path.owner,
        position: path.path[0], loop: false };
      requested.push({ ...source, phase: "mirror:mark" + suffix, key: path.start });
      if (shown >= path.impact)
        requested.push({ ...source, phase: "mirror:burst" + suffix, key: path.impact });
    }
    if (path.kind === "inhibitor_reinforcements" && path.path.length && shown >= path.start && shown < path.end)
      requested.push({ kind: "inhibitor", team: Number(path.team === "Red"), owner: path.owner,
        phase: "activation", key: path.start, position: path.path[0], loop: false });
  }
  for (const sound of frame.soundLayers ?? []) {
    // Dash_Windup calls the combined preparation sound on frame 11.
    if (sound.kind === "rift_herald" && sound.phase === "rush_prepare:sustain") {
      const key = sound.key + 11 * ticksPerSecond / 30;
      if (shown >= key) requested.push({ ...sound, key });
      continue;
    }
    if (sound.kind === "reksai" && sound.phase === "pre_deploy:sustain") {
      const path = frame.effectPaths?.find(p => p.kind === "reksai" && p.owner === sound.owner);
      if (path?.path.length) {
        if (shown >= path.start && shown < path.impact) {
          const { x, y } = burrowRoute(path)(shown);
          requested.push({ ...sound, position: { x, y } });
        }
        continue;
      }
    }
    // The T0 event is already in the connection baseline. Recover the opening
    // audio at its current sample on start, unpause or seek, once per nexus.
    if (sound.kind === "nexus" && sound.phase === "idle:sustain" && sound.key === 0) {
      const opening = profileForSound("nexus", sound.team, false, viewer).events?.["spawn:start"];
      if (opening && shown < clipSlice(opening.pool[0], opening).duration * ticksPerSecond)
        requested.push({ ...sound, phase: "spawn", loop: false });
    }
    if (sound.kind === "pool_of_reflection" && sound.phase === "pool_shield:sustain") {
      // The shield owns the voice until removal, but its activation WEM does not loop.
      requested.push({ ...sound, loop: false });
    } else if (sound.kind === "stasis" && sound.phase === "stasis_target:sustain") {
      // Without a recorded expiry both stems start together as in the original event.
      const target = { ...sound, loop: false };
      requested.push(target, { ...target, phase: "stasis_target:resonance" });
    } else requested.push(sound);
  }
  for (const shot of frame.shots) {
    const laser = shot.sourceKind === "apex_turret" && shot.empowered;
    if (
      !shot.volley && (laser ||
        profileForSound(shot.sourceKind, shot.team, shot.form, viewer).attack_launch_until_impact)
    )
      requested.push({
        kind: shot.sourceKind,
        form: shot.form,
        cycle: shot.cycle,
        flightPrefix: shot.flightPrefix,
        team: shot.team,
        owner: shot.id,
        phase: laser ? "laser:release" : "projectileFlight",
        position: shot.position,
        key: shot.born,
        loop: false,
      });
  }
  for (const area of frame.areas) {
    if (!area.audio) continue;
    const [origin, phase, start] = area.audio;
    const layer = {
      kind: origin.kind,
      team: origin.team === "Blue" ? 0 : 1,
      form: origin.form,
      owner: area.id,
      phase,
      position: area.position,
      key: start,
      loop: true,
    };
    requested.push(layer);
    if (phase === "frost_storm:zone_sustain")
      requested.push({ ...layer, phase: "frost_storm:zone_start", loop: false });
  }
  for (const spell of frame.spells) {
    if (shown < spell.born || shown >= spell.end) continue;
    const flight = shown < spell.impact;
    if (spell.key === "tidal_wave") {
      // Nami_Base_R_mis owns the sound. Wwise delays Play by 50 ms.
      const start = spell.impact + 1;
      if (shown >= start) {
        const distance = tidalDistance(spell, (shown - spell.impact) / ticksPerSecond);
        requested.push({
          kind: spell.key, team: spell.team, owner: spell.id, phase: "spell:wave",
          position: { x: spell.position.x, y: spell.position.y + (spell.team ? distance : -distance) },
          key: start, loop: false, release: spell.end,
        });
      }
      continue;
    }
    if (spell.key === "pool_of_reflection") {
      const source = { kind: spell.key, team: spell.team, owner: spell.id, position: spell.position,
        key: spell.born, release: spell.end };
      requested.push({ ...source, phase: "spell:zone_start", loop: false },
        { ...source, phase: "spell:zone_sustain", loop: true });
      continue;
    }
    if (spell.key === "corrosion") {
      // One ground-positioned W recording spans the cast, field and natural tail.
      requested.push({
        kind: spell.key, team: spell.team, owner: spell.id, position: spell.position,
        phase: "spell:zone_sustain", key: spell.born, loop: false, release: spell.end,
      });
      continue;
    }
    if (spell.key === "heal") {
      // Redemption casts at a fixed ground point. Both lead-in layers can
      // resume mid-clip after a seek, then finish their tails over impact.
      const warning = { kind: spell.key, team: spell.team, owner: spell.id, position: spell.position,
        phase: "spell:warning", key: spell.born, loop: false, release: spell.impact };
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
      loop: true,
    });
    // E_Tar_Suction has a one-voice container. Gate one field-centred loop on
    // visible pull contacts, keeping the field clock as individual targets change.
    if (spell.key === "stellar_convergence" && !flight && spell.pulls?.some(([, start]) => start <= shown))
      requested.push({
        kind: spell.key, team: spell.team, owner: spell.id, phase: "spell:suction",
        position: spell.position, key: spell.impact, loop: true,
      });
  }
  return requested;
}
