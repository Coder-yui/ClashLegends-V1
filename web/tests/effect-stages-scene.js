import { BattleModels, ModelResources } from "../src/battle-models";
import { castPack, profileFor } from "../src/battle-motion";
import { animationClipEffects } from "../src/animation-effects";
import { Vector3 } from "three";
import { skinIdleEffects } from "../src/effect-bindings";

const c = document.createElement("canvas");
c.style.cssText = "width:360px;height:580px";
document.body.append(c);
const res = new ModelResources();
const m = new BattleModels(
  c,
  Number(new URLSearchParams(location.search).get("seat") ?? 0),
  true,
  res,
);
const fx = m.effects;
const approach = (a, b, e = 0.02) => Math.abs(a - b) < e;
const almost = (a, b) => a.every((v, i) => approach(v, b[i]));
window.replay = async (url) => {
  const frames = (await (await fetch(url)).text())
    .trim()
    .split("\n")
    .map(JSON.parse);
  const used = new Set(), rigs = new Map();
  for (const f of frames)
    for (const u of f.units) {
      const p = profileFor(u);
      if (p) {
        used.add(p.asset);
        const pack = u.equippedSkill && castPack(p, u.equippedSkill);
        if (pack) used.add(pack);
        rigs.set(p.asset + "/" + (pack ?? ""), [p, u.equippedSkill]);
      }
    }
  await res.prepare([...used]);
  m.reset();
  // A tight replay loop must also let BattleModels finish adopting each prepared
  // body. A new summon can enter after all of its particle systems are already warm.
  for (const [rig, skill] of rigs.values()) m.load(rig, skill);
  await new Promise(resolve => setTimeout(resolve, 0));
  const tracks = {},
    checks = new Set(),
    errors = new Set(),
    composites = {},
    pictures = {};
  const check = (name, pass) => {
    checks.add(name);
    if (!pass) errors.add(name);
  };
  const trace = (name, tick, point, scale, start, outputs) => {
    const t = (outputs[name] ??= {
      first: tick,
      last: tick,
      position: point,
      scale,
      start,
    });
    t.last = tick;
  };
  const registered = new Map();
  const scales = {
    blitzcrank: 0.425,
    ekko: 0.538,
    jayce: 0.38,
    fiddlesticks: 0.4,
    heimerdinger: 0.4,
    reksai: 0.32,
    malzahar: 0.4,
    void_spawn: 0.6,
    pantheon: 0.4,
  };
  const past = new Map(),
    seat = Number(new URLSearchParams(location.search).get("seat") ?? 0),
    sign = seat ? -1 : 1;
  const world = (p, f, y = 0) => [
    (p.x - f.map.width / 2) * sign,
    y,
    (p.y - f.map.height / 2) * sign,
  ];
  const capture = (key) => {
    pictures[key] = c.toDataURL().split(",")[1];
  };
  const id = url.split("/").pop().split("--")[0];
  const roster = new URLSearchParams(location.search).has("roster");
  const factions = new URLSearchParams(location.search).has("factions");
  const attacks = new URLSearchParams(location.search).has("attacks");
  const detached = new Map();
  const detachedFrames = new Map();
  const detachedState = () => [...fx.instances].filter(([key]) => key.startsWith("detached/"))
    .map(([key, value]) => ({key, start: value.start, age: value.sampleAge, position: value.position.toArray(),
      rotation: value.rotation.toArray(), drawn: !!value.actor?.drawn }));
  const castIds = new Set(), splatSeeks = [], deathSeeks = [], cometSeeks = [];
  const cometSeekError = {};
  const shrinePositions = new Set();
  const healRecipients = new Set();
  let shieldsOnly = 0;
  let jayceRig;
  // Short-lived fist and card trails can start and finish between 20 Hz snapshots.
  const samples = attacks ? frames.flatMap(f => [0, .25, .5, .75].map(sub => [f, f.tick + sub]))
    : frames.map(f => [f, f.tick]);
  for (const [f, tick] of samples) {
    if (attacks && tick === f.tick) await new Promise(r => setTimeout(r, 0));
    m.render(f, tick);
    if (fx.preparing) {
      let n = 0;
      while (fx.preparing && n++ < 1500)
        await new Promise((r) => setTimeout(r, 5));
      m.render(f, tick);
    }
    for (const u of f.units) if (u.kind === "ekko") past.set(tick, world(u, f));
    for (const e of f.cues ?? []) registered.set(e.seq, e);
    if (roster) {
      for (const path of f.effectPaths ?? []) {
        if (!path.pose || !["voidmite", "apex_turret"].includes(path.kind) || path.kind !== id) continue;
        const key = path.kind === "apex_turret" ? "turret-death/" + path.owner
          : "detached/" + path.owner + "/" + path.start + "/voidmite/death";
        const part = fx.instances.get(key), elapsed = tick - path.start;
        if (part && [10, 18, 24].includes(elapsed))
          deathSeeks.push({f, key, at: part.position.toArray(), q: part.rotation.toArray(), age: part.sampleAge});
        if (id === "apex_turret" && elapsed < path.pose.cast_end-path.start) {
          const root = m.actors.get(path.owner)?.socket("Root");
          check("turret explosion follows Root during collapse", part && root && almost(part.position.toArray(), root.getWorldPosition(new Vector3()).toArray()));
        }
      }
      if (attacks) for (const [key, item] of fx.instances) {
        if (!key.startsWith("unit/") || !item.seen || item.animation?.lastTick !== tick) continue;
        const body = m.actors.get(item.owner), pose = body?.playing();
        const clip = pose && animationClipEffects(pose.profileAsset, pose.clip);
        const mark = clip?.events[Number(key.split("/").at(-1))];
        check("particle follows its source animation frame", mark?.system === item.name &&
          pose.time >= (mark.frame ?? 0) / clip.fps && (mark.endFrame == null || pose.time < mark.endFrame / clip.fps));
        if (!mark?.bone) continue;
        const joint = body.socket(mark.bone)?.getWorldPosition(new Vector3());
        check("particle spawns at its source bone", joint && almost(item.position.toArray(), joint.toArray()));
      }
      if (id === "malphite" && f.effectPaths?.some(p => p.kind === "malphite")) {
        const state = detachedState();
        if (state.length && tick === f.tick) detachedFrames.set(tick, state);
        for (const current of state) {
          const [,owner,start] = current.key.split("/");
          const path = f.effectPaths.find(p => p.kind === "malphite" && p.owner === Number(owner) && p.start === Number(start));
          const body = m.actors.get(Number(owner)), clip = animationClipEffects("malphite", "Spell3");
          const mark = clip.events.find(e => e.detach), hand = body?.socket(mark.bone);
          if (!detached.has(current.key) && hand && body.playing().clip === "Spell3") {
            const action = body.actions.get("Spell3"), saved = action.time;
            action.time = mark.frame / clip.fps;
            body.mixer.update(0);
            check("detached E samples the exact authored hand frame", almost(current.position, hand.getWorldPosition(new Vector3()).toArray()));
            action.time = saved;
            body.mixer.update(0);
          }
          const origin = detached.get(current.key) ?? current.position;
          detached.set(current.key, origin);
          check("detached particle keeps its world position", almost(current.position, origin));
          if (hand && !almost(hand.getWorldPosition(new Vector3()).toArray(), origin)) checks.add("source bone moves away after detachment");
          if (path && tick > path.pose.cast_end && current.drawn) checks.add("E tail draws after the cast ends");
        }
      }
      if (factions && (id === "ranged_minion" || id === "siege_minion")) {
        const unit = f.units.find(u => u.kind === id);
        const actor = unit && m.actors.get(unit.id);
        if (actor) {
          const start = unit.visual?.skillBuffStart;
          check("Baron glaze uses the cast clock and clears on expiry",
            approach(actor.baronTime.value, start == null ? -1 : (tick - start) / 20));
          if (start != null && tick === start + 10) capture("baron");
          if (start == null && tick === 170) capture("expired");
        }
        if (f.shots.some(s => s.baron)) check("released Baron missile has its halo", fx.baronShots?.used > 0);
      }
      if (id === "evolution_turret") {
        const owner = f.units.find(u => u.kind === id);
        const sparks = [...fx.instances.values()].filter(i => i.name === "evolution_turret/spawn");
        const repairing = owner?.castStart > 0 && tick < owner.castStart + 40;
        check("assembly sparks belong exclusively to the repair", repairing ? sparks.length === 1 &&
          sparks[0].start === owner.castStart && approach(sparks[0].scale,.88) : sparks.length === 0);
        const shots = f.shots.filter(s => s.sourceKind === id), views = fx.comets?.views;
        check("retire every comet at its authoritative impact", (views?.size ?? 0) === shots.length);
        for (const shot of shots) {
          const view = views?.get(shot.id), points = view?.points ?? [];
          const distance = points.slice(1).reduce((n,p,i) => n + p.distanceTo(points[i]), 0);
          check("comet carries the authored head and bounded historical ribbon", !!view && points.length <= 32 &&
            distance <= 85 * .88 + .001 && view.head.geometry.parameters.width === 22 * .88);
          if (view) trace("evolution_turret/comet", tick, view.head.position.toArray(), [.88,.88,.88], shot.born, composites);
          if (view && tick - shot.born >= 3) {
            const kind = f.units.find(u => u.id === shot.target)?.kind;
            const key = kind === "garen" ? "comet-moving" : "comet";
            if (!pictures[key]) capture(key);
          }
          if (view && [2,4,6].includes(tick - shot.born) && shot.releaseFacing) {
            const target = f.units.find(u => u.id === shot.target)?.kind;
            cometSeeks.push({f, id: shot.id, target, origin: view.origin.clone(), head: view.head.position.clone(),
              points: points.map(p => p.clone())});
          }
        }
        if (repairing && tick === owner.castStart + 4) capture("repair");
      }
      for (const u of f.units) {
        const actor = m.actors.get(u.id);
        if (u.kind === "tombstone" && actor) {
          const fog = actor.tombFog;
          check("tombstone owns its five fog layers", fog?.root.children.length === 5 && fog.root.visible);
          if (tick === 60) capture("fog");
        }
        if (id === "void_gate" && u.kind === "void_spawn_single" && [2,6].includes(tick - u.readyTick)) {
          const key = "spawn-splat/" + u.id;
          const splat = fx.instances.get(key);
          check("gate child leaves its detached entrance after walking", !!splat);
          if (splat) splatSeeks.push({ f, key, at: splat.position.toArray(), start: splat.start, stop: splat.stop });
        }
        if (id === "queen_nest" && u.kind === "nest_reksai")
          check("ordinary nest queen uses unempowered attacks", ![...fx.instances.values()].some(v => v.owner === u.id && ["reksai/buff", "reksai/swipe", "reksai/swipe_second"].includes(v.name)));
        if (id === "void_spawn" && u.kind === id && actor) {
          const start = u.visual?.voidEmpowerStart;
          check("Void empowerment owns only its Horn light and surface", start == null
            ? !actor.hornLight?.visible && actor.voidTime.value < 0
            : actor.hornLight?.parent === actor.socket("Horn") && actor.hornLight.visible && approach(actor.voidTime.value, (tick-start)/20));
          if (start != null && tick === start + 10) capture("horn");
        }
        if (id === "demacian_standard" && u.kind === id && actor) {
          const marked = fx.instances.get("unit/" + u.id + "/demacian_standard/shield");
          check("Golden Aegis aura follows its own surviving shield", (u.visual?.goldenAegisStart != null) === !!marked?.seen);
        }
        if (id === "queen_nest" && u.kind === "enraged_reksai" && actor) {
          for (const bone of ["L_Buffbone_Glb_Hand_Loc", "R_Buffbone_Glb_Hand_Loc"]) {
            const mark = fx.instances.get("unit/"+u.id+"/reksai/buff/"+bone);
            check("nest queen keeps Q on both hand bones", !!mark?.seen && almost(mark.position.toArray(), actor.socket(bone).getWorldPosition(new Vector3()).toArray()));
          }
        }
      }
      if (id === "tombstone") {
        for (const actor of m.actors.values()) {
          if (actor.profile.asset !== "tombstone" || actor.death == null || tick <= actor.death) continue;
          const amount = actor.tombFog?.root.children[0].material.uniforms.disperse.value;
          check("tombstone fog dissipates on the death clock", approach(amount, Math.min(1,(tick-actor.death)/actor.profile.death.ticks)));
          if (tick === actor.death + 8) capture("fog-death");
        }
      }
      if (id === "shurima_guard" && tick === 1) {
        const soldiers = f.units.filter(u => u.kind === id);
        const births = [...fx.instances.values()].filter(v => v.name === "azir/spawn");
        check("six soldiers own six fixed ground entrances", soldiers.length === 6 && births.length === 6 &&
          soldiers.every(u => births.some(v => v.actionOwner === u.id && almost(v.position.toArray(), world(u,f,2.4)))));
      }
      for (const e of f.cues ?? []) {
        if (e.fact.kind === "spellPlayed" && e.fact.data.key === "airdrop_bear") castIds.add(e.fact.data.id);
        const h = e.fact.data;
        if (e.fact.kind === "health" && h.heal_cast !== undefined) {
          const key = "heal/" + h.heal_cast + "/" + h.target;
          const pulse = fx.restoration.get(h.target);
          if (h.change > 0) check("target heal follows its recipient", pulse && pulse.start <= e.tick && e.tick - pulse.start < 16);
          else check("shield alone does not start a heal", pulse?.start !== e.tick);
          check("one heal per cast and recipient", !healRecipients.has(key));
          healRecipients.add(key);
          if (h.change === 0) shieldsOnly++;
        }
      }
      if (id === "airdrop_bear" && url.includes("--0.jsonl") && [20, 26, 32, 47, 85].includes(tick))
        capture(String(tick));
      if (id === "heal" && [14, 18].includes(tick)) capture(String(tick));
      for (const spell of f.spells) {
        if (spell.key !== "airdrop_bear") continue;
        const falling = m.actors.get(-spell.id);
        const t = 1 - (spell.impact - tick) / 10;
        check("bear appears only during descent", !!falling === (t >= 0 && t < 1));
        if (falling) check("bear descent height", approach(falling.root.position.y - falling.elevation, 320 * (1 - t*t)));
      }
      if (id === "airdrop_bear" || id === "mirror") {
        const warnings = f.spells.filter(s => s.key === "airdrop_bear" && tick >= s.born && tick < s.impact);
        const ground = m.ground.mesh, mark = ground.geometry.getAttribute("mark");
        const live = Array.from({ length: ground.count }, (_, i) => i).filter(i => mark.getW(i) < 0);
        check("one ground warning per pending bear", live.length === warnings.length);
        for (const [index, spell] of warnings.entries()) {
          const i = live[index], p = world(spell.position, f);
          const matrix = ground.instanceMatrix.array;
          check("bear warning center radius and seat", mark.getX(i) === spell.radius &&
            mark.getZ(i) === Number(spell.team === seat) &&
            approach(matrix[16*i+12], p[0]) && approach(matrix[16*i+14], p[2]));
        }
      }
      for (const a of fx.trace()) {
        trace(a.system, tick, a.position, a.scale, a.start, tracks);
        const item = fx.instances.get(a.key);
        if ((id === "scuttle_crab" || id === "void_scuttle_crab") &&
            /^scuttle_crab\/(shrine_|void_z_visionring_)/.test(a.system)) {
          const actor = item.actor;
          const layerIndex = actor.track.layers.findIndex(layer => layer.name === "sparkles");
          check("shrine sparkles emit from the original SCB",
            !!actor.track.layers[layerIndex]?.emissionMeshFile);
          const batch = actor.batches.get(layerIndex);
          if (batch?.mesh.visible) {
            for (let i = 0; i < batch.mesh.geometry.instanceCount; i++) {
              const offset = i * 40;
              const x = batch.data.array[offset + 1], z = batch.data.array[offset + 3];
              shrinePositions.add(Math.round(x) + "/" + Math.round(z));
            }
          }
          if (tick === a.start + 40) capture("shrine");
        }
        if (item?.owner !== undefined && a.key.startsWith("unit/")) {
          const unit = f.units.find(u => u.id === item.owner);
          const binding = skinIdleEffects(unit?.kind)?.[Number(a.key.split("/").at(-1))];
          if (binding?.system === a.system) {
            const owner = m.actors.get(item.owner), start = owner.socket(binding.bone);
            check("skin idle stays on its source bone", !!start &&
              almost(start.getWorldPosition(new Vector3()).toArray(), a.position));
            if (binding.targetBone) {
              const end = owner.socket(binding.targetBone).getWorldPosition(new Vector3());
              check("body beam reaches its target bone", approach(end.distanceTo(start.getWorldPosition(new Vector3())),
                item.beamLength * a.scale[0]));
            }
            for (const [key, group] of item.actor.overlays) {
              const layer = item.actor.track.layers[Number(key.split("/")[0])];
              if (layer.hostMeshes || layer.alwaysMeshes) {
                const names = group.hosts.flatMap(host => [host.source.material].flat().map(m => m.name));
                const expected = {
                  "pantheon/idle_cape_screenspace": ["Cape"],
                  "yorick/idle_cape_test": ["Yorick_Cape"],
                  "fiddlesticks/idle_scythe_glow": ["Weapon"],
                  "fiddlesticks/idle_demon_arm_fresnel": ["L_Demon_Arm","R_Demon_Arm"],
                  "aurelionsol/idle_skin_override": ["AurelionSolFX"],
                }[a.system];
                if (expected) check("avatar selects the original submesh/" + a.system,
                  names.length > 0 && names.every(n => expected.includes(n)));
              }
            }
          }
        }
        check("finite particle transforms", [...a.position, ...a.scale, ...a.orientation].every(Number.isFinite));
        check("positive size and valid clock", a.scale.every(n => n > 0) && a.start <= tick);
        if (id === "queen_nest") check("nest never plays the champion burrow", !/^reksai\/(?:emerge|knockup|travel)/.test(a.system));
        if (id === "shurima_guard") check("soldier strike never plays emperor projectile impact", a.system !== "azir/hit");
        if (id === "void_scuttle_crab") check("crab sacrifice leaves its own shrine", a.system !== "void_spawn/burst");
        if (id === "void_gate" && a.system === "void_spawn/spawn") check("gate child splat is on the landing plane", approach(a.position[1], 0.6));
        if (a.system.startsWith("airdrop_bear/swipe")) {
          const bearer = m.actors.get(Number(a.key.split("/")[1]));
          const root = bearer?.socket("Root");
          check("bear swipe at attack root", !!root && almost(a.position, root.getWorldPosition(new Vector3()).toArray()));
        }
      }
      continue;
    }
    if (id === "jayce") {
      const u = f.units.find(u => u.kind === "jayce");
      const actor = m.actors.get(u.id);
      if (actor) {
        jayceRig ??= actor.root;
        check("same rig through both swaps", actor.root === jayceRig);
        const pose = actor.playing();
        check("weapon track leaves body free", !pose.clip?.endsWith("_Passive"));
        if (u.attack?.release === tick && u.attack.released) {
          const first = u.attack.first, charged = u.attack.role === "active_buff_attack" && !first;
          const marker = u.alternateForm ? 0.30 : charged ? 0.152 : 0.12;
          check("release samples source marker", approach(pose.time, marker, 0.0001));
          if (first) check("passive attack pose", pose.clip === (u.alternateForm ? "Crit" : "Ranged_Attack2"));
        }
      }
      for (const e of f.cues ?? []) {
        const { kind, data } = e.fact;
        if (kind === "projectileHit" && data.source_kind === "jayce")
          check("only passive shots create impacts", fx.instances.has("hit/" + e.seq) === !!data.first);
        if (kind === "damage" && data.source === u.id && data.contact)
          check("only passive hammer creates impact", fx.instances.has("contact/" + e.seq) === !!data.contact.first);
      }
      if (u.visual?.fieldUntil && u.visual?.hyperChargeUntil && actor) {
        const active = [...fx.instances.values()].filter(v => v.seen);
        check("field and both vents coexist", active.filter(v => v.name === "jayce/w_ready2").length === 2 &&
          active.filter(v => v.name === "jayce/field").length === 1);
      }
    }
    const paths = f.effectPaths ?? [];
    for (const a of fx.trace()) {
      trace(a.system, tick, a.position, a.scale, a.start, tracks);
      tracks[a.system].orientation ??= a.orientation;
      tracks[a.system].key ??= a.key;
      check(
        "finite/" + a.system,
        [...a.position, ...a.orientation, ...a.scale].every(Number.isFinite) &&
          a.scale.every((x) => x > 0) &&
          a.start <= tick,
      );
      const [group, stage] = a.system.split("/");
      const statusBone = { "pix/siphon": "spine", "voidfish_ranged/regeneration": "Root", "voidfish_ranged/regeneration_glow": "Head", "azir/shield": "Root" }[a.system];
      if (statusBone && a.key.startsWith("unit/")) {
        const joint = m.actors.get(Number(a.key.split("/")[1]))?.socket(statusBone);
        check("status-anchor/" + a.system, joint && almost(a.position, joint.getWorldPosition(new Vector3()).toArray()));
      }
      if (a.system.startsWith("malzahar/grasp_zone")) {
        const area = f.areas.find(v => v.id === Number(a.key.split("/")[1]));
        check("zone anchor and extent", area && almost(a.position, world(area.position, f, 1.2)) &&
          approach(a.scale[0], Object.values(area.shape)[0].radius / 250));
      }
      if (a.system === "stasis/native/body") {
        const u = f.units.find((u) => u.id === Number(a.key.split("/")[1]));
        check(
          "gold surface owner",
          u.controls.includes("Stasis") &&
            fx.instances.get(a.key).actor.sources.length > 0,
        );
      }
      if (
        a.key.startsWith("rewind/") ||
        a.key.startsWith("travel/") ||
        a.key.startsWith("skill-hit/") ||
        a.key.startsWith("portal-end/") ||
        stage === "charged" ||
        stage === "channel" ||
        a.key.startsWith("spear/") ||
        /^(ready_|stance_)/.test(stage)
      ) {
        const desired =
          group === "pantheon" && stage !== "spear"
            ? (0.3 * 1.05) / 1.3
            : group === "ekko" && ["end", "vanish"].includes(stage)
              ? 140 / 375
              : group === "void_spawn" && ["energy", "glow"].includes(stage)
                ? 0.24
                : scales[group];
        if (desired)
          check(
            "size/" + a.system,
            a.scale.every((n) => approach(n, desired, 0.0001)),
          );
      }
      if (group === "jayce" && (stage.startsWith("first_hit") || stage === "field_hit")) {
        const event = registered.get(Number(a.key.split("/")[1]));
        const target = m.actors.get(event.fact.data.target);
        const joint = ["C_Buffbone_Glb_Chest_Loc", "Buffbone_Glb_Chest_Loc", "Spine2", "Chest", "Spine1", "Spine"]
          .map(n => target?.socket(n)).find(Boolean);
        check("target chest/" + stage, joint && almost(a.position, joint.getWorldPosition(new Vector3()).toArray()));
        check("impact clock/" + stage, a.start === event.tick);
      }
      if (group === "jayce" && stage.startsWith("swap_")) {
        const actor = fx.instances.get(a.key).actor;
        if ([...actor.overlays.values()].some(v => v.meshes.some(m => m.visible)))
          trace(stage + "/avatar", tick, a.position, a.scale, a.start, composites);
      }
      if (a.key.startsWith("skill-hit/") && a.system !== "jayce/field_hit") {
        const event = registered.get(Number(a.key.split("/")[1]));
        check(
          "target-hit/" + stage,
          event &&
            event.tick === a.start &&
            almost(
              a.position,
              world(event.fact.data.position, f, a.position[1]),
            ),
        );
      }
      if (a.key.startsWith("portal-end/")) {
        const event = registered.get(Number(a.key.split("/")[1]));
        check(
          "portal-close",
          event &&
            a.start === event.tick + 30 &&
            almost(a.position, world(event.fact.data.position, f)),
        );
      }
      if (stage === "charged" && group === "heimerdinger") {
        const shot = f.shots.find((s) => s.id === Number(a.key.split("/")[1]));
        if (shot && tick - shot.born >= 2)
          check(
            "piercing-laser",
            shot.volley &&
              a.start === shot.born &&
              almost(a.position, world(shot.position, f, 46.75)),
          );
      }
      if (a.key.startsWith("spear/") && stage === "spear") {
        const event = registered.get(Number(a.key.split("/")[1]));
        const motion = fx.instances.get(a.key).thrust;
        check("spear timing", event.tick === a.start && tick - a.start <= 6);
        if (tick - a.start === 6) {
          const { origin, direction } = event.fact.data,
            end = {
              x: origin.x + 120 * direction.x,
              y: origin.y + 120 * direction.y,
            };
          check(
            "spear endpoint",
            almost(a.position, world(end, f, motion.launch.y)),
          );
        }
      }
      if (a.system === "void_gate/idle") {
        const owner = f.units.find((u) => u.kind === "void_gate");
        const bone = owner && m.actors.get(owner.id)?.socket("Buffbone_Ground");
        check("gate lifetime", !!owner && a.start === owner.readyTick);
        check(
          "gate ground bone",
          !!bone &&
            almost(a.position, bone.getWorldPosition(new Vector3()).toArray()),
        );
        check("gate scale", approach(a.scale[0], 0.96333333));
      }
      if (
        a.system === "pillar_of_ice/pillar" &&
        !a.key.startsWith("pillar-death/")
      ) {
        const item = fx.instances.get(a.key),
          actor = item.actor;
        const owner = f.units.find((u) => u.kind === "pillar_of_ice");
        const radius = owner.visual.slowFieldRadius;
        check("ice pillar field " + radius, item.fieldRadius === radius);
        for (const [index, batch] of actor.batches) {
          const layer = actor.track.layers[index].name;
          if (layer === "ice_pillar")
            check(
              "ice pillar body scale",
              approach(batch.mesh.scale.x * a.scale[0], 0.36),
            );
          if (layer === "ice_cracks")
            check(
              "ice cracks radius",
              approach(batch.mesh.scale.x * a.scale[0] * 330, radius),
            );
        }
      }
      if (a.system === "gwen_tristana/rapid" && a.key.startsWith("unit/")) {
        const who = Number(a.key.split("/")[1]);
        const socket = m.actors.get(who)?.socket("Buffbone_Glb_Weapon_1");
        check(
          "rapid fire weapon",
          !!socket &&
            almost(
              a.position,
              socket.getWorldPosition(new Vector3()).toArray(),
            ),
        );
      }
      if (a.system === "fiddlesticks/channel") {
        const unit = f.units.find((u) => u.id === Number(a.key.split("/")[1]));
        check(
          "drain channel",
          unit?.visual?.drainTargets?.length > 0 &&
            almost(a.position, world(unit, f)),
        );
      }
      const path = paths.find(
        (p) =>
          a.key.startsWith("travel/" + p.owner + "/") ||
          a.key.startsWith("burrow/" + p.owner + "/"),
      );
      if (path) {
        const age = tick - path.start;
        if (path.kind === "pantheon") {
          check(
            "scale/" + a.system,
            approach(a.scale[0], (0.3 * 1.05) / 1.3, 0.0001),
          );
          const stage = a.system.split("/")[1],
            intervals = {
              comet: [4, 13],
              landing: [13, 26],
              slide: [13, 26],
              damage: [13, 27],
              aftershock: [27, 45],
            };
          check(
            "phase/" + stage,
            age >= intervals[stage][0] && age < intervals[stage][1],
          );
          const dir = (path.team === "Blue" ? -1 : 1) * sign,
            end = world(path.path[0], f);
          if (stage === "aftershock")
            check(
              "aftershock parent",
              almost(a.position, [
                end[0],
                0,
                end[2] - ((450 * 0.3 * 1.05) / 1.3) * dir,
              ]),
            );
          if (stage === "slide" || stage === "damage") {
            const progress = Math.min(1, (age - 13) / 13);
            const remaining =
              stage === "slide" ? (1 - progress) ** 2 : 1 - progress;
            check(
              stage + " trajectory",
              almost(a.position, [end[0], 0, end[2] - 120 * dir * remaining]),
            );
          }
          if (stage === "landing")
            check(
              "landing",
              almost(a.position, [end[0], 0, end[2] - 120 * dir]),
            );
        }
        if (
          path.kind === "sacrifice" &&
          tick < path.impact &&
          stage === "trail"
        ) {
          const body = m.actors.get(path.owner),
            joint = body?.socket("Buffbone_Glb_Channel_Loc");
          check(
            "leap socket",
            joint &&
              almost(
                a.position,
                joint.getWorldPosition(new Vector3()).toArray(),
              ),
          );
          check(
            "leap animation",
            body.playing().clip === body.profile.attacks[0].clip,
          );
        }
        if (path.kind === "reksai" && a.system === "reksai/travel") {
          const point = a.position,
            points = path.path.map((p) => world(p, f));
          const dist = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
          check(
            "burrow waypoints",
            points.some(
              (b, i) =>
                i > 0 &&
                Math.abs(
                  dist(point, b) +
                    dist(point, points[i - 1]) -
                    dist(b, points[i - 1]),
                ) < 0.05,
            ),
          );
        }
        if (path.kind === "hook") {
          check(
            "hook-window/" + a.system,
            a.system.endsWith("qcas") ||
              ((a.system.endsWith("qmis")
                ? tick < path.impact
                : tick >= path.impact) &&
                tick < path.end),
          );
          const hand = m.actors
            .get(path.owner)
            ?.socket("R_hand")
            ?.getWorldPosition(new Vector3());
          if (a.system.endsWith("qcas"))
            check("hook-hand", hand && almost(a.position, hand.toArray()));
          else {
            const item = fx.instances.get(a.key);
            check(
              "cable-start",
              hand &&
                item.cableStart &&
                almost(
                  item.cableStart
                    .clone()
                    .multiplyScalar(0.425)
                    .applyQuaternion(item.rotation)
                    .add(item.position)
                    .toArray(),
                  hand.toArray(),
                ),
            );
          }
        }
      }
      if (a.key.startsWith("rewind/")) {
        const u = f.units.find((u) => u.kind === "ekko"),
          actor = m.actors.get(u.id),
          kind = a.system.split("/")[1];
        const at = (t) => past.get(Math.max(1, Math.floor(t)));
        if (kind.startsWith("r-RewindPose")) {
          const n = Number(kind.at(-1)),
            pos = at(u.castStart - (80 * n) / 6);
          check(
            "pose-time/" + n,
            approach(a.start, u.castStart + 5 + ((n - 1) * 10) / 6),
          );
          if (pos) check("pose-anchor/" + n, almost(a.position, pos));
        }
        if (kind.startsWith("r-TrailEnd") && tick > 80)
          check("ghost-4s", almost(a.position, at(tick - 80)));
        if (kind === "r-TimeDevice_Active")
          check(
            "device-bone",
            almost(
              a.position,
              actor
                .socket("Weapon_Back_Base")
                .getWorldPosition(new Vector3())
                .toArray(),
            ),
          );
      }
      if (
        a.system.startsWith("jayce/ready") ||
        a.system.startsWith("jayce/stance") || a.system === "jayce/w_ready2"
      ) {
        const [_, unit, hero, stage, bone] = a.key.split("/");
        const joint = m.actors.get(Number(unit))?.socket(bone);
        check(
          "weapon/" + stage + "/" + bone,
          joint &&
            almost(a.position, joint.getWorldPosition(new Vector3()).toArray()),
        );
      }
    }
    for (const [, owner] of fx.rocks.owners) {
      const active = [...owner.shards.values()].filter((s) => s.body.visible);
      if (active.length) {
        check(
          "rock skeleton age",
          active.every((s) => s.mixer.time >= 0 && s.mixer.time <= 2.1),
        );
        trace(
          "rock_shards",
          tick,
          owner.root.position.toArray(),
          owner.root.scale.toArray(),
          tick,
          composites,
        );
      }
    }
    for (const [owner, e] of fx.arrivals.entries) {
      const p = paths.find((p) => p.owner === owner),
        age = tick - p.start;
      check("spear-lifetime", e.spear.visible === age < 26);
      check("silhouette-lifetime", e.proxy.visible === (age >= 4 && age < 26));
      if (e.proxy.visible) {
        check(
          "clip/" + e.clip,
          e.clip ===
            (age < 13 ? "pantheon_spell4_fly" : "pantheon_spell4_slide"),
        );
        trace(
          e.clip,
          tick,
          e.proxy.position.toArray(),
          e.proxy.scale.toArray(),
          p.start,
          composites,
        );
      }
      if (e.spear.visible)
        trace(
          "arrival_spear",
          tick,
          e.spear.position.toArray(),
          e.spear.scale.toArray(),
          p.start,
          composites,
        );
      if (age < 26) check("arrival hides troop", !m.actors.has(owner));
    }
    if (id === "pantheon" && [2, 9, 19, 26, 31].includes(tick))
      capture(String(tick));
    if (id === "ekko" && [96, 106, 111, 115].includes(tick))
      capture(String(tick));
    if (
      [
        "pix",
        "voidfish_ranged",
        "shurima_guard",
        "twisted_fate",
        "twitch",
        "malzahar",
      ].includes(id) &&
      [60, 65, 108].includes(tick)
    )
      capture(String(tick));
  }
  if (id === "kayn_assassin" || id === "kayn_slayer") {
    const prefix = id === "kayn_assassin" ? "kayn/assassin_" : "kayn/";
    const phase = [...registered.values()].find(e => e.fact.kind === "actionPhase" &&
      e.fact.data.source.kind === id && e.fact.data.phase === "active:spin");
    check("dash reaches its native circular slash against a structure", !!tracks[prefix + "dash"] && !!phase &&
      tracks[prefix + "sweep"]?.start === phase.tick && tracks[prefix + "sweep"].first >= phase.tick);
  }
  if (id === "malphite" && detachedFrames.size) {
    // A seek initializes from one public snapshot with its event cursor advanced.
    for (const [tick, continuous] of [...detachedFrames].filter((_, i) => i % 3 === 0)) {
      const f = frames.find(source => source.tick === tick);
      m.reset(f.presentation.cursor);
      m.render({ ...f, cues: [] }, tick);
      const seek = detachedState();
      check("seek reconstructs every detached E at the same world pose and age", seek.length === continuous.length &&
        seek.every((v, i) => v.key === continuous[i].key && v.drawn === continuous[i].drawn &&
          approach(v.age, continuous[i].age) && approach(v.start, continuous[i].start) &&
          almost(v.position, continuous[i].position) && almost(v.rotation, continuous[i].rotation)));
    }
  }
  if (attacks && id === "malphite") {
    check("moving E fist leaves a fixed effect", checks.has("source bone moves away after detachment"));
    check("seek includes the visible E tail", checks.has("E tail draws after the cast ends"));
  }
  for (const {f, key, at, start, stop} of splatSeeks) {
    m.reset(f.presentation.cursor);
    m.render({...f, cues: []}, f.tick);
    const splat = fx.instances.get(key);
    check("seek rebuilds detached gate-child dust at its original position and age",
      !!splat && almost(at, splat.position.toArray()) && start === splat.start && stop === splat.stop);
  }
  for (const {f, key, at, q, age} of deathSeeks) {
    m.reset(f.presentation.cursor);
    m.render({...f, cues: []}, f.tick);
    const part = fx.instances.get(key);
    check("death particle keeps its source socket and age on direct seek",
      !!part && almost(at, part.position.toArray()) && almost(q, part.rotation.toArray()) && approach(age, part.sampleAge));
  }
  for (const sample of cometSeeks) {
    m.reset(sample.f.presentation.cursor);
    m.render({...sample.f, cues: []}, sample.f.tick);
    const comet = fx.comets?.views.get(sample.id);
    check("seek recovers the actual Rocket at the release frame", comet && sample.origin.distanceTo(comet.origin) < .02);
    if (!comet) continue;
    const axis = comet.head.position.clone().sub(comet.origin), extent = axis.lengthSq();
    const cut = comet.points[0], section = comet.head.position.clone().sub(cut);
    const offset = Math.max(...sample.points.map(p => {
      const u = Math.max(0,Math.min(1,p.clone().sub(cut).dot(section)/Math.max(.001,section.lengthSq())));
      return cut.clone().addScaledVector(section,u).distanceTo(p);
    }));
    const measure = cometSeekError[sample.target] ??= {head: 0, ribbon: 0, samples: 0};
    measure.samples++;
    measure.head = Math.max(measure.head, sample.head.distanceTo(comet.head.position));
    measure.ribbon = Math.max(measure.ribbon, offset);
    check("seek rebuilds the missing ribbon samples along the recovered shot", comet.points.length > 2 &&
      comet.points.every(p => p.clone().sub(comet.origin).dot(axis) <= extent + .001));
  }
  if (roster && id === "mirror") check("mirror releases the copied spell twice", castIds.size === 2);
  if ((id === "scuttle_crab" || id === "void_scuttle_crab") && Object.entries(tracks).some(([name, track]) =>
    /^scuttle_crab\/(shrine_|void_z_visionring_)/.test(name) && track.last - track.first >= 40))
    check("shrine sparkles occupy distinct positions", shrinePositions.size >= 2);
  if (roster && id === "heal") {
    check("global heal reaches the distant ally and local heal stays in radius",
      healRecipients.size === (url.endsWith("--2.jsonl") ? 2 : 3));
    check("only overheal marks an unwounded recipient", (shieldsOnly > 0) === url.endsWith("--1.jsonl"));
  }
  if (!roster && id === "jayce") {
    for (const tick of [346, 407, 300, 346]) {
      const f = frames.find(frame => frame.tick === tick);
      m.reset(f.presentation.cursor);
      m.render({ ...f, cues: [] }, tick);
      const live = [...fx.instances.values()];
      const count = name => live.filter(fx => fx.name === "jayce/" + name);
      const overlap = tick === 346;
      check("seek restores field phase", count("field").length === Number(overlap) &&
        (!overlap || count("field")[0].start === 310));
      check("seek restores both vent phases", count("w_ready2").length === (overlap ? 2 : 0) &&
        count("w_ready2").every(v => v.start === 340));
      check("seek restores swap without replaying hits", count("swap_r").length === Number(overlap) &&
        count("swap_r").every(v => v.start === 340) &&
        !live.some(v => v.name.startsWith("jayce/first_hit") || v.name === "jayce/field_hit"));
    }
  }
  return {
    ...(shrinePositions.size && { shrineSamplePositions: shrinePositions.size }),
    ...(cometSeeks.length && {cometSeekError}),
    tracks,
    composites,
    checks: [...checks],
    errors: [...errors],
    pictures,
  };
};
