import { build } from "esbuild";
import { chromium } from "playwright-core";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const web = fileURLToPath(new URL("../", import.meta.url));
const [frames, out, seat = "0"] = process.argv.slice(2);
assert(
  frames && out,
  "Pass the workbench frame directory and output directory",
);
await mkdir(out, { recursive: true });
const structures = process.argv.includes("--structures");
const bundle = await build({
  entryPoints: [join(web, structures ? "tests/structure-effect-stages.js" : "tests/effect-stages-scene.js")],
  bundle: true,
  write: false,
  minify: true,
});
const browser = await chromium.launch({ channel: "chrome" });
const summons = process.argv.includes("--summons");
const mobile = process.argv.includes("--mobile");
const factions = process.argv.includes("--factions");
const encounters = process.argv.includes("--encounters");
const attacks = process.argv.includes("--attacks");
const swings = process.argv.includes("--swings");
const windups = process.argv.includes("--windups");
const derivatives = process.argv.includes("--derivatives");
const roster = windups || swings || summons || encounters || factions || attacks || derivatives || process.argv.includes("--roster");
const results = {},
  allErrors = [];
try {
  const files = (await readdir(frames))
    .filter((f) => f.endsWith(".jsonl"))
    .sort();
  for (let start = 0; start < files.length; start += 6) {
    const page = await browser.newPage(mobile ? {
      viewport: {width: 390, height: 844}, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    } : {});
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (
        m.type() === "error" ||
        /资源载入失败|WebGLProgram|GL_INVALID/.test(m.text())
      )
        errors.push(m.text().slice(0, 1000));
    });
    await page.route("http://audit.test/**", (r) => {
      const p = new URL(r.request().url()).pathname;
      if (p === "/")
        return r.fulfill({
          contentType: "text/html",
          body: '<script defer src="/app.js"></script>',
        });
      if (p === "/app.js")
        return r.fulfill({
          contentType: "text/javascript",
          body: bundle.outputFiles[0].text,
        });
      if (p.startsWith("/frames/"))
        return r.fulfill({ path: resolve(frames, p.split("/").at(-1)) });
      if (p.startsWith("/play/media/"))
        return r.fulfill({ path: join(web, "public", p.slice(6)) });
      return r.abort();
    });
    await page.goto("http://audit.test/?seat=" + seat + (mobile ? "&vfx=low" : "") + (roster ? "&roster=1" : "") +
      (factions ? "&factions=1" : "") + (attacks || swings ? "&attacks=1" : "") +
      (swings ? "&swings=1" : "") + (windups ? "&windups=1" : ""));
    if (structures) await page.locator("canvas").click(); // Unlock Web Audio for the nexus lifecycle.
    for (const f of files.slice(start, start + 6)) {
      const id = f.slice(0, -6);
      const result = await page.evaluate(
        (u) => window.replay(u),
        "/frames/" + f,
      );
      for (const [tick, data] of Object.entries(result.pictures))
        await writeFile(
          join(out, id + "-" + tick + ".png"),
          Buffer.from(data, "base64"),
        );
      delete result.pictures;
      result.errors.push(...errors.splice(0));
      results[id] = result;
      allErrors.push(...result.errors.map((e) => id + ": " + e));
    }
    await page.close();
  }
} finally {
  await browser.close();
}
await writeFile(
  join(out, "measurements.json"),
  JSON.stringify(results, null, 2),
);
const observed = new Set(
  Object.values(results).flatMap((r) => [
    ...Object.keys(r.tracks),
    ...Object.keys(r.composites),
  ]),
);
if (!structures && !roster) {
  for (const side of ["Blue", "Red"]) {
    const { tracks } = results["pantheon--" + side + "--0"];
    const own = Number(side === "Red") === Number(seat);
    const indicator = tracks[own ? "pantheon/indicator_blue" : "pantheon/indicator_red"];
    assert.deepEqual([indicator?.start, indicator?.first, indicator?.last], [0, 1, 43]);
    assert(!tracks[own ? "pantheon/indicator_red" : "pantheon/indicator_blue"]);
    assert(!tracks["pantheon/spear"] && !tracks["pantheon/idle_cape_screenspace"]);
    for (const [suffix, start] of [["", 80], ["_empowered", 110]]) {
      const strike = tracks["pantheon/tap" + suffix];
      const hit = tracks["pantheon/tap_hit" + suffix];
      assert.deepEqual([strike.start, strike.first, hit.start, hit.first], [start, start + 1, start + 5, start + 5]);
    }
  }
  const controls = results["kassadin--Blue--0"].tracks;
  for (const [name, start] of [["morgana/rooted", 25], ["garen/silence", 87]]) {
    const mark = controls[name];
    assert.deepEqual([mark?.start, mark?.first, mark?.last], [start, start + 1, start + 20], name);
  }
}
if (encounters) {
  for (const [kind, stages] of Object.entries({
    void_gate: ["void_gate/spawn", "void_gate/spit", "void_gate/death", "void_spawn/trail"],
    soul_tentacle: ["soul_tentacle/slam", "soul_tentacle/slam empty", "soul_tentacle/hit",
      "soul_tentacle/avatar", "soul_tentacle/base_active", "soul_tentacle/avatar death", "soul_tentacle/base_active death"],
    scarecrow: ["fiddlesticks/respawn_soul", "fiddlesticks/hand_sparks", "fiddlesticks/awaken", "fiddlesticks/awaken tail",
      "fiddlesticks/eye_flash", "fiddlesticks/drain_target", "fiddlesticks/drain_target moving",
      "fiddlesticks/drain_target late moving"], target_dummy: ["aftershock/native/AOE", "aftershock/native/Tar"],
    thorn_spitter: ["thorn_spitter/buff", "thorn_spitter/hit"],
    vine_lasher: ["thorn_spitter/buff", "vine_lasher/hit", "status/move_slow", "status/move_slow tail", "status/move_slow fading"],
  })) {
    const checks = results[kind + "--Red--0"].checks;
    for (const stage of stages) assert.ok(checks.includes("silent seek " + stage), kind + " missing " + stage);
  }
  assert.ok(results["soul_tentacle--Red--0"].checks.includes("fireLine only flashes once at activation"));
  for (const name of ["only buffed tentacle contacts flash", "tentacle flash at body center", "tentacle sparks follow the locked strip"])
    assert.ok(results["soul_tentacle--Red--0"].checks.includes(name), name);
  assert.ok(results["scarecrow--Red--0"].checks.includes("interpolated births fiddlesticks/hand_sparks"));
  for (const name of ["Void Burst plays only gate death and keeps two child voices", "only a living gate can spit",
      "Void Burst grants both children empowerment at birth", "Void empowerment owns only its Horn light and surface",
      "seeking gate death cannot revive the spit"])
    assert.ok(results["void_gate--Red--0"].checks.includes(name), name);
  assert.ok(results["void_spawn--Red--0"].checks.includes("paired spawns have separate trails and landing points"));
  for (const kind of ["thorn_spitter", "vine_lasher"])
    for (const name of ["one enhanced plant hit", "no ordinary plant hit", "plant flash at body center", "enrage follows the enlarged plant"])
      assert.ok(results[kind + "--Red--0"].checks.includes(name), kind + " missing " + name);
  for (const radius of [24, 30])
    assert.ok(results["thorn_spitter--Red--0"].checks.includes("thorn leaves weapon at radius " + radius));
  const thorns = results["thorn_spitter--Red--0"].missileSeekError;
  for (const state of ["live", "resized", "gone"])
    assert.ok(thorns?.[state]?.samples > 0 && thorns[state].head < .02, "thorn seek " + state);
  for (const effect of ["respawn_soul", "hand_sparks", "tendrils", "healing_sparks"])
    assert.ok(results["scarecrow--Red--0"].checks.includes("fiddlesticks/" + effect + " follows its clip and joint"), effect);
  for (const kind of ["void_gate", "void_spawn"]) {
    const { checks } = results[kind + "--Red--0"];
    for (const name of ["chest trail uses unwrapped birth distance", "same wake vertices and texture coordinates void_spawn/trail",
      "spawn dust starts at the overhead joint", "spawn dust clears the terrain after its native offset",
      "spawn contact Basic1", "spawn contact GroundDust1", "spawn contact GroundDust2",
      "seek rebuilds detached spawn dust at its original position and age",
      "only the birth clip emits the Thorax trail", "seek keeps the remaining hit reaction", "cold jump restores the original scale and channel joint",
      "one jump lands on its own channel joint", "seek restores the burst without a second body"])
      assert.ok(checks.includes(name), kind + " missing " + name);
  }
}
if (process.argv.includes("--roster")) {
  for (const branch of [0, 1])
    assert.ok(results["malzahar--Blue--" + branch].checks.includes(
      "Avatar1 follows the summoned voidling for up to two seconds"));
  assert.ok(results["void_gate--Blue--0"].checks.includes("Void Burst plays only gate death and keeps two child voices"));
  for (const check of ["spawn dust starts at the overhead joint", "spawn dust clears the terrain after its native offset"])
    assert.ok(results["void_gate--Blue--0"].checks.includes(check), check);
  const rage = results["tryndamere--Blue--0"];
  // Casting during windup fills the bar without changing that attack.
  assert.deepEqual(rage.rageSwings.flatMap(s => s.castTick == null ? [] : [s.castTick]), [55]);
  assert.deepEqual(rage.motionEdges.filter(e => e.kind === "tryndamere" && e.at <= 94)
    .map(e => [e.at, e.to]), [[20, "HeldAttack1"], [54, "HeldAttack2"], [88, "HeldCrit"]]);
  const aura = rage.tracks["tryndamere/rage"];
  // Cast is committed on T55. The first post-cast snapshot already
  // advances the same aura by one tick, including after a seek.
  const cast = rage.rageSwings.find(s => s.castTick != null);
  assert.deepEqual([aura?.start, aura?.first], [cast.castTick, cast.tick]);
  const normal = { start: 54, release: 60, segment: 1 };
  const next = { start: 88, release: 94, segment: 2 };
  assert.deepEqual(rage.rageSwings.filter(s => s.tick >= 54 && s.tick <= 94), [
    { tick: 54, ...normal, rage: [1, 2] },
    { tick: 56, ...normal, rage: [2, 2], castTick: 55 },
    { tick: 60, ...normal, rage: [2, 2], damage: 180, effect: "tryndamere/hit", sound: 1 },
    { tick: 88, ...next, rage: [2, 2] },
    { tick: 94, ...next, rage: [2, 2], damage: 360, effect: "tryndamere/crit_hit", sound: 2 },
  ]);
  const critical = rage.tracks["tryndamere/crit_hit"];
  assert.deepEqual([critical?.start, critical?.first], [94, 95]);
}
const expected = {
  void_gate: ["idle"],
  pillar_of_ice: ["pillar"],
  gwen_tristana: ["rapid"],
  blitzcrank: ["qcas", "qmis", "qreturn"],
  ekko: [
    "end",
    "vanish",
    "r-TimeDevice_Active",
    "r-TrailEnd",
    "r-TrailEnd_Red",
    "r-RewindIndicator",
    "r-RewindIndicator_Red",
    "r-Tar_Impact",
    ...Array.from({ length: 6 }, (_, i) => "r-RewindPose" + (i + 1)),
  ],
  jayce: [
    "bullet", "first_hit_m", "first_hit_r", "swap_m", "swap_r", "field", "w_ready2",
    "swipe_l", "swipe_r",
    "ready_m",
    "ready_r",
    "stance_m",
    "stance_r",
    "stance_hammer",
    "field_hit",
  ],
  fiddlesticks: ["channel"],
  heimerdinger: ["charged"],
  malzahar: ["portal_start", "portal_end", "spawn", "spawn_override"],
  pantheon: ["indicator_blue", "indicator_red", "spear_flight", "spear_impact", "tap", "tap_empowered", "tap_hit", "tap_hit_empowered", "enraged", "comet", "landing", "slide", "damage", "aftershock"],
  reksai: ["travel", "knockup"],
  void_spawn: ["energy", "glow", "burst"],
  twistedfate: ["fan", "red", "blue"],
};
for (const id of structures ? [
  "turret/blue_idle", "turret/red_idle",
  "turret/break_1", "turret/break_2", "turret/break_3", "turret/explosion", "turret/red_explosion",
  "minion/blue_birth", "minion/red_birth", "inhibitor/activation", "inhibitor/blue_activation",
  "nexus/idle", "nexus/explosion", "nexus/red_idle", "nexus/red_explosion", "inhibitor/explosion", "inhibitor/blue_explosion", "inhibitor/idle", "inhibitor/blue_idle", "gold_ward/death",
] : windups ? [
  "azir/cast1", "azir/cast2", "azir/beam", "azir/hit",
  "jinx/rocket_cast", "jinx/rocket", "jinx/bullet", "teemo/bolt", "teemo/blind",
  "kayle/hit", Number(seat) === 0 ? "sru_chaosminionranged/bolt" : "sru_orderminionranged/bolt",
] : swings ? [
  "aatrox/aa_trail_01", "aatrox/aa_trail_02", "aatrox/aa_trail_03", "aatrox/passive_trail",
  "aatrox/r_attack_01", "aatrox/r_attack_02", "jayce/swipe_l", "jayce/swipe_r",
  "airdrop_bear/swipe1", "airdrop_bear/swipe2",
] : summons ? [
  "airdrop_bear/swipe1", "airdrop_bear/swipe2", "voidfish_ranged/spawn",
  "voidfish/idle_teeth", "voidfish_ranged/idle_teeth", "voidfish_ranged/missile", "voidfish_ranged/regeneration", "voidfish_ranged/hit",
] : attacks ? [
  "blitzcrank/hit", "darius/execute_hit", "garen/anim_q_land", "garen/anim_q_sword_trail",
  "kayle/ranged_hit", "kayn/hit_3", "malphite/cas", "malphite/anim_ba_sweep_02", "malphite/break",
  "nocturne/anim_ba_02_trail", "pantheon/anim_ba_2_swipe", "reksai/anim_ba2_trail_cas",
  "samira/ranged_hit", "sett/anim_ba_swipe_01", "sett/anim_w_max_swipe", "tryndamere/crit_hit",
  ...["01", "02", "03", "04"].map(i => "twisted_fate/anim_ba_slash_" + i), "twistedfate/crit_hit",
  "blitzcrank/etar", "kayle/native/sword", "kayle/native/wave", "kayle/wave_hit", "kayn/sweep", "reksai/swipe_second",
  "samira/bullet", "sett/cast_body", "sett/full_body", "sett/min", "sett/max",
] : encounters ? [
  "daisy/spawn", "daisy/ready_flash", "ivern/spawn",
  "imp/ghoul_activate", +seat ? "tombstone/birth" : "tombstone/birth_enemy", "tombstone/death", "tombstone/damage",
  "queen_nest/sleep", "queen_nest/anger", +seat ? "queen_nest/team_green" : "queen_nest/team_red",
  "fiddlesticks/respawn_soul", "fiddlesticks/hand_sparks", "fiddlesticks/tendrils", "fiddlesticks/healing_sparks",
  "fiddlesticks/channel", "fiddlesticks/tether", "thorn_spitter/missile", "thorn_spitter/hit", "thorn_spitter/buff",
  "soul_tentacle/" + (+seat ? "indicator_blue" : "indicator_red"), "soul_tentacle/slam", "soul_tentacle/activation",
  "graves/missile", "jax/cas", "sion_w/Nova", "aftershock/native/AOE",
  "voidmite/hatch", "voidmite/death", "apex_turret/beam_cast", "apex_turret/shell", "apex_turret/blast", "heimerdinger/charged", "apex_turret/beam_hit", "apex_turret/death", "evolution_turret/spawn", "evolution_turret/cast", "evolution_turret/missile",
  "scuttle_crab/spawn", "scuttle_crab/foot", "void_scuttle_crab/spawn", "void_scuttle_crab/foot",
  "reksai/buff", "reksai/swipe", "reksai/swipe_second", "azir/spawn",
  "sru_riftherald/spin_hands", "sru_riftherald/swipe", "void_spawn/trail", "void_spawn/spawn", "demacian_standard/shield",
  "aurelionsol_r/strong_tell", "aurelionsol_r/strong_missile", "aurelionsol_r/strong_impact", "aurelionsol_r/wave_hit",
  Number(seat) === 0 ? "aurelionsol_r/wave_enemy" : "aurelionsol_r/wave",
  Number(seat) === 0 ? "aurelionsol_r/tell_enemy" : "aurelionsol_r/tell",
] : factions ? [
  "baron/body", "baron/siege_cast", "baron/siege_flight", "baron/siege_hit",
  "baron/ranged_flight", "baron/ranged_hit",
  "baron/blue_ranged_glow", "baron/exalted_buf", "baron/siege_glow",
  "sru_chaosminionranged/bolt", "sru_orderminionranged/bolt",
  "sru_chaosminionsiege/bolt", "sru_orderminionsiege/bolt",
  Number(seat) === 0 ? "turret/red_bolt" : "turret/blue_bolt",
  Number(seat) === 0 ? "turret/red_hit" : "turret/blue_hit", "voidfish_ranged/spawn",
] : derivatives ? [
  "imp/ghoul_activate",
  "kayn/dash", "kayn/sweep", "kayn/assassin_dash", "kayn/assassin_sweep",
  "reksai/swipe", "reksai/swipe_second", "voidfish_ranged/spawn", "voidmite/hit", "airdrop_bear/swipe1",
] : roster ? [
  "airdrop_bear/swipe1", "airdrop_bear/swipe2", "airdrop_bear/impact", "heal/restoration",
  Number(seat) === 0 ? "heal/warning" : "heal/warning_red",
  Number(seat) === 0 ? "heal/impact" : "heal/impact_red",
] : [
  ...Object.entries(expected).flatMap(([group, names]) =>
    names.map((n) => group + "/" + n),
  ),
  "swap_m/avatar", "swap_r/avatar",
  "pantheon_spell4_fly",
  "pantheon_spell4_slide",
  "rock_shards",
  "stasis/native/body",
  "morgana/rooted", "garen/silence",
  "pix/siphon",
  "voidfish_ranged/regeneration",
  "voidfish_ranged/idle_teeth",
  "azir/shield",
  Number(seat) === 0 ? "malzahar/grasp_zone" : "malzahar/grasp_zone_red",
  "twitch/stealth_enter",
  "twitch/stealth_exit",
]) {
  if (!observed.has(id)) allErrors.push("Missing " + id);
  if (swings) {
    // Low quality omits only the distortion pass in each hammer swing.
    const layers = id.startsWith("airdrop_bear/") ? [0, 1, 2]
      : id === "aatrox/passive_trail" ? [0]
      : mobile && id.startsWith("jayce/") ? [1] : [0, 1];
    const seen = Object.values(results).flatMap(r => r.swingMeshes?.[id] ?? []);
    assert.deepEqual(seen.sort(), layers, id + " drawn mesh layers");
  }
}
if (encounters) {
  assert.deepEqual(results["tombstone--Red--0"].walkerBirths.map(b => b.start),
    [20, 20, 55, 55, 55, 55, 120, 120, 151, 151], "initial, active, periodic and destruction waves");
}
if (derivatives) {
  assert.equal(results["imp--Blue--0"].walkerBirths.length, 1);
  assert.deepEqual(results["imp--Blue--0"].walkerContacts.slice(0, 3),
    [[9, 55, "Attack1"], [23, 55, "Attack2"], [37, 55, "Attack3"]]);
}
if (attacks) {
  const cuts = results["samira--Blue--0"].sequenceCuts ?? [];
  for (const system of ["samira/anim_sword_1", "samira/anim_sword_2"]) {
    const cut = cuts.find(c => c.system === system);
    assert.ok(cut && cut.first < cut.tick && cut.offset === 8, system + " must continue into Hit");
    assert.ok(Math.abs(cut.age - (cut.frame - 7) / 30) < 1e-6, system + " F7 on the 30 Hz sequence");
  }
  // The attack fixture delays the cast. The same third swing pays at
  // windup, earns nothing on impact, and the next normal attack builds rage.
  const swings = results["tryndamere--Blue--0"].rageSwings;
  assert.deepEqual(swings.filter(s => s.tick <= 128)
    .map(s => [s.tick, s.segment, s.rage[0], s.damage ?? 0]), [
    [20, 0, 0, 0], [26, 0, 1, 180],
    [54, 1, 1, 0], [60, 1, 2, 180],
    [88, 2, 0, 0], [94, 2, 0, 360],
    [122, 1, 0, 0], [128, 1, 1, 180],
  ]);
  for (const [id, row] of Object.entries(results)) {
    if (!id.startsWith("sett--")) continue;
    const charged = id.endsWith("--full");
    const spell = charged ? "Spell2_Strong" : "Sett_spell2_anm";
    assert.equal(row.motionEdges.filter(e => e.asset === "sett" && e.to === spell).length, 1,
      id + " one Haymaker clip entry across windup and recovery");
    for (const name of ["sett/max", "sett/cast_body", "sett/anim_w_max_swipe", "sett/min"]) {
      if (!!row.tracks[name] !== (name === "sett/min" ? !charged : charged))
        allErrors.push(id + " incorrect Haymaker branch " + name);
    }
  }
}

if (summons) {
  for (const [id, result] of Object.entries(results)) {
    assert(result.summon?.hits > 0, id + " must land attacks");
    const expected = id.startsWith("voidfish_ranged_army--") ? 6 : id.startsWith("voidfish_ranged--") ? 3 : 1;
    assert.equal(result.summon.ids.length, expected, id);
    if (id.startsWith("voidfish")) {
      const owners = [...result.summon.ids];
      if (result.summon.replacement) owners.push(result.summon.replacement);
      assert.deepEqual(Object.keys(result.teeth).map(Number), owners, id + " teeth light owners");
      for (const row of Object.values(result.teeth)) {
        assert.equal(row.emitter, id.startsWith("voidfish_ranged") ? "Ranged_Glow" : "Melee_GLow");
        if (row.first < 55) assert(row.last > 60, id + " must keep emitting through the preview boundary");
      }
      assert(result.tracks[result.summon.asset + "/idle_teeth"].last > 115, id + " still lit after regeneration");
    }
    if (id.startsWith("voidfish_ranged")) {
      assert.deepEqual(result.summon.hitLayers?.sort(),
        ["Dark_Backdrop2", "Flare2", "Glow2", "Parent_PositionOffset", "StaticBits1"], id + " impact layers");
      const { replacement, birth, egg, reveal, ready, firstAttack } = result.summon;
      assert(replacement, id + " must redeploy a new single fish after death");
      assert.equal(egg, birth + 1, id + " egg in the first new snapshot");
      assert.equal(reveal, birth + 15, id + " fish visible at the first step after 0.72s");
      assert.equal(result.teeth[replacement].first, reveal, id + " new teeth at reveal");
      assert.equal(ready, birth + 20, id + " one second deployment");
      assert.equal(firstAttack, ready, id + " new attack after deployment");
      const lights = result.tracks["status/void_regeneration"];
      assert.equal(lights.first, 67, id + " lights after the opening impact");
      assert.equal(lights.last, expected === 1 ? birth : 114, id + " lights end on death or expiry");
      assert.equal(Object.keys(result.regeneration).length, expected, id + " regeneration owners");
      for (const impact of Object.values(result.regeneration))
        assert.equal(impact.length, 11, id + " transform impact emitters");
      for (const phase of ["missile", "regeneration", "hit"])
        assert(result.tracks["voidfish_ranged/" + phase], id + " missing " + phase);
    }
  }
}
assert.deepEqual(allErrors, []);
console.log(
  filesSummary(results) +
    "; all phase, scale, position and bone checks passed.",
);
function filesSummary(r) {
  return Object.keys(r).length + " battle scenarios";
}
