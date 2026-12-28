// The awakening burst is live. Its two Spawn clips are inspector choices only.
// Frame sizes are native half-extents and do not change particle dimensions.
type WalkerPreview = {
  label: string;
  note: string;
  host?: "imp";
  halfSize?: number;
};
const grave = {
  host: "imp", halfSize: 130,
  note: "地面标记会转为常驻。可挂载雾行者对照大小。",
} as const;
const stop = {
  host: "imp", halfSize: 170,
  note: "可挂载雾行者对照坟墓消散，未与唤醒叠播。",
} as const;
export const walkerPreviews: Readonly<Partial<Record<string, WalkerPreview>>> = {
  "imp/ghoul_activate": {
    label: "雾行者唤醒", host: "imp", halfSize: 215,
    note: "每只雾行者出生时在原地播放一次，出生即行动。Spawn1 和 Spawn2 仅供动作对照。",
  },
  "imp/grave": { ...grave, label: "坟墓 · 己方" },
  "imp/grave_enemy": { ...grave, label: "坟墓 · 敌方" },
  "imp/grave_stop": { ...stop, label: "坟墓消散 · 己方" },
  "imp/grave_stop_enemy": { ...stop, label: "坟墓消散 · 敌方" },
  "yorick/ghoul_hit": {
    label: "雾行者命中",
    note: "三式普攻共用的原版命中。挂在目标主体中心，实战不播放。",
  },
};
