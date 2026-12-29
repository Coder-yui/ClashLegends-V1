import assert from "node:assert/strict";

// Called by audio-concurrency in its real AudioContext after the roster test.
export async function checkAirAudio(page) {
  const result = await page.evaluate(async () => {
    const base = { units: [], spells: [], shots: [], areas: [], hand: [], map: { width: 100 } };
    const events = [], gains = [];
    const player = new battle.BattleAudio(0, e => events.push(e));
    player.prepare(base, ["aurelionsol", "malzahar", "sona", "kayle", "kayle_ranged", "corki",
      "pix", "pix_single", "anivia", "anivia_egg", "nocturne", "voidling"], {
      anivia: "anivia.glacial-storm",
      aurelionsol: "aurelionsol.falling-star-the-skies-descend", malzahar: "malzahar.void-swarm",
    });
    while (player.preparing) await new Promise(resolve => setTimeout(resolve, 10));
    let seq = 0;
    const sound = (kind, phase, owner, key) => ({ kind, phase, owner, key, team: 0, position: { x: 50, y: 0 } });
    function step(tick, sounds = [], soundLayers = [], rate = 1, facts = []) {
      const cues = [...facts.map(fact => ({ seq: ++seq, tick, fact })),
        ...sounds.map(s => ({ seq: ++seq, tick, fact: { kind: "audioPhases" }, sounds: [s] }))];
      player.render({ ...base, tick, cues, soundLayers, presentation: { cursor: seq } }, tick, rate, true, seq);
    }
    const original = player.voice.bind(player);
    player.voice = (...args) => {
      const voice = original(...args);
      const param = voice.gain.gain;
      const schedule = [];
      gains.push([voice.sound.phase, schedule]);
      for (const method of ["setValueAtTime", "linearRampToValueAtTime"]) {
        const run = param[method].bind(param);
        param[method] = (value, when) => {
          schedule.push([value / args[1].gain, when]);
          return run(value, when);
        };
      }
      return voice;
    };
    const phases = phase => [...player.voices].filter(v => v.sound.phase === phase)
      .map(v => [v.sound.owner, v.sound.key]);
    const release = "continuous_attack:release";
    const dragon = (owner, key, phase = release) => sound("aurelionsol", phase, owner, key);
    const sustain = { ...dragon(7, 10, "continuous_attack:sustain"), loop: true };
    step(0);
    step(10, [dragon(7, 10), dragon(8, 10), dragon(7, 10, "continuous_attack:start"),
      sound("anivia", "release", 9, 10)], [sustain]);
    step(11, [dragon(7, 11)], [sustain]);
    step(12, [], [sustain], 2);
    const ramps = structuredClone(gains).filter(([, a]) => a.length);
    step(13, [dragon(7, 10, "continuous_attack:end")]);
    const beams = phases(release);
    const warning = "active_strong:start";
    const star = (owner, key, phase = warning) => ({ ...dragon(owner, key, phase), released: true });
    step(20, [star(71, 20), star(72, 20), dragon(7, 20, warning)]);
    step(29, [], [], 1, [{ kind: "died", data: 7 }]);
    const stars = [phases(warning)];
    step(30);
    stars.push(phases(warning));
    step(60, [star(71, 60, "active_strong:impact")]);
    stars.push(phases(warning));
    player.reset(seq);
    const releases = ["active:release", "active_big:release", "crescendo:release"];
    step(62, releases.map((p, i) => ({
      ...sound(i === 2 ? "sona" : "corki", p, 11 + i, 62), released: true, projectile: 91 + i,
    })));
    step(63, [], [], 1, [{ kind: "died", data: 11 }, { kind: "controlled", data: [12, "Freeze"] },
      { kind: "died", data: 13 }]);
    const flying = [...player.voices].map(v => v.sound.projectile);
    player.reset(seq);
    step(270, [], [sustain]);
    const restored = events.at(-1).offset;
    const source = [...player.layers.values()][0].voice.source;
    const loopSeconds = source.loopEnd - source.loopStart;
    player.reset(seq);
    events.length = 0;
    const swarm = [], deaths = [], aura = [], blades = [], bolts = [];
    for (let i = 0; i < 36; i++) {
      const key = 300 + i * 100;
      const heal = { ...sound("sona", "heal_aura:sustain", 7, key), loop: true };
      const minion = sound("voidling", "death", 30 + i, key);
      step(key, [{ ...sound("malzahar", "summon:start", 8, key), released: true }, minion,
        sound(i % 2 ? "kayle" : "kayle_ranged", "windup", 9, key),
        sound(i % 2 ? "pix" : "pix_single", "release", 10 + i, key)], [heal]);
      const ids = kind => events.filter(t => t.action === "play" && t.sound.kind === kind).map(t => t.clip);
      swarm.push(ids("malzahar"));
      deaths.push(ids("voidling"));
      blades.push(...ids("kayle"), ...ids("kayle_ranged"));
      bolts.push(...ids("pix"), ...ids("pix_single"));
      step(key + 1, [], [heal], 1, [{ kind: "died", data: 8 }]);
      if (phases("summon:start").length !== 3) throw Error("Released swarm lost a layer");
      player.reset(seq);
      step(key + 14, [], [heal]);
      aura.push(events.filter(t => t.action === "layerStart").map(t => [t.clip, t.offset]));
      step(key + 60);
      player.reset(seq);
      events.length = 0;
    }
    const spawn = { ...sound("nocturne", "spawn", 81, 4000), deploy: true, group: 81 };
    step(4000, [spawn]);
    const spec = events.find(e => e.action === "play" && e.sound.kind === "nocturne")?.selection.spec;
    // A released storm has two synchronized area layers. The caster can
    // change form or die without moving or stopping either one.
    player.reset(seq);
    events.length = 0;
    const wind = "frost_storm:zone_";
    const zone = part => sound("anivia", wind + part, 51, 4100);
    const egg = { ...sound("anivia_egg", "revival:sustain", 8, 4110), loop: false };
    const area = { id: 51, position: { x: 50, y: 0 },
      audio: [{ kind: "anivia", team: "Blue", owner: 51 }, wind + "sustain", 4100] };
    base.areas.push(area);
    step(4100);
    step(4110, [], [egg]);
    step(4119, [], [], 1, [{ kind: "died", data: 8 }]);
    step(4130, [zone("full")]);
    step(4137);
    step(4138);
    const pitch = [...player.voices].find(v => v.sound.phase === wind + "full")?.source.detune.value;
    base.areas.length = 0;
    step(4190, [zone("end")]);
    const phasesPlayed = () => events.filter(t => t.sound?.kind.startsWith("anivia") &&
      ["layerStart", "layerEnd", "play"].includes(t.action))
      .map(t => [t.action, t.sound.phase, t.shown, t.offset ?? null]);
    const storm = phasesPlayed();
    player.reset(seq);
    events.length = 0;
    base.areas.push(area);
    step(4160, [], [egg]);
    step(4170, [sound("anivia", "revival:hatch", 8, 4170)], [egg]);
    step(4179);
    player.reset(seq);
    step(4185);
    const resumed = phasesPlayed();
    player.dispose();
    // Feed two different channels through the production route. A regular
    // stereo panner sums them on the near side, clipping this edge case.
    const stereo = [];
    for (const x of [0, 50, 100]) {
      const context = new OfflineAudioContext(2, 1024, 48000);
      const buffer = context.createBuffer(2, 1024, 48000);
      buffer.getChannelData(0).fill(.875);
      buffer.getChannelData(1).fill(.75);
      player.mixer = { context, effects: context.destination };
      const v = original({ ...spawn, position: { x, y: 0 } }, { buffer, gain: 1, detune: 0 },
        100, 1, undefined, spec?.stereo_balance);
      v.source.start();
      const out = await context.startRendering();
      stereo.push([out.getChannelData(0)[500], out.getChannelData(1)[500]]);
    }
    return { storm, resumed, pitch, beams, stars, ramps, swarm, deaths, aura, blades, bolts, flying, restored, loopSeconds, stereo };
  });
  assert.equal(result.pitch, 200);
  assert.deepEqual(result.storm, [
    ["layerStart", "frost_storm:zone_sustain", 4100, 0],
    ["layerStart", "frost_storm:zone_start", 4100, 0],
    ["layerStart", "revival:sustain", 4110, 0],
    ["layerEnd", "revival:sustain", 4119, null],
    ["play", "frost_storm:zone_full", 4138, 0],
    ["layerEnd", "frost_storm:zone_sustain", 4190, null],
    ["layerEnd", "frost_storm:zone_start", 4190, null],
    ["play", "frost_storm:zone_end", 4190, 0],
  ]);
  assert.deepEqual(result.resumed, [
    ["layerStart", "revival:sustain", 4160, 2.5],
    ["layerStart", "frost_storm:zone_sustain", 4160, 3],
    ["layerStart", "frost_storm:zone_start", 4160, 3],
    ["play", "revival:hatch", 4170, 0],
    ["layerEnd", "revival:sustain", 4179, null],
    ["layerStart", "frost_storm:zone_sustain", 4185, 4.25],
  ]);
  assert.deepEqual(result.beams, [[8, 10], [7, 11]]);
  assert.deepEqual(result.stars, [[], [[71, 20], [72, 20]], [[72, 20]]]);
  const close = (a, b) => assert(Math.abs(a - b) < 0.00001, a + " vs " + b);
  const far = Math.tan((1 - .65) * Math.PI / 4);
  const expected = [[.875, .75 * far], [.875, .75], [.875 * far, .75]];
  result.stereo.forEach((stereo, i) => stereo.forEach((v, j) => close(v, expected[i][j])));
  assert.deepEqual(result.flying, [91, 92, 93]);
  const period = (247916 - 44100) / 44100;
  close(result.loopSeconds, period);
  close(result.restored, 13 - 2 * period);
  const ramps = Object.fromEntries(result.ramps);
  const intro = ramps["continuous_attack:start"];
  close(intro[0][0], 10 ** (-15 / 20));
  close(intro[1][1] - intro[0][1], 1);
  close(intro[3][1] - intro[2][1], .45);
  const beam = ramps["continuous_attack:sustain"];
  close(beam[8][0], 1 - Math.SQRT1_2);
  close(beam[17][0], 1 - Math.SQRT1_2);
  close(beam.at(-1)[1] - beam[17][1], .05);
  const ice = ramps.release;
  close(ice[1][1] - ice[0][1], .1);
  close(ice.at(-1)[0], 1);
  for (const bag of [result.blades, result.bolts]) {
    assert.equal(bag.length, 36);
    for (let i = 0; i < bag.length; i += 3) assert.equal(new Set(bag.slice(i, i + 3)).size, 3);
  }
  for (const [draws, count] of [[result.swarm, 3], [result.deaths, 2]]) {
    for (let i = 0; i < draws.length; i++) {
      assert.equal(draws[i].length, count);
      if (i) for (const layer of [0, 1]) assert.notEqual(draws[i][layer], draws[i - 1][layer]);
    }
    assert(new Set(draws.map(row => row.join("/"))).size > 3);
  }
  assert.equal(new Set(result.aura.map(pair => pair[0][0])).size, 3);
  for (const [i, pair] of result.aura.entries()) {
    assert.deepEqual(pair, [[pair[0][0], 0], [pair[0][0], .7]]);
    if (i) assert.notEqual(pair[0][0], result.aura[i - 1][0][0]);
  }
}
