import { type ModelProfile } from "./profiles.ts";

export function clipRoles(profile: ModelProfile): Map<string, string> {
  const roles = new Map<string, string>();
  function add(clip: string | undefined, role: string) {
    if (!clip) return;
    const prior = roles.get(clip);
    if (!prior) roles.set(clip, role);
    else if (!prior.split(" / ").includes(role))
      roles.set(clip, prior + " / " + role);
  }
  for (const [role, names] of Object.entries(profile.roles ?? {}))
    for (const name of names) add(name, nativeRoleLabel(role));
  for (const [name, seq] of Object.entries(profile.actions ?? {}))
    for (const clip of seq.clips) add(clip, "动作 · " + name);
  if (profile.asset === "aatrox-alt") add("ULT_out", "大灭退形");
  add(profile.idle, "待机");
  add(profile.deploy, "部署");
  if (profile.intro) {
    add(profile.intro.hold, "开场保持");
    add(profile.intro.clip, "开场升起");
  }
  if (profile.run !== profile.idle) add(profile.run, "移动");
  for (const clip of profile.idleCycle ?? []) add(clip, "待机轮换");
  for (const action of profile.attacks) add(action.clip, "普攻");
  for (const action of Object.values(profile.casts ?? {}))
    add(action.clip, "施法");
  add(profile.empoweredAttack?.clip, "强化普攻");
  add(profile.sleep?.Folding.clip, "进入休眠");
  add(profile.sleep?.Dormant.clip, "休眠");
  add(profile.sleep?.Waking.clip, "正在唤醒");
  add(profile.events?.hit?.clip, "受击");
  add(profile.events?.summon?.clip, "召唤");
  add(profile.setupPose, "挂点基础姿态");
  add(profile.channelEnter, "引导起手");
  add(profile.channel, "持续引导");
  for (const [edge, action] of Object.entries(profile.transitions ?? {})) {
    const role = edge.endsWith(">run") || edge.endsWith(">full_resource_move")
      ? "衔接移动"
      : "衔接待机";
    add(action.clip, role);
  }
  if (profile.surfaceMode === "tower") {
    add("State2", "受损");
    add("State3", "重损");
    for (let i = 1; i <= 3; i++)
      add("NativeBreak" + i, ["受损掉块", "重损掉块", "摧毁掉块"][i - 1]);
  }
  if (profile.death.ticks > 0)
    add(profile.death.clip, profile.surfaceMode === "tower" ? "废墟" : "死亡");
  return roles;
}

function nativeRoleLabel(role: string) {
  const labels: Record<string, string> = {
    idle: "待机",
    move: "移动",
    full_resource_move: "满层移动",
    deploy: "部署",
    attack: "普攻",
    death: "死亡",
    attack_enter: "攻击起手",
    attack_hit: "攻击命中",
    attack_recover: "攻击收势",
    attack_to_move: "攻击转移动",
    move_enter: "起步",
    hammer_pose: "战锤叠加姿势",
    move_cycle: "移动轮换",
    empowered_attack: "强化普攻",
    empowered_move: "强化移动",
    empowered_idle: "强化待机",
    sheathed_idle: "背剑待机",
    draw_sword: "拔剑",
    enter_passive: "进入被动剑姿",
    sheathe_idle: "收剑待机",
    sheathe_move: "行进收剑",
    attack_structure: "攻击建筑",
    reload: "装填",
    reload_move: "移动装填",
    terrain_move: "穿越地形",
    attack_loop: "持续攻击",
    mend: "建筑前自疗",
    weapon_swap: "换枪 · 原皮机枪伸缩",
  };
  return labels[role] ?? role;
}
