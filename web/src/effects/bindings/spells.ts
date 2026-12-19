import type { Frame } from "../../battle/frame";
import { ticksAt, ticksPerSecond } from "../../battle/time";
import { freezeTicks, spellRadii } from "../../battle/deployment-preview";
import { tidalEndAge } from "../../bindings/tidal-wave";
import battleRules from "../../../../content/battle_rules.json" with { type: "json" };
import { sourceSize } from "../size/spell-references";
import { freezeRimLayers, oriannaFieldHeight, oriannaOrbHeight } from "../size/calibration";

const { stellar_convergence: stellarRule } = battleRules;

export type Spell = Frame["spells"][number];

// Catalog and hand previews need only layer names. Never use these placeholder
// coordinates or timings for drawing a live spell.
export function previewSpell(key: string, team: number, enhanced: boolean): Spell {
  return {
    id: 0, key, team, enhanced, born: 0, impact: ticksPerSecond, end: 3 * ticksPerSecond,
    radius: 100, position: { x: 0, y: 0 }, origin: { x: 0, y: 0 },
  };
}

export const enhancedSpellHits = new Set(["explosive_cask", "final_spark", "mega_inferno_bomb"]);

type SpellLayer = {
  reference: keyof typeof sourceSize;
  system: string;
  scale: number;
  start: number;
  stop?: number;
  height?: number;
  innerFraction?: number;
  enemyTint?: boolean;
  releaseLayers?: ReadonlySet<string>;
  lingerAtRest?: boolean;
  mutedLayers?: ReadonlySet<string>;
  sampleOffset?: number;
  sampleRate?: number;
  // Native particle age at the impact tick. The remaining tail runs at 1x.
  sampleAtImpact?: number;
  motion?: "arc" | "tidal";
};

const oriannaSharedTrails = new Set(["Start_Trail", "Start_Trail_Glow"]);
// The five pillars leave debris at the end of the cage.
const cageRelease = new Set(["Groundhole1", "Pebbles1"]);

// Project adaptations use source-space radii. Timings are relative to authoritative release/impact.
export function spellLayers(s: Spell, seat: number): SpellLayer[] {
  const enemy = s.team !== seat,
    red = enemy ? "_red" : "",
    { outer: r, inner } = spellRadii(s);
  const layer = (
    name: string,
    reference: keyof typeof sourceSize,
    dimension: number,
    start = s.born,
    stop?: number,
  ): SpellLayer => ({ system: s.key + "/" + name, reference, scale: dimension / sourceSize[reference].value, start, stop });
  switch (s.key) {
    case "heal": {
      return [
        layer("warning" + red, "redemption", r, s.born, s.impact),
        layer("impact" + red, "redemption", r, s.impact),
      ];
    }
    case "final_spark":
      return ["cast", "beam"].map((n) => ({
        ...layer(n, "luxLength", s.range ?? 800),
        height: (160 * (s.range ?? 800)) / sourceSize.luxLength.value,
      }));
    case "solar_flare":
      return [
        { ...layer("warning" + red, "solarFlare", r, s.born + 5, s.impact), innerFraction: inner / r },
        layer("impact", "solarFlare", r, s.impact),
      ];
    case "medium_lightning":
      return [
        layer(
          enemy ? "warning_enemy" : "warning",
          "skySplitter", r,
          enemy ? Math.max(s.born, s.impact - ticksPerSecond) : s.born,
          s.impact,
        ),
        layer("strike", "skySplitter", r, s.impact),
      ];
    case "event_horizon":
      return [
        // The native one-shot ground ring and Orbit live for 1 s. They overlap
        // the first 0.25 s of the cage as its ring fades in and the pillars rise.
        layer("warning" + red, "eventHorizon", r),
        { ...layer("cage" + red, "eventHorizon", r, s.impact, s.end), releaseLayers: cageRelease },
      ];
    case "stellar_convergence":
      return [
        { ...layer("zone" + red, "stellarField", r, s.born, s.end), lingerAtRest: true },
        {
          ...layer("core" + red, "stellarCore", s.innerRadius ?? stellarRule.inner_radius, s.born, s.end),
          lingerAtRest: true,
        },
      ];
    case "pool_of_reflection":
      return [
        { ...layer("area", "reflection", r, s.born, s.end), lingerAtRest: true },
        ...(enemy ? [{ ...layer("area_red", "reflection", r, s.born, s.end), sampleRate: 52 / Math.max(1, s.end - s.born) }] : []),
      ];
    case "convergent_pulse": {
      const scale = r / sourceSize.pulse.value;
      // The floor sits at -30. The same swirl is at +100 in the field system
      // and -50 in the ball system, giving a ball anchor 150 units above it.
      return [
        { ...layer("pulse", "pulse", r), height: oriannaFieldHeight * scale, enemyTint: enemy },
        { ...layer("ball", "pulse", r), height: oriannaOrbHeight * scale, mutedLayers: oriannaSharedTrails, enemyTint: enemy },
      ];
    }
    case "severing_bolt":
      return [
        layer("warning", "severingBolt", r, s.born + 10),
        ...(enemy ? [layer("warning_red", "severingBolt", r, s.born + 10)] : []),
        layer("impact", "severingBolt", r, s.impact),
      ];
    case "mega_inferno_bomb": {
      return [
        {
          ...layer(
            enemy ? "warning_enemy" : "warning_ally",
            "megaInferno", r,
            s.born,
            s.impact,
          ),
          innerFraction: inner / r,
          sampleRate: 30 / Math.max(1, s.impact - s.born),
        },
        { ...layer("missile", "megaInferno", r, s.born, s.impact), motion: "arc" },
        layer("impact", "megaInferno", r, s.impact),
      ];
    }
    case "stasis": {
      const flightTicks = Math.max(1, s.impact - s.born);
      // The decal's creation sound is ~0.59 s before the first gold frame.
      // Short flights compress the build-up, then continue at native speed.
      const leadTicks = Math.min(12, Math.max(1, Math.round(flightTicks * 0.6)));
      return [
        {
          ...layer("native/warning" + red, "stasisRing", r, s.born, s.impact),
          sampleRate: Math.max(1, ticksPerSecond / flightTicks),
        },
        {
          ...layer("native/flight", "stasisFlight", r, s.born, s.impact),
          motion: "arc",
        },
        { ...layer("native/landing" + red, "stasisRing", r, s.impact - leadTicks), sampleAtImpact: 0.6 },
        layer("native/impact", "stasisImpact", r, s.impact),
      ];
    }
    case "freeze":
      return [
        {
          ...layer("iceborn", "iceborn", s.radius ?? r, s.impact, s.impact + freezeTicks),
          sampleRate: 2 / 3,
          mutedLayers: freezeRimLayers,
        },
        ...(s.enhanced ? [layer("trundle", "frozenDomain", r, s.impact, s.end)] : []),
      ];
    case "tidal_wave": {
      const width = s.waveWidth ?? 160;
      // Both child tracks evaluate their own parent rotation and offset once.
      return [
        { ...layer("splash", "tidalWidth", width, s.impact), motion: "tidal" },
        { ...layer("wave", "tidalWidth", width, s.impact, s.end), motion: "tidal" },
        { ...layer("splash_end", "tidalWidth", width, s.impact + ticksAt(tidalEndAge(s))), motion: "tidal" },
      ];
    }
    case "airdrop_bear":
      return [layer("impact", "bearImpact", r, s.impact)];
    case "corrosion":
      // W_Cas leads into the same authoritative field window for both variants.
      return [
        ...(s.enhanced ? [layer("cast", "corrosion", r, s.born)] : []),
        { ...layer("area" + red, "corrosion", r, s.impact, s.end), lingerAtRest: true },
      ];
    case "explosive_cask":
      return [
        { ...layer("flight", "cask", r, s.born, s.impact), height: 2.4, motion: "arc" },
        { ...layer("native_end", "cask", r, s.impact), height: 2.4 },
      ];
    case "void_summoning":
      return [
        {
          system: "void_summoning",
          enemyTint: enemy,
          reference: "voidSummoning",
          scale: r / sourceSize.voidSummoning.value,
          start: s.impact,
          stop: s.end,
        },
      ];
    default:
      return [];
  }
}
