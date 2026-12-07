// Original game units. Keep the field used for each dimension next to its value
// so the inspector can distinguish spell data from measured particle geometry.
export const sourceSize = {
  redemption: { value: 550, field: "Items/3107 · AOESize" },
  reflection: { value: 350, field: "HweiWW · ZoneRadius" },
  severingBolt: { value: 225, field: "HweiQW · Radius" },
  pulse: { value: 415, field: "OrianaDetonateCommand · AoERadius" },
  corrosion: { value: 280, field: "MorganaW · castRadius" },
  skySplitter: { value: 325, field: "VolibearE · castRadius / overrideRadius" },
  eventHorizon: { value: 390, field: "VeigarEventHorizon · castRadius" },
  darkMatter: { value: 225, field: "VeigarDarkMatter · castRadius" },
  stellarField: { value: 275, field: "AurelionSolE · StartingRadius（零星尘）" },
  stellarCore: { value: 120, field: "AurelionSolE · StartingInnerRadius（零星尘）" },
  megaInferno: { value: 525, field: "ZiggsR · MaximumRadius" },
  megaInfernoInner: { value: 250, field: "ZiggsR · EmpoweredRadius" },
  solarFlare: { value: 300, field: "LeonaSolarFlare · castRadiusSecondary" },
  solarFlareInner: { value: 120, field: "LeonaSolarFlare · castRadius" },
  stasis: { value: 350, field: "BardR · castRadius" },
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
  jayceField: { value: 250, field: "闪电领域亮环实测约 250，每跳伤害半径待确认" },
  zap: { value: 1050, field: "风暴狂涌 Large 地面扩散边缘实测" },
} as const;

export function warningCenterReference(system: string, emitter: string) {
  if (system.startsWith("mega_inferno_bomb/warning") && emitter === "CenterRange") return "megaInfernoInner";
  const inner = system === "solar_flare/warning" ? (emitter === "ring3" || emitter === "ring4") :
    system === "solar_flare/warning_red" && (emitter === "ring2" || emitter === "ring3");
  if (inner) return "solarFlareInner";
}
