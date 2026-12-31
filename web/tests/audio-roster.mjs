// Run from the repository root. Each row counts a native cue family at a given
// card/form/team profile; identical inherited profiles count only once per card.
import assert from "node:assert/strict";
import catalog from "../../content/catalog.json" with { type: "json" };
import fitted from "../../content/deployment_frames.json" with { type: "json" };
import rules from "../../content/battle_rules.json" with { type: "json" };
import sources from "../src/workbench-audio-sources.json" with { type: "json" };
import models from "../src/roster-models.json" with { type: "json" };
import { build } from "esbuild";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { burrowFlight } from "../src/bindings/reksai.ts";
const tmp = await mkdtemp(join(tmpdir(), "clash-audio-audit-"));
try {
  const path = process.argv[2] ?? join(tmp, "audit.json");
  if (!process.argv[2])
    execFileSync(
      "cargo",
      [
        "test",
        "--locked",
        "-q",
        "-p",
        "clash-lobby",
        "exercise_audio_roster",
        "--",
        "--ignored",
      ],
      { env: { ...process.env, CLASH_AUDIO_AUDIT: path }, stdio: "inherit" },
    );
  const evidence = JSON.parse(await readFile(path));
  const built = await build({
    stdin: {
      contents: 'export * from "./audio/catalog"; export { AnimationSounds, waitingForFist } from "./audio/animation"; export { AudioBanks } from "./audio/banks"; export { ClipSelection } from "./audio/clip-selection"; export { cardSources } from "./bindings/loadout"; export { frameLayerSounds } from "./audio/layers";',
      resolveDir: fileURLToPath(new URL("../src/", import.meta.url)),
    },
    bundle: true,
    format: "esm",
    write: false,
  });
  const {
    audioCatalog: c,
    AnimationSounds, waitingForFist, AudioBanks, ClipSelection, cardSources, profileBanks, profileForSound,
    frameLayerSounds,
    soundEvents,
    profileSelections,
  } = await import(
    "data:text/javascript;base64," +
      Buffer.from(built.outputFiles[0].contents).toString("base64")
  );
  const empty = { units: [], areas: [], spells: [], shots: [], hand: [] };
  // Exercise the real decoder queue without creating an AudioContext. A hand,
  // a revealed enemy and the workbench deployment use the same dependencies.
  let checked = 0;
  for (const { id, skills } of catalog.cards) {
    for (const skill of [undefined, ...skills.map(s => s.id)]) for (const team of [0, 1]) {
      for (const origin of ["deck", "enemy", "deployment"]) {
        const side = origin === "deck" ? 0 : origin === "enemy" ? 1 : team;
        const expected = new Set(profileBanks(profileForSound("match", 0)));
        for (const child of cardSources(id, skill)) {
          if (child.skill === "nocturne.shroud-of-darkness") {
            for (const clip of profileForSound("sivir", side).events["effect_shield:block"].pool)
              expected.add(c.clips[clip][0]);
          }
          for (const form of [false, true]) for (const bank of profileBanks(profileForSound(child.kind, side, form))) {
            const required = c.skillBanks[bank];
            if (!required || required === child.skill || (child.kind === "siege_minion" &&
                child.skill?.endsWith(".hand-of-baron") && required === "siege_minion.hand-of-baron"))
              expected.add(bank);
          }
        }
        const banks = new AudioBanks();
        if (origin === "deck") banks.prepare(empty, team, 0, [id], { [id]: skill });
        if (origin === "enemy") banks.prepare({ ...empty, units: [{kind: id, team, equippedSkill: skill}] }, 1 - team, 0);
        if (origin === "deployment") banks.prepare(empty, 0, 0, [], {}, { kind: id, team, skill });
        assert.deepEqual(banks.wantedBanks, expected, [id, team, skill, origin].join("/"));
        banks.dispose();
        checked++;
      }
    }
  }
  for (const team of [0, 1]) {
    for (const [kind, event, samples, frame] of [
      ["sett", 3307240241, 286964, 0],
      ["kayn_slayer", 3568891209, 145707, 0],
      ["yorick", 2857737854, 89733, 131],
    ]) {
      const action = profileForSound(kind, team).events["deploy:start"];
      const [id] = action.pool;
      assert.deepEqual(sources[id].native.events, [event], kind);
      assert.equal(c.clips[id][2], samples, kind + " / complete WEM");
      assert.equal(action.delay ?? 0, frame / fitted.fps, kind);
    }
    for (const [kind, frames] of Object.entries(fitted.endFrame)) {
      const events = profileForSound(kind, team).events;
      const rate = frames / fitted.fps / (rules[kind].deploy_time ?? 1);
      assert(rate > 1 && rate < 2);
      if (kind === "daisy") {
        assert.equal(events["deploy:start"].delay, 1.3 / 40);
        assert.deepEqual(sources[events["deploy:start"].pool[0]].native.events, [427489169]);
      }
      for (const id of [...events["deploy:start"].pool, ...events["deploy:land"]?.pool ?? []])
        assert(sources[id].edit.includes(rate.toFixed(4) + " 倍速"), kind);
    }
    assert.deepEqual(profileForSound("sand_soldier", team).events["deploy:start"],
      profileForSound("shurima_guard", team).events["deploy:start"]);
    for (const [kind, { endFrame, seconds, audio }] of Object.entries(fitted.approved)) {
      const events = profileForSound(kind, team).events;
      const rate = endFrame / fitted.fps / seconds;
      const action = events["deploy:start"];
      assert.equal(seconds, rules[kind].deploy_time ?? 1);
      assert(rate >= 2, kind);
      if (audio === "voiceOnly") {
        assert.equal(action, undefined, kind);
        continue;
      }
      assert.equal(action.bus, "Combat", kind);
      for (const id of action.pool) {
        const edit = sources[id].edit;
        if (audio === "preTimed") {
          assert.match(edit, /加速.*保持音高/);
          assert(Math.abs(Number(edit.match(/[\d.]+/)[0]) - rate) < .001, kind);
        } else assert(edit.includes(rate.toFixed(4) + " 倍速"), kind);
      }
    }
    for (const [kind, { startFrame, endFrame }] of Object.entries(fitted.cuts)) {
      const action = profileForSound(kind, team).events["deploy:start"];
      const rate = (endFrame - startFrame) / fitted.fps / (rules[kind].deploy_time ?? 1);
      assert.equal(action.bus, "Combat", kind);
      assert.equal(action.pool.length, 1, kind);
      const source = sources[action.pool[0]];
      const entrance = { azir: 4004657837, samira: 2599440358, gwen: 1492751692, kayn_assassin: 1503584552 };
      assert.deepEqual(source.native.events, [entrance[kind]]);
      if (rate === 1) assert.equal(c.clips[action.pool[0]][2], 44100, kind + " / exact original second");
      if (kind === "kayn_assassin") assert.match(source.edit, /35280–79380/);
      assert(source.edit.includes("f" + startFrame + "–f" + endFrame), kind);
      assert(source.edit.includes(rate.toFixed(4) + " 倍速"), kind);
    }
    for (const kind of ["gwen", "ornn", "sett", "teemo", "tristana", "twitch", "xin"]) {
      const death = soundEvents({ kind, team, phase: "death" });
      const expected = [["death", "Combat"]];
      if (kind === "tristana") expected.push(["death:layer", "Combat"]);
      expected.push(["death:voice", "Voice"]);
      assert.deepEqual(death.map(x => [x.name, x.spec.bus]), expected, kind);
    }
    const eventIds = s => [...new Set(s.spec.pool.flatMap(i => sources[i].native.events))];
    const [rewindDeath] = soundEvents({kind: "ekko", team, phase: "death"});
    assert.deepEqual(eventIds(rewindDeath), [3260466868]);
    const death = models.ekko[0].death;
    assert.equal(rewindDeath.spec.delay, 5 / (30 * death.clipEnd) * (death.ticks / 20));
    const gun = soundEvents({ kind: "tristana", team, phase: "death" });
    assert.deepEqual(gun.slice(0, 2).map(eventIds), [[1350896335], [1178767775]]);
    for (const kind of ["shurima_guard", "sand_soldier"]) {
      const swings = [0, 1, 2].map(segment => soundEvents({ kind, team, phase: "windup", segment })[0]);
      assert.deepEqual(swings.map(eventIds), [[2971562542], [2971562541], [2971562540]]);
      assert.deepEqual(swings.map(x => x.spec.container), [76917991, 293222672, 853000767]);
      assert.equal(swings[2].spec.pitch_cents, -200);
    }
    for (const segment of [0, 1, 2, 3]) {
      const fire = soundEvents({ kind: "samira", team, phase: "release", segment });
      assert.deepEqual(fire.map(eventIds), segment < 2 ? [[3795201775], [666363130]] : []);
    }
    assert.deepEqual(soundEvents({ kind: "sett", team, phase: "resource_full" }).map(eventIds), [[6662977]]);
    const forge = soundEvents({ kind: "ornn", team, phase: "ornn_forge:voice" });
    assert.deepEqual(forge.map(eventIds), [[2209826170]]);
    assert.equal(forge[0].spec.bus, "Voice");
    assert.deepEqual(forge[0].spec.pool.map(i => c.clips[i][2]), [21527, 23964]);
    // Same container across shots, even across owners. Enter a round at each
    // possible position and seek past two unheard launches into the next one.
    for (const sourceKind of ["sun_disc", "jack_in_the_box"]) {
      const ids = sourceKind === "sun_disc" ? [9, 10, 11, 12] : [81, 83, 84, 86];
      const draws = ids.map((id, i) => [id, sourceKind === "sun_disc" ? 66 + 30 * i : 3203 + (i >> 1)]);
      const clips = (indices, continuous = false) => {
        const picker = new ClipSelection({ get: () => ({}) });
        return indices.map((i, step) => {
          if (!continuous && step && indices[step - 1] + 1 !== i) picker.resetFlights();
          const [id, born] = draws[i];
          const shot = { sourceKind, team, id, born, owner: 7 + i % 2, position: { x: 1, y: 2 },
            flightPrefix: draws.slice(i - i % 3, i) };
          const [sound] = frameLayerSounds({ shots: [shot], areas: [], spells: [] }, born + 1);
          const [{ spec }] = soundEvents(sound);
          assert.equal(spec.shuffle_avoid, 0);
          assert.equal(spec.pool.length, 3);
          const clip = picker.select(sound, spec);
          clip.remember?.();
          return clip.id;
        });
      };
      const order = [0, 1, 2, 3];
      const sequence = clips(order);
      assert.equal(new Set(sequence.slice(0, 3)).size, 3);
      for (const i of order) assert.deepEqual(clips(order.slice(i)), sequence.slice(i));
      const jumps = [0, 0, 3, 1, 2, 0, 3];
      assert.deepEqual(clips(jumps), jumps.map(i => sequence[i]));
      // In continuous playback, absent or dropped layers have no claim on a take.
      const partial = clips([0, 3], true);
      assert.notEqual(partial[0], partial[1]);
    }
    const heraldSpawn = soundEvents({ kind: "rift_herald", team, phase: "spawn" });
    assert.deepEqual(heraldSpawn.map(x => x.name), ["deploy:start", "deploy:roar", "deploy:echo"]);
    for (const [i, frame] of [10, 30, 90].entries())
      assert(Math.abs(heraldSpawn[i].spec.delay - frame * 3 / 109) < 1e-9);
    const melee = profileForSound("kayle", team).events, ranged = profileForSound("kayle_ranged", team).events;
    assert.deepEqual(melee["deploy:start"].pool, ranged["deploy:start"].pool);
    assert(melee["deploy:voice"].pool.every(id => !ranged["deploy:voice"].pool.includes(id)));
    for (const kind of ["sion", "sivir", "ornn", "tristana", "ivern", "gnar", "jax",
      "aatrox", "kayle", "kayle_ranged", "kassadin", ...Object.keys(fitted.cuts)]) {
      const voice = profileForSound(kind, team).events["deploy:voice"];
      assert.equal(voice.bus, "Voice");
      assert(voice.pool.every(id => !sources[id].edit?.includes("倍速")), kind);
    }
    const block = kind => soundEvents({kind, team, phase: "effect_shield:block"});
    assert.equal(block("sivir").length, 1);
    assert.deepEqual(block("nocturne"), block("sivir"));
    const flag = profileForSound("demacian_standard", team).events;
    for (const [phase, count] of [["deploy:start", 3], ["deploy:release", 3], ["shield:cast", 2]]) {
      assert.equal(flag[phase].shuffle_avoid, 0);
      assert.equal(flag[phase].pool.length, count);
    }
    assert.equal(flag["deploy:release"].action_time, .5);
    const aura = flag["haste_aura:sustain"];
    assert.deepEqual([aura.pool.length, aura.loop_samples, aura.fade_in, aura.fade_out, aura.volume_db],
      [1, [0, 158244], .25, .25, -30]);
    assert.equal(c.clips[aura.pool[0]][2], aura.loop_samples[1]);
    assert.equal(flag["haste_aura:start"], undefined);
    assert.equal(flag["haste_aura:end"], undefined);
    const breath = profileForSound("aurelionsol", team).events["continuous_attack:sustain"];
    assert.deepEqual([breath.loop_samples, breath.fade_in, breath.fade_in_curve, breath.fade_out,
      breath.fade_out_curve], [[44100, 247916], .2, "sine_recip", .25, "exp1"]);
    assert.equal(c.clips[breath.pool[0]][2], breath.loop_samples[1]);
    const summon = released => soundEvents({ kind: "malzahar", team, phase: "summon:start", released });
    assert.deepEqual(summon(false), []);
    assert.deepEqual(summon(true).map(({ spec: s }) => [s.container, s.pool.length, s.volume_db]),
      [[71092492, 3, -18], [157413235, 3, -23], [595972400, 1, -21]]);
    assert.deepEqual(soundEvents({ kind: "voidling", team, phase: "death" })
      .map(({ spec: s }) => [s.container, s.pool.length, s.volume_db]),
      [[937095624, 3, -16], [914763309, 2, -18]]);
    const auraTakes = profileForSound("sona", team).events["heal_aura:sustain"].pool;
    assert.deepEqual(auraTakes.map(id => c.clips[id][2]), [585900, 585900, 526050]);
    const w = flag["golden_aegis:sustain"];
    assert.deepEqual([w.loop_samples, w.fade_out, w.fade_out_curve, w.volume_db],
      [[0, 296162], .5, "log3", -24]);
    assert.equal(flag["golden_aegis:end"].container, 848283297);
    const pillar = profileForSound("pillar_of_ice", team).events;
    for (const phase of ["deploy:start", "idle:sustain", "active_buff:start", "death"])
      assert.equal(pillar[phase].pool.length, 1);
    assert.deepEqual([pillar["idle:sustain"].fade_in, pillar["idle:sustain"].fade_out], [.1, .15]);
    assert.equal(pillar["deploy:start"].owner, "unit");
    assert.equal(pillar["active_buff:start"].owner, "unit");
    assert.equal(pillar.death.owner, undefined);
    const box = "jack_in_the_box";
    const cue = phase => soundEvents({kind: box, phase, team, segment: 0});
    for (const [phase, container] of [["deploy:start", 9176], ["stealth:exit", 9174],
        ["active:impact", 9174], ["projectileFlight", 126], ["hit", 127], ["death", 9175]]) {
      const [{spec}] = cue(phase);
      assert.deepEqual([spec.container, spec.shuffle_avoid, spec.pool.length], [container, 0, 3]);
    }
    assert.deepEqual(cue("stealth:exit")[0].spec, cue("active:impact")[0].spec);
    assert.deepEqual(cue("release"), []);
    assert.equal(cue("projectileFlight")[0].spec.fade_out, .1);
    const shots = [42, 43].map(id => ({ id, team, sourceKind: box, born: 20, position: {x: id, y: 60} }));
    assert.deepEqual(frameLayerSounds({...empty, shots}, 22).map(s => [s.owner, s.key, s.loop, s.position.x]),
      [[42, 20, false, 42], [43, 20, false, 43]]);
    const small = profileForSound("evolution_turret", team);
    for (const segment of [0, 1, 2, 3]) {
      const [cast, flight, hit] = ["windup", "release", "hit"].map(phase =>
        soundEvents({kind: "evolution_turret", phase, team, segment})[0].spec);
      assert.deepEqual([cast.delay, cast.container, flight.container, hit.container], segment % 2 ?
        [0, 505325266, 950607283, 487443988] : [.1, 4018, 4019, 4020]);
      for (const spec of [cast, flight, hit]) assert.equal(spec.shuffle_avoid, 0);
    }
    const wake = small.events["wake:sustain"];
    assert.equal(wake.volume_db, -6);
    const spawn = small.events["deploy:start"], repair = small.events["active:cast"];
    assert.deepEqual(wake.pool, repair.pool);
    assert.deepEqual(wake.pool, spawn.source_pool);
    assert(spawn.pool.every((id, i) => c.clips[id][2] < c.clips[wake.pool[i]][2]));
    const picker = new ClipSelection({ get: () => ({}) });
    let previous;
    for (let i = 0; i < 20; i++) {
      const pick = picker.select({ kind: "evolution_turret", owner: 5, key: i }, i % 2 ? repair : spawn, i);
      pick.remember();
      assert.notEqual(sources[pick.id].file, previous);
      previous = sources[pick.id].file;
    }
    assert.equal(small.events["dormant:exit"], undefined);
    assert.equal(small.events.death.delay, .06);
    const motor = small.events["engine:sustain"];
    assert.deepEqual([motor.fade_in, motor.fade_out, motor.loop_samples], [.25, .25, [0, 529200]]);
    const selected = (phase, empowered) => soundEvents({ kind: "apex_turret", team, phase, empowered })
      .map(event => event.name);
    assert.deepEqual(selected("windup", false), ["attack_swing"]);
    assert.deepEqual(selected("release", false), ["attack_launch"]);
    assert.deepEqual(selected("hit", false), ["attack_hit"]);
    assert.deepEqual(selected("windup", true), []);
    assert.deepEqual(selected("laser:sustain", true), ["laser:sustain"]);
    assert.deepEqual(selected("release", true), []);
    const shot = { sourceKind: "apex_turret", id: 12, team, born: 28, position: { x: 7, y: 10 } };
    assert.deepEqual(frameLayerSounds({ ...empty, shots: [shot] }, 30), []);
    const flight = frameLayerSounds({ ...empty, shots: [{ ...shot, empowered: true }] }, 30);
    assert.equal(flight.length, 1);
    const [layer] = flight;
    assert.deepEqual([layer.phase, layer.owner, layer.key, layer.position, layer.loop],
      ["laser:release", shot.id, 28, shot.position, false]);
    const [missile] = soundEvents(layer);
    assert.deepEqual([missile.spec.fade_out, missile.spec.fade_out_curve], [0.5, "exp1"]);
    const nest = profileForSound("queen_nest", team).events;
    const emptyNest = profileForSound("queen_nest", team, true).events;
    assert.deepEqual(Object.keys(nest).sort(), ["active:cast", "death", "deploy:start"]);
    assert.deepEqual(Object.keys(emptyNest), ["death"]);
    assert.deepEqual(emptyNest.death, nest.death);
    for (const [phase, spec] of Object.entries(nest))
      assert.deepEqual([spec.pool.length, spec.bus], [1, phase === "active:cast" ? "Voice" : "Combat"]);
    for (const kind of ["nest_reksai", "enraged_reksai"])
      assert(!profileForSound(kind, team).events["deploy:start"]);
    assert(profileForSound("reksai", team).events["deploy:start"]);
    for (const kind of ["void_spawn", "void_spawn_single"]) {
      const events = profileForSound(kind, team).events;
      const spawn = { kind, team, phase: "spawn", owner: 18, key: 18, deploy: true };
      const land = { ...spawn, phase: "deploy:land", key: 5 };
      assert.deepEqual(soundEvents(spawn, team).map(s => s.name), ["deploy:start"]);
      assert.deepEqual(soundEvents(land, team), []);
      assert.deepEqual(soundEvents({ ...land, timed: true }, team).map(s => s.name), ["deploy:land"]);
      assert.equal(events["deploy:land"].action_time, 23 / 34);
      assert.equal(events["deploy:land"].volume_db, -36);
      assert.equal(events["deploy:land"].pool.length, 1);
      assert(!events["deploy:start"].pool.includes(events["deploy:land"].pool[0]));
      assert(!profileForSound("void_gate", team).events["deploy:land"]);
      for (const phase of ["sacrifice:start", "sacrifice:impact"]) {
        const sound = { kind, team, phase, owner: 18, key: 40 };
        assert.equal(events[phase].owner, "result");
        assert.deepEqual(soundEvents(sound, team), []);
        assert.deepEqual(soundEvents({ ...sound, released: true }, team).map(s => s.name), [phase]);
      }
    }
    // The moving loop and trail must reach the same bend on a late first frame.
    const tunnel = { kind: "reksai", owner: 48, start: 5, impact: 20, end: 80,
      path: [{ x: 100, y: 100 }, { x: 160, y: 180 }, { x: 160, y: 180 }, { x: 130, y: 220 }] };
    const frame = { ...empty, effectPaths: [tunnel],
      soundLayers: [{ kind: "reksai", team, owner: 48, phase: "pre_deploy:sustain", loop: true }] };
    const sign = team ? -1 : 1;
    const trail = burrowFlight(tunnel, 5, 20, { width: 720, height: 1280 }, sign);
    for (const [tick, x, y] of [[15, 160, 180], [8, 118, 124], [17.5, 145, 200]]) {
      assert.deepEqual(frameLayerSounds(frame, tick)[0].position, { x, y });
      trail.pose((tick - 5) / 20, { set: (a, b, c) =>
        assert.deepEqual([a, b, c], [sign * (x - 360), 0, sign * (y - 640)]) }, { set() {} });
    }
    assert.deepEqual(frameLayerSounds(frame, tunnel.impact), []);
    const events = profileForSound("apex_turret", team).events;
    assert.equal(events.death.delay, 0.06);
    assert.equal(events["idle:sustain"].fade_in, 0.25);
    assert.equal(events["idle:sustain"].fade_out, 0.25);
    assert.deepEqual(selected("hit", true), ["laser:hit"]);
  }
  const children = (kind, skill) => cardSources(kind, skill).map(s => s.kind).slice(1).sort();
  assert.deepEqual(children("ivern"), []);
  assert.deepEqual(children("ivern", "ivern.daisy"), ["daisy"]);
  assert.deepEqual(children("queen_nest"), ["nest_reksai"]);
  assert.deepEqual(children("queen_nest", "queen_nest.queen-s-wrath"), ["enraged_reksai", "nest_reksai"]);
  assert.deepEqual(children("azir", "azir.arise"), ["sand_soldier", "sun_disc"]);
  assert.deepEqual(children("void_gate"), ["void_spawn_single"]);
  assert.deepEqual(children("heavy_minion_squad"), ["siege_minion", "super_minion"]);
  assert.deepEqual(children("kayn"), ["kayn_assassin", "kayn_slayer"]);
  console.log(checked, "loadout, revealed opponent and deployment bank checks");
  // The Herald spin reuses pool two. Seeing those clips alone cannot prove
  // that a second basic attack made contact.
  for (const segment of [0, 1])
    assert.ok(evidence.sounds.some(s => s.kind === "rift_herald" && s.phase === "hit" && s.segment === segment),
      "Missing Rift Herald basic attack segment " + segment);
  // Clip-only gestures have no host fact. Exercise the same sampler and
  // selector as the battle scene, including a second paint of each pose.
  const marked = [];
  for (const team of [0, 1]) {
    const sampler = new AnimationSounds();
    const sample = (kind, clip, time, cycle = 0, frozenPose, motionStart, shown = 20 + time * 20) => {
      const unit = { id: 7, team, kind, x: 340, y: 800, hp: 1, frozenPose };
      const from = marked.length;
      for (let i = 0; i < 2; ++i)
        sampler.sample([unit], shown, () => ({ clip, time, cycle, motionStart }), s => marked.push(s));
      return marked.slice(from).map(s => s.phase);
    };
    assert.deepEqual(sample("daisy", "Run", .9), []); // baseline
    assert.deepEqual(sample("daisy", "Run", 1), ["footstep"]);
    assert.deepEqual(sample("daisy", "Run", .37, 1), []);
    assert.deepEqual(sample("daisy", "Run", .375, 1), ["footstep"]);
    assert.deepEqual(sample("daisy", "Run", .375, 1, {}), []);
    assert.deepEqual(sample("daisy", "Run", .375, 1), []);
    sampler.reset();
    assert.deepEqual(sample("ivern", "Idle1_Base", 6.99), []);
    assert.deepEqual(sample("ivern", "Idle1_Base", 7), ["idle:flourish"]);
    assert.deepEqual(sample("ivern", "Idle1_Base", 0, 1), []);
    assert.deepEqual(sample("ivern", "Idle1_Base", 7, 1), []); // mIsLoop=false
    assert.deepEqual(sample("ivern", "Run", .1), []);
    assert.deepEqual(sample("ivern", "Idle1_Base", 7, 0, undefined, 260), ["idle:flourish"]);
    for (const kind of ["scuttle_crab", "void_scuttle_crab"]) {
      const picker = new ClipSelection({ get: () => ({}) });
      const spec = profileForSound(kind, team).events["mend:sustain"];
      const count = spec.pool.length;
      assert.equal(spec.shuffle_avoid, count - 1);
      const draws = [];
      for (let i = 0; i < 12; ++i) {
        const sound = { kind, team, phase: "mend:sustain", owner: 7 + i % 2,
          key: 28 + 32 * (i >> 1), danceOrder: [7, 28, i] };
        const take = picker.select(sound, spec);
        take.remember?.();
        assert.deepEqual(new ClipSelection({ get: () => ({}) }).select(sound, spec).id, take.id);
        assert.equal(picker.select(sound, spec).id, take.id);
        draws.push(take.id);
        if (i + 1 >= count) assert.equal(new Set(draws.slice(-count)).size, count);
      }
    }
    for (const part of ["Gun", "Sword"]) for (const next of ["Idle", "Run"])
      assert.deepEqual(sample("samira", "Sheath_" + part + "_" + next + "_anm", 0),
        ["sheath:" + part.toLowerCase()]);
    for (const part of ["Gun", "Sword"]) {
      const play = (clip, origin, tick, frozen) =>
        sample("samira", clip + "_anm", (tick - origin) / 20, 0, frozen, origin, tick);
      const armed = "Run_" + part, run = "Sheath_" + part + "_Run", idle = "Sheath_" + part + "_Idle";
      sampler.reset();
      assert.deepEqual(play(armed, 38, 116.5), []);
      assert.deepEqual(play(run, 117, 117.5), ["sheath:" + part.toLowerCase()]);
      assert.deepEqual(play(idle, 117, 128), []);
      assert.deepEqual(play(run, 137, 152), []); // No paints during a freeze.
      assert.deepEqual(play(run, 137, 153, {}), []);
      assert.deepEqual(play("Idle", 154, 174), []);
      assert.deepEqual(play(idle, 157, 175), []); // Return from stun.
      assert.deepEqual(play(armed, 200, 279), []);
      assert.deepEqual(play(idle, 280, 280), ["sheath:" + part.toLowerCase()]);
      sampler.reset();
      assert.deepEqual(play(idle, 280, 281), []); // Seek into the transition.
    }
    const herald = (clip, frame) => sample("rift_herald", clip, frame / 30);
    assert.deepEqual(herald("Run", 2), ["footstep"]);
    assert.deepEqual(herald("Idle_Base", 23), ["idle:roar"]);
    assert.deepEqual(herald("Dash_Windup", 5), ["rush:ground"]);
    assert.deepEqual(herald("Dash_Windup", 74), ["rush:step"]);
    assert.deepEqual(herald("Dash", 75), []);
    assert.deepEqual(herald("Dash", 82), ["rush:step"]);
    const [launch, end] = models.rift_herald[0].actions.rush_dash.clip_ranges[0];
    const halfway = (launch + end) / 2;
    assert.deepEqual(sample("rift_herald", "Dash", halfway - .00001), []);
    assert.deepEqual(sample("rift_herald", "Dash", halfway), ["rush:step"]); // F89
    assert.deepEqual(herald("Dash", 89), []);
    assert.deepEqual(herald("Dash_Hit", 0), ["rush:roar"]);
    assert.deepEqual(herald("Dash_Hit", 15), []);
    sampler.reset();
    assert.deepEqual(herald("Dash", 95), []);
    assert.deepEqual(sample("rift_herald", "Dash", launch + .75 * (end - launch)), ["rush:step"]);
    assert.deepEqual(herald("Dash", 96), []);
    // A single paint crosses F74 and F82 in charge_half (T114 → T116).
    // They must not produce two identical starts at the same sample.
    sampler.reset();
    assert.deepEqual(herald("Dash_Windup", 73.5), []);
    assert.deepEqual(herald("Dash", 82), ["rush:step"]);
    assert.deepEqual(herald("Dash", 89), ["rush:step"]);
    sampler.reset();
    assert.deepEqual(herald("Dash_Windup", 0), []);
    assert.deepEqual(herald("Dash_Windup", 74), ["rush:ground", "rush:step"]);
    sampler.reset();
    const pair = [7, 8].map(id => ({ id, kind: "rift_herald", team, x: id * 10, y: 800, hp: 100 }));
    const steps = [];
    for (const [t, clip, frame] of [[114, "Dash_Windup", 73.5], [116, "Dash", 82], [116, "Dash", 82]])
      sampler.sample(pair, t, () => ({ clip, time: frame / 30 }), s => steps.push([s.owner, s.phase]));
    assert.deepEqual(steps, [[7, "rush:step"], [8, "rush:step"]]);
    const layer = { owner: 7, kind: "rift_herald", team, phase: "rush_prepare:sustain", key: 65 };
    const frame = { ...empty, soundLayers: [layer] };
    assert.deepEqual(frameLayerSounds(frame, 72), []);
    assert.equal(frameLayerSounds(frame, 73)[0].key, 65 + 11 * 20 / 30);
    for (const segment of [0, 1, 2, 3, 4, 5])
      assert.deepEqual(soundEvents({ kind: "daisy", phase: "windup", team, segment }).map(s => s.name),
        segment % 3 === 2 ? ["slam:roar", "attack_swing"] : ["attack_swing"]);
  }
  const fist = { start: 31, release: 39 };
  assert(waitingForFist(fist, 36));
  assert(!waitingForFist(fist, 37));
  const faster = { ...fist, phaseTick: 35, progress: 500, release: 37 };
  assert(!waitingForFist(faster, 36));
  // The native IDs belong to the selected branch, even for alternate
  // segments with the same WEMs or references to different web slots.
  const swing = (kind, segment) => soundEvents({ kind, phase: "windup", segment, team: 0 })
    .find(x => x.name === "attack_swing").spec;
  assert.deepEqual(["kayn", "kayn_assassin", "kayn_slayer"].map(k => swing(k, 2).container),
    [446052739, 931855642, 454508820]);
  assert.equal(swing("kayn_slayer", 2).pitch_cents, -180);
  assert.match(sources[profileForSound("kayn_slayer", 0).events["deploy:voice"].pool[1]].wwise,
    /2350895348=2491259115/);
  const rock = [swing("malphite", 0), swing("malphite", 1)];
  assert.deepEqual(rock.map(s => s.delay), [.1, .09]);
  assert.equal(rock[0].container, rock[1].container);
  assert.deepEqual(rock[1].source_pool, rock[0].pool);
  const rows = new Map();
  for (const [v, i] of Object.entries(c.variants)) {
    const [kind] = v.split("/");
    const row = kind + "/" + i;
    if (!rows.has(row))
      rows.set(row, {
        expected: new Set(Object.keys(c.profiles[i].events ?? {})),
        observed: new Set(),
      });
  }
  const heard = process.env.AUDIO_EVIDENCE
    ? JSON.parse(await readFile(process.env.AUDIO_EVIDENCE))
    : [];
  const available = new Set(),
    observedClips = new Set();
  for (const p of c.profiles)
    for (const { name, spec } of profileSelections(p)) {
      assert.ok(spec.pool.length <= 3, "Too many alternative clips in " + name);
      for (const id of spec.pool) available.add(id);
    }
  // Sample each distinct host input over its declared lifetime, including
  // fragment sounds scheduled after the last simulation tick.
  const sounds = [...evidence.sounds, ...heard, ...marked];
  for (const { start, end = start + 1, ...input } of evidence.frames) {
    const frame = { shots: [], areas: [], spells: [], ...input };
    for (let tick = start; tick < end; tick++)
      sounds.push(...frameLayerSounds(frame, tick));
  }
  for (const s of sounds) {
    const i =
      c.variants[[s.kind, Number(!!s.form), s.team].join("/")] ??
      c.variants[[s.kind, 0, s.team].join("/")] ??
      c.variants[s.kind + "/0/0"];
    const row = rows.get(s.kind + "/" + i);
    if (row)
      for (const { name, spec } of soundEvents(s))
        if (!s.cue || s.cue === name) {
          row.observed.add(name);
          for (const id of spec.pool) observedClips.add(id);
        }
  }
  // Shared definitions do not imply two possible triggers. The one-way
  // effigy switch is already in mobile form in the cast step's snapshot.
  for (const team of [0, 1]) {
    assert.deepEqual(profileForSound("scarecrow", team).events["active:cast"],
      profileForSound("scarecrow", team, true).events["active:cast"]);
    assert.ok(sounds.some(s => s.kind === "scarecrow" && s.phase === "active:cast" && s.form && s.team === team));
  }
  const inherited = new Set(
    [
      ["aatrox", "deploy:voice"],
      ["jinx", "deploy:start"],
      ["jayce", "deploy:voice"],
      ["jayce", "burst:start"],
    ].map(([kind, cue]) => kind + "/" + c.variants[kind + "/1/0"] + "/" + cue),
  );
  inherited.add("scarecrow/" + c.variants["scarecrow/0/0"] + "/active:cast");
  const missingLive = [];
  let total = 0,
    matched = 0;
  for (const [id, { expected, observed }] of rows) {
    const missing = [...expected].filter((cue) => !observed.has(cue));
    total += expected.size;
    matched += expected.size - missing.length;
    for (const name of expected) {
      const key = id + "/" + name;
      if (inherited.has(key)) {
        assert.ok(
          !observed.has(name),
          "Unexpected trigger in the other form: " + key,
        );
      } else if (
        !observed.has(name) &&
        (heard.length || !id.startsWith("match/"))
      )
        missingLive.push(key);
    }
    if (missing.length) console.log(id, missing.join(" "));
  }
  if (available.size !== c.clips.length)
    throw new Error("Workbench preview is missing a clip");
  console.log(
    observedClips.size,
    "/",
    c.clips.length,
    "clips in the pools selected by observed events",
  );
  if (process.env.AUDIO_MISSING) {
    const missing = new Set(
      [...available].filter((id) => !observedClips.has(id)),
    );
    for (const [variant, idx] of Object.entries(c.variants)) {
      const pools = profileSelections(c.profiles[idx]).filter((e) =>
        e.spec.pool.some((id) => missing.has(id)),
      );
      if (pools.length)
        console.log(variant, pools.map((e) => e.name).join(" "));
    }
  }
  assert.deepEqual(
    missingLive,
    [],
    "Reachable native cues missing from the encounters",
  );
  // The separate terminal browser run supplies the three announcer pools.
  if (heard.length)
    assert.equal(
      observedClips.size,
      c.clips.length,
      "Native clips with no witnessed selection pool",
    );
  console.log(
    evidence.cases,
    "encounters,",
    evidence.loadouts,
    "loadouts,",
    matched,
    "/",
    total,
    "native named event mappings witnessed in these scenes",
  );
} finally {
  await rm(tmp, { recursive: true, force: true });
}
