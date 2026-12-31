import { worldPerParticleUnit } from "../effects/size/dimensions";
import { tentacleAreas } from "../effects/bindings/tentacle";
import artScales from "../model-art-scales.json" with { type: "json" };
import { standardAuraSystem } from "../bindings/demacian-standard";
import { arrivalIndicators, arrivalScale, spearSeconds } from "../bindings/pantheon-arrival";
import { sourceSize } from "../effects/size/spell-references";
import { unitSkillRange, type Contour } from "./skill-range";
import type { ArcSpell, PreviewFlight } from "../effects/particles/index";
import data from "../../../content/battle_rules.json" with { type: "json" };
import { rules, spellRadii } from "../battle/deployment-preview";
import { spellLayers, type Spell } from "../effects/bindings/spells";
import {
  electrocute, fixedEffectScale, ruleEffectScale, ruleEffectDimensions,
  crabWakeHeight, nativeAreaRadius, isStorm, glacialStorm,
  nativeShockwaveRadius,
  nativeLuxBeamWidth,
  phaseScales,
} from "../effects/size/calibration";

// The inspector renders in particle units. Keep the combat measurement alongside
// its inverse presentation scale so the label and the floor guide stay in sync.
export type EffectRange = {
  label: string;
  scale?: number;
  scaleX?: number;
  scaleY?: number;
  notes?: string[];
  contours?: Contour[];
  flight?: PreviewFlight;
  rays?: PreviewFlight[];
  arc?: { kind: ArcSpell; seconds: number; scale: number; distance: number };
  radius?: number;
  centerZ?: number; // Guide center relative to the displayed effect, in source units.
  inner?: number;
  width?: number;
  length?: number;
  height?: number;
  innerFraction?: number;
  fieldRadius?: number;
  tidal?: boolean;
};

// Emission ends at impact. The wave finishes travelling just before its host window closes.
export function previewEmissionEnd(system: string, range?: EffectRange) {
  if (isStorm(system)) return glacialStorm.zone_duration;
  if (system === "pantheon/spear_flight") return spearSeconds;
  return system === "tidal_wave/wave" ? data.tidal_wave.duration : range?.arc?.seconds;
}

export const formatScale = (value: number) => String(Number(value.toFixed(5)));
export function scaleRatio(project: number, reference: keyof typeof sourceSize) {
  const { value, field } = sourceSize[reference];
  return `${formatScale(project)} ÷ ${value} = ${formatScale(project / value)}（${field}）`;
}

function circle(radius: number, nativeRadius: number, inner = 0): EffectRange {
  return {
    label: inner ? `外圈 ${radius} · 内圈 ${inner}` : `半径 ${radius}`,
    scale: radius / nativeRadius,
    radius: nativeRadius,
    inner: (inner * nativeRadius) / radius,
  };
}

export function workbenchEffectRange(
  selectedKind: string,
  system: string,
  enhanced: boolean,
): EffectRange | undefined {
  const originKind = system === electrocute ? "lightning" : system === "lightning_spells/stormsurge" ? "zap" : system.split("/")[0];
  const kind = rules[originKind]?.type === "spell" ? originKind : selectedKind;
  const rule = rules[kind];
  if (!rule) return;
  if (rule.type !== "spell") {
    if (kind === "reksai" && ["reksai/knockup", "reksai/emerge_cast", "reksai/emerge"].includes(system)) {
      const victim = system === "reksai/emerge";
      const radius = data.reksai.deploy_sweep_radius;
      const scale = victim ? worldPerParticleUnit : artScales.reksai * 40;
      return { label: `破土而出 · 半径 ${radius}`, radius: radius / scale, scale,
        centerZ: victim ? radius / scale : 0,
        notes: [victim ? "示例受击者站在圈边。每个命中目标脚下播放一次，效果盾挡下时不播放。"
          : "以部署落点为圆心。范围线只标示伤害判定，粒子保持实战尺寸。"] };
    }
    if (["reksai/swipe", "reksai/swipe_second", "reksai/q_main_tar", "reksai/q_aoe_tar"].includes(system)) {
      const unit = kind === "reksai" ? data.reksai : data.enraged_reksai;
      const radius = "splash_radius" in unit ? unit.splash_radius : unit.active_skills[0].radius;
      const swipe = system.startsWith("reksai/swipe");
      const victim = system === "reksai/q_aoe_tar" ? "次目标" : "主目标";
      const scale = worldPerParticleUnit;
      // The preview origin is the attacker for swipes and the victim for hit effects.
      return { label: `女王之怒 · 以雷克塞为圆心，半径 ${radius}`, radius: radius / scale, scale, centerZ: swipe ? 0 : radius / scale,
        notes: [swipe ? `两种挥击均以出手时的雷克塞为圆心。强化攻击距离 ${radius - unit.radius}，自身碰撞半径 ${unit.radius}。`
          : `圈心代表雷克塞，示例${victim}站在圈边。命中特效挂受击者主体中心。`] };
    }
    if (system === standardAuraSystem) {
      const radius = data.demacian_standard.haste_aura_radius;
      return { label: `攻速光环半径 ${radius}`, radius, scale: 1 };
    }
    if (system === "apex_turret/blast") {
      const radius = data.apex_turret.splash_radius;
      return { label: `爆炸半径 ${radius}`, radius, scale: 1 };
    }
    if (arrivalIndicators.includes(system)) {
      // Union of entry_sweep's strips and leading semicircles, before
      // expanding by a target's radius. The spear is at Z=0, forward is -Z.
      const {
        deploy_sweep_radius: spearRadius,
        pre_deploy_sweep_distance: distance, pre_deploy_sweep_radius: radius, pre_deploy_sweep_flat_rear: rear,
      } = data.pantheon;
      const r = radius / arrivalScale, back = (distance + rear) / arrivalScale;
      const points: Contour["points"] = [[-r, back], [r, back]];
      for (let i = 0; i <= 96; i++) {
        const angle = Math.PI * i / 96;
        points.push([r * Math.cos(angle), -r * Math.sin(angle)]);
      }
      return {
        label: `飞矛半径 ${spearRadius} · 扫掠宽 ${2 * radius} · 移动 ${distance} · 前端半径 ${radius} · 后伸 ${rear}`,
        scale: arrivalScale, inner: spearRadius / arrivalScale, contours: [{ points }],
      };
    }
    if (system === "pantheon/spear_impact") {
      const radius = data.pantheon.deploy_sweep_radius;
      return circle(radius, radius / arrivalScale);
    }
    if (system === "jax/buf" || system === "sona/cast" || system === "sett/cast_body") return;
    if (system === "kayn/assassin_dash" || system === "kayn/assassin_sweep")
      return unitSkillRange("kayn_assassin", system);
    const area = tentacleAreas[system];
    if (area) {
      const { fixed_attack_width: width, fixed_attack_length: length } = data.soul_tentacle;
      const { width: w, length: l, start, scale, scaleX, scaleY } = area;
      return { label: `宽 ${width} · 长 ${length}`, scale, scaleX, scaleY,
        notes: [`宽度 ${width} ÷ ${w}，长度 ${length} ÷ ${l}，高度 ${scaleY}`],
        contours: [{ points: [[-w / 2, start], [w / 2, start], [w / 2, start + l], [-w / 2, start + l]] }] };
    }
    if (["hecarim/qcas", "hecarim/qbuf", "nocturne/cleave"].includes(system))
      return circle(...ruleEffectDimensions[system]);
    const skill = unitSkillRange(kind, system);
    if (skill) return skill;
  }
  if (system === "corki/blast" || system === "corki/big_blast") {
    return circle(...ruleEffectDimensions[system]);
  }
  if (system === "baron/siege_hit") {
    const radius = data.siege_minion.active_skills[0].projectile_explosion_radius;
    return { ...circle(radius, sourceSize.baronSiege.value), notes: [scaleRatio(radius, "baronSiege")] };
  }
  if (system === "airdrop_bear/aura") {
    return enhanced ? circle(data.airdrop_bear.active_skills[0].radius, 280) : undefined;
  }
  if (system === "pillar_of_ice/pillar") {
    const r = enhanced
      ? data.pillar_of_ice.debuff_aura_active_radius
      : data.pillar_of_ice.debuff_aura_radius;
    return { ...circle(r, r / fixedEffectScale[system]), fieldRadius: r };
  }
  if (system === "ziggs/hit") {
    const radius = enhanced
      ? data.ziggs.active_skills[0].radius
      : data.ziggs.splash_radius;
    return circle(radius, radius / phaseScales[system]);
  }
  if (system === "jinx/rocket_hit" || system === "jinx/rocket_ground") {
    const r = data.jinx.splash_radius;
    return { ...circle(r, nativeAreaRadius.jinxRocket), notes: [scaleRatio(r, "jinxRocket")] };
  }
  if (/^scuttle_crab\/((shrine|void_z_visionring)_(red|green)|(normal|void)_ward_antenna_wake)$/.test(system)) {
    const r = system.includes("void_")
      ? data.void_scuttle_crab.death_heal_radius
      : data.scuttle_crab.death_heal_radius;
    const range = circle(r, nativeAreaRadius.crabShrine);
    if (system.endsWith("_ward_antenna_wake")) range.height = crabWakeHeight;
    return range;
  }
  const r = rule.active_skills?.[0]?.radius;
  if (r) {
    if (system === "hecarim/aoe")
      return circle(r, r / ruleEffectScale[system]);
    if (isStorm(system))
      return { ...circle(r, nativeAreaRadius.aniviaStorm), label: `半径 ${r / 2} → ${r}` };
    if (system === "anivia/storm_full") return circle(r, nativeAreaRadius.aniviaStorm);
    if (system.startsWith("malzahar/grasp_zone"))
      return circle(r, nativeAreaRadius.malzaharZone);
    if (system === "aftershock/native/AOE" || system === "ekko/r-Tar")
      return circle(r, r / phaseScales[system]);
    if (system === "aurelionsol_r/wave" || system === "aurelionsol_r/wave_enemy") {
      const { shockwave_end_radius: radius, shockwave_duration: seconds } = data.aurelionsol.active_skills[0];
      return { ...circle(radius, nativeShockwaveRadius(seconds)), label: `最大半径 ${radius}` };
    }
    if (/^aurelionsol_r\/(strong_)?missile$/.test(system)) return circle(r, 420);
    if (/^aurelionsol_r\/((strong_)?tell|tell_enemy)$/.test(system))
      return circle(r, nativeAreaRadius.fallingStarTell);
    if (/^aurelionsol_r\/(strong_)?impact$/.test(system))
      return circle(r, r / phaseScales["aurelionsol_r/impact"]);
    if (
      kind === "event_horizon" &&
      /^event_horizon\/(meteor|impact)(_red)?$/.test(system)
    )
      return enhanced ? { ...circle(r, nativeAreaRadius.darkMatter), notes: [scaleRatio(r, "darkMatter")] } : undefined;
  }
  if (rule.type !== "spell" || !rule.radius) return;
  if (system === electrocute)
    return { label: `施法选敌半径 ${rule.radius}`, radius: rule.radius / phaseScales[system] };
  if (system === "lightning_spells/stormsurge")
    return { ...circle(rule.radius, nativeAreaRadius.zap), notes: [scaleRatio(rule.radius, "zap")] };
  const origin = { x: 0, y: 0 };
  const spell: Spell = {
    key: kind,
    id: 0,
    team: 0,
    origin,
    position: origin,
    born: 0,
    impact: 20,
    end: 60,
    radius: rule.radius,
    range: rule.range,
    waveWidth: rule.wave_width,
    enhanced,
  };
  const matches = [...spellLayers(spell, 0), ...spellLayers(spell, 1)].filter(
    (l) => l.system === system,
  );
  const layer = matches[0];
  if (!layer) return;
  const { outer, inner } = spellRadii(spell);
  const notes = [...new Set(matches.map(l => {
    const label = l.reference === "iceborn" ? "冻结区 " : l.reference === "frozenDomain" ? "减速区 " :
      l.reference === "stellarCore" ? "中心 " : l.innerFraction !== undefined ? "外围 " : "";
    return label + scaleRatio(l.scale * sourceSize[l.reference].value, l.reference);
  }))];
  if (kind === "freeze" && enhanced) notes.push(`减速外缘半径 ${outer}（战场单位）`);
  if (layer.innerFraction !== undefined)
    notes.push("中心 " + scaleRatio(inner, kind === "solar_flare" ? "solarFlareInner" : "megaInfernoInner"));
  if (system === "final_spark/beam") notes.push("横向 " + scaleRatio(rule.wave_width!, "luxWidth"));
  if (
    system === "mega_inferno_bomb/missile" ||
    system === "stasis/native/flight"
  ) {
    const kind =
      system === "stasis/native/flight" ? "stasis" : "mega_inferno_bomb";
    const { flight_min_duration: seconds, flight_speed } = data[kind];
    return {
      notes,
      ...circle(outer, outer / layer.scale, inner),
      arc: {
        kind,
        seconds,
        scale: layer.scale,
        distance: (seconds * flight_speed) / layer.scale,
      },
    };
  }

  const height = (layer.height ?? 0) / layer.scale;
  if (rule.range && rule.wave_width) {
    return {
      scale: layer.scale, notes,
      scaleX: system === "final_spark/beam" ? rule.wave_width / nativeLuxBeamWidth : layer.scale,
      label: `宽 ${rule.wave_width} · 长 ${rule.range}`,
      width:
        system === "final_spark/beam"
          ? nativeLuxBeamWidth
          : rule.wave_width / layer.scale,
      length: rule.range / layer.scale,
      height,
      tidal: spell.key === "tidal_wave",
    };
  }
  return {
    notes,
    ...circle(outer, outer / layer.scale, inner),
    innerFraction: layer.innerFraction,
    height,
  };
}
