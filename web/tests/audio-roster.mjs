// Run from the repository root. Each row counts a native cue family at a given
// card/form/team profile; identical inherited profiles count only once per card.
import assert from "node:assert/strict";
import catalog from "../../content/catalog.json" with { type: "json" };
import fitted from "../../content/deployment_frames.json" with { type: "json" };
import rules from "../../content/battle_rules.json" with { type: "json" };
import sources from "../src/workbench-audio-sources.json" with { type: "json" };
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
      contents: 'export * from "./audio/catalog"; export { AudioBanks } from "./audio/banks"; export { ClipSelection } from "./audio/clip-selection"; export { cardSources } from "./bindings/loadout"; export { frameLayerSounds } from "./audio/layers";',
      resolveDir: fileURLToPath(new URL("../src/", import.meta.url)),
    },
    bundle: true,
    format: "esm",
    write: false,
  });
  const {
    audioCatalog: c,
    AudioBanks, ClipSelection, cardSources, profileBanks, profileForSound,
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
      if (kind === "kayn_assassin" || kind === "gwen") {
        assert.equal(action, undefined, kind);
        continue;
      }
      const rate = (endFrame - startFrame) / fitted.fps / (rules[kind].deploy_time ?? 1);
      assert.equal(action.bus, "Combat", kind);
      assert.equal(action.pool.length, 1, kind);
      const source = sources[action.pool[0]];
      assert.deepEqual(source.native.events, [kind === "azir" ? 4004657837 : 2599440358]);
      assert(source.edit.includes("f" + startFrame + "–f" + endFrame), kind);
      assert(source.edit.includes(rate.toFixed(4) + " 倍速"), kind);
    }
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
  const sounds = [...evidence.sounds, ...heard];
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
