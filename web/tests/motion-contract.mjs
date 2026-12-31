// Offline boundary between the gameplay catalog, animation profiles and actual GLB tracks.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { modelProfiles, profileFor, sharedBody, castPack, clipTime, motionFor, MotionSequence } from "../src/motion/index.ts";
import { phaseMotion } from "../src/motion/timing.ts";
import { restoreMotion } from "../src/motion/history.ts";
import { ticksAt, ticksPerSecond } from "../src/battle/time.ts";
import catalog from "../../content/catalog.json" with { type: "json" };
import deployments from "../../content/deployment_frames.json" with { type: "json" };
import rules from "../../content/battle_rules.json" with { type: "json" };
import nodes from "../../content/attack_nodes.json" with { type: "json" };
import timings from "../../content/attack_timing.json" with { type: "json" };

const files = new Map();
function lengths(file) {
  if (!files.has(file)) {
    const buf = readFileSync(new URL("../public/media/models/" + file + ".glb", import.meta.url));
    const doc = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)));
    files.set(file, new Map(doc.animations.map(a => [a.name,
      Math.max(...a.samplers.map(s => doc.accessors[s.input].max[0]))])));
  }
  return files.get(file);
}
// Only a dedicated birth effect can replace the ordinary idle placement.
// Formations inherit the entrance of each member, not the card's name.
const birthEffects = new Set([
  "demacian_standard", "jack_in_the_box", "melee_minion", "ranged_minion",
  "siege_minion", "super_minion", "voidfish_ranged", "voidfish_ranged_army",
  "voidfish", "voidfish_ranged_single",
]);
function checkDeployment(kind, team) {
  const seconds = rules[kind].deploy_time ?? 1, start = 5;
  const u = { kind, team, activity: "Deploying", controls: [], since: start + 1,
    deployStart: start, readyTick: start + ticksAt(seconds) };
  const p = profileFor(u);
  assert.ok(p, kind);
  const m = motionFor(u, p, start + 1);
  const length = lengths(sharedBody(p.asset)).get(m.clip);
  const label = kind + "/" + team + "/" + m.clip;
  if (kind === "anivia_egg") assert.equal(length, 0, label);
  else assert.ok(length > 0, label);
  if (birthEffects.has(kind)) {
    assert.equal(m.clip, p.idle, label);
    assert.ok(!m.tail, label);
    return;
  }
  assert.equal(m.start, start, label + " restarted at the activity change");
  if (m.clip === p.idle) {
    assert.ok(m.tail, label + " needs idle placement or a verified birth effect");
    assert.equal(m.end, u.readyTick, label);
    return;
  }
  if (p.roles?.deploy?.length > 1) {
    assert.equal(kind, "pantheon", label + " review each deployment stage");
    assert.deepEqual(p.roles.deploy, ["Spell4_Hit", "Spell4_Hit_ToIdle"]);
    assert.deepEqual(p.timing.deploy_durations, [.3, 1.2]);
    assert.equal(seconds, 1.5);
    return;
  }
  const cut = deployments.cuts[kind], native = deployments.interruptible[kind];
  assert.equal(m.end, u.readyTick, label);
  if (cut) {
    assert.deepEqual([m.clip, m.clipStart, m.clipEnd],
      [cut.clip, cut.startFrame / deployments.fps, cut.endFrame / deployments.fps], label);
    return;
  }
  assert.ok(m.clipStart === undefined && m.clipEnd === undefined, label + " unreviewed cut");
  // Allow float32 key rounding at equality, including the exact 2x boundary.
  if (native || length < seconds - 1e-5) {
    if (native) assert.equal(m.clip, native, label);
    assert.equal(m.playback?.secondsPerTick, 1 / ticksPerSecond, label + " must play at 1x");
    const sequence = new MotionSequence(p, clip => lengths(sharedBody(p.asset)).get(clip));
    const last = sequence.resolve(m, u.readyTick - 1e-4);
    assert.equal(last.clip, native ?? p.idle, label + " wrong handoff before readiness");
    return;
  }
  if (length >= 2 * seconds - 1e-5)
    assert.ok(deployments.approved[kind], label + " requires a deployment decision at or above 2x");
  assert.ok(Math.abs(clipTime(m, start + 1, length) - length / ticksAt(seconds)) < 1e-5, label);
}
const skills = new Map();
const counts = { cards: 0, deployments: 0, skills: 0, formations: 0, spells: 0, profiles: 0,
  attackRoles: 0, actionSequences: 0, castBindings: 0, markedCasts: 0 };
for (const card of catalog.cards) {
  counts.cards++;
  counts.skills += card.skills.length;
  const rule = rules[card.id];
  assert.deepEqual(card.skills.map(s => s.id), (rule.active_skills ?? []).map(s => s.id), card.id);
  for (const spec of rule.active_skills ?? []) {
    assert.ok(!skills.has(spec.id), spec.id);
    skills.set(spec.id, { card, spec, bindings: [] });
  }
  if (card.type === "spell") { counts.spells++; continue; }
  counts.deployments++;
  if (rule.spawn_plan) counts.formations++;
  const bodies = new Set(rule.spawn_plan?.members ?? [card.id]);
  for (const form of [rule.growth_melee_id, rule.growth_ranged_id, rule.deployment_upgrade_id])
    if (form) bodies.add(form);
  for (const kind of bodies) for (const team of [0, 1]) checkDeployment(kind, team);
}
// Direct placement uses the unit's own delay. A spell, death, or form
// transition may supply a different one and is tested at that entry point.
const cardIds = new Set(catalog.cards.map(c => c.id));
const immediate = new Set(["imp", "nest_reksai", "enraged_reksai", "tibbers", "voidling", "fiddlesticks"]);
for (const [kind, rule] of Object.entries(rules)) {
  if (cardIds.has(kind) || rule.type !== "unit") continue;
  assert.equal(rule.deploy_time === 0, immediate.has(kind), kind + " review the birth window");
  for (const team of [0, 1]) {
    if (!immediate.has(kind)) {
      checkDeployment(kind, team);
      continue;
    }
    // A shared rig must not leak a deployment pose, even from an old
    // snapshot that labels an instant spawn as Deploying.
    for (const activity of ["Idle", "Deploying"]) {
      const u = { kind, team, activity, controls: [], since: 5, deployStart: 5, readyTick: 5 };
      const p = profileFor(u);
      const m = motionFor(u, p, 5);
      assert.equal(m.key, "idle", kind);
      assert.equal(m.clip, p.idle, kind);
    }
  }
}
assert.deepEqual(Object.keys(timings).sort(), Object.keys(nodes.units).sort());
for (const [kind, forms] of Object.entries(nodes.units)) {
  assert.deepEqual(Object.keys(forms).filter(k => k !== "red").sort(), Object.keys(timings[kind]).sort());
  for (const [form, asset] of Object.entries(forms)) {
    const timing = timings[kind][form === "red" ? "base" : form];
    const roles = nodes.profiles[asset];
    assert.deepEqual(Object.keys(roles).sort(), Object.keys(timing).sort(), asset);
    for (const [role, entries] of Object.entries(roles)) {
      counts.attackRoles++;
      assert.ok(timing[role].length === 1 || timing[role].length === entries.length, asset + "/" + role);
      for (const node of entries) {
        assert.ok(node.source && Number.isInteger(node.markerUs) && node.markerUs >= 0, asset);
        if (kind === "princess_tower") continue;
        const p = profileFor({ kind, team: +(form === "red"), alternateForm: form === "alternate" });
        const tracks = [sharedBody(p.asset), ...Object.values(p.packFiles ?? {})];
        assert.ok(tracks.some(f => lengths(f).get(node.clip) + .001 >= node.markerUs / 1e6),
          asset + "/" + role + "/" + node.clip);
      }
    }
  }
}
for (const p of modelProfiles) {
  counts.profiles++;
  for (const role of ["empowered_attack", "active_buff_attack", "control_immune_attack",
    "attack_structure", "first_strike_attack"]) {
    if (p.roles?.[role]) assert.ok(nodes.profiles[p.asset]?.[role], p.asset + "/" + role);
  }
  for (const [edge, bridge] of Object.entries({ ...p.events, ...p.transitions })) {
    for (const key of Object.keys(bridge)) {
      assert.ok(["clip", "clipStart", "ticks", "blend", "outBlend"].includes(key), p.asset + "/" + edge + "/" + key);
      if (key !== "clip") assert.ok(Number.isFinite(bridge[key]) && bridge[key] >= 0, edge + "/" + key);
      if (key === "clipStart") assert.ok(bridge.clipStart < lengths(sharedBody(p.asset)).get(bridge.clip), edge);
    }
  }
  for (const [action, seq] of Object.entries(p.actions ?? {})) {
    counts.actionSequences++;
    const label = p.asset + "/" + action;
    for (const key of Object.keys(seq)) {
      assert.ok(["clips", "durations", "clip_ranges", "blend_in", "sequence_blend", "blend_out"].includes(key),
        label + ": unsupported action field " + key);
    }
    for (const key of ["blend_in", "sequence_blend", "blend_out"]) {
      if (key in seq) assert.ok(Number.isFinite(seq[key]) && seq[key] >= 0, label + "/" + key);
    }
    assert.ok(seq.clips.length, label);
    const first = phaseMotion(seq, label, 0, 20, 0);
    if (seq.blend_out !== undefined) {
      assert.equal(first.exitBlend, seq.blend_out * 20, label + "/exit");
      const motion = new MotionSequence(p, () => 1);
      motion.resolve(first, 0);
      const next = motion.resolve({ key: "idle", clip: p.idle, start: 20 }, 20);
      assert.equal(next.previousExit, first.exitBlend, label + "/leave");
    }
    if (seq.durations) {
      assert.equal(seq.clips.length, seq.durations.length, label);
      assert.ok(seq.durations.every(t => Number.isFinite(t) && t > 0), label);
    }
    if (seq.clip_ranges) assert.equal(seq.clips.length, seq.clip_ranges.length, label);
    for (const [i, clip] of seq.clips.entries()) {
      const durations = [sharedBody(p.asset), ...Object.values(p.packFiles ?? {})].map(f => lengths(f).get(clip)).filter(Boolean);
      assert.ok(durations.length, label + "/" + clip);
      const [lo, hi] = seq.clip_ranges?.[i] ?? [];
      if (hi !== undefined) assert.ok(lo >= 0 && hi > lo && hi <= Math.max(...durations) + .001, label);
    }
  }
  if (p.empoweredAttack) {
    const { clip, marker } = p.empoweredAttack;
    const skill = Object.keys(p.packs).find(id => p.packs[id].includes(clip));
    const { spec, bindings } = skills.get(skill);
    assert.equal(spec.kind, "empowered_attack");
    assert.ok(marker > 0 && marker < lengths(castPack(p, skill)).get(clip));
    bindings.push({ asset: p.asset, action: spec.kind, clip, marker });
    for (const released of [false, true]) {
      const attack = { start: 10, release: 18, end: 40, cycle: 1, empowered: true, released };
      const u = { kind: p.asset, controls: [], attack, activity: released ? "Recover" : "Windup" };
      const motion = motionFor(u, p, released ? 18 : 12);
      assert.equal(motion.clip, clip);
      assert.equal(motion.release, attack.release);
      assert.equal(motion.marker, marker);
    }
  }
  for (const [skill, cast] of Object.entries(p.casts ?? {})) {
    counts.castBindings++;
    assert.ok(skills.has(skill), skill);
    skills.get(skill).bindings.push({ asset: p.asset, ...cast });
    const binding = skills.get(skill).spec.cast_action;
    // Hand-authored profiles may bind one clip directly, with no sequence table.
    if (cast.action) assert.equal(binding?.base, cast.action, skill);
    else assert.deepEqual(Object.keys(binding ?? {}), ["base"], skill);
    if (cast.action) assert.equal(p.actions?.[cast.action]?.clips[0], cast.clip, skill);
    for (const name of Object.values(cast.action ? binding : {}).flat()) {
      const clips = p.actions?.[name]?.clips;
      assert.ok(clips?.length, skill + "/" + name);
      const u = { kind: skills.get(skill).card.id, team: 0, controls: [], since: 5,
        skill, castStart: 5, castEnd: 30, impactTick: 20, activity: "Casting",
        visual: { castAction: name } };
      assert.equal(motionFor(u, p, 5).clip, clips[0], skill + "/" + name);
    }
    const duration = lengths(sharedBody(p.asset)).get(cast.clip) ?? lengths(castPack(p, skill)).get(cast.clip);
    assert.ok(duration > 0, skill);
    if (skill === "ornn.searing-charge") {
      const spec = skills.get(skill).spec;
      const start = 30, dash = start + Math.ceil(ticksAt(spec.charge_prepare_time));
      const end = start + Math.ceil(ticksAt(spec.cast_duration));
      const advance = Math.ceil(ticksAt(spec.length / spec.fixed_speed));
      const recovery = Math.ceil(ticksAt(spec.charge_end_animation_duration));
      assert.equal(dash + advance + recovery, end);
      const u = { kind: "ornn", team: 0, controls: [], since: start, skill, castStart: start, castEnd: end,
        impactTick: start, activity: "Channeling", visual: { castAction: cast.action } };
      assert.equal(motionFor(u, p, dash - .01).clip, "Spell3");
      for (const hit of [true, false]) {
        const landed = hit ? dash + 7 : dash + advance;
        const name = hit ? "ornn_charge_hit" : "ornn_charge_miss";
        for (let t = dash; t < end; t++) {
          const visual = { ...u.visual, charge: t < landed };
          if (t >= landed && t < landed + recovery) visual.action = [name, landed, landed + recovery];
          const motion = motionFor({ ...u, visual, inFlight: t < landed }, p, t);
          assert.equal(motion.clip === "Spell3_Dash", t < landed, name + " step " + t);
          if (t === landed) assert.equal(motion.clip, p.actions[name].clips[0]);
          if (t >= landed + recovery) assert.equal(motion.clip, p.idle);
        }
      }
    }
    if (skill === "anivia.glacial-storm") {
      const spec = skills.get(skill).spec;
      const start = 24, end = start + ticksAt(spec.cast_duration);
      assert.equal(spec.cast_duration, 1);
      assert.equal(spec.impact_delay, 0);
      // One linear pass over the entire Spell4 clip. The source castFrame
      // must not split this instant area spell into windup and recovery.
      assert.equal(cast.marker, undefined);
      const u = { kind: "anivia", team: 0, controls: [], since: start, skill, castStart: start, castEnd: end,
        impactTick: start, activity: "Casting", visual: { castAction: cast.action } };
      const seq = new MotionSequence(p, clip => clip === cast.clip ? duration : lengths(p.asset).get(clip));
      for (const dt of [0, 1, 5, 10, 23.78 / 30 / duration * ticksPerSecond, 16, 19, 19.75]) {
        const tick = start + dt;
        const m = seq.resolve(motionFor(u, p, tick), tick);
        assert.equal(m.clip, "Spell4");
        assert.ok(Math.abs(clipTime(m, tick, duration) - duration * dt / (end - start)) < 1e-6, "Spell4 speed " + dt);
        assert.equal(clipTime(m, end, duration), duration);
      }
      const next = motionFor({ ...u, activity: "Idle", since: end }, p, end);
      assert.equal(seq.resolve(next, end).clip, p.idle);
    }
    if (cast.marker === undefined) continue;
    counts.markedCasts++;
    assert.ok(cast.marker >= 0 && cast.marker <= duration + .001, skill);
  }
}

// A sword or gun can be absent from the current idle snapshot. Recover the
// stance from a released hit, never from an interrupted windup.
for (const segment of [0, 2]) for (const released of [true, false]) {
  const u = { kind: "samira", team: 0, controls: [], movementRate: 1000, since: 12, activity: "Idle" };
  const p = profileFor(u);
  const seq = new MotionSequence(p, clip => lengths(p.asset).get(clip));
  const attack = { start: 4, release: released ? 10 : 13, end: 22, role: "attack", cycle: 1, segment, released };
  const track = { keys: [[10, { ...u, since: 4, activity: released ? "Recover" : "Windup", attack }], [12, u]] };
  restoreMotion(track, u, 18, p, seq, () => {});
  const idle = seq.resolve(motionFor(u, p, 18), 18);
  assert.equal(idle.clip, released ? p.roles.attack_idle[segment] : p.idle);
  assert.ok(Number.isFinite(clipTime(idle, 18, lengths(p.asset).get(idle.clip))));
}
for (const { spec, bindings } of skills.values()) {
  if (spec.cast_action) assert.ok(bindings.length, spec.id + " missing model binding");
}
console.log(counts);

// A binding is an entry to inspect. The first clip alone cannot establish
// which phase does damage, especially for delayed, repeated or empowered hits.
if (process.env.MOTION_AUDIT) {
  const rows = [["卡牌", "技能选项", "ID", "机制", "常规施法秒", "常规生效延迟秒", "满资源施法秒",
    "满资源生效延迟秒", "模型", "动作入口", "额外分支", "首片段", "项目片内标记秒", "复核入口"]];
  for (const { card, spec, bindings } of skills.values()) {
    for (const b of bindings.length ? bindings : [{}]) {
      const path = card.type === "spell" ? "法术及衍生物" : !b.clip ? "分支状态或独立机制" :
        b.marker === undefined ? "按阶段查原片和回调" : "已标定，核对分支与混合";
      rows.push([card.name, card.skills.find(s => s.id === spec.id).name, spec.id, spec.kind,
        spec.cast_duration, spec.impact_delay, spec.full_resource_cast_duration,
        spec.full_resource_impact_delay, b.asset, spec.cast_action?.base ?? b.action,
        Object.entries(spec.cast_action ?? {}).filter(([k]) => k !== "base")
          .map(([k, v]) => k + "=" + [v].flat().join("/")).join(" "), b.clip, b.marker, path]);
    }
  }
  const csv = x => '"' + String(x ?? "").replaceAll('"', '""') + '"';
  writeFileSync(process.env.MOTION_AUDIT, rows.map(row => row.map(csv).join(",")).join("\n") + "\n");
}

// A reconnect may retain only locomotion. No release event is available.
for (const segment of [0, 2]) {
  const u = { kind: "samira", team: 0, controls: [], movementRate: 1000, since: 12,
    activity: "Idle", visual: { stance: [segment, 11] } };
  const p = profileFor(u);
  for (const [tick, clip] of [[19, p.roles.attack_idle[segment]],
    [93, p.roles.attack_sheath_idle[segment]], [150, p.idle]]) {
    const seq = new MotionSequence(p, () => 1);
    const actual = seq.resolve(motionFor(u, p, tick), tick);
    assert.equal(actual.clip, clip);
    if (tick === 93) assert.equal(actual.start, 91);
  }
}
