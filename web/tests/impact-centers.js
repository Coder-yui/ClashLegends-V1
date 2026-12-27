// Independent expectations for the centres in the submitted instance buffers.
// X/Z drift, random births, and late secondary flashes do not define the contact.
import { Vector3 } from "three";

export function checkImpactCenter(actor, center) {
  const f = actor.boundHeight > 0 ? actor.boundHeight * .005 : 1;
  const expected = {
    "thorn_spitter/hit": { flash: 0, flash_02: 0, flash_03: 0 },
    "vine_lasher/hit": { flash: 0, flash_02: 0, flash_03: 0 },
    "aftershock/native/Tar": { linearBuildUp: 0, linearBuildUpFlashes: 0 },
    "jack_in_the_box/hit": { Temp_GroundGlow: 0, Glow: 0, flash: 0 },
    "soul_tentacle/hit": { bright_flash: 0 },
    "apex_turret/beam_hit": { Flash_Anim: 0, bubble: 0, flash: -50 },
    "pantheon/tap_hit": { Temp_GroundGlow: 0, sword_sub: 0 },
    "pantheon/tap_hit_empowered": { Temp_GroundGlow: 0, Temp_Sphere: 0, sword6: -170 },
    "final_spark/hit": { smallball: 0, rays: 0 },
    "severing_bolt/hit": { CORETHICC: -50, head_: 0, Spikes: -25 },
    "severing_bolt/passive_hit": { head_: 0, Floor_Bloom: 0, Spikes2: -50, Birth: 60 },
    "powder_keg/hit": { flash: 0 },
    "reksai/q_main_tar": { ring: 0, flash: 0, flash1: 0 },
    "reksai/q_aoe_tar": { flash1: 0, flash: 0, flash2: 0 },
    "explosive_cask/hit": { flash_Add: -17.5*f, flashAdd: 17.5*f, Shockwave: 60-42.5*f },
    "jayce/first_hit_m": { Flicker: 0, Glow: 0, LongFlash: -800 },
    "jayce/first_hit_r": { Energy: -50, Glow: 50 },
    "jayce/field_hit": { Flicker: 0 },
    "solar_flare/mark": { SunSpot: 0, SunSpot1: 0 },
    "solar_flare/consume": { newrays: 0, ring: 0, flarestreak: 0, flare1: 50-50*f, flare2: 50-50*f, ringflare: 40-50*f },
    "tidal_wave/hit": { Glow1: 0, Flash1: 90*f-90 },
    "convergent_pulse/hit": { Hit_Flare: 0, Hit_Glow_Small: 0 },
  }[actor.name];
  const heights = {};
  for (const [index, batch] of actor.batches) {
    const layer = actor.track.layers[index].name;
    if (!batch.mesh.visible || expected?.[layer] === undefined) continue;
    const points = batch.mesh.geometry.getAttribute("p0");
    const p = new Vector3(points.getY(0), points.getZ(0), points.getW(0));
    const y = batch.mesh.localToWorld(p).y - center.y;
    const scale = actor.root.scale.y;
    if (!(Math.abs(y - scale * expected[layer]) < .002))
      throw Error(actor.name + "/" + layer + " Y " + y + " expected " + scale * expected[layer]);
    heights[layer] = +y.toFixed(3);
  }
  return heights;
}

// Compare the unmounted native sample with the contact at the same seed and
// clock. Every instance must retain all attributes except the shared Y shift.
export async function impactPixels(T, ParticleActor, library, renderer, backdrop) {
  const side = new T.OrthographicCamera(-128, 128, 128, -128, 1, 3000);
  side.position.z = 1000;
  const field = new T.Scene();
  field.background = new T.Color(0x253442);
  const gl = renderer.getContext(), bytes = new Uint8Array(512 * 512 * 4);
  renderer.setSize(512, 512);
  const results = [];
  const muted = new Set();
  for (const [name, reference] of Object.entries({
    "thorn_spitter/hit": 30, "vine_lasher/hit": 30,
    "apex_turret/beam_hit": 100,
    "pantheon/tap_hit": 120, "pantheon/tap_hit_empowered": 120, "final_spark/hit": 100,
    "severing_bolt/hit": 75, "severing_bolt/passive_hit": 75, "explosive_cask/hit": 42.5, "powder_keg/hit": 40,
    "solar_flare/consume": 50, "jayce/first_hit_m": 100, "jayce/first_hit_r": 50,
    "reksai/q_main_tar": 50, "reksai/q_aoe_tar": 50,
    "convergent_pulse/hit": 50, "tidal_wave/hit": 90,
    "baron/siege_hit": 0, "mega_inferno_bomb/hit": 0, "stellar_convergence/execute": 0,
    "lightning_spells/electrocute": 0, "medium_lightning/tower_crack": 0,
  })) {
    const track = await library.load(name);
    const fx = new ParticleActor(name, track, "hit/42"), raw = new ParticleActor(name, track, "hit/42");
    field.add(fx.root);
    for (const a of [fx, raw]) {
      a.viewDirection.set(0, 0, -1);
      a.root.scale.setScalar(.4);
    }
    let samples = 0, center;
    const scaled = name === "powder_keg/hit" || name === "explosive_cask/hit" || name === "solar_flare/consume" ||
      name.startsWith("reksai/q_");
    // Charged_Tar has no size or offset coefficients. Compare each receiver
    // against the same reference body, including both layers of the flash.
    const fixedHit = name === "apex_turret/beam_hit";
    for (const bound of scaled || fixedHit ? [120, 200, 250] : [200]) {
      fx.boundHeight = bound;
      raw.boundHeight = fixedHit ? 200 : bound;
      const shift = reference * (scaled ? bound / 200 : 1);
      for (const age of [0, .017, .05, .10, .15, .25, .5]) {
        raw.sample(age, "high", muted, false, Infinity, true);
        fx.sample(age, "high", muted, false);
        if (raw.drawn !== fx.drawn) throw Error(name + " count changed");
        for (const [layer, batch] of raw.batches) {
          if (!batch.mesh.visible) continue;
          const other = fx.batches.get(layer);
          const count = batch.mesh.geometry.instanceCount;
          if (!other?.mesh.visible || count !== other.mesh.geometry.instanceCount) throw Error(name + " layer " + layer);
          samples += count;
          for (let i = 0; i < count * 40; i++) {
            const delta = batch.data.array[i] - other.data.array[i];
            if (!(Math.abs(delta - (i % 40 === 2 ? shift : 0)) < .001))
              throw Error([name, track.layers[layer].name, bound, age, i, delta].join(" "));
          }
        }
        // Q's area flashes start after 75 ms.
        if (bound !== 200 || !reference || age !== (name.startsWith("reksai/q_") ? .10 : .05)) continue;
        backdrop.capture(renderer, field, side, fx.root, fx.inputs);
        renderer.render(field, side);
        gl.readPixels(0, 0, 512, 512, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        // Two pixels per field unit. Isolate Lux's bright core from the dark
        // flash. For Jayce's vertical hammer bolt use the brightest 11-row band.
        const rows = new Float64Array(512);
        let total = 0, moment = 0;
        for (let i = 0; i < bytes.length; i += 4) {
          const d = Math.max(Math.abs(bytes[i]-37), Math.abs(bytes[i+1]-52), Math.abs(bytes[i+2]-66));
          const y = Math.floor(i / 2048);
          if (d < 10) continue;
          const weight = name === "final_spark/hit" ? Number(d > 120) : d*d;
          rows[y] += weight;
          total += weight;
          moment += weight * (y + .5 - 256) / 2;
        }
        center = moment / total;
        if (name === "jayce/first_hit_m") {
          let peak = 0;
          for (let y = 5; y < 507; y++) {
            const band = rows.subarray(y-5, y+6).reduce((s, v) => s+v, 0);
            if (band > peak) { peak = band; center = (y + .5 - 256) / 2; }
          }
        }
        if (!(total > 0 && Math.abs(center) < 6)) throw Error(name + " displaced flash " + center);
      }
    }
    if (!samples) throw Error(name + " no contact samples");
    results.push({name, samples, center});
    fx.dispose();
    raw.dispose();
  }
  renderer.setSize(256, 256);
  return results;
}
