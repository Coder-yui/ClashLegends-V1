// Browser probes use the published meshes and compare each rider against
// another instance of the same loaded asset. The clocks must stay separate.
import {
  Box3, Color, FrontSide, HemisphereLight, Mesh, MeshBasicMaterial,
  OrthographicCamera, PlaneGeometry, Quaternion, Scene, Vector3,
} from "three";
import { profileFor } from "../src/motion/profiles";
import { ActorModel } from "../src/models/actor";
import { loadModel, releaseAsset } from "../src/models/assets";
import { enrageBlend } from "../src/models/kayle-materials";
import { clipEmissions } from "../src/effects/bindings/animation-effects";
import { deathTracks } from "../src/effects/special/death-clip";
import { fallingStarWave, nativeAreaRadius } from "../src/effects/size/calibration";
import rules from "../../content/battle_rules.json" with { type: "json" };

export async function airModels(renderer, library, ParticleActor, backdrop) {
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const span = [107, 167];
  for (const [tick, expected, died] of [[106, 0], [112, .5], [117, 1], [167, 1],
    [172, .5], [177, 0], [111, .4, 111], [113, .2, 111], [115, 0, 111]])
    check(Math.abs(enrageBlend(tick, span, died) - expected) < 1e-6, "Enrage at " + tick);

  const wingPixels = [];
  for (const kind of ["kayle", "kayle_ranged", "aurelionsol", "corki"]) {
    const profile = profileFor({kind, team: 0});
    const asset = await loadModel(profile);
    const actor = new ActorModel(profile, asset);
    const other = new ActorModel(profile, asset);
    const model = actor.root;
    try {
      const wings = [];
      model.traverse(o => {
        if (!o.isSkinnedMesh) return;
        if (kind !== "corki") check(!o.frustumCulled, kind + " cached Respawn bounds");
        if ((o.material.userData.nativeSubmesh ?? o.material.name).startsWith("wings_")) wings.push(o);
      });
      const death = asset.animations.find(a => a.name === "Death");
      const { tracks } = deathTracks(kind, death, model, name => actor.socket(name),
        profile.death.ticks, profile.death.clipEnd);
      if (kind === "aurelionsol" || kind === "corki") {
        const stars = tracks.filter(t => t.mark.system === "aurelionsol/death_star");
        if (kind === "aurelionsol") {
          const counts = [0, 1, 22, 42, 56, 59].map(f => stars.filter(t => f/30 >= t.first && f/30 < t.last).length);
          check(counts.join() === "0,4,3,2,1,0", "independent Death markers");
        }
        // Rewinding the detached path must give the live socket, even for
        // a moving root. Compare the world transform after the mixer step.
        actor.mixer.clipAction(death).play();
        for (const t of kind === "corki" ? tracks : stars) {
          for (const fraction of [.8, .2, 0]) {
            const age = t.flight.seconds * fraction;
            actor.mixer.setTime(t.first + age * t.clipPerParticle);
            const sampled = new Vector3(), q = new Quaternion();
            t.flight.pose(age, sampled, q);
            const bone = actor.socket(t.mark.bone);
            check(sampled.distanceTo(bone.getWorldPosition(new Vector3())) < .01, "Death pose " + t.mark.bone);
            check(Math.abs(q.dot(bone.getWorldQuaternion(new Quaternion()))) > .999, "Death rotation " + t.mark.bone);
          }
        }
        continue;
      }
      check(wings.length === (kind === "kayle" ? 1 : 3), "wing group count " + kind);
      check(tracks[0].first === 2, "dissolve at frame 60");
      for (const frame of [102, 103, 125, 102]) {
        actor.applyClipVisibility("Death", frame / 30);
        check(wings.every(m => m.visible === (frame < 103)), "wing visibility at " + frame);
      }
      const scene = new Scene();
      scene.add(new HemisphereLight(0xffffff, 0xaec6db, 1.6));
      const idle = asset.animations.find(c => c.name === profile.idle);
      for (const a of [actor, other]) {
        a.mixer.clipAction(idle).play();
        a.mixer.setTime(.3);
        a.root.updateMatrixWorld(true);
      }
      const box = new Box3().setFromObject(model, true);
      const centre = box.getCenter(new Vector3()), half = box.getSize(new Vector3()).length() * .51;
      const cam = new OrthographicCamera(-half, half, half, -half, 1, 4000);
      cam.position.copy(centre).add(new Vector3(0, 160, 550));
      cam.lookAt(centre);
      const gl = renderer.getContext();
      const draw = a => {
        scene.add(a.root);
        renderer.render(scene, cam);
        const pixels = new Uint8Array(256 * 256 * 4);
        gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        scene.remove(a.root);
        return pixels;
      };
      const base = draw(actor);
      actor.kayleWings.update(120, span);
      const diff = pixels => pixels.reduce((n,v,i) => n + (Math.abs(v-base[i]) > 2 ? 1 : 0), 0);
      const lit = diff(draw(actor));
      check(lit > 90, kind + " enrage did not reach visible fragments " + lit);
      check(diff(draw(other)) === 0, kind + " enrage leaked to another actor");
      actor.kayleWings.update(178, span);
      check(diff(draw(actor)) === 0, kind + " enrage did not expire");
      actor.kayleWings.dissolve(true);
      check(wings.every(m => m.visible && !m.material.visible), "dissolve must preserve overlay hosts");
      check(diff(draw(actor)) > 90 && diff(draw(other)) === 0, "wing override isolation");
      actor.kayleWings.dissolve(true, new Set(["Override1"]));
      for (const m of wings) {
        const slot = m.material.userData.nativeSubmesh ?? m.material.name;
        check(m.material.visible === (slot === "wings_mid"), "muted override for " + slot);
      }
      actor.kayleWings.dissolve(false);
      check(diff(draw(actor)) === 0, kind + " wing override survived reverse seek");
      wingPixels.push(lit);
    } finally {
      actor.dispose();
      other.dispose();
      releaseAsset(asset);
    }
  }
  const star = (tick, entered) => clipEmissions({kind: "aurelionsol"}, {
    motionKey: "idle", clip: "Idle1_Base", time: 5, motion: {start: 0, entered},
  }, tick);
  check(star(101, 101).length === 0 && star(102, 101).length === 2, "star re-entry marker");
  check(star(103, 101)[0].generation !== star(103, 42)[0].generation, "old star leaked");
  const swipe = (clip, time, hit) => clipEmissions({kind: "belveth", attack: {start: 2}}, {
    motionKey: "swing:2" + (hit ? ":hit" : ""), clip, time,
  }, 8)[0];
  const a = swipe("AttackSwipe1_in_anm", .3, false), b = swipe("AttackSwipe1_anm", 0, true);
  check(a.elapsed === b.elapsed && a.generation === b.generation, "one swipe across two clips");
  const beams = {};
  for (const name of ["aurelionsol_q", "blitzcrank/qmis", "blitzcrank/qreturn"]) {
    const track = await library.load(name);
    const fx = new ParticleActor(name, track);
    const field = new Scene();
    field.background = new Color(0x354433);
    field.add(fx.root);
    const eye = new OrthographicCamera(-240, 240, 160, -160, 1, 4000);
    eye.position.set(0, 700, 550);
    eye.lookAt(0, 0, 0);
    const gl = renderer.getContext();
    const draw = () => {
      renderer.render(field, eye);
      const data = new Uint8Array(256 * 256 * 4);
      gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, data);
      return data;
    };
    fx.root.visible = false;
    const bare = draw();
    fx.root.visible = true;
    fx.beamLength = 350;
    if (name !== "aurelionsol_q") {
      fx.cableStart = new Vector3();
      fx.cableEnd = new Vector3(0, 0, 350);
    }
    const layers = track.layers.flatMap((l, i) => l.meshFile && l.quadType === 6 ? [i] : []);
    check(layers.length === (fx.cableEnd ? 1 : 8), name + " mesh beams");
    const samples = beams[name] = [];
    for (const sign of [-1, 1]) {
      fx.root.position.x = -175 * sign;
      fx.root.rotation.y = sign * Math.PI / 2;
      for (const i of layers) {
        const layer = track.layers[i];
        check(track.materials[i].side === FrontSide, layer.name + " winding");
        fx.onlyLayers = new Set([layer.name]);
        let lit = 0;
        for (const age of [.1, .25, .38, .6]) {
          fx.sample(age, "high", new Set(), false);
          if (!fx.batches.get(i)?.mesh.visible) continue;
          const pixels = draw();
          lit = pixels.reduce((n, v, j) => n + (Math.abs(v - bare[j]) > 2 ? 1 : 0), 0);
          if (lit) break;
        }
        check(lit > 0, name + " " + layer.name + " invisible at " + sign);
        samples.push(lit);
      }
    }
    fx.dispose();
  }
  // Corki's big projectile travels along local +Y. Its decal must still
  // project onto nearby geometry. ONE + ONE uses the height-faded alpha
  // at the 5/255 cutoff, not as a second multiplier for the source RGB.
  const name = "corki/big_rocket";
  const missile = new ParticleActor(name, await library.load(name));
  const floor = new Mesh(new PlaneGeometry(1200, 1200), new MeshBasicMaterial({color: 0xd0d0d0}));
  const lane = new Scene(), eye = new OrthographicCamera(-230, 230, 230, -230, 1, 1000);
  eye.position.set(0, 600, 1);
  eye.lookAt(0, 0, 0);
  floor.rotation.x = -Math.PI / 2;
  lane.add(missile.root, floor);
  missile.onlyLayers = new Set(["Projected"]);
  missile.root.scale.setScalar(.4);
  missile.sample(.15, "high", new Set(), false);
  const gl = renderer.getContext();
  const draw = () => {
    backdrop.capture(renderer, lane, eye, missile.root, missile.inputs);
    renderer.render(lane, eye);
    const pixels = new Uint8Array(256 * 256 * 4);
    gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  };
  const projection = [];
  for (const yaw of [0, Math.PI / 2, Math.PI]) {
    missile.root.rotation.set(-Math.PI / 2, yaw, 0, "YXZ");
    missile.root.visible = false;
    const base = draw();
    missile.root.visible = true;
    const values = [0, 40, 59.5, 60, 139.824].map(y => {
      missile.root.position.y = y;
      return draw().reduce((sum, v, j) => sum + Math.abs(v - base[j]), 0);
    });
    check(values[0] > 0 && values[1] > 0 && values.slice(2).every(v => v === 0),
      "projected height " + values);
    projection.push(values);
  }
  floor.geometry.dispose();
  floor.material.dispose();
  missile.dispose();
  const storms = {};
  for (const name of ["anivia/storm", "anivia/storm_red"]) {
    const track = await library.load(name);
    const fx = new ParticleActor(name, track, "area/13");
    const reference = track.createLive(fx.seed);
    const skill = rules.anivia.active_skills[0];
    const scale = skill.radius / nativeAreaRadius.aniviaStorm;
    const counts = storms[name] = [];
    const seen = new Set();
    for (const tick of [0, 1, 10, 20, 29, 30, 45, 60, 89, 90, 95, 110, 0]) {
      const t = tick / 20;
      const stop = t >= skill.zone_duration ? skill.zone_duration : undefined;
      reference.advanceTo(t + 1 / track.liveHz, stop);
      fx.sample(t, "high", new Set(), false, stop, tick === 0);
      counts.push(fx.drawn);
      check(fx.drawn === reference.offsets.at(-1), name + " incomplete wind at " + tick);
      for (const layer of fx.drawnLayerNames()) seen.add(layer);
      if (stop !== undefined) {
        check(!fx.drawsLayer("IndicatorBG") && !fx.drawsLayer("IndicatorMULT"), "retired rim");
        continue;
      }
      const growth = t / skill.zone_growth_duration;
      const rim = track.layers.findIndex(l => l.name === (growth < 1 ? "IndicatorExpand" : "IndicatorBG"));
      check(fx.batches.get(rim)?.mesh.visible, name + " missing rim at " + tick);
      const { position, uv, p1 } = fx.batches.get(rim).mesh.geometry.attributes;
      // The texture's brightest alpha row is 66 of 128. The SCB includes
      // transparent padding on both sides, so its outer radius is too large.
      const opacityPeak = 66.5 / 128;
      const radii = Array.from({ length: position.count }, (_, i) => [
        uv.getY(i), Math.hypot(position.getX(i), position.getZ(i)),
      ]).sort((a, b) => a[0] - b[0]);
      const [v0, inner] = radii[0], [v1, outer] = radii.at(-1);
      const bright = inner + (outer - inner) * (opacityPeak - v0) / (v1 - v0);
      const expected = skill.radius * (1 + Math.min(growth, 1)) / 2;
      check(Math.abs(bright * p1.getX(0) * scale - expected) < .01, name + " rim size " + tick);
    }
    check(seen.size === 19 && counts[0] === counts.at(-1) && counts.at(-2) === 0, name + " stages / replay");
    fx.sample(0, "off", new Set(), false);
    check(fx.drawn === 0, name + " off");
    fx.dispose();
  }
  // At 60 ms Snow_Center samples both the X position table and a separate
  // legacy shape offset per flake. Inspect submitted positions before drift.
  const rebirth = await library.load("anivia/rebirth");
  const snow = rebirth.layers.findIndex(l => l.name === "Snow_Center");
  for (const key of [undefined, "phase/55/128"]) {
    const fx = new ParticleActor("anivia/rebirth", rebirth, key);
    const sample = age => fx.sample(age, "high", new Set(), false);
    sample(0);
    check(fx.drawn === 45 && !fx.drawsLayer("Snow_Center"), "premature snow");
    const burst = () => {
      sample(.05);
      const { attributes: { p0 }, instanceCount } = fx.batches.get(snow).mesh.geometry;
      check(instanceCount === 19, "snow burst count");
      return Array.from({ length: instanceCount }, (_, i) => [p0.getY(i), p0.getZ(i), p0.getW(i)]);
    };
    const positions = burst();
    const xs = positions.map(p => p[0]), ys = positions.map(p => p[1]);
    check(Math.min(...xs) < -60 && Math.max(...xs) > 60 &&
      Math.min(...ys) < 30 && Math.max(...ys) > 55 &&
      positions.every(([x, y, z]) => Math.abs(x) <= 112 && y >= 13 && y <= 72 && Math.abs(z) <= 12),
      "Snow_Center lost randomized emitter position or shape offset");
    sample(2);
    check(fx.drawn === 0 && burst().flat().join() === positions.flat().join(), "snow after seek");
    fx.dispose();
  }
  const births = {};
  for (const name of ["malzahar/spawn", "malzahar/portal_start"]) {
    const portal = name.endsWith("portal_start");
    const track = await library.load(name);
    const fx = new ParticleActor(name, track);
    const reference = track.createLive(fx.seed);
    const counts = births[name] = [];
    for (const t of portal ? [1, 1.5, 1.6, 2.5, 1] : [0, .05, .15, .5, 0]) {
      reference.advanceTo(portal ? t : .25 + Math.max(t, 1 / track.liveHz), portal ? 1.5 : undefined);
      fx.sample(t, "high", new Set(), false);
      check(fx.drawn === reference.offsets.at(-1), name + " native clock at " + t);
      counts.push(fx.drawn);
    }
    check(counts[0] > 0 && counts[0] === counts.at(-1), name + " rewind");
    if (portal) check(counts[3] === 0, "open portal still emitting after closing");
    else check(track.layers.every((_, i) => fx.batches.get(i)?.mesh.visible), "late spawn flash");
    fx.dispose();
  }
  const childProfile = profileFor({ kind: "voidling", team: 0 });
  const childAsset = await loadModel(childProfile);
  const child = new ActorModel(childProfile, childAsset);
  const surface = "malzahar/spawn_override";
  const avatar = new ParticleActor(surface, await library.load(surface));
  try {
    avatar.sources = [];
    child.root.traverse(m => { if (m.isSkinnedMesh) avatar.sources.push(m); });
    child.mixer.clipAction(childAsset.animations.find(c => c.name === childProfile.idle)).play();
    for (const age of [0, .8, 1.95, .05]) {
      child.root.position.x = 190 * age;
      child.mixer.setTime(age);
      avatar.sample(age, "high", new Set(), false);
      check(avatar.drawn === 1, "missing Avatar1 at " + age);
      const { meshes, hosts } = [...avatar.overlays.values()][0];
      check(meshes.some(m => m.visible) && meshes.every((m, i) =>
        m.matrixWorld.equals(hosts[i].source.matrixWorld) && m.skeleton === hosts[i].source.skeleton),
        "Avatar1 detached from the moving child");
    }
    avatar.sample(.05, "high", new Set(["Avatar1"]), false);
    check(!avatar.drawn, "Avatar1 layer toggle");
  } finally {
    avatar.dispose();
    child.dispose();
    releaseAsset(childAsset);
  }
  const shockwaves = {};
  const skill = rules.aurelionsol.active_skills[0];
  const duration = Math.ceil(skill.shockwave_duration * 20);
  for (const system of ["aurelionsol_r/wave", "aurelionsol_r/wave_enemy"]) {
    const track = await library.load(system);
    const fx = new ParticleActor(system, track);
    const ring = track.layers.findIndex(l => l.name === "teamring_circle3");
    const step = skill.shockwave_end_radius / duration;
    check(fallingStarWave(step, 221, 220).radius === 0, "front before first damage");
    let maximum = 0;
    for (const age of [1, 1.5, 5, 20.75, duration - 1, 2]) {
      const next = Math.floor(age) + 1;
      const sample = fallingStarWave(step * next, 220 + next, 220 + age);
      check(sample.start === 220, "wave start after seek");
      fx.root.scale.setScalar(sample.scale);
      fx.sample(age / 20, "high", new Set(), false);
      const mesh = fx.batches.get(ring)?.mesh;
      check(mesh?.visible, "missing ring " + system);
      const { position, p1 } = mesh.geometry.attributes;
      let outer = 0;
      for (let i = 0; i < position.count; i++)
        outer = Math.max(outer, Math.hypot(position.getX(i), position.getZ(i)));
      const drawn = outer * p1.getX(0) * fx.root.scale.x;
      maximum = Math.max(maximum, Math.abs(drawn - step * age));
    }
    fx.dispose();
    check(maximum < .01, system + " front mismatch " + maximum);
    shockwaves[system] = maximum;
  }
  return { wingPixels, beams, projection, storms, births, shockwaves };
}
