// Render the genuine seat streams written by export_card_spell_stages.
import assert from "node:assert/strict";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import art from "../src/model-art-scales.json" with { type: "json" };
import catalog from "../../content/catalog.json" with { type: "json" };
import banks from "../src/battle-audio-banks.json" with { type: "json" };

const [frames, output] = process.argv.slice(2);
assert(
  frames && output,
  "Pass the exported frame directory and an output directory",
);
const web = fileURLToPath(new URL("../", import.meta.url));
await mkdir(output, { recursive: true });
const bundle = await build({
  entryPoints: [join(web, "tests/spell-scene.js")],
  bundle: true,
  write: false,
});
const browser = await chromium.launch({
  channel: "chrome",
  args: [
    "--autoplay-policy=no-user-gesture-required",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
  ],
});
const errors = [];
const covered = new Map();
const mobile = !!process.env.SPELL_MOBILE;
function check(result) {
  const { key, seat, spell, tracks, traces, recovery } = result;
  const enemy = (spell.team === "Red" ? 1 : 0) !== seat;
  function has(name) {
    assert(tracks[key + "/" + name], key + " missing visible " + name);
    return tracks[key + "/" + name];
  }
  if (key === "airdrop_bear" || key === "void_summoning") {
    assert(result.childTraces.some(t => t.phase === "hit" && t.action === "play"), key + " needs an audible attack");
    assert(!tracks["tibbers/hit"] && !tracks["voidfish/melee_hit"]);
    for (const [name, track] of Object.entries(tracks)) {
      const a = name === "voidfish_ranged/spawn" || name === "voidfish/idle_teeth" ? art.voidfish :
        /^airdrop_bear\/(body|arm|hand|leg|foot|swipe1|swipe2)$/.test(name) ? art.tibbers : undefined;
      if (a) assert(track.axes.every(v => Math.abs(v - a * 40) < 1e-5), name + " art scale " + track.axes);
    }
  }
  if (key === "airdrop_bear") {
    assert.equal(has("impact").first, spell.impact + 1);
    assert.equal(has("impact").scale, spell.radius / 250);
    assert.equal(has("impact").maxInstances, 1);
    assert.equal(has("impact").layers.length, 14);
    assert.deepEqual(result.bearAudit.rays.map(({name, pass, blend, count}) => [name, pass, blend, count]), [
      ["Temp_Ray_ALPHA", 49, 1, 2], ["Temp_Ray", 50, 4, 2],
      ["Temp_Ray3", 50, 4, 2], ["Temp_Ray2", 51, 4, 6],
    ]);
    assert.equal(Object.keys(result.bearAudit.swipes).length, 2);
    for (const { system, hand, nextHand, handY, nextHandY, arcs } of Object.values(result.bearAudit.swipes)) {
      assert.equal(arcs.length, 3, system);
      for (const { front, from, to, fromY, toY } of arcs) {
        assert.ok(front > 0, system + " behind its caster");
        assert.ok((to - from) * (nextHand - hand) > 0, system + " runs against the paw");
        assert.ok((toY - fromY) * (nextHandY - handY) > 0, system + " reversed vertical sweep");
      }
    }
    assert.equal(Object.keys(result.bearAudit.sockets).length, spell.enhanced ? 10 : 0);
    const hit = traces.find(t => t.phase === "spell:impact");
    assert.deepEqual(hit.position, spell.position);
    assert.deepEqual(traces.map(t => [t.phase, t.tick]), [["spell:cast", 25], ["spell:impact", 35],
      ...(spell.enhanced ? [["spell:enraged", 35]] : [])]);
    const aura = result.childTraces.filter(t => t.phase === "burning_aura:sustain");
    assert.deepEqual(aura.map(t => [t.action, t.shown]), spell.enhanced ?
      [["layerStart", 35], ["layerEnd", 60], ["layerStart", 81], ["layerEnd", 280]] : []);
    if (spell.enhanced) {
      assert.equal(aura[0].clip, aura[2].clip);
      assert.equal(aura[2].offset, 2.3);
      for (const part of ["arm", "hand", "foot", "leg"]) assert.equal(has(part).maxInstances, 2);
      assert.equal(has("aura").scale, spell.skillRadius / 280);
      assert(has("swipe1") && has("swipe2"));
    }
  }
  const variants = {
    heal: ["warning", "warning_red"],
    corrosion: ["area", "area_red"],
    stasis: ["native/warning", "native/warning_red"],
    medium_lightning: ["warning", "warning_enemy"],
    mega_inferno_bomb: ["warning_ally", "warning_enemy"],
    event_horizon: ["cage", "cage_red"],
    solar_flare: ["warning", "warning_red"],
    stellar_convergence: ["zone", "zone_red"],
  };
  if (variants[key]) {
    const names = variants[key];
    has(names[Number(enemy)]);
    assert(
      !tracks[key + "/" + names[Number(!enemy)]],
      key + " leaked the other perspective",
    );
  }
  if (key === "heal") {
    const warning = has(enemy ? "warning_red" : "warning");
    const impact = has(enemy ? "impact_red" : "impact");
    assert.equal(spell.impact - result.born, 50);
    assert.equal(warning.last, spell.impact - 1);
    assert(Math.abs(warning.scale * 550 - spell.radius) < 0.001);
    assert.equal(impact.scale, warning.scale);
    assert.equal(impact.first, spell.impact + 1);
    assert(!tracks[key + (enemy ? "/impact" : "/impact_red")]);
    assert.equal(impact.wingKeys, 38);
    if (enemy) assert.equal(impact.spiralCentered, true);
    assert(impact.wingMovement > 1, "Redemption wings stayed in their bind pose");
    const starts = traces.filter(t => t.action === "layerStart" || t.action === "play");
    assert.deepEqual(starts.map(t => [t.phase, t.tick - result.born]), [
      ["spell:warning", 0], ["spell:descent", 44], ["spell:impact", 50], ["spell:hit", 50],
    ]);
    for (const t of starts) {
      const db = t.phase === "spell:impact" ? -4 : -9;
      assert(Math.abs(20 * Math.log10(t.gain) - db) < 0.001, t.phase + " gain");
      if (t.phase === "spell:hit") assert(t.cents !== 0 && Math.abs(t.cents) <= 50);
      else assert.equal(t.cents, 0);
    }
  }
  if (key === "severing_bolt" || key === "pool_of_reflection") {
    const base = key === "severing_bolt" ? "warning" : "area";
    const bolt = key === "severing_bolt";
    assert(Math.abs(has(base).scale * (bolt ? 225 : 350) - spell.radius) < 0.001);
    if (enemy) assert(Math.abs(has(base + "_red").scale * (bolt ? 225 : 350) - spell.radius) < 0.001);
    if (bolt) {
      assert.equal(has("impact").first, spell.impact + 1);
      const hit = has(spell.enhanced ? "passive_hit" : "hit");
      assert.equal(hit.maxInstances, 1);
      assert.equal(hit.scale, 0.4);
      if (hit.towerSamples) {
        assert.deepEqual(hit.multiReceiverDifferences, {clear:0, nested:0});
        for (const [name, probe] of Object.entries(hit.occlusion)) {
          assert(probe.covered >= 20 && probe.leaks === 0, name + " " + JSON.stringify(probe));
        }
        assert(Math.abs(hit.hitElevations.princess_tower - hit.towerSamples[0].bodyY) < 0.001);
        assert(hit.towerSamples.some(s => s.visible > 50 && s.visible / s.surface > (spell.enhanced ? 0.5 : 0.01)),
          "Expected visible contact on the tower while the ground strike is playing");
      } else {
        assert.deepEqual(Object.keys(hit.hitElevations), [spell.enhanced ? "anivia" : "training_unit_dummy"]);
      }
      if (spell.enhanced) assert.equal(hit.layers.length, mobile ? 7 : 8);
      else assert.deepEqual(hit.layers, [0, 1, 2, 3, 4], "Normal QW must draw all five native hit emitters");
      assert(!tracks[key + (spell.enhanced ? "/hit" : "/passive_hit")]);
    } else {
      assert(has("area").last > spell.end);
      for (const part of ["shield", "break"]) {
        const { bodies, depthSamples } = has(part);
        assert(depthSamples.length >= 4 && depthSamples.every(s => s.clipped === 0), part + " clipped by flat ground");
        assert(depthSamples.some(s => s.occluded > 100), part + " ignores raised geometry");
        assert(bodies.melee_minion.factor > 0);
        assert(bodies[spell.enhanced ? "sion" : "pix_single"]);
        assert.equal(bodies.training_unit_dummy, undefined);
      }
    }
    assert.equal(!!tracks[key + "/" + base + "_red"], enemy);
  }
  if (key === "convergent_pulse") {
    assert(
      Math.abs(has("pulse").scale * 415 - (spell.enhanced ? 130 : 105)) <
        0.01,
    );
    const floor = has("pulse"), orb = has("ball");
    assert.deepEqual(floor.meshCheck.alphas, [0, 65, 105, 185, 255]);
    assert.deepEqual(orb.meshCheck.alphas, [0, 255]);
    const [x,y,z] = floor.meshCheck.position, [ox,oy,oz] = orb.meshCheck.position;
    assert.equal(x,ox);
    assert.equal(z,oz);
    assert(Math.abs(y / floor.scale - 30) < 1e-4);
    assert(Math.abs((oy-y) / floor.scale - 150) < 1e-4);
    assert(floor.layers.includes(1) && floor.layers.includes(2));
    assert(!orb.layers.includes(5) && !orb.layers.includes(6));
    const contacts = traces.filter((t) => t.phase === "spell:hit");
    assert.equal(contacts.filter((t) => t.action === "play").length, 1);
    assert.equal(
      contacts.filter((t) => t.reason === "shared-impact").length,
      Number(spell.enhanced),
    );
  }
  const carrier = {
    explosive_cask: "flight",
    stasis: "native/flight",
    mega_inferno_bomb: "missile",
    tidal_wave: "wave",
  }[key];
  if (carrier)
    assert(has(carrier).last > spell.end, key + " lost its residual particles");
  if (key === "mega_inferno_bomb") {
    const warning = has(enemy ? "warning_enemy" : "warning_ally");
    const flight = has("missile"), impact = has("impact");
    assert.equal(warning.layers.length, 6);
    assert.equal(warning.last, spell.impact - 1);
    assert.equal(impact.first, spell.impact + 1);
    assert.equal(flight.layers.length, mobile ? 14 : 15);
    assert.equal(impact.layers.length, mobile ? 25 : 28);
    assert.deepEqual(warning.axes, impact.axes);
    assert.deepEqual(warning.axes, flight.axes);
    assert(Math.abs(warning.scale * 525 - spell.radius) < 1e-5);
    const [outer, inner] = warning.ringScales;
    assert(Math.abs(outer * warning.scale * 525 - spell.radius) < 0.001);
    assert(Math.abs(inner * warning.scale * 250 - spell.innerRadius) < 0.001);
    assert.equal(spell.innerRadius, spell.radius / 2);
    assert.deepEqual(traces.map(t => [t.action, t.phase, t.tick]), [
      ["layerStart", "spell:flight", result.born], ["play", "spell:cast", result.born],
      ["layerEnd", "spell:flight", spell.impact], ["play", "spell:strike", spell.impact],
    ]);
  }
  if (key === "tidal_wave") {
    const wave = has("wave");
    assert.deepEqual(recovery.filter(id => id.startsWith("tidal_wave/")), ["tidal_wave/wave"]);
    assert.equal(wave.scale * 500, spell.waveWidth);
    assert.equal(wave.meshAlpha.WaterBlend.length, 22);
    assert.deepEqual(wave.meshAlpha.frontWaveSoftFill, [0, 255]);
    for (const [part, tick, count] of [["splash", spell.impact, 5], ["splash_end", spell.end, 2]]) {
      const burst = has(part);
      assert.equal(burst.first, tick + 1);
      assert.equal(burst.layers.length, count);
      assert.equal(burst.maxInstances, 1);
    }
  }
  if (key === "explosive_cask") {
    const scale = spell.radius / 350;
    for (const axis of has("hit").axes) assert(Math.abs(axis - 0.4) < 1e-6);
    for (const part of ["flight", "native_end"])
      for (const axis of has(part).axes) assert(Math.abs(axis - scale) < 1e-6);
  }
  if (key === "explosive_cask" && !spell.enhanced) {
    assert.equal(has("flight").maxInstances, 2);
    assert.equal(traces.filter((t) => t.phase === "spell:strike").length, 2);
  }
  if (key === "void_summoning") {
    const eggs = tracks["voidfish_ranged/spawn"];
    assert.equal(eggs.layers.length, 14);
    assert.equal(eggs.maxInstances, spell.enhanced ? 2 : 1);
    const births = Object.values(result.fishBirths);
    assert.equal(births.length, spell.enhanced ? 11 : 10);
    assert(births.every(b => b.maxError < 0.001));
    assert(births.filter(b => b.centerY !== undefined).every(b => Math.abs(b.centerY - b.modelCenterY) < 0.001));
    assert.equal(births[0].depth.clipped, 0);
    assert(births[0].depth.occluded > 100);
    assert.equal(tracks.void_summoning.layers.length, 20);
    assert(Math.abs(tracks.void_summoning.scale * 400 - spell.radius) < 0.001);
  }
  if (key === "stellar_convergence") {
    const core = has(enemy ? "core_red" : "core");
    const field = has(enemy ? "zone_red" : "zone");
    assert(field.last > spell.end && field.last < spell.end + 40);
    assert(core.layers.includes(0) && core.layers.includes(13), "both native core rings must draw");
    for (const scale of core.axes) assert(Math.abs(scale * 120 - spell.innerRadius) < 0.01);
    for (const scale of has(enemy ? "zone_red" : "zone").axes)
      assert(Math.abs(scale * 275 - spell.radius) < 0.01);
  }
  if (key === "event_horizon") {
    assert.deepEqual(traces.filter(t => t.phase === "spell:hit").map(t => t.tick), [spell.impact]);
    const suffix = enemy ? "_red" : "";
    const before = has("warning" + suffix).ring, after = has("cage" + suffix).ring;
    for (const axis of ["x", "y", "z"]) assert(Math.abs(before[axis] - after[axis]) < 0.01);
    for (const ring of [before, after]) assert(Math.abs(ring.radius - spell.radius * 348 / 390) < 1);
    const warning = has("warning" + suffix), cage = has("cage" + suffix);
    assert(warning.ringAtRise > 0 && cage.ringAtRise > 0, "Veigar lost a ground ring during the handoff");
    assert.equal(warning.lastRingTick, result.born + 20);
    assert.equal(cage.risingPillars, 5);
    assert.equal(warning.orderedTail, true);
    assert.equal(!!tracks[key + "/meteor" + suffix], spell.enhanced);
    assert.equal(!!tracks[key + "/impact" + suffix], spell.enhanced);
    for (const name of ["warning", "cage"]) {
      for (const scale of has(name + suffix).axes)
        assert(Math.abs(scale * 390 - spell.radius) < 0.01);
    }
    if (spell.enhanced) {
      assert.deepEqual(has("meteor" + suffix).markerAxes, [1, 1, 1]);
      for (const name of ["meteor", "impact"]) {
        for (const scale of has(name + suffix).axes)
          assert(Math.abs(scale * 225 - spell.skillRadius) < 0.01);
      }
    }
    assert(has("warning" + suffix).last > spell.impact);
    assert(has("cage" + suffix).last > spell.end);
  }
  if (key === "stasis") {
    const suffix = enemy ? "_red" : "";
    const warning = has("native/warning" + suffix), landing = has("native/landing" + suffix);
    assert.equal(warning.last, spell.impact - 1);
    assert(landing.first > result.born && landing.first < spell.impact);
    if (!mobile) {
      assert.equal(landing.firstDistortion, spell.impact + 1);
      assert(landing.lastDistortion <= spell.impact + 9);
      assert(landing.distortionOrder > has("native/impact").distortionOrder);
    }
    assert.deepEqual(landing.axes, warning.axes);
    assert(Math.abs(350 * has("native/impact").scale - spell.radius) < 0.001);
    assert(Math.abs(350 * warning.scale - spell.radius) < 0.001);
    assert.equal(landing.layers.length, mobile ? 6 : 7);
    assert.equal(has("native/impact").layers.length, mobile ? 9 : 10);
    assert.equal(has("native/flight").layers.length, 7);
    assert(!tracks[key + "/native/landing" + (enemy ? "" : "_red")]);
    assert(result.flightFade.every(d => Math.abs(d - 0.5) < 0.00001));
    for (const [owner, target] of Object.entries(result.stasisTargets)) {
      const end = spell.impact + (spell.enhanced && target.team === Number(spell.team === "Red") ? 40 : 60);
      assert.equal(target.last, end - 1);
      assert.deepEqual(traces.filter(t => t.owner === Number(owner) && t.phase === "stasis_target:sustain")
        .map(t => [t.action, t.tick]), [["layerStart", spell.impact], ["layerEnd", end]]);
      assert.deepEqual(traces.filter(t => t.owner === Number(owner) && t.phase === "stasis_target:resonance")
        .map(t => [t.action, t.tick, t.offset]), [
        ["layerStart", Math.max(end - 49, spell.impact), Math.max(0, 49 - (end - spell.impact)) / 20],
        ["layerEnd", end, undefined],
      ]);
    }
    assert.deepEqual(traces.filter(t => t.phase.startsWith("spell:")).map(t => [t.action, t.phase, t.tick]), [
      ["layerStart", "spell:flight", result.born], ["play", "spell:cast", result.born],
      ["play", "spell:landing", spell.impact - Math.min(12, Math.round((spell.impact - result.born) * 0.6))],
      ["layerEnd", "spell:flight", spell.impact], ["play", "spell:strike", spell.impact],
    ]);
  }
  if (key === "solar_flare") {
    assert.deepEqual(traces.filter(t => t.phase === "spell:warning").map(t => t.tick), [result.born + 5]);
    const warning = has(enemy ? "warning_red" : "warning"), impact = has("impact");
    assert.deepEqual(impact.axes, warning.axes);
    for (const [i, scale] of warning.ringScales.entries())
      assert(Math.abs(scale * (i < 2 ? 300 : 120) - (i < 2 ? spell.radius : spell.innerRadius)) < 0.01);
    const alpha = impact.meshAlpha;
    assert.deepEqual(alpha.EnergyRing_Out, [0, 255]);
    assert.deepEqual(alpha.EnergyRing_Out1, [0, 255]);
    assert.deepEqual(alpha.Smoke_After, [0, 76, 127, 153, 229, 255]);
    assert.deepEqual(alpha.Temp_Mesh, [0, 76, 82, 174, 255]);
    for (const name of ["mark", "consume"])
      assert.equal(!!tracks[key + "/" + name], spell.enhanced);
    if (spell.enhanced) {
      assert.equal(has("mark").maxInstances, 2);
      assert.equal(has("consume").maxInstances, 1);
      assert.equal(traces.filter(t => t.action === "play" && t.phase === "spell:sunlight").length, 1);
    }
  }
  if (key === "final_spark") {
    assert.deepEqual(traces.filter(t => t.action === "play").map(t => [t.phase, t.tick]), [["spell:cast", result.born]]);
    const [width, , length] = has("beam").axes;
    assert(Math.abs(width * 165 - spell.waveWidth) < 0.01);
    assert(Math.abs(length * 3410 - spell.range) < 0.01);
  }
  if (key === "lightning") {
    assert.equal(traces.filter(t => t.phase === "spell:strike").length, 2);
    const hit = tracks["lightning_spells/electrocute"].hitElevations;
    assert.equal(hit.training_unit_dummy, 0);
    assert.equal(hit.anivia, 90, "Lightning uses the airborne ground reference");
  }
  if (key === "zap") {
    const strikes = traces.filter(t => t.phase === "spell:strike").map(t => t.tick);
    assert.deepEqual(strikes, spell.enhanced ? [spell.impact, spell.impact + 20] : [spell.impact]);
    assert.equal(tracks["lightning_spells/stormsurge"].layers.length, 17);
  }
  if (key === "corrosion") {
    const area = has(enemy ? "area_red" : "area");
    assert.deepEqual(recovery, ["corrosion/" + (enemy ? "area_red" : "area")]);
    assert(area.tailLayers.includes("Embers2"));
    assert(area.tailLayers.every(name => name.startsWith("Embers")));
    assert(area.last > spell.end && area.last < spell.end + 25);
  }
  if (key === "solar_flare" || key === "stellar_convergence") {
    assert.equal(
      traces.some(
        (t) =>
          t.phase ===
          (key === "solar_flare" ? "spell:sunlight" : "spell:execute"),
      ),
      spell.enhanced,
    );
  }
  if (key === "medium_lightning") {
    assert.equal(recovery.filter(id => id === "medium_lightning/disabled").length, 2);
    for (const name of ["disabled", "tower_hit", "tower_crack"]) assert.equal(has(name).maxInstances, 2);
    const shieldStarts = traces.filter(t => t.action === "layerStart" && t.phase === "lightning_shield:sustain");
    const shieldStops = traces.filter(t => t.action === "layerEnd" && t.phase === "lightning_shield:sustain");
    const shieldEnds = traces.filter(t => t.action === "play" && t.phase === "lightning_shield:end");
    assert.equal(new Set(shieldStarts.map(t => t.owner)).size, spell.enhanced ? 3 : 0);
    assert(shieldStarts.every(t => t.tick === spell.impact && t.offset === 0));
    const edges = ts => ts.map(t => [t.owner, t.tick]).sort((a,b) => a[0] - b[0]);
    assert.deepEqual(edges(shieldEnds), edges(shieldStops));
    assert.deepEqual(shieldEnds.map(t => t.tick).sort((a,b) => a-b), spell.enhanced ? [70,105,105] : []);
    assert.equal(!!tracks[key + "/shield"], spell.enhanced);
    assert.equal(recovery.filter(id => id === "medium_lightning/shield").length, spell.enhanced ? 3 : 0);
    if (spell.enhanced) {
      const shield = has("shield");
      assert.equal(shield.layers.length, 18);
      assert.equal(shield.maxInstances, 3);
      assert.equal(shield.depthSamples.length, 8);
      for (const sample of shield.depthSamples) {
        assert.equal(sample.clipped, 0, "Minion shield shell clipped at " + sample.tick);
        assert.equal(sample.full.clipped, 0, "Minion shield particles clipped at " + sample.tick);
        assert(sample.occluded > 100, "Raised geometry failed to occlude the shield");
      }
      assert.equal(shield.last, spell.impact + 59);
    }
    assert.equal(has("disabled").layers.length, 8);
    assert.equal(has("strike").layers.length, 16);
    assert.equal(has(enemy ? "warning_enemy" : "warning").layers.length, enemy ? 5 : 12);
    const panners = phase => traces.filter(t => t.phase === phase && t.action !== "layerEnd").map(t => t.pan).sort();
    const activation = panners("spell:tower_disable");
    assert.equal(new Set(activation).size, 2, "Each tower has its own activation sound");
    assert.deepEqual(activation, panners("spell:zone_sustain"));
    for (const phase of ["layerStart","layerEnd"])
      assert.equal(new Set(traces.filter(t => t.action === phase && t.phase === "spell:zone_sustain").map(t => t.owner)).size, 2);
  }
  if (key === "freeze") {
    const ice = has("iceborn");
    assert(recovery.includes("freeze/iceborn"));
    assert.deepEqual(ice.cloudAlpha, [0, 63, 127, 191, 255]);
    assert(ice.projectedReflection);
    assert.deepEqual(ice.layers.slice().sort((a,b) => a-b), Array.from({length:11}, (_, i) => i));
    assert(Math.abs(ice.scale * 300 - spell.radius) < 1e-5);
    assert.equal(ice.last, spell.impact + 59);
    assert.equal(!!tracks["freeze/trundle"], spell.enhanced);
    assert.equal(!!tracks["freeze/slow-rim"], spell.enhanced);
    if (spell.enhanced) {
      const rim = has("slow-rim");
      assert.deepEqual(rim.layers, [7, 10]);
      assert.equal(rim.last, spell.end - 1);
      const slow = has("trundle");
      assert.equal(slow.layers.length, 5);
      assert(Math.abs(slow.scale * 775 - spell.skillRadius) < 1e-5);
      assert.equal(slow.last, spell.end - 1);
    }
  }
  const ids = traces
    .filter((t) => t.action === "play")
    .map((t) => [t.seq, t.phase, t.owner].join("/"));
  assert.equal(new Set(ids).size, ids.length, key + " repeated an event");
  const suppressed = traces.filter((t) => t.action === "drop");
  if (key === "heal" || key === "convergent_pulse" || key === "stellar_convergence" || key === "medium_lightning") {
    assert(
      suppressed.every(
        (t) => t.phase === "spell:hit" && t.reason === "shared-impact",
      ),
    );
    assert.equal(
      traces.filter((t) => t.phase === "spell:hit" && t.action === "play")
        .length,
      1,
    );
  } else {
    assert.equal(suppressed.length, 0);
  }
}
try {
  for (const seat of [0, 1]) {
    const page = await browser.newPage(
      mobile
        ? {
            viewport: { width: 390, height: 844 },
            deviceScaleFactor: 2,
            isMobile: true,
            hasTouch: true,
          }
        : {},
    );
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (
        m.type() === "error" ||
        /资源载入失败|WebGLProgram|GL_INVALID/.test(m.text())
      )
        errors.push(m.text());
    });
    await page.route("http://spell.test/**", (r) => {
      const path = new URL(r.request().url()).pathname;
      if (path === "/")
        return r.fulfill({
          contentType: "text/html",
          body: '<script defer src="/app.js"></script>',
        });
      if (path === "/app.js")
        return r.fulfill({
          contentType: "text/javascript",
          body: bundle.outputFiles[0].text,
        });
      if (path.startsWith("/frames/"))
        return r.fulfill({
          path: join(resolve(frames), path.split("/").at(-1)),
        });
      if (path.startsWith("/play/"))
        return r.fulfill({ path: join(web, "public", path.slice(6)) });
      return r.abort();
    });
    await page.goto(
      "http://spell.test/?seat=" + seat + (mobile ? "&vfx=low" : ""),
    );
    for (const file of (await readdir(frames))
      .sort()
      .filter((f) => f.endsWith("-" + seat + ".jsonl"))) {
      const id = file.slice(0, -6);
      const record = !!process.env.SPELL_RECORD && (id.endsWith("-1-0") || id === "heal-1-1");
      const { picture, boltImages, video, ...result } = await page.evaluate(
        ([file, record, bench]) => window.runSpell(file, record, bench),
        [file, record, !!process.env.SPELL_BOLT_BENCH],
      );
      console.log(
        id,
        Object.keys(result.tracks).length,
        "systems",
        result.traces.length,
        "audio events",
      );
      await writeFile(
        join(output, id + ".json"),
        JSON.stringify(result, null, 2),
      );
      for (const [name, image] of Object.entries(boltImages ?? {}))
        await writeFile(join(output, id + "-" + name + ".png"), Buffer.from(image, "base64"));
      if (picture)
        await writeFile(
          join(output, id + ".png"),
          Buffer.from(picture, "base64"),
        );
      if (video)
        await writeFile(
          join(output, id + ".webm"),
          Buffer.from(video, "base64"),
        );
      check(result);
      covered.set(id, result.traces.filter(t => t.action === "play" || t.action === "layerStart"));
      assert(
        Object.keys(result.tracks).length,
        id + " needs a visible spell system",
      );
      assert(
        result.traces.some(
          (t) => t.action === "play" || t.action === "layerStart",
        ),
        id + " needs an audible phase",
      );
      if (record) assert(result.peak > 0.001, id + " silent recording");
    }
    await page.close();
  }
} finally {
  await browser.close();
}
assert.deepEqual(errors, []);
if (process.env.SPELL_FULL) {
  let phases = 0;
  for (const { id, type } of catalog.cards) {
    if (type !== "spell" || id === "mirror") continue;
    for (const team of [0, 1]) {
      const profile = banks.profiles[banks.variants[id + "/0/" + team]];
      const traces = [0, 1].flatMap(seat => {
        const name = [id, team, seat].join("-");
        assert(covered.has(name), "Missing spell scene " + name);
        return covered.get(name);
      });
      for (const [phase, { pool }] of Object.entries(profile.events)) {
        // Some cues require an enhanced cast, or an ally/enemy listening seat.
        const plays = traces.filter(t => t.phase === phase);
        if (team === 1) {
          assert(plays.length, id + " unobserved " + phase);
          phases++;
        }
        for (const play of plays) assert(pool.includes(play.clip), id + " wrong pool " + phase);
      }
    }
  }
  console.log(covered.size, "scenes,", phases, "spell audio phases verified");
}
