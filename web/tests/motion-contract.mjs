// Offline boundary between the gameplay catalog, animation profiles and actual GLB tracks.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { modelProfiles, profileFor, sharedBody, castPack, clipTime, motionFor, MotionSequence } from "../src/motion/index.ts";
import { phaseMotion } from "../src/motion/timing.ts";
import { restoreMotion } from "../src/motion/history.ts";
import catalog from "../../content/catalog.json" with { type: "json" };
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
const skills = new Map();
const counts = { cards: 0, skills: 0, formations: 0, spells: 0, profiles: 0,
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
  if (rule.spawn_plan) counts.formations++;
  for (const kind of rule.spawn_plan?.members ?? [card.id]) {
    for (const team of [0, 1]) assert.ok(profileFor({ kind, team }), card.id + "/" + kind);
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
