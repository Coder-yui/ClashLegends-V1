// Original game units. Keep the field used for each dimension next to its value
// so the inspector can distinguish spell data from measured particle geometry.
export const sourceSize = {
  redemption: { value: 550, field: "Items/3107 · AOESize" },
  reflection: { value: 317, field: "彗 WW · 水面外圈 Ring_A 亮线实测" },
  severingBolt: { value: 244, field: "彗 QW · 预警外圈 Ring_A 亮线实测" },
  pulse: { value: 378.6847, field: "发条 R · Indicator_OuterRing_Core 亮环实测" },
  corrosion: { value: 264, field: "莫甘娜 W · 持续区域亮环实测" },
  skySplitter: { value: 325, field: "VolibearE · castRadius / overrideRadius" },
  eventHorizon: { value: 348, field: "维迦 E · GroundRing 亮环实测" },
  darkMatter: { value: 199, field: "维迦 W · Range / Range2 落地前亮环实测" },
  stellarField: { value: 377.428, field: "龙王 E · 外场环形网格中线实测" },
  stellarCore: { value: 255.28, field: "龙王 E · Ring_Alpha1 金环实测" },
  megaInferno: { value: 476.0616, field: "吉格斯 R · MaxRange 亮环实测" },
  megaInfernoInner: { value: 226.696, field: "吉格斯 R · CenterRange 同贴图亮环（8 / 16.8）" },
  solarFlare: { value: 300, field: "LeonaSolarFlare · castRadiusSecondary" },
  solarFlareInner: { value: 120, field: "LeonaSolarFlare · castRadius" },
  stasisFlight: { value: 350, field: "BardR · castRadius" },
  stasisRing: { value: 201, field: "巴德 R · 预警与落点 Reticle_01 亮环实测" },
  stasisImpact: { value: 310, field: "巴德 R · spark_circle_ground 发射圆半径" },
  iceborn: { value: 300, field: "Items/6662 · AoERadius" },
  frozenDomain: { value: 775, field: "trundledesecrate · DomainArea" },
  tidalWidth: { value: 500, field: "NamiRMissile · mMissileWidth 250 × 2（全宽）" },
  bearImpact: { value: 250, field: "AnnieR · castRadius" },
  cask: { value: 350, field: "GragasR · castRadius" },
  voidSummoning: { value: 400, field: "Items/223069 · Range / effectRadius" },
  luxWidth: { value: 165, field: "LuxR · lineWidth（指示器）" },
  luxLength: { value: 3410, field: "LuxR · overrideBaseRange（指示器）" },
  baronSiege: { value: 200, field: "Hand of Baron · 强化炮车溅射半径（玩法资料）" },
  jinxRocket: { value: 250, field: "JinxQ · RocketAoERadius" },
  corkiRocket: { value: 200, field: "MissileBarrage · RBaseMissileRadius" },
  corkiBigRocket: { value: 300, field: "MissileBarrage · RBigOneMissileRadius" },
  jayceField: { value: 250, field: "闪电领域亮环实测约 250，每跳伤害半径待确认" },
  zap: { value: 1050, field: "风暴狂涌 Large 地面扩散边缘实测" },
} as const;

export function warningCenterReference(system: string, emitter: string) {
  if (system.startsWith("mega_inferno_bomb/warning") && emitter === "CenterRange") return "megaInfernoInner";
  const inner = system === "solar_flare/warning" ? (emitter === "ring3" || emitter === "ring4") :
    system === "solar_flare/warning_red" && (emitter === "ring2" || emitter === "ring3");
  if (inner) return "solarFlareInner";
}
