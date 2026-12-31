// Exercise coincident events through the battle scheduler and the real Web Audio mix.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { checkAirAudio } from "./air-audio.mjs";

const web = fileURLToPath(new URL("../", import.meta.url));
const bundle = await build({
  stdin: {
    contents: `export { BattleAudio } from "./src/audio/player"; export { getMixer } from "./src/platform/mixer"; export { audioCatalog } from "./src/audio/catalog";`,
    resolveDir: web,
  },
  bundle: true,
  globalName: "battle",
  write: false,
});
const browser = await chromium.launch({
  channel: "chrome",
  args: ["--autoplay-policy=no-user-gesture-required"],
});
try {
  const page = await browser.newPage();
  await page.route("http://audio.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({ contentType: "text/html", body: "<body></body>" });
    return route.fulfill({
      path: join(web, "public", path.slice("/play/".length)),
    });
  });
  await page.goto("http://audio.test/");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const result = await page.evaluate(async () => {
    const { master, context } = battle.getMixer();
    await context.resume();
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const traces = [];
    let audio = new battle.BattleAudio(0, (trace) => traces.push(trace));
    const base = {
      units: [],
      areas: [],
      spells: [],
      shots: [],
      hand: [],
      map: { width: 100 },
    };
    let seq = 0;
    function frame(tick, sounds = [], layers = [], facts = [], shown = tick) {
      const cues = facts.map((fact) => ({ seq: ++seq, tick, fact }));
      for (const s of sounds)
        cues.push({
          seq: ++seq,
          tick,
          fact: { kind: "audioPhases" },
          sounds: [s],
        });
      audio.render(
        {
          ...base,
          tick,
          cues,
          soundLayers: layers,
          presentation: { cursor: seq },
        },
        shown,
        1,
        true,
        seq,
      );
    }
    function sound(owner, x, phase = "spell:hit", kind = "medium_lightning") {
      return { owner, team: 0, position: { x, y: 0 }, phase, kind, key: 1 };
    }
    const heard = (events) => events.filter((e) => e.action === "play");
    // Members carry the squad's equipped skill ID, including on the other seat.
    const banks = battle.audioCatalog;
    const baron = banks.clips[banks.profiles[banks.variants["siege_minion/0/0"]].events["baron:cast"].pool[0]][0];
    const preloaded = [];
    for (const card of ["siege_minion", "siege_minion_squad", "heavy_minion_squad"]) {
      const skill = card + ".hand-of-baron";
      audio.prepare(base, [card]);
      preloaded.push(audio.banks.wantedBanks.has(baron));
      audio.prepare(base, [card], { [card]: skill });
      preloaded.push(audio.banks.wantedBanks.has(baron));
      audio.prepare({ ...base, units: [{ kind: "siege_minion", team: 1, equippedSkill: skill }] });
      preloaded.push(audio.banks.wantedBanks.has(baron));
    }
    audio.prepare(base, [
      "medium_lightning",
      "tidal_wave",
      "stasis",
      "jinx",
      "ashe",
      "convergent_pulse",
    ]);
    while (audio.preparing) await wait(10);
    frame(0);
    // Capture actual stereo PCM at the master. All three trials use the same
    // single-variant sample and centered pan, including both independent casts.
    const tap = context.createScriptProcessor(2048, 2, 2);
    master.connect(tap).connect(context.destination);
    let peak = 0;
    tap.onaudioprocess = ({ inputBuffer }) => {
      for (let c = 0; c < inputBuffer.numberOfChannels; c++)
        for (const sample of inputBuffer.getChannelData(c))
          peak = Math.max(peak, Math.abs(sample));
    };
    async function trial(owners) {
      audio.reset(seq);
      await wait(150);
      peak = 0;
      traces.length = 0;
      frame(
        1,
        owners.map((owner) => sound(owner, 50)),
      );
      await wait(2150);
      return { peak, plays: heard(traces).length };
    }
    const one = await trial([7]);
    const crowd = await trial(Array(8).fill(7));
    const pair = await trial([7, 8]);
    tap.disconnect();
    master.disconnect(tap);

    traces.length = 0;
    frame(
      2,
      [48, 0, 100, 48].map((x, i) =>
        sound(i + 1, x, "spell:hit", "convergent_pulse"),
      ),
    );
    const lanes = heard(traces).map((e) => e.sound.position.x);
    frame(3, [sound(1, 20, "spell:hit", "convergent_pulse")]);
    const nextStroke = heard(traces).filter((e) => e.tick === 3).length;

    traces.length = 0;
    const contact = sound(88, 25);
    frame(
      4,
      [
        contact,
        { ...contact, position: { x: 80, y: 0 } },
        sound(88, 60, "spell:strike"),
      ],
      [],
      [{ kind: "spellImpact", data: { id: 88, position: { x: 60, y: 0 } } }],
    );
    frame(4, [contact]); // A second delivery of the same contact within the host tick.
    const impact = heard(traces).map((e) => [
      e.sound.phase,
      e.sound.position.x,
    ]);

    traces.length = 0;
    frame(
      5,
      [1, 2].map((projectile) => ({
        ...sound(99, projectile * 30, "hit", "ashe"),
        key: projectile,
        projectile,
      })),
    );
    const missiles = heard(traces).length;
    const layer = (id) => ({
      ...sound(id, 50, "stasis_target:sustain", "stasis"),
      loop: false,
      key: 6,
      release: 56,
    });
    frame(6, [], [layer(10), layer(11), layer(12)]);
    frame(7, [], [layer(10), layer(11), layer(12)]);
    const voiceDb = voice => Number((20 * Math.log10(voice.gain.gain.value)).toFixed(2));
    const stasisGain = Object.fromEntries([...audio.layers.values()].map(
      ({ voice }) => [voice.sound.phase, voiceDb(voice)],
    ));
    const stopped = [];
    for (const { voice } of audio.layers.values()) {
      if (voice.source.loop) throw Error("Looped Bard stasis sample");
      if (voice.sound.phase !== "stasis_target:resonance") continue;
      const stop = voice.source.stop.bind(voice.source);
      voice.source.stop = when => { stopped.push(voice.sound.owner); stop(when); };
    }
    frame(8, [], [layer(12)]); // Two early removals, one target remains.
    frame(56); // The remaining target releases its original tail.
    const layers = traces
      .filter((e) => e.action.startsWith("layer") && e.sound.phase === "stasis_target:sustain")
      .map((e) => [e.action, e.sound.owner]);
    const interrupted = stopped.slice();
    audio.reset(seq);
    traces.length = 0;
    frame(36, [], [layer(12)]);
    const seek = traces.filter(e => e.action === "layerStart").map(e => [e.sound.phase, e.offset]);
    // A skipped snapshot delivers a refresh on the previously scheduled release tick.
    const oldSwell = [...audio.layers.values()].find(l => l.voice.sound.phase === "stasis_target:resonance").voice;
    let replaced = false;
    const stopSwell = oldSwell.source.stop.bind(oldSwell.source);
    oldSwell.source.stop = when => { replaced = true; stopSwell(when); };
    traces.length = 0;
    frame(56, [], [{ ...layer(12), release: 116 }]);
    frame(67, [], [{ ...layer(12), release: 116 }]);
    const refresh = traces.map(e => [e.action, e.sound.phase, e.tick]);
    audio.reset(seq);
    traces.length = 0;
    frame(36, [], [{ ...layer(12), release: undefined }]);
    const legacySeek = traces.filter(e => e.action === "layerStart").map(e => e.offset);
    audio.reset(seq);
    traces.length = 0;
    frame(4, [contact]);
    const replay = heard(traces).length;
    frame(5, [sound(104, 50, "death", "jinx")]);
    const deathGains = [...audio.voices].filter(v => v.sound.kind === "jinx").map(voiceDb).sort((a, b) => a - b);
    // Three retained hit variants. A third simultaneous event must not consume a slot in the shuffle.
    audio.reset(seq);
    traces.length = 0;
    const tidalHit = x => sound(501, x, "spell:hit", "tidal_wave");
    frame(200, [0, 50, 100].map(tidalHit));
    for (const tick of [201, 202, 203]) frame(tick, [tidalHit(25)]);
    const tidalHits = heard(traces).map(e => e.clip);
    const tidalDrops = traces.filter(e => e.action === "drop").map(e => e.reason);
    audio.reset(seq);
    traces.length = 0;
    for (const start of [210, 250, 290]) {
      base.spells = [{ key: "tidal_wave", id: start, team: 0, born: start, impact: start + 10,
        end: start + 38, range: 440, speed: 320, position: {x: 50, y: 550} }];
      frame(start + 10);
      frame(start + 11);
      frame(start + 38);
    }
    const tidalWaves = traces.filter(t => t.action === "layerStart").map(t => t.clip);
    const emptyWaveShots = heard(traces).length;

    // Hold the decoded stereo bank back on entry. Make it available during
    // the first wave, then exactly on the second wave's release tick.
    const [bank] = battle.audioCatalog.clips[tidalWaves[0]];
    const buffer = audio.banks.buffers.get(bank);
    audio.reset(seq);
    traces.length = 0;
    for (const start of [340, 380]) {
      base.spells = [{ ...base.spells[0], id: start, born: start, impact: start + 10, end: start + 38 }];
      audio.banks.buffers.delete(bank);
      audio.banks.loading.add(bank);
      frame(start + 11);
      frame(start + 16);
      audio.banks.loading.delete(bank);
      audio.banks.buffers.set(bank, buffer);
      const ready = start === 340 ? start + 17 : start + 38;
      frame(ready);
      frame(ready);
      frame(start + 39);
    }
    const tidalLate = traces.map(t => [t.action, t.shown, t.offset ?? 0]);
    // Jump into a laser with no surviving caster. The visual tail has no
    // audible owner, even when the last frame of flight is sent twice.
    base.spells = [];
    audio.prepare(base, ["apex_turret"], { apex_turret: "apex_turret.hextech-piercing-laser" });
    while (audio.preparing) await wait(10);
    audio.reset(seq);
    traces.length = 0;
    base.shots = [{ sourceKind: "apex_turret", team: 0, owner: 8, id: 22, born: 380,
      empowered: true, position: { x: 40, y: 60 } }];
    frame(384);
    frame(386);
    frame(386);
    base.shots = [];
    frame(387);
    frame(388, [sound(9, 40, "death", "apex_turret")]);
    frame(389);
    frame(390, [], [], [], 389.2);
    frame(390);
    const apex = traces.filter(t => t.sound?.kind === "apex_turret")
      .map(t => [t.action, t.sound.phase, t.sound.owner, t.shown, t.offset ?? 0]);
    // Seeking preserves shuffle progress. Start a fresh match to measure complete bags.
    audio.dispose();
    audio = new battle.BattleAudio(0, trace => traces.push(trace));
    base.spells = [];
    audio.prepare(base, ["convergent_pulse"]);
    while (audio.preparing) await wait(10);
    audio.reset(seq);
    traces.length = 0;
    frame(399); // Establish the live cursor before the first cast.
    const pulse = ["spell:cast", "spell:charge", "spell:hit"];
    for (let i = 0; i < 6; i++) {
      frame(400 + i * 40, pulse.slice(0, 2).map(p => sound(700 + i, 50, p, "convergent_pulse")));
      frame(413 + i * 40, [25, 75].map(x => sound(700 + i, x, "spell:hit", "convergent_pulse")));
    }
    const pulseBags = pulse.map(p => heard(traces).filter(t => t.sound.phase === p).map(t => t.clip));

    audio.prepare(base, ["event_horizon"]);
    while (audio.preparing) await wait(10);
    audio.reset(seq);
    traces.length = 0;
    frame(699);
    const veigar = (id, phase) => sound(id, 50, "spell:" + phase, "event_horizon");
    for (let i = 0; i < 6; i++) frame(700 + 50 * i, [veigar(800 + i, "cast")]);
    const casts = heard(traces).map(t => t.clip);
    frame(1000, [veigar(901, "meteor")]);
    frame(1010, [veigar(902, "meteor")]);
    const falling = () => [...audio.voices].filter(v => v.sound.phase === "spell:meteor").map(v => v.sound.owner);
    const active = [falling()];
    frame(1024, [veigar(901, "impact")]);
    active.push(falling());
    frame(1034, [veigar(902, "impact")]);
    active.push(falling());
    const zone = { ...veigar(903, "zone_sustain"), key: 1040, loop: true };
    frame(1040, [], [zone]);
    const loop = [...audio.layers.values()][0].voice;
    frame(1100);
    await wait(250);
    const midpoint = loop.gain.gain.value;
    await wait(350);
    const horizon = { casts, active, midpoint, ended: loop.ended };

    audio.prepare(base, ["pool_of_reflection", "severing_bolt"]);
    while (audio.preparing) await wait(10);
    audio.reset(seq);
    traces.length = 0;
    frame(1199);
    const bolt = ["spell:launch", "spell:warning", "spell:impact"];
    for (let i = 0; i < 6; i++) {
      const cues = bolt.map(phase => sound(1000 + i, 50, phase, "severing_bolt"));
      frame(1200 + i * 80, cues.slice(0, 2));
      frame(1220 + i * 80, cues.slice(2));
    }
    const bolts = bolt.map(p => heard(traces).filter(t => t.sound.phase === p).map(t => t.clip));
    const pools = [];
    for (let i = 0; i < 6; i++) {
      const born = 1700 + i * 100;
      const pool = { key: "pool_of_reflection", team: 0, id: 1100 + i, position: { x: 50, y: 0 },
        born, impact: born, end: born + 60 };
      base.spells = [pool];
      const shield = id => ({ ...sound(id, 50, "pool_shield:sustain", pool.key), key: born, loop: true });
      frame(born, [], [shield(21), shield(22)]);
      const starts = traces.filter(t => t.action === "layerStart" && t.tick === born);
      const bed = starts.find(t => t.sound.phase === "spell:zone_sustain");
      const onset = starts.find(t => t.sound.phase === "spell:zone_start");
      frame(born + 5, [], [shield(22)]);
      const left = [...audio.layers.values()].map(l => l.voice.sound.owner);
      audio.reset(seq);
      frame(born + 55, [], [shield(22)]);
      const restored = traces.findLast(t => t.action === "layerStart" && t.sound.phase === "spell:zone_sustain");
      pools.push({ start: bed.offset, resume: restored.offset, left, onset: onset.clip });
      frame(pool.end);
    }
    // A shield may be refreshed for longer than its one-shot activation lasts.
    // Finished activations must not block new layers or restart on another paint.
    audio.reset(seq);
    base.spells = [];
    traces.length = 0;
    const shields = Array.from({ length: 24 }, (_, i) => ({
      ...sound(2000 + i, 50, "pool_shield:sustain", "pool_of_reflection"), key: 2300, loop: true,
    }));
    frame(2379, [], shields);
    const activations = [...audio.layers.values()];
    for (let i = 0; i < 100 && activations.some(l => !l.voice.ended); i++) await wait(20);
    const finished = activations.filter(l => l.voice.ended).length;
    const fresh = { ...shields[0], owner: 2024, key: 2395 };
    frame(2395, [], [...shields, fresh]);
    frame(2395, [], [...shields, fresh]);
    const admitted = traces.filter(t => t.action === "layerStart").map(t => t.sound.owner);
    audio.reset(seq);
    frame(2300, [], shields);
    frame(2301, [], [{ ...fresh, key: 2301 }, ...shields.slice(1)]);
    const swapped = [...audio.layers.values()].map(l => l.voice.sound.owner);
    audio.prepare(base, ["sun_disc", "gold_ward"]);
    while (audio.preparing) await wait(10);
    audio.reset(seq);
    traces.length = 0;
    frame(2000);
    // A slow first frame must preserve the whole 3190 cast. Older cues expire.
    for (const [tick, delay] of [[2001, 1.326], [2010, 2], [2020, 2.01]])
      frame(tick, [sound(tick, 50, "shield:cast", "sun_disc")], [], [], tick + delay);
    frame(2030, [sound(2030, 50, "hit", "sun_disc")], [], [], 2031.326);
    const solar = traces.filter(t => t.sound?.kind === "sun_disc")
      .map(t => [t.sound.phase, t.action, t.reason ?? t.offset]);
    audio.reset(seq);
    traces.length = 0;
    // An edit can retire the ward just after the current tick was sent.
    // Its death and income must start together even on the next snapshot.
    for (const [tick, delay] of [[2100, 1.3], [2110, 2], [2120, 2.01]]) {
      frame(tick, [sound(tick, 50, "death", "gold_ward"),
        sound(tick, 50, "bounty:gain", "gold_ward")], [], [], tick + delay);
    }
    const ward = traces.filter(t => t.sound?.kind === "gold_ward")
      .map(t => [t.sound.phase, t.action, t.reason ?? t.offset]);
    audio.prepare(base, ["powder_keg"]);
    while (audio.preparing) await wait(10);
    audio.reset(seq);
    traces.length = 0;
    const keg = (id, phase) => sound(id, id, phase, "powder_keg");
    frame(2150, [keg(30, "hurt"), keg(70, "hurt")]);
    const stoppedKegs = [];
    for (const voice of audio.voices) {
      const stop = voice.source.stop.bind(voice.source);
      voice.source.stop = when => {
        stoppedKegs.push([voice.sound.owner, when <= context.currentTime]);
        stop(when);
      };
    }
    frame(2151, [keg(30, "death"), keg(30, "bounty:gain")], [], [{kind: "died", data: 30}], 2152.5);
    const barrel = { stopped: stoppedKegs.slice(),
      voices: [...audio.voices].map(v => [v.sound.owner, v.sound.phase]) };
    audio.prepare(base, ["reksai", "queen_nest"], { reksai: "reksai.queen-s-wrath", queen_nest: "queen_nest.queen-s-wrath" });
    while (audio.preparing) await wait(10);
    audio.reset(seq);
    traces.length = 0;
    const claw = (owner, phase, empowered = false) => ({
      ...sound(owner, owner, phase, "reksai"), cycle: 2, empowered,
    });
    frame(2200, [claw(10, "windup"), claw(20, "windup"), claw(30, "windup", true)]);
    frame(2204, [claw(10, "hit"), claw(30, "hit", true), claw(30, "hit", true)]);
    const remaining = [...audio.voices].filter(v => v.sound.phase === "windup").map(v => v.sound.owner);
    frame(2210, [sound(50, 50, "active:cast", "queen_nest"), claw(10, "death")]);
    frame(2217);
    frame(2218);
    frame(2220);
    const queen = { remaining, clips: heard(traces).map(t => [t.tick, t.selection.name]) };
    audio.prepare(base, ["nocturne"], { nocturne: "nocturne.umbra-blades" });
    while (audio.preparing) await wait(10);
    audio.reset(seq);
    traces.length = 0;
    const nightBlade = (owner, phase, segment, empowered = false) => ({
      ...sound(owner, owner, phase, "nocturne"), cycle: segment + 1, segment, empowered,
    });
    frame(2300, [nightBlade(1, "windup", 2), nightBlade(2, "windup", 1), nightBlade(3, "windup", 0, true)]);
    frame(2304, [nightBlade(1, "hit", 0), nightBlade(2, "hit", 1), nightBlade(3, "hit", 0, true)]);
    const swings = () => [...audio.voices].filter(v => v.sound.phase === "windup").map(v => v.sound.owner);
    const blades = [swings()];
    frame(2305, [nightBlade(1, "hit", 2)]);
    blades.push(swings());
    audio.prepare(base, ["aatrox"], { aatrox: "aatrox.world-ender" });
    while (audio.preparing) await wait(10);
    audio.reset(seq);
    traces.length = 0;
    for (const [tick, phase, delay] of [
      [2400, "spawn", 1.125], [2410, "death", 1.375], [2420, "death", 2.01],
      [2430, "form:refresh", 8], [2450, "form:refresh", 16], [2470, "hit", 1.375],
    ]) {
      const cue = { ...sound(tick, 50, phase, "aatrox"), form: phase === "form:refresh" };
      frame(tick, [cue], [], [], tick + delay);
    }
    const sword = traces.map(t => [t.selection.name, t.reason ?? t.offset]);
    audio.prepare(base, ["jinx", "kayle", "kayle_ranged", "soul_tentacle", "scarecrow",
      "azir", "samira", "garen", "ashe", "jax", "teemo"]);
    while (audio.preparing) await wait(10);
    audio.reset(seq);
    traces.length = 0;
    // A late first paint used to discard the entire Jinx respawn. Catch up
    // in the edited sound, while Kayle's line keeps its first syllable.
    for (const [tick, kind, delay] of [
      [2480, "jinx", 1.25], [2490, "kayle", 1.25], [2500, "kayle_ranged", 1.25],
      [2510, "soul_tentacle", 3], [2520, "scarecrow", 4],
      [2532, "garen", 1.168], [2535, "ashe", 2], [2538, "garen", 2.01],
      [2541, "jax", 1.25], [2544, "teemo", 1.25],
      [2546, "azir", 1.25], [2548, "samira", 1.25], [2550, "jinx", 16],
    ]) frame(tick, [sound(tick, 50, "spawn", kind)], [], [], tick + delay);
    const deployments = traces.map(t => [t.sound.kind, t.selection.name, t.reason ?? t.offset]);
    audio.prepare(base, ["kayn_slayer", "sett", "yorick", "twisted_fate"]);
    while (audio.preparing) await wait(10);
    audio.reset(seq);
    traces.length = 0;
    const entrances = ["kayn_slayer", "sett", "yorick", "yorick"];
    base.units = entrances.map((kind, i) => ({ id: i + 1, kind, controls: [], activity: "Deploying",
      since: 2570, deployStart: 2570, readyTick: 2590 }));
    frame(2570, entrances.map((kind, i) => sound(i + 1, 50, "spawn", kind)));
    const fades = [];
    for (const voice of audio.voices) {
      const stop = voice.source.stop.bind(voice.source);
      voice.source.stop = when => {
        fades.push([voice.sound.owner, voice.family.split("/")[0], Math.round(1000 * (when - context.currentTime))]);
        stop(when);
      };
    }
    for (const u of base.units) Object.assign(u, { activity: "Idle", since: 2590 });
    frame(2590);
    if (fades.length) throw Error("Readiness alone faded deployment audio");
    for (const u of base.units.slice(0, 3)) Object.assign(u, { activity: "March", since: 2592 });
    frame(2592);
    const interruptionFades = fades.slice();
    frame(2657);
    frame(2658);
    frame(2660, [sound(5, 50, "pre_deploy:start", "twisted_fate")], [], [], 2661.25);
    const lateEntrances = heard(traces).filter(t => t.tick > 2570).map(t => [t.sound.owner, t.selection.name, t.offset]);
    base.units = [];
    audio.prepare(base, ["voidmite", "pix_single"]);
    while (audio.preparing) await wait(10);
    audio.reset(seq);
    traces.length = 0;
    // Independent birth cues start with their transient, even on a late first paint.
    frame(2664, [sound(6, 50, "spawn", "voidmite")], [], [], 2665.166);
    frame(2668, [sound(7, 50, "spawn", "pix_single")], [], [], 2670);
    frame(2672, [sound(8, 50, "spawn", "voidmite")], [], [], 2674.01);
    const births = traces.map(t => [t.sound.owner, t.selection.name, t.reason ?? t.offset]);
    audio.prepare(base, ["pantheon"], { pantheon: "pantheon.comet-spear" });
    while (audio.preparing) await wait(10);
    audio.reset(seq);
    traces.length = 0;
    const spear = (phase, key, segment = 0, x = 50) => ({
      ...sound(31, x, phase, "pantheon"), key, segment,
    });
    // Seven independent clocks, including the warning at time zero.
    // Duplicate frames cannot replay layers, even in a mirrored lane.
    const paths = ["Blue", "Red"].map((team, i) => ({
      kind: "pantheon", team, owner: 50 + i, start: 2450, impact: 2495, end: 2563,
      path: [{x: 25 + 50 * i, y: 640}],
    }));
    const paint = (elapsed) => {
      const tick = 2450 + elapsed;
      audio.render({...base, tick, effectPaths: paths, cues: [], presentation: {cursor: seq}}, tick, 1, true, seq);
    };
    const onsets = () => traces.filter(t => t.action === "layerStart").map(t =>
      [t.sound.owner, t.cue, t.tick, t.sound.position.y, t.offset]);
    paint(-1);
    const before = onsets();
    paint(0);
    paint(15);
    const warning = onsets();
    paint(16);
    paint(18);
    const midway = [...audio.layers.values()].filter(layer => layer.voice.sound.phase === "arrival_spear:flight")
      .map(layer => layer.voice.sound.position.y);
    for (const step of [20, 23, 31, 37, 44, 45, 46]) {
      paint(step);
      paint(step);
    }
    const arrival = {before, warning, midway, start: onsets()};
    audio.reset(seq);
    traces.length = 0;
    paint(21);
    arrival.seek = onsets();
    audio.reset(seq);
    traces.length = 0;
    paint(31);
    arrival.afterFade = onsets();
    audio.reset(seq);
    traces.length = 0;
    paint(112);
    arrival.tail = onsets();
    audio.reset(seq);
    traces.length = 0;
    paint(113);
    arrival.expired = onsets();
    audio.reset(seq);
    traces.length = 0;
    // Three rotations exercise independent spear bags and a shared shield bag.
    for (let i = 0; i < 12; i++) {
      const at = 2500 + i * 18;
      frame(at, [spear("windup", at, i)]);
      frame(at + 3, [spear("hit", at + 3, i)]);
    }
    frame(2720, [spear("resource_full", 2720)]);
    for (const [i, action] of ["spear_tap", "spear_tap_empowered"].entries()) {
      for (let j = 0; j < 3; j++) {
        const at = 2730 + 60 * i + 15 * j;
        frame(at, [spear(action + ":start", at)]);
        frame(at + 5, [20, 50, 80].map(x => spear(action + ":hit", at + 5, 0, x)));
      }
    }
    frame(2860, [spear("death", 2860)]);
    const pantheon = heard(traces).map(t => [t.selection.name, t.sound.segment, t.clip,
      t.sound.position.x, t.selection.spec.volume_db, t.offset]);
    audio.reset(seq);
    audio.prepare(base, ["evolution_turret"]);
    while (audio.preparing) await wait(10);
    traces.length = 0;
    const turret = (phase, key, segment = 0) => ({
      ...sound(72, 50, phase, "evolution_turret"), key, segment, loop: phase === "engine:sustain",
    });
    const engine = turret("engine:sustain", 3000);
    frame(3000, [turret("windup", 3000)], [engine]);
    frame(3001, [], [engine], [{kind: "attackCancelled", data: {id: 72, start: 3000}}]);
    frame(3002, [], [engine]);
    for (let i = 0; i < 6; ++i) {
      const at = 3020 + i * 20;
      frame(at, [turret("windup", at, i)], [engine]);
      frame(at + 2, [], [engine]);
    }
    const fold = {...turret("fold:sustain", 3140), release: 3160};
    frame(3140, [], [fold]);
    frame(3145);
    frame(3150);
    frame(3160, [], [turret("wake:sustain", 3155)]);
    frame(3175, [], [turret("engine:sustain", 3175)]);
    frame(3180, [turret("death", 3180)]);
    frame(3182);
    const evolution = {
      onsets: onsets().map(([, name, tick, , offset]) => [name, tick, offset]),
      sounds: heard(traces).map(t => [t.selection.name, t.tick, t.clip]),
    };
    audio.reset(seq);
    audio.prepare(base, ["jack_in_the_box"]);
    while (audio.preparing) await wait(10);
    traces.length = 0;
    const box = "jack_in_the_box";
    const activate = (phase, key) => ({...sound(74, 50, phase, box), key});
    frame(3200, [activate("stealth:exit", 3200)]);
    frame(3201, [activate("active:impact", 3201)]);
    frame(3202, [{...activate("stealth:exit", 3202), owner: 75}]);
    base.shots = [81, 82, 83].map(id => ({id, born: 3205, owner: 74, team: 0,
      sourceKind: box, position: {x: id, y: 10}}));
    frame(3205, [activate("release", 3205)]);
    frame(3205);
    base.shots.shift();
    frame(3206, [activate("death", 3206)]);
    const paused = {...base, tick: 3207, presentation: {cursor: seq}};
    audio.render(paused, 3207, 0, false, seq);
    audio.render(paused, 3207, 2, true, seq);
    audio.render(paused, 3207, 2, true, seq);
    base.shots = [];
    frame(3208);
    const trap = {
      plays: heard(traces).map(t => [t.sound.phase, t.clip]),
      starts: traces.filter(t => t.action === "layerStart").map(t => [t.sound.owner, t.clip, t.offset]),
      ends: traces.filter(t => t.action === "layerEnd").map(t => [t.sound.owner, t.tick]),
    };
    audio.reset(seq);
    audio.prepare(base, ["sivir", "nocturne", "masteryi"], {
      nocturne:"nocturne.shroud-of-darkness", sivir:"sivir.spell-shield",
    });
    while (audio.preparing) await wait(10);
    traces.length = 0;
    frame(3300, [
      sound(90, 10, "effect_shield:block", "sivir"),
      sound(90, 10, "effect_shield:end", "sivir"),
      sound(91, 80, "effect_shield:block", "nocturne"),
    ]);
    frame(3301, [sound(90, 10, "effect_shield:end", "sivir")]);
    const blade = {...sound(92, 45, "hit", "masteryi"), cycle:3, segment:2};
    frame(3302, [blade]);
    frame(3305, [{...blade, hitIndex:1}]);
    const defense = heard(traces).map(t=>[t.tick,t.sound.owner,t.sound.phase]);
    // mIsKillEvent follows the event instance. A change of locomotion
    // within a sheath preserves it. An attack, death or freeze ends it.
    audio.reset(seq);
    audio.prepare(base, ["samira", "ivern", "daisy", "rift_herald"]);
    while (audio.preparing) await wait(10);
    traces.length = 0;
    const gestureUnits = ["samira", "samira", "ivern", "daisy", "rift_herald"].map((kind, i) =>
      ({ kind, id: i + 1, team: 0, hp: 1, x: i * 20 + 10, y: 2 }));
    const poses = ["Run_Gun", "Run_Gun", "Idle1_Base", "Run", "Idle_Base"].map((clip, i) =>
      ({ clip, time: [1, 1, 6.95, .35, .75][i], cycle: 0, motionStart: 3400 }));
    const gestureFrame = t => audio.render({ ...base, units: gestureUnits, tick: t, cues: [] },
      t, 1, true, seq, t, undefined, id => poses[id - 1]);
    const playing = () => [...audio.voices].map(v => v.sound.owner).sort();
    gestureFrame(3539);
    for (const p of poses.slice(0, 2))
      Object.assign(p, {clip: "Sheath_Gun_Run_anm", motionStart: 3540, time: 0});
    for (const p of poses.slice(2)) p.time += .05;
    gestureFrame(3540);
    const gestures = [playing()];
    const cut = [];
    for (const voice of audio.voices) {
      const stop = voice.source.stop.bind(voice.source);
      voice.source.stop = at => { cut.push(voice.sound.owner); stop(at); };
    }
    poses[0].clip = "Sheath_Gun_Idle_anm";
    poses[1].clip = "Attack1_Gun_Start_anm";
    gestureUnits[2].hp = 0;
    poses[3].clip = "Attack1";
    gestureUnits[4].frozenPose = {};
    gestureFrame(3541);
    gestures.push(playing());
    poses[0].clip = "Run_Gun";
    gestureFrame(3542);
    gestures.push(playing(), cut.slice().sort());
    audio.dispose();
    return {
      defense, gestures,
      preloaded, finished, admitted, swapped, evolution, trap,
      solar, ward, barrel, queen, blades, sword, deployments, interruptionFades, lateEntrances, births, pantheon, arrival,
      one,
      crowd,
      pair,
      lanes,
      nextStroke,
      impact,
      missiles,
      layers,
      interrupted, seek, replaced, refresh, legacySeek, tidalHits, tidalDrops, tidalWaves, emptyWaveShots, tidalLate, apex, pulseBags, horizon, bolts, pools,
      replay,
      stasisGain, deathGains,
    };
  });
  await checkAirAudio(page);
  const swings = await page.evaluate(async () => {
    const kinds = ["anivia", "belveth", "sona", "tryndamere", "voidfish_ranged",
      "voidfish_ranged_army", "voidfish_ranged_single"];
    const plays = [];
    const audio = new battle.BattleAudio(0, e => {
      if (e.action === "play") plays.push([e.sound.key, e.shown]);
    });
    const base = { units: [], areas: [], shots: [], hand: [], spells: [], map: { width: 100 } };
    audio.prepare(base, kinds);
    while (audio.preparing) await new Promise(r => setTimeout(r, 5));
    audio.render({ ...base, tick: 0, cues: [] }, 0, 1, true, 0);
    function trial(kind, forecast, change, revised, cancel = false) {
      audio.reset(0);
      plays.length = 0;
      let seq = 0;
      for (let shown = 20; shown <= 38; shown += .5) {
        const tick = Math.floor(shown), cues = [];
        const start = cancel && tick >= change ? change : 20;
        const release = tick >= change ? revised : forecast;
        if (cancel && shown === change)
          cues.push({ tick, seq: ++seq, fact: { kind: "attackCancelled", data: { id: 7, start: 20 } } });
        if (shown === start)
          cues.push({ tick, seq: ++seq, fact: { kind: "attackStarted", data: [7, 9] },
            sounds: [{ kind, owner: 7, key: start, team: 0, phase: "windup", release,
              position: { x: 50, y: 0 } }] });
        const units = [{ id: 7, kind, team: 0, attack: { start, release } }];
        audio.render({ ...base, units, tick, cues }, shown, 1, true, seq);
      }
      return plays.slice();
    }
    const times = kinds.map(kind => [trial(kind, 32, 22, 35), trial(kind, 32, 22, 30)]);
    const caught = trial("sona", 32, 25, 26);
    const heard = trial("tryndamere", 26, 22, 35);
    const restart = trial("voidfish_ranged", 32, 24, 35, true);
    audio.dispose();
    return { times, caught, heard, restart };
  });
  assert.deepEqual(swings.times, [1.5, 0, 2, 8, 2, 2, 2].map(lead =>
    [[[20, 35 - lead]], [[20, 30 - lead]]]));
  assert.deepEqual(swings.caught, [[20, 25]]);
  assert.deepEqual(swings.heard, [[20, 20]]);
  assert.deepEqual(swings.restart, [[24, 33]]);
  const trap = result.trap;
  assert.deepEqual(trap.plays.map(([phase]) => phase), ["stealth:exit", "active:impact", "stealth:exit", "death"]);
  assert.equal(new Set(trap.plays.slice(0, 3).map(([, clip]) => clip)).size, 3);
  assert.equal(new Set(trap.starts.slice(0, 3).map(([, clip]) => clip)).size, 3);
  assert.deepEqual(trap.starts.map(([id, , offset]) => [id, offset]),
    [[81, 0], [82, 0], [83, 0], [82, .1], [83, .1]]);
  assert.deepEqual(trap.starts.slice(3).map(t => t[1]), trap.starts.slice(1, 3).map(t => t[1]));
  assert.deepEqual(trap.ends, [[81, 3206], [82, 3208], [83, 3208]]);
  assert.deepEqual(result.evolution.onsets, [
    ["engine:sustain", 3000, 0], ["fold:sustain", 3140, 0],
    ["wake:sustain", 3155, .25], ["engine:sustain", 3175, 0],
  ]);
  const attacks = result.evolution.sounds.filter(([name]) => name === "attack_swing");
  assert.deepEqual(attacks.map(([, t]) => t), [3022, 3040, 3062, 3080, 3102, 3120]);
  for (const side of [0, 1])
    assert.equal(new Set(attacks.filter((_, i) => i % 2 === side).map(a => a[2])).size, 3);
  assert.deepEqual(result.evolution.sounds.at(-1).slice(0, 2), ["death", 3181.2]);
  assert.deepEqual(result.preloaded, [false, true, true, false, true, true, false, true, true]);
  const scale = 240 / 1350, launch = .8, plant = 1;
  const dive = 1.15, slam = 1.55, shock = slam + .74;
  const indicator = 0;
  assert.deepEqual(result.arrival.before, []);
  const close = (a, b, tolerance = 1e-6) => assert(Math.abs(a - b) < tolerance, a + " vs " + b);
  for (const [side, sign] of [1, -1].entries()) {
    close(result.arrival.midway[side], 640 + sign * (3350 / 2) * scale);
    const checkLayers = (list, expected) => {
      const actual = list.filter(([id]) => id === 50 + side);
      assert.deepEqual(actual.map(row => row[1]), expected.map(row => row[0]));
      for (const [i, [, when, behind, shown]] of expected.entries()) {
        close(actual[i][2], 2450 + when * 20);
        close(actual[i][3], 640 + sign * behind);
        close(actual[i][4], shown - when);
      }
    };
    const shockBehind = 79.7327615; // Projection of the -450 offset on the terminal tangent.
    checkLayers(result.arrival.warning, [["arrival:indicator", indicator, 240, 0]]);
    checkLayers(result.arrival.start, [
      ["arrival:indicator", indicator, 240, 0],
      ["arrival_spear:flight", launch, 3350 * scale, launch], ["arrival_spear:impact", plant, 0, plant],
      ["arrival:dive", dive, 240 + 2000 * scale, dive], ["arrival:impact", slam, 240, slam],
      ["arrival:slide", slam, 240, slam],
      ["arrival:shock", shock, shockBehind, 2.3],
    ]);
    checkLayers(result.arrival.seek, [
      ["arrival:indicator", indicator, 240, 1.05],
      ["arrival_spear:flight", launch, 0, 1.05], ["arrival_spear:impact", plant, 0, 1.05],
    ]);
    checkLayers(result.arrival.afterFade, [
      ["arrival:indicator", indicator, 240, slam],
      ["arrival_spear:impact", plant, 0, slam], ["arrival:dive", dive, 240, slam],
      ["arrival:impact", slam, 240, slam], ["arrival:slide", slam, 240, slam],
    ]);
    checkLayers(result.arrival.tail, [["arrival:shock", shock, shockBehind, 5.6]]);
  }
  assert.deepEqual(result.arrival.expired, []);
  const played = name => result.pantheon.filter(([event]) => event === name);
  const bags = rows => {
    for (let i = 0; i < rows.length; i += 3)
      assert.equal(new Set(rows.slice(i, i + 3).map(r => r[2])).size, 3);
  };
  for (const name of ["attack_swing", "attack_hit"]) {
    assert.equal(played(name).length, 12);
    for (const segment of [0, 1, 2])
      bags(played(name).filter(([, i]) => [0, 1, 2, 1][i % 4] === segment));
  }
  for (const name of ["resource_full", "death", "death:voice"]) assert.equal(played(name).length, 1);
  for (const action of ["spear_tap", "spear_tap_empowered"]) {
    const casts = played(action + ":start"), hits = played(action + ":hit");
    assert.equal(casts.length, 3);
    bags(casts);
    assert.deepEqual(hits.map(r => r[3]), [20, 80, 20, 80, 20, 80]);
    if (action === "spear_tap") bags(hits);
    else assert(hits.every((r, i) => r[4] === -1 && (!i || r[2] !== hits[i - 1][2])));
  }
  assert.equal(result.finished, 24);
  assert.deepEqual(result.admitted, Array.from({ length: 25 }, (_, i) => 2000 + i));
  assert(result.swapped.includes(2024) && !result.swapped.includes(2000));
  assert.deepEqual(
    [result.one.plays, result.crowd.plays, result.pair.plays],
    [1, 1, 2],
  );
  assert(result.one.peak > 0.001);
  assert(
    Math.abs(result.crowd.peak / result.one.peak - 1) < 0.03,
    JSON.stringify(result),
  );
  // Independent starts can straddle an audio quantum and sum below the coherent peak.
  assert(
    result.pair.peak > 0 && result.pair.peak <= result.one.peak * 1.03,
    JSON.stringify(result),
  );
  assert.deepEqual(result.solar, [
    ["shield:cast", "play", 0], ["shield:cast", "play", 0],
    ["shield:cast", "drop", "late"], ["hit", "drop", "late"],
  ]);
  assert.deepEqual(result.blades, [[1, 2, 3], [2, 3]]);
  assert.deepEqual(result.queen, {
    remaining: [20, 30],
    clips: [[2200, "attack_swing"], [2200, "attack_swing"], [2200, "empowered_swing"],
      [2204, "attack_hit"], [2204, "empowered_hit"], [2210, "active:cast"],
      [2218, "death"], [2220, "death:voice"]],
  });
  assert.deepEqual(result.barrel, {
    stopped: [[30, true]], voices: [[70, "hurt"], [30, "death"], [30, "bounty:gain"]],
  });
  assert.deepEqual(result.ward, [
    ["death", "play", 0], ["bounty:gain", "play", 0],
    ["death", "play", 0], ["bounty:gain", "play", 0],
    ["death", "drop", "late"], ["bounty:gain", "drop", "late"],
  ]);
  assert.deepEqual(result.defense, [
    [3300,90,"effect_shield:block"], [3300,91,"effect_shield:block"],
    [3301,90,"effect_shield:end"], [3302,92,"hit"], [3305,92,"hit"],
  ]);
  assert.deepEqual(result.sword, [
    ["deploy:voice", 0], ["death", 0], ["death:voice", 0],
    ["death", "late"], ["death:voice", "late"], ["form:refresh", 0.4],
    ["form:refresh", "late"], ["attack_hit", "late"],
  ]);
  assert.deepEqual(result.deployments, [
    ["jinx", "deploy:start", .0625],
    ["kayle", "deploy:start", .0625], ["kayle", "deploy:voice", 0],
    ["kayle_ranged", "deploy:start", .0625], ["kayle_ranged", "deploy:voice", 0],
    ["soul_tentacle", "deploy:start", .15], ["scarecrow", "deploy:start", .2],
    ["garen", "deploy:voice", 0], ["ashe", "deploy:voice", 0], ["garen", "deploy:voice", "late"],
    ["jax", "deploy:start", .0625], ["jax", "deploy:voice", 0], ["teemo", "deploy:start", .0625],
    ["azir", "deploy:start", .0625], ["azir", "deploy:voice", 0],
    ["samira", "deploy:start", .0625], ["samira", "deploy:voice", 0],
    ["jinx", "deploy:start", "late"],
  ]);
  assert.deepEqual(result.interruptionFades.sort(), [[1, "deploy:start", 150], [2, "deploy:start", 150]]);
  assert.deepEqual(result.lateEntrances, [[4, "deploy:start", 0], [5, "pre_deploy:start", .0625]]);
  assert.deepEqual(result.births, [[6, "spawn:start", 0], [7, "spawn:start", 0], [8, "spawn:start", "late"]]);
  assert.deepEqual(result.lanes, [0, 100]);
  assert.equal(result.nextStroke, 1);
  assert.deepEqual(result.impact, [
    ["spell:hit", 60],
    ["spell:strike", 60],
  ]);
  assert.equal(result.missiles, 2);
  assert.deepEqual(result.layers, [
    ["layerStart", 10],
    ["layerStart", 11],
    ["layerStart", 12],
    ["layerEnd", 10],
    ["layerEnd", 11],
    ["layerEnd", 12],
  ]);
  assert.equal(result.replay, 1);
  assert.deepEqual(result.stasisGain, { "stasis_target:sustain": -15, "stasis_target:resonance": -13 });
  assert.deepEqual(result.deathGains, [-4, 0]); // SFX bus restoration and independent VO.
  assert.deepEqual(result.interrupted, [10, 11]);
  assert.deepEqual(result.seek, [["stasis_target:sustain", 1.5], ["stasis_target:resonance", 1.45]]);
  assert(result.replaced);
  assert.deepEqual(result.refresh, [["layerEnd", "stasis_target:resonance", 56], ["layerStart", "stasis_target:resonance", 67]]);
  assert.deepEqual(result.legacySeek, [1.5, 1.5]);
  for (const list of [...result.bolts, result.pools.map(t => t.onset)]) {
    assert.equal(list.length, 6);
    for (let i = 0; i < 4; i++) assert.equal(new Set(list.slice(i, i + 3)).size, 3);
  }
  assert(result.pools.some(t => t.resume < t.start), "seek must cross a native loop boundary");
  for (const { start, resume, left } of result.pools) {
    assert(!left.includes(21) && left.includes(22) && left.length === 3);
    const head = start + 2.75;
    assert(Math.abs(resume - (head >= 225451 / 44100 ? head - (225451 - 24986) / 44100 : head)) < .0001);
  }
  const { casts, active, midpoint, ended } = result.horizon;
  assert.equal(casts.length, 6);
  assert.equal(new Set(casts.slice(0, 3)).size, 3);
  assert.equal(new Set(casts.slice(3)).size, 3);
  assert.notEqual(casts[2], casts[3]);
  assert.deepEqual(active, [[901, 902], [902], []]);
  assert(midpoint > .45 && midpoint < .8 && ended, JSON.stringify(result.horizon));
  for (const [index, clips] of result.pulseBags.entries()) {
    const count = index === 1 ? 2 : 3;
    assert.equal(clips.length, 6);
    for (let i = 0; i < clips.length; i += count)
      assert.equal(new Set(clips.slice(i, i + count)).size, count);
  }
  assert.deepEqual(result.tidalDrops, ["same-sound-limit"]);
  assert.equal(result.tidalHits.length, 5);
  assert.equal(new Set(result.tidalHits.slice(0, 3)).size, 3);
  assert.deepEqual(result.tidalHits.slice(3), result.tidalHits.slice(0, 2));
  assert.equal(result.tidalWaves.length, 3);
  assert.notEqual(result.tidalWaves[0], result.tidalWaves[1]);
  assert.equal(result.tidalWaves[2], result.tidalWaves[0]);
  assert.equal(result.emptyWaveShots, 0);
  assert.deepEqual(result.gestures, [[1, 2, 3, 4, 5], [1, 4], [4], [1, 2, 3, 5]]);
  assert.deepEqual(result.apex, [
    ["layerStart", "laser:release", 22, 384, 0.2],
    ["layerEnd", "laser:release", 22, 387, 0],
    ["play", "death", 9, 389.2, 0],
  ]);
  assert.deepEqual(result.tidalLate, [["layerStart", 357, 0.3], ["layerEnd", 379, 0]]);
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
}
