// Compare the browser-composited battlefield with the same native emitter drawn
// over opaque terrain. A draw-call or geometry-count check misses black quads.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { models, roster, teamDiskExemptions } from "../src/motion/registry.ts";

function installFixture(T, ParticleLibrary, ParticleActor, ParticleBackdrop, GroundMarks, HasteWind, impactPixels, fadedSurface, bodyFadeUniforms, eventAnchors) {
  const renderer = new T.WebGLRenderer({ alpha: true, antialias: true });
  renderer.setSize(256, 256);
  document.body.append(renderer.domElement);
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-155, 155, 155, -155, 1, 4000);
  camera.position.set(0, 810, 588);
  camera.lookAt(0, 0, 0);
  const library = new ParticleLibrary();
  const backdrop = new ParticleBackdrop(library);
  const swatch = document.createElement("canvas");
  swatch.width = swatch.height = 8;
  const ctx = swatch.getContext("2d");
  ctx.fillStyle = "#688060";
  ctx.fillRect(0, 0, 8, 8);
  const flatTerrain = swatch.toDataURL();
  const ground = new T.Color(ctx.fillStyle);
  let actor;

  window.impactPixels = () => impactPixels(T, ParticleActor, library, renderer, backdrop);
  window.checkAirModels = () => window.airModels(renderer, library, ParticleActor, backdrop);

  // Read the real material's alpha in isolation, away from silhouette edges
  // where multisampling would include uncovered background.
  window.flowPixels = () => {
    const fade = bodyFadeUniforms();
    fade.flowOrigin.value.set(0, 0, 0, .5);
    fade.bodyOpacity.value = .58;
    const surface = new T.MeshBasicMaterial();
    const mesh = new T.Mesh(new T.PlaneGeometry(3, 3), fadedSurface(surface, fade));
    const eye = new T.OrthographicCamera(-1, 1, 1, -1, .1, 5);
    eye.position.z = 2;
    const layer = new T.Scene();
    layer.add(mesh);
    const target = new T.WebGLRenderTarget(64, 64);
    const rgba = new Uint8Array(64 * 64 * 4);
    renderer.setRenderTarget(target);
    let min = 255, max = 0;
    for (let step = 0; step < 36; step++) {
      fade.flowPhase.value = step / 36;
      renderer.render(layer, eye);
      renderer.readRenderTargetPixels(target, 0, 0, 64, 64, rgba);
      for (let i = 3; i < rgba.length; i += 4) {
        min = Math.min(min, rgba[i]);
        max = Math.max(max, rgba[i]);
      }
    }
    renderer.setRenderTarget(null);
    mesh.geometry.dispose();
    mesh.material.dispose();
    surface.dispose();
    target.dispose();
    return [min, max];
  };

  window.nativeReflection = async (system, layer) => {
    const track = await library.load(system);
    const { uniforms } = track.materials[track.layers.findIndex(l => l.name === layer)];
    return uniforms.reflectionParams?.value.toArray() ?? [uniforms.sphereRim.value.w];
  };
  // A visible batch can still lose every triangle to face culling. Rotate
  // the eye around the same particle without replacing its authored side.
  window.cameraMesh = async (system, layer, age) => {
    const track = await library.load(system), actor = new ParticleActor(system, track);
    const i = track.layers.findIndex(l => l.name === layer);
    const probe = new T.Scene(), eye = camera.clone();
    probe.background = new T.Color(0x303030);
    probe.add(actor.root);
    actor.onlyLayers = new Set([layer]);
    actor.root.scale.setScalar(.4);
    actor.sample(age, "high", new Set(), false);
    const gl = renderer.getContext(), pixels = new Uint8Array(256 * 256 * 4);
    const counts = [1, -1].map(sign => {
      eye.position.set(0, 810, sign * 588);
      eye.lookAt(0, 0, 0);
      renderer.render(probe, eye);
      gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let n = 0;
      for (let j = 0; j < pixels.length; j += 4)
        if (Math.max(...[0, 1, 2].map(c => Math.abs(pixels[j + c] - 48))) > 2) n++;
      return n;
    });
    actor.dispose();
    return { counts, facing: track.layers[i].cameraFacingMesh, single: track.materials[i].side !== T.DoubleSide };
  };
  window.firstUpdate = async (name, first) => {
    const track = await library.load(name);
    const fx = new ParticleActor(name, track);
    const timed = [first, 1 / track.liveHz, .338, first].map(age => {
      fx.sample(age, "high", new Set(), false);
      return [...fx.batches].filter(([, batch]) => batch.mesh.visible).map(([i]) => track.layers[i].name);
    });
    fx.dispose();
    return timed;
  };
  window.emptyMesh = async (system, layer) => {
    const track = await library.load(system);
    const fx = new ParticleActor(system, track);
    const index = track.layers.findIndex(l => l.name === layer && l.quadType === 3 && !l.meshFile);
    const drawn = new Set();
    let simulated = 0;
    for (let step = 0; step < 48; step++) {
      fx.sample(step / 20, "high", new Set(), true);
      const offsets = fx.live.offsets;
      simulated = Math.max(simulated, offsets[index + 1] - offsets[index]);
      for (const [i, batch] of fx.batches) if (batch.mesh.visible) drawn.add(track.layers[i].name);
    }
    fx.dispose();
    return { simulated, drawn: [...drawn].sort() };
  };

  window.drainMotion = async () => {
    const name = "fiddlesticks/drain_target", track = await library.load(name);
    const layer = track.layers.findIndex(l => l.name === "bright3");
    const actor = new ParticleActor(name, track);
    const forward = new T.Vector3(1, .3, -.8).normalize();
    const particles = new Map();
    let before = 0, after = 0, detached = 0, min = 1;
    for (let t = 0; t <= 35; t++) {
      // Flip the receiver's return axis mid-drain. A live +Z check alone
      // would miss a turn applied retroactively to a detached spark.
      const sign = t < 16 ? 1 : -1;
      actor.root.quaternion.setFromUnitVectors(new T.Vector3(0, 0, 1), forward.clone().multiplyScalar(sign));
      actor.sample(t / 20, "high", new Set(), true);
      const batch = actor.batches.get(layer);
      if (!batch?.mesh.visible) continue;
      const { data, mesh } = batch;
      for (let j = 0; j < mesh.geometry.instanceCount; j++) {
        const at = j * data.stride, id = data.array[at];
        const world = mesh.localToWorld(new T.Vector3().fromArray(data.array, at + 1));
        const p = particles.get(id);
        if (!p) {
          if (t !== 16) particles.set(id, { world, sign });
          continue;
        }
        const delta = world.clone().sub(p.world);
        p.world = world;
        if (delta.lengthSq() < 1e-8) continue;
        min = Math.min(min, delta.normalize().dot(forward) * p.sign);
        if (sign !== p.sign) detached++;
        else if (sign === 1) before++;
        else after++;
      }
    }
    actor.dispose();
    return { before, after, detached, min };
  };

  window.scrapeMotion = async () => {
    const name = "fiddlesticks/hand_sparks", track = await library.load(name);
    // Flip the wrist but keep the same seed, origins and particle ages.
    // Only the local launch turns. Both layers still fall toward the floor.
    const sample = angle => {
      const actor = new ParticleActor(name, track);
      actor.root.rotation.z = angle;
      actor.root.scale.setScalar(.48);
      const points = new Map();
      for (let t = 0; t <= 20; t++) {
        actor.root.position.x = t * 2;
        actor.sample(t / 20, "high", new Set(), true);
        for (const [idx, {mesh, data}] of actor.batches) {
          if (!mesh.visible || idx === 0) continue;
          for (let j = 0; j < mesh.geometry.instanceCount; j++) {
            const at = j * data.stride;
            const world = mesh.localToWorld(new T.Vector3().fromArray(data.array, at + 1));
            const born = actor.live.rows[40 * (actor.live.offsets[idx] + j) + 38];
            points.set([idx, t, data.array[at]].join("/"), { world, age: t / 20 - born });
          }
        }
      }
      actor.dispose();
      return points;
    };
    const straight = sample(0), flipped = sample(Math.PI);
    const stones = [], sparks = [];
    for (const [key, {world, age}] of straight) {
      const other = flipped.get(key).world;
      if (key.startsWith("1/")) stones.push(world.distanceTo(other));
      // The average cancels the opposite launches, leaving 1/2 a t².
      else if (age > .15) sparks.push(Math.abs((world.y + other.y) / 2 + .48 * 250 * age ** 2));
    }
    return [stones.length, sparks.length, Math.max(...stones), Math.max(...sparks)];
  };

  // A late frame can share the same root and particle count while putting
  // every flash on the wrong side of a turn. Read the submitted instances.
  window.carriedFlash = async () => {
    const name = "jinx/rocket_cast", track = await library.load(name);
    const layer = track.layers.findIndex(l => l.name === "Flash");
    const points = [[0,0,0], [20,0,0], [50,0,0], [50,-15,30]];
    const sample = mode => {
      const fx = new ParticleActor(name, track);
      fx.root.scale.setScalar(.32);
      if (mode === "seek") fx.seedTrail(points.slice(0, 3).map((p, i) => ({
        age: i / 30, position: new T.Vector3(...p), orientation: new T.Quaternion(),
      })), 0);
      for (let i = mode === "seek" ? 3 : 0; i < 4; i++) {
        if (mode !== "still") fx.root.position.fromArray(points[i]);
        fx.sample(i / 30, "high", new Set(), true);
      }
      const batch = fx.batches.get(layer);
      const p = fx.root.localToWorld(new T.Vector3().fromArray(batch.data.array, 1));
      fx.dispose();
      return p;
    };
    const base = sample("still");
    return ["live", "seek"].map(mode => sample(mode).sub(base).toArray().map(v => +v.toFixed(3)));
  };

  window.carriedSteam = async () => {
    const name = "blitzcrank/qcas", track = await library.load(name);
    const layer = track.layers.findIndex(l => l.name === "steam_left");
    const sample = step => {
      const fx = new ParticleActor(name, track);
      fx.root.scale.setScalar(.4);
      // A single displacement after several births. Particles from the
      // same emitter have different lifetimes and stop following in turn.
      for (let i = 0; i <= 8; i++) {
        if (i === 8) fx.root.position.x = step;
        fx.sample(i / 60, "high", new Set(), true);
      }
      const batch = fx.batches.get(layer);
      const result = Array.from({length: batch.mesh.geometry.instanceCount}, (_, j) => {
        const index = fx.live.offsets[layer] + j;
        return { x: step + batch.data.array[j * track.width + 1] * .4,
          born: fx.live.rows[index * track.width + 38], life: fx.live.binding.lifetimes[index] };
      });
      fx.dispose();
      return result;
    };
    const base = sample(0);
    return sample(60).map(({x, born, life}, i) => ({born, life, dx: x - base[i].x}));
  };

  window.pixContact = async () => {
    const name = "pix/hit", track = await library.load(name);
    const sample = (ages, dead = false) => {
      const fx = new ParticleActor(name, track);
      fx.root.scale.setScalar(.4);
      const receiver = {id: 7, radius: 20, x: 360, y: 640};
      const anchors = eventAnchors({ seat: 0, lastUnits: new Map() }, { receiver }, {
        frame: { map: {width: 720, height: 1280}, presentation: {} },
        units: dead ? new Map() : new Map([[7, receiver]]),
        pointAt: () => {}, modelPoint: (_id, _slot, p) => p.set(0, 0, 22.5),
      });
      const hit = {name, position: new T.Vector3(), rotation: new T.Quaternion()};
      anchors.attachHit(hit, dead ? undefined : receiver, 7);
      fx.seedTrail(hit.trailStart, 0);
      for (const t of ages) {
        fx.root.position.z = t * 300;
        fx.sample(t, "high", new Set(), hit.moving, undefined, false, t % .05 !== 0);
      }
      const z = [...fx.batches.values()].flatMap(({mesh, data}) =>
        Array.from({length: mesh.geometry.instanceCount}, (_, j) =>
          +(fx.root.position.z + .4 * data.array[j * track.width + 3]).toFixed(3)));
      fx.dispose();
      return z;
    };
    return [sample([0, .0125, .025, .0375, .05, .075]), sample([.075]), sample([.075], true)];
  };

  window.pixTail = async name => {
    const track = await library.load(name);
    const tail = track.layers.findIndex(l => l.name === (name === "lulu/pix" ? "sparkle_02" : "flame_trail_long"));
    const flash = track.layers.findIndex(l => l.name === "flash_01");
    const stop = 7 / 30;
    const samples = [stop - .05, stop, stop + .05, stop + .101, stop + .501];
    const fx = new ParticleActor(name, track);
    fx.projectile = true;
    const frames = samples.map(t => {
      fx.root.position.x = Math.min(t, stop) * 240;
      fx.sample(t, "high", new Set(), true, t >= stop ? stop : undefined);
      const batch = fx.batches.get(tail);
      return {
        head: !!fx.batches.get(flash)?.mesh.visible,
        particles: batch?.mesh.visible ? batch.mesh.geometry.instanceCount : 0,
      };
    });
    fx.dispose();
    return frames;
  };

  window.beamContact = async () => {
    const name = "apex_turret/beam_hit", fx = new ParticleActor(name, await library.load(name));
    fx.root.scale.setScalar(window.worldPerParticleUnit);
    fx.root.rotation.y = Math.PI / 2;
    const samples = [];
    for (const age of [0, .1, .2]) {
      fx.root.position.x = age * 300;
      fx.sample(age, "high", new Set(), true);
      const worldX = index => fx.root.localToWorld(new T.Vector3().fromArray(fx.batches.get(index).data.array, 1)).x;
      samples.push([worldX(1), worldX(3)].map(v => +v.toFixed(3)));
    }
    fx.dispose();
    return samples;
  };

  // One world unit per pixel. A normal cross-section catches the width
  // of the rings and the leading bright edge of the textured head.
  window.beamBounds = async () => {
    const name = "heimerdinger/charged", field = new T.Scene();
    const fx = new ParticleActor(name, await library.load(name));
    const path = window.apexBeamFlight(new T.Vector3(0, 0, 54), new T.Vector3(),
      new T.Vector3(0, 0, 1), window.missileOrientation);
    const view = new T.OrthographicCamera(-128, 128, 128, -128, 1, 2000);
    view.position.set(0, 900, 200);
    view.up.set(0, 0, -1);
    view.lookAt(0, 0, 200);
    view.getWorldDirection(fx.viewDirection);
    fx.setFlightPath(path);
    fx.root.scale.setScalar(window.apexBeamScale);
    field.add(fx.root);
    const gl = renderer.getContext(), pixels = new Uint8Array(256 * 256 * 4);
    const age = .25 + window.beamWarmup;
    path.pose(age, fx.root.position, fx.root.quaternion);
    const bounds = [];
    for (const layer of ["rings", "head"]) {
      const muted = new Set(fx.track.layers.map(l => l.name).filter(n => n !== layer));
      fx.sample(age, "high", muted, true);
      renderer.render(field, view);
      gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let left = 256, right = -1, front = -1, back = Infinity;
      for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
        if (pixels[4 * (y * 256 + x) + 2] < 60) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        front = Math.max(front, 328 - y);
        back = Math.min(back, 328 - y);
      }
      bounds.push({ layer, width: right - left + 1, front, length: front - back + 1 });
    }
    fx.dispose();
    return bounds;
  };

  window.pillarRing = () => {
    const field = new T.Scene(), marks = new GroundMarks(2);
    const eye = new T.OrthographicCamera(-128, 128, 128, -128, 1, 800);
    eye.position.set(0, 400, 0);
    eye.up.set(0, 0, -1);
    eye.lookAt(0, 0, 0);
    field.add(marks.mesh);
    const unit = { kind:"pillar_of_ice", hp:600, team:0, radius:30, controls:[], x:0, y:0, deployStart:0, readyTick:20 };
    const result = [];
    const rgba = new Uint8Array(4), gl = renderer.getContext();
    const pixel = x => gl.readPixels(128 + x, 128, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    const data = marks.mesh.geometry.getAttribute("mark");
    for (const me of [0, 1]) {
      let halfAlpha;
      for (const tick of [19, 20, 22, 24, 28, 30, 31.5, 33, 34.5, 36, 129, 130, 132.5, 135, 137.5, 140, 135, 140]) {
        const visual = tick >= 30 && tick < 130
          ? { slowFieldRadius:200, skillBuffStart:30 } : { slowFieldRadius:110 };
        marks.update([{...unit, castStart:tick >= 30 ? 30 : 0, visual}], [], me, 0, 0, tick);
        result.push(marks.mesh.count === 1 && data.getW(0) < 0 ? [data.getX(0), data.getZ(0), -data.getW(0)] : null);
        if (tick === 24) {
          renderer.render(field, eye);
          pixel(105);
          halfAlpha = rgba[3];
        }
      }
      // Sample the inset crystal, not just the continuous boundary line.
      renderer.render(field, eye);
      pixel(105);
      if (Math.abs(halfAlpha * 2 - rgba[3]) > 2) throw Error("Pillar crystal fade " + me);
      if (rgba[3] < 150 || rgba[me ? 0 : 2] <= rgba[me ? 2 : 0]) throw Error("Pillar crystal colour " + me);
      pixel(113);
      if (rgba[3] > 3) throw Error("Pillar extends beyond its radius");
      marks.update([{...unit, castStart:0, visual:{slowFieldRadius:110, stasisExit:101}}], [], me, 0, 0, 105);
      if (marks.mesh.count !== 1 || data.getX(0) !== 110 || data.getW(0) !== -.5) throw Error("Uncast pillar after stasis");
      for (const override of [{hp:0}, {controls:["Stasis"]}]) {
        marks.update([{...unit, ...override, visual:{slowFieldRadius:110}}], [], me, 0, 0, 40);
        if (marks.mesh.count !== 0) throw Error("Inactive pillar aura");
      }
    }
    marks.dispose();
    return result;
  };

  // A lane should not slice off the lower half of the burst. Compare the
  // same particle vertices with and without an invisible depth-only floor.
  window.burstDepth = async (name, scale, layers, age = .1, preview = false) => {
    const track = await library.load(name);
    const fx = new ParticleActor(name, track, "structure/7/64/" + name);
    fx.root.scale.setScalar(scale);
    const room = new T.Scene();
    const floor = preview ? window.previewFloor() :
      new T.Mesh(new T.PlaneGeometry(2000, 2000).rotateX(-Math.PI / 2),
        new T.MeshBasicMaterial({ colorWrite: false }));
    room.add(floor, fx.root);
    room.background = ground;
    const gl = renderer.getContext();
    function draw(visible) {
      floor.visible = visible;
      renderer.render(room, camera);
      const data = new Uint8Array(256 * 256 * 4);
      gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, data);
      return data;
    }
    const samples = [];
    for (const layer of layers) {
      fx.sample(age, "high", new Set(track.layers.map(l => l.name).filter(n => n !== layer)), false);
      const a = draw(false), b = draw(true);
      fx.root.visible = false;
      const empty = draw(true);
      fx.root.visible = true;
      samples.push({ name, layer, drawn: fx.drawn,
        lit: b.reduce((n, c, i) => n + (Math.abs(c - empty[i]) > 2), 0),
        clipped: a.reduce((n, c, i) => n + (Math.abs(c - b[i]) > 2), 0) });
    }
    fx.dispose();
    floor.geometry.dispose();
    floor.material.dispose();
    return samples;
  };

  window.pillarLayers = async () => {
    const name = "pillar_of_ice/pillar", track = await library.load(name);
    const fx = new ParticleActor(name, track, "unit/8/pillar_of_ice/pillar/30");
    fx.root.scale.setScalar(.36);
    const seen = new Set();
    function sample(age, radius, deathAge) {
      fx.fieldRadius = radius;
      fx.deathAge = deathAge;
      fx.sample(age, "high", new Set(), false);
      const size = {};
      for (const [i, batch] of fx.batches) {
        if (!batch.mesh.visible) continue;
        const key = track.layers[i].name;
        seen.add(key);
        size[key] = +(batch.mesh.scale.x * fx.root.scale.x).toFixed(6);
      }
      return size;
    }
    const burst = sample(.1, 110), normal = sample(4, 110), expanded = sample(4, 200);
    const held = sample(20, 110), sinking = sample(20.15, 110, .15);
    fx.dispose();
    return { count: seen.size, burst, normal, expanded, held, sinking };
  };

  // Use the actual Flash sprite, isolating a single long quad after spawn.
  // A square sprite or a particle count cannot detect screen-axis stretching.
  window.flashAxes = async () => {
    const name = "apex_turret/death", track = await library.load(name);
    const fx = new ParticleActor(name, track), field = new T.Scene();
    field.add(fx.root);
    fx.root.scale.setScalar(.6);
    camera.getWorldDirection(fx.viewDirection);
    fx.sample(.05, "high", new Set(["bubble", "Sparks_01", "Embers_01"]), false);
    const b = fx.batches.get(0), d = b.data.array;
    const angles = Array.from({ length: b.mesh.geometry.instanceCount }, (_, i) => d[i * 40 + 11]);
    b.mesh.geometry.instanceCount = 1;
    d[1] = d[2] = d[3] = 0;
    d[4] = 90;
    d[5] = 360;
    const gl = renderer.getContext(), pixels = new Uint8Array(256 * 256 * 4);
    function bounds(angle) {
      d[11] = angle;
      b.data.needsUpdate = true;
      renderer.render(field, camera);
      gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let left = 256, bottom = 256, right = -1, top = -1;
      for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
        if (pixels[4 * (y * 256 + x)] <= pixels[0] + 12) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        bottom = Math.min(bottom, y);
        top = Math.max(top, y);
      }
      return [right - left + 1, top - bottom + 1];
    }
    const result = { angles, vertical: bounds(0), horizontal: bounds(Math.PI / 2) };
    fx.dispose();
    return result;
  };

  // Four 50/s strips last emit at 11/60 s, one step short of the mark.
  // Isolate the ribbons so neither the spear nor its impact can cover a gap.
  window.spearWakePixels = async () => {
    const name = "pantheon/spear_flight", track = await library.load(name);
    const fx = new ParticleActor(name, track);
    const flight = window.arrivalFlight(name, new T.Vector3(), 1, window.arrivalScale);
    flight.pose(flight.seconds, fx.root.position, fx.root.quaternion);
    fx.onlyLayers = new Set(track.layers.filter(l => l.trail).map(l => l.name));
    const field = new T.Scene(), view = new T.OrthographicCamera(-256, 256, 256, -256, 1, 2500);
    field.background = new T.Color(0x202020);
    view.up.set(0, 0, -1);
    view.position.set(0, 1000, -192);
    view.lookAt(0, 0, -192);
    field.add(fx.root);
    const gl = renderer.getContext(), pixels = new Uint8Array(256 * 256 * 4);
    function draw(age, quality = "high") {
      fx.sample(age, quality, new Set(), true, flight.seconds);
      renderer.render(field, view);
      gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      // Count lit cross sections 60–220 units behind the endpoint.
      let lit = 0;
      for (let y = 62; y < 142; y++) {
        for (let x = 108; x < 148; x++) {
          if (pixels[4 * (y * 256 + x)] > pixels[0] + 8) { lit++; break; }
        }
      }
      return lit;
    }
    fx.setFlightPath({ ...flight, closeWakeAtHost: false });
    const before = draw(.25);
    fx.setFlightPath(flight);
    const results = [before, draw(.25), draw(.95), draw(.25, "low")];
    fx.dispose();
    return results;
  };

  // The shield's leading edge scrolls in from U > 1. Stretching the translucent
  // last texel over the mesh draws a second arc before the shield reaches it.
  window.shieldSwipePixels = async () => {
    const name = "pantheon/anim_ba_2_swipe";
    const fx = new ParticleActor(name, await library.load(name));
    fx.root.scale.setScalar(.4);
    fx.root.position.y = -95;
    const field = new T.Scene();
    field.background = new T.Color(0x273340);
    field.add(fx.root);
    const gl = renderer.getContext(), pixels = new Uint8Array(256 * 256 * 4);
    const rows = [];
    for (const layer of ["Temp_Mesh", "Temp_Mesh1"]) {
      fx.onlyLayers = new Set([layer]);
      const counts = [];
      for (const step of [0, 2, 3, 8, 10]) {
        fx.sample(step / 60, "high", new Set(), false);
        renderer.render(field, camera);
        gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        let count = 0;
        for (let i = 0; i < pixels.length; i += 4)
          if (pixels[i] - pixels[0] >= 8) count++;
        counts.push(count);
      }
      rows.push({ layer, counts });
    }
    fx.dispose();
    return rows;
  };

  // Compare both variants at the damage tick with the same axes and brightness threshold.
  window.spearPixels = async () => {
    const size = 1440, half = size / 6, center = 110;
    const view = new T.OrthographicCamera(-half, half, half, -half, 1, 3000);
    view.position.set(0, 1000, center + .01);
    view.lookAt(0, 0, center);
    const field = new T.Scene();
    field.background = ground;
    renderer.setSize(size, size);
    const gl = renderer.getContext(), pixels = new Uint8Array(size * size * 4);
    const rows = [];
    for (const [name, scale] of Object.entries(window.tapRange)) {
      const fx = new ParticleActor(name, await library.load(name));
      fx.root.scale.set(scale.scale, scale.scaleY, scale.scale);
      field.add(fx.root);
      fx.sample(.25, "high", new Set(), false);
      backdrop.capture(renderer, field, view, fx.root, fx.inputs);
      renderer.render(field, view);
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const sides = [];
      for (let i = 0; i < size * size; i++) {
        const x = (i % size - size / 2) / 3, z = center + (size / 2 - Math.floor(i / size)) / 3;
        let delta = 0;
        for (let c = 0; c < 3; c++) delta = Math.max(delta, Math.abs(pixels[4 * i + c] - pixels[c]));
        if (delta < 65) continue;
        if (z > 50 && z < 200) sides.push(Math.abs(x));
      }
      sides.sort((a, b) => a - b);
      const heights = {};
      for (const { mesh } of fx.batches.values()) {
        if (!mesh.visible || !["Spear", "Missile Head Blur", "Floor", "Floor Glow"].includes(mesh.name)) continue;
        const p = mesh.geometry.getAttribute("p0");
        heights[mesh.name] = mesh.localToWorld(new T.Vector3(p.getY(0), p.getZ(0), p.getW(0))).y;
      }
      rows.push({ name, scale, width: 2 * sides[Math.floor(sides.length * .97)], heights });
      field.remove(fx.root);
      fx.dispose();
    }
    renderer.setSize(256, 256);
    return rows;
  };

  // Compare both movement effects inside real team disks with the same
  // composition in reverse order, then follow the stopped native wake.
  window.movementPixels = async (modelCases) => {
    const probe = new T.Scene(), marks = new GroundMarks(1);
    const eye = new T.OrthographicCamera(-64,64,64,-64,.1,500);
    eye.position.set(0,200,.01);
    eye.lookAt(0,0,0);
    probe.background = ground;
    const wind = new HasteWind();
    const slow = new ParticleActor("status/move_slow", await library.load("status/move_slow"));
    probe.add(marks.mesh, slow.root, wind.root);
    const points = Array.from({length:9},(_,i)=>({x:0,y:(i-8)*1.4,tick:i,distance:i*1.4}));
    wind.path.points.push(...points);
    wind.sample(.4, 20, 0);
    slow.root.scale.setScalar(.4);
    slow.setWalkPath(points,.4,0);
    const gl = renderer.getContext();
    function pixels() {
      renderer.render(probe, eye);
      const data = new Uint8Array(256*256*4);
      gl.readPixels(0,0,256,256,gl.RGBA,gl.UNSIGNED_BYTE,data);
      return data;
    }
    const result = [];
    for (const team of [0,1]) {
      const unit = {kind:"sett",x:0,y:0,team,radius:28,hp:1000,controls:[]};
      const mark = (state) => marks.update([{...unit,...state}],[],0,0,0,8);
      mark({});
      slow.root.visible = wind.root.visible = false;
      const base = pixels();
      marks.mesh.visible = false;
      const bare = pixels();
      marks.mesh.visible = true;
      // Draw the ground alone so a wide base cannot mask a missing disk.
      const center = (128*256+128)*4 + (team ? 0 : 2);
      if (base[center] <= bare[center] + 40) throw Error("Missing team colour " + team);
      for (const { kind, alternateForm, hideDisk } of modelCases) {
        mark({kind, alternateForm});
        const expected = hideDisk ? bare : base;
        if (pixels()[center] !== expected[center]) throw Error("Team disk " + kind + "/" + team + "/" + alternateForm);
        if (!hideDisk) continue;
        mark({kind, alternateForm, deployStart:0, readyTick:16});
        const arc = pixels();
        if (arc[center] !== bare[center] || !arc.some((v,i) => v > bare[i] + 40))
          throw Error("Missing or filled deployment arc " + kind);
      }
      mark({kind:"evolution_turret",dormant:true});
      const sleeping = (pixels()[center]-bare[center])/(base[center]-bare[center]);
      if (!(Math.abs(sleeping-.58)<.04)) throw Error("Dormant turret disk contrast " + sleeping);
      mark({hidden:true});
      const faded = pixels();
      const opacity = (faded[center]-bare[center])/(base[center]-bare[center]);
      if (!(Math.abs(opacity-.46)<.04)) throw Error("Stealth disk contrast " + opacity);
      mark({kind:"ekko",skill:"ekko.chronobreak",castStart:0,impactTick:15});
      if (marks.mesh.count) throw Error("Rewind left a team disk");
      mark({});
      function contrast() {
        const drawn = pixels();
        let sum = 0;
        for (let i=0;i<drawn.length;i+=4) {
          if (Math.abs(base[i]-bare[i]) + Math.abs(base[i+2]-bare[i+2]) < 40) continue;
          for (let j=i;j<i+3;j++) sum += Math.abs(drawn[j]-base[j]);
        }
        return sum;
      }
      for (const fx of [wind,slow]) {
        if (fx === slow) slow.sample(.4,"high",new Set(),true);
        fx.root.visible = true;
        const over = contrast(), order = marks.mesh.renderOrder;
        marks.mesh.renderOrder = 1000;
        const under = contrast();
        marks.mesh.renderOrder = order;
        result.push({team,effect:fx === wind ? "wind" : "slow",over,under});
        fx.root.visible = false;
      }
      slow.root.visible = true;
      const after = [];
      for (const t of [.9,1.5,2.4,2.8]) {
        slow.sample(t,"high",new Set(),true,.4);
        if (t === 2.4 && !slow.drawn) throw Error("Global_Slow lost extended particle lifetime");
        after.push(contrast());
      }
      result.at(-1).after = after;
    }
    marks.dispose(); slow.dispose(); wind.dispose();
    return result;
  };

  // Constant white RGB and alternating alpha isolate the mask when UVs scroll.
  const maskTexels = new Uint8Array([255,255,255,0, 255,255,255,255, 255,255,255,255, 255,255,255,0]);
  const maskProbe = new T.DataTexture(maskTexels, 2, 2);
  maskProbe.wrapS = maskProbe.wrapT = T.RepeatWrapping;
  maskProbe.needsUpdate = true;

  // Use the actual system on patterned terrain. A flat clear color would make
  // the refraction invisible and hide a lost distortion mask.
  window.layerAlpha = async (system, light, warpOnly = false) => {
    const pantheon = system.startsWith("pantheon/");
    const swipe = system.startsWith("jayce/swipe_") || system.startsWith("pantheon/anim_ba_");
    // A 0.001 UV ripple moves at most a quarter pixel on the small target.
    const fineGrid = swipe || (warpOnly && system === "sona/heal_self");
    const size = fineGrid ? 768 : 256;
    if (fineGrid) renderer.setSize(size, size);
    const track = await library.load(system);
    const fx = new ParticleActor(system, track);
    const lux = system.startsWith("final_spark/"), beam = system === "final_spark/beam";
    fx.root.position.y = lux ? 160 : system.endsWith("/pulse") ? 30 : 180;
    const stellar = system.startsWith("stellar_convergence/");
    const corrosion = system.startsWith("corrosion/");
    const mega = system.startsWith("mega_inferno_bomb/");
    const bard = system.startsWith("stasis/native/");
    const redemption = system.startsWith("heal/");
    const hwei = /^(pool_of_reflection|severing_bolt)\//.test(system);
    const nexus = system.startsWith("nexus/");
    const summon = /^(airdrop_bear|voidfish_ranged|void_summoning)(?:\/|$)/.test(system);
    const disc = system.startsWith("sun_disc/") || system === "locket";
    if (disc) for (const layer of track.layers) {
      // A white fallback quad also passes the alpha and depth checks below.
      if (!layer.textureFile || (layer.quadType === 3 && !layer.meshFile))
        throw Error(system + "/" + layer.name + " missing native draw assets");
    }
    const unit = pantheon || nexus || summon || disc || /^(aatrox|gnar|jayce|jinx)\//.test(system);
    const host = track.layers.some(l => l.quadType === 11)
      ? new T.Mesh(new T.SphereGeometry(75, 32, 24), new T.MeshBasicMaterial()) : undefined;
    if (host) {
      if (system === "aatrox/passive_sheathe") host.material.name = "Sword";
      host.position.y = fx.root.position.y;
      if (system === "pantheon/enraged") {
        // A separate primitive for each weapon. The real rig is checked in pantheon-effects.
        host.material.name = "Spear";
        const shield = host.clone();
        shield.material = host.material.clone();
        shield.material.name = "Shield";
        fx.sources = [host, shield];
      } else fx.sources = [host];
    }
    const sample = age => {
      if (system === "jayce/bullet" || system === "mega_inferno_bomb/missile" || system === "stasis/native/flight") {
        // The host supplies this missile's path in battle.
        fx.root.position.z = 0;
        fx.sample(0, "high", new Set(), true);
        fx.root.position.z = 1250 * age;
        fx.sample(age, "high", new Set(), true);
        return;
      }
      const moving = track.missileSpeed !== undefined;
      if (moving) fx.previewMotion(age);
      fx.sample(age, "high", new Set(), moving);
    };
    const ages = pantheon ? [.0167, .034, .05, .08, .1, .15, .18, .21, .23, .24, .25, .28, .33, .4, .53, .65, .8, 1, 1.2, 1.5, 2.4]
      : disc ? [.02, .05, .08, .125, .2, .3, .4, .6, .8, 1, 1.1, 1.5, 2, 2.45, 2.7, 3, 3.5, 4.2]
      : nexus ? [0.05, 0.15, 0.3, 0.6, 1, 1.5, 2.2, 3, 3.85, 4, 4.05, 4.15, 4.25, 4.5, 4.8, 5.5, 6.25, 7.75, 9, 12]
      : hwei || redemption ? [0.025,0.05,0.1,0.2,0.3,0.5,0.75,0.9,1,1.3,1.5,2,2.5,3,3.5,4.5] : mega || bard ? [0.02, 0.05, 0.1, 0.15, 0.24, 0.35, 0.5, 0.7, 0.9, 1.2, 1.5, 2.1, 2.7] : stellar ? [0.05, 0.15, 0.3, 0.5, 1, 1.5, 2.5, 3.5, 4.5] : unit ? [0, 0.02, 0.04, 0.08, 0.15, 0.26, 0.4, 0.53, 0.57, 0.6, 0.65, 0.7, 0.84, 1.08, 1.5, 2.4] : lux ? [0.05, 0.24, 0.5, 0.77, 0.85, 0.93, 0.95, 1, 1.02, 1.06, 1.08, 1.12, 1.25, 1.45, 1.8, 2.25] :
      [0.04, 0.15, 0.3, 0.45, 0.6, 0.68, 0.75, 0.85, 0.97, 1.08, 1.25];
    const probe = new T.Scene(), eye = new T.OrthographicCamera(-540, 540, 450, -450, 1, 5000);
    eye.position.set(0, 2400, 1750);
    eye.lookAt(0, 0, 0);
    if (beam) {
      eye.position.set(3100, 3000, 1705);
      eye.lookAt(0, 160, 1705);
      eye.left = -2000; eye.right = 2000; eye.top = 2000; eye.bottom = -2000;
      eye.far = 9000;
      eye.updateProjectionMatrix();
    }
    const tile = document.createElement("canvas");
    tile.width = tile.height = 16;
    const ctx = tile.getContext("2d");
    ctx.fillStyle = fineGrid ? (light ? "#888" : "#000") : (light ? "#a9ae97" : "#202c38");
    ctx.fillRect(0, 0, 16, 16);
    ctx.fillStyle = fineGrid ? (light ? "#fff" : "#999") : (light ? "#dadbc1" : "#435363");
    ctx.fillRect(0, 0, 8, 8);
    ctx.fillRect(8, 8, 8, 8);
    const pattern = new T.CanvasTexture(tile);
    pattern.wrapS = pattern.wrapT = T.RepeatWrapping;
    pattern.repeat.setScalar(fineGrid ? 32 : 8);
    pattern.colorSpace = T.SRGBColorSpace;
    probe.background = pattern;
    const gl = renderer.getContext();
    const pixels = () => {
      renderer.render(probe, eye);
      const data = new Uint8Array(size * size * 4);
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, data);
      return data;
    };
    const difference = (a, b) => {
      let changed = 0;
      for (let i = 0; i < a.length; i += 4)
        if (Math.max(Math.abs(a[i]-b[i]), Math.abs(a[i+1]-b[i+1]), Math.abs(a[i+2]-b[i+2])) > (swipe ? 0 : 2)) changed++;
      return changed;
    };
    // The bolt projects onto terrain depth. The checkerboard alone supplies no surface.
    const ground = system === "sun_disc/bolt" && new T.Mesh(
      new T.PlaneGeometry(4000, 4000), new T.MeshBasicMaterial({ colorWrite: false }),
    );
    if (ground) {
      ground.rotation.x = -Math.PI / 2;
      probe.add(ground);
    }
    const bare = pixels();
    probe.add(fx.root);
    const result = [];
    const foreground = (pantheon || disc || nexus || redemption || summon || system === "final_spark/hit") && new T.Mesh(
      new T.PlaneGeometry(2, 2), new T.MeshBasicMaterial({ colorWrite: false }),
    );
    if (foreground) foreground.renderOrder = -2_000_000_000;
    for (const [index, layer] of track.layers.entries()) {
      if (warpOnly && !layer.distortion) continue;
      fx.onlyLayers = new Set([layer.name]);
      // Frame narrow, low-opacity ground accents at their authored positions.
      // Fitting the entire 3410-unit beam on 256 pixels loses subpixel details.
      function frameLayer() {
        // Different child instances can reuse an emitter name in the black hole.
        if (pantheon || stellar || hwei) for (const [i, batch] of fx.batches) {
          if (i !== index) batch.mesh.visible = false;
        }
        // Suction's two flat trails are perpendicular. From x=0 the dark one is edge-on.
        if (unit || mega || bard || hwei || redemption || warpOnly || system === "stellar_convergence/suction") {
          const center = fx.root.position.clone();
          const batch = fx.batches.get(index);
          if (batch?.mesh.visible && !layer.trail) {
            const row = batch.mesh.geometry.getAttribute("p0");
            center.set(row.getY(0), row.getZ(0), row.getW(0));
            batch.mesh.localToWorld(center);
          }
          eye.position.copy(center).add(new T.Vector3(1300, 2400, 1750));
          eye.lookAt(center);
          // The central crop misses both Voidglow rings on the 525-unit summon field.
          const span = system === "locket" ? 950 : system === "void_summoning" ? 620 : nexus && layer.name === "ringTexture" ? 1500 : redemption ? 650 : hwei && system.match(/(area|warning)/) ? 480 : mega && layer.name === "Trigger_" ? 900 : system === "gnar/swoosh" || (mega && system.includes("/warning")) ? 620 : 210;
          eye.left = eye.bottom = -span;
          eye.right = eye.top = span;
          eye.updateProjectionMatrix();
          return;
        }
        if (!beam) return;
        const center = new T.Vector3(0, 160, 1705);
        let span = 2000;
        if (layer.quadType !== 6) {
          const particle = fx.batches.get(index)?.mesh.geometry.getAttribute("p0");
          if (particle) center.set(particle.getY(0), particle.getZ(0) + fx.root.position.y, particle.getW(0));
          span = 220;
        }
        eye.position.copy(center).add(new T.Vector3(0, 3000, 1700));
        eye.lookAt(center);
        eye.left = eye.bottom = -span;
        eye.right = eye.top = span;
        eye.updateProjectionMatrix();
      }
      let peak = 0, peakTime = 0;
      for (const age of ages) {
        sample(age);
        if (!fx.drawn) continue;
        frameLayer();
        backdrop.capture(renderer, probe, eye, fx.root, fx.inputs);
        const count = difference(bare, pixels());
        if (count > peak) { peak = count; peakTime = age; }
      }
      if (!peak) { result.push({ name: layer.name, peak }); continue; }
      sample(peakTime);
      frameLayer();
      backdrop.capture(renderer, probe, eye, fx.root, fx.inputs);
      const material = track.materials[index], batch = fx.batches.get(index);
      const original = pixels();
      if (system === "sun_disc/shield" && layer.name === "distort") {
        // Blue melee minion rest sphere and dynamic centre, measured by model-height.
        // Compare on the multisampled screen at battle scale as well as at close range.
        const lane = new T.Mesh(new T.PlaneGeometry(4000, 4000), new T.MeshBasicMaterial({ colorWrite: false }));
        lane.rotation.x = -Math.PI / 2;
        lane.renderOrder = -2_000_000_000;
        const p = batch.mesh.geometry.getAttribute("p0");
        const y = fx.root.position.y;
        const camera = eye.clone();
        const scale = 30.5 / 124.629;
        const chestY = 14.153;
        fx.root.scale.setScalar(scale);
        fx.root.position.y = chestY - p.getZ(0) * scale;
        eye.position.set(0, 2400 + chestY, 1750);
        eye.lookAt(0, chestY, 0);
        for (const span of [75, 210, 320]) {
          eye.left = eye.bottom = -span;
          eye.right = eye.top = span;
          eye.updateProjectionMatrix();
          const clear = pixels();
          probe.add(lane);
          lane.position.y = 0;
          const clipped = difference(clear, pixels());
          lane.position.y = 36;
          const covered = difference(clear, pixels());
          probe.remove(lane);
          if (clipped || !covered) throw Error("sun_disc/shield at span " + span + " clipped " + clipped + ", covered " + covered);
        }
        lane.geometry.dispose();
        lane.material.dispose();
        fx.root.position.y = y;
        fx.root.scale.setScalar(1);
        eye.copy(camera);
      }
      let goldPixels;
      if (system === "sun_disc/hit" && layer.name === "flash") {
        // An untextured translucent quad can be bright without saturating to white.
        // Both checkerboards have R - B <= 25. The native flares have a warm core.
        goldPixels = 0;
        for (let i = 0; i < original.length; i += 4)
          if (original[i] - original[i + 2] > 35) goldPixels++;
        if (goldPixels < peak * .02) throw Error(system + "/" + layer.name + " missing golden flare");
      }
      if (!difference(bare, original)) throw Error(system + "/" + layer.name + " missing at its selected frame");
      let frontPixels;
      if (foreground) {
        if (layer.erosion) {
          const fixedQuad = layer.fixedAlphaUV && !layer.meshFile;
          if (!!material.uniforms.has.value.z === !!fixedQuad)
            throw Error(system + "/" + layer.name + " uses the wrong erosion shader");
        }
        // An opaque, depth-only foreground keeps the background identical for
        // the comparison while covering the entire emitter at the same age.
        eye.getWorldDirection(foreground.position).multiplyScalar(eye.near + 1).add(eye.position);
        foreground.quaternion.copy(eye.quaternion);
        foreground.scale.setScalar(eye.right - eye.left);
        probe.add(foreground);
        backdrop.capture(renderer, probe, eye, fx.root, fx.inputs);
        frontPixels = difference(bare, pixels());
        // Pantheon's DarkGlow reads the foreground through the soft depth channel
        // even though the hardware depth test is disabled.
        const ignoresDepth = !!(layer.miscRenderFlags & 1) && !(pantheon && layer.soft);
        if (ignoresDepth !== (frontPixels > 0))
          throw Error(system + "/" + layer.name + " foreground depth left " + frontPixels + " pixels");
        probe.remove(foreground);
        backdrop.capture(renderer, probe, eye, fx.root, fx.inputs);
      }
      if (layer.meshFace) {
        if (material.side !== (layer.meshFace === "front" ? T.BackSide : T.FrontSide)) throw Error(layer.name + " mesh winding");
      } else if (layer.meshFile && material.side !== T.DoubleSide) throw Error(layer.name + " lost its reverse face");
      let vertexFade = 0, reverseFace = 0;
      if (layer.meshFile) {
        const color = batch.mesh.geometry.getAttribute("color");
        const saved = color.array.slice();
        const refracts = material.defines.QUAD_DISTORTION;
        for (let i = 0; i < color.count; i++) {
          if (refracts) color.setXYZW(i, 0, 0, 0, 0);
          else color.setW(i, 1);
        }
        color.needsUpdate = true;
        vertexFade = difference(original, pixels());
        if (refracts) {
          if (vertexFade) throw Error(layer.name + " samples SCB colour in distortion_mesh_vs");
        } else if (corrosion) {
          // None of the seven Morgana W meshes carries an SCB vertex color block.
          if (vertexFade || saved.some((v, i) => v !== color.array[i]))
            throw Error(system + "/" + layer.name + " unexpected vertex alpha");
        } else if (!unit && !stellar && !mega && !hwei && !bard && !redemption && !layer.sphereRim && !vertexFade) throw Error(layer.name + " lost native vertex alpha");
        color.array.set(saved);
        color.needsUpdate = true;
      }
      if (layer.name === "Floor_Aura" || layer.name === "End_FloorAura") {
        eye.position.y *= -1;
        eye.lookAt(0, 0, 0);
        reverseFace = difference(bare, pixels());
        eye.position.y *= -1;
        eye.lookAt(0, 0, 0);
      }
      if (layer.distortion) {
        probe.background = new T.Color(light ? 0xc7cbb5 : 0x283848);
        fx.root.visible = false;
        const flat = pixels();
        fx.root.visible = true;
        // Isolate displacement from the authored sprite, ramp and particle RGB.
        // For dual passes the early backdrop must be neutral before the late capture.
        const image = material.uniforms.image.value, ramp = material.uniforms.ramp.value;
        const savedTint = warpOnly && batch.data.array.slice();
        if (bard || warpOnly) {
          material.uniforms.image.value = library.white;
          material.uniforms.ramp.value = library.white;
        }
        if (savedTint) {
          const p1 = batch.mesh.geometry.getAttribute("p1");
          const p2 = batch.mesh.geometry.getAttribute("p2");
          for (let i = 0; i < p1.count; i++) {
            p1.setW(i, 1);
            p2.setXY(i, 1, 1);
          }
          batch.data.needsUpdate = true;
        }
        backdrop.capture(renderer, probe, eye, fx.root, fx.inputs);
        if (difference(flat, pixels())) throw Error(layer.name + " tinted a neutral flat surface");
        if (savedTint) {
          batch.data.array.set(savedTint);
          batch.data.needsUpdate = true;
        }
        material.uniforms.image.value = image;
        material.uniforms.ramp.value = ramp;
        probe.background = pattern;
        backdrop.capture(renderer, probe, eye, fx.root, fx.inputs);
      }
      if (layer.fixedAlphaUV) {
        const map = material.uniforms.image;
        const source = map.value;
        // Mesh erosion follows the scrolling primary UV independently of the fixed alpha.
        // Check that path with the authored texture, then isolate just the alpha sampler.
        const inputs = material.uniforms.has.value, erosion = inputs.z;
        inputs.z = 0;
        if (system === "corrosion/cast" && layer.name === "Temp_Mesh1") {
          if (!erosion) throw Error("Morgana W pillar lost its erosion map");
          if (!difference(original, pixels())) throw Error("Morgana W pillar erosion had no effect");
        }
        map.value = maskProbe;
        const held = pixels();
        const scroll = batch?.mesh.geometry.getAttribute("p6");
        if (scroll) {
          for (let i = 0; i < scroll.count; i++) scroll.setX(i, scroll.getX(i) + 0.5);
          scroll.data.needsUpdate = true;
        } else {
          for (const group of fx.overlays.values()) group.material.uniforms.p6.value.x += 0.5;
        }
        if (!difference(bare, held)) throw Error(system + "/" + layer.name + " mask probe invisible");
        if (difference(held, pixels()))
          throw Error(system + "/" + layer.name + " separate alpha mask moved with color UVs");
        map.value = source;
        inputs.z = erosion;
        sample(peakTime);
      }
      if (layer.quadType === 11) {
        for (const overlay of fx.overlays.values()) overlay.material.uniforms.p2.value.z = 0;
      } else {
        const alpha = batch.mesh.geometry.getAttribute("p2");
        for (let i = 0; i < alpha.count; i++) alpha.setZ(i, 0);
        alpha.data.needsUpdate = true;
      }
      // The native quad distortion shader reads opacity from the lifetime texture.
      const nativeWarp = material.defines.QUAD_DISTORTION;
      if (warpOnly && !nativeWarp) throw Error(system + "/" + layer.name + " lost distortion mask");
      // Some emitters bind no lifetime ramp. Its identity fallback is opaque.
      const coverage = layer.colorFile ? material.uniforms.ramp : material.uniforms.normalMap;
      const originalCoverage = coverage.value;
      const clear = nativeWarp && new T.DataTexture(new Uint8Array([255,255,255,0]), 1, 1);
      if (clear) { clear.needsUpdate = true; coverage.value = clear; }
      const residual = difference(bare, pixels());
      if (clear) { coverage.value = originalCoverage; clear.dispose(); }
      result.push({ name: layer.name, peak, peakTime, residual, vertexFade, reverseFace, fixedMask: !!layer.fixedAlphaUV, frontPixels, goldPixels });
    }
    if (ground) { ground.geometry.dispose(); ground.material.dispose(); }
    if (foreground) { foreground.geometry.dispose(); foreground.material.dispose(); }
    pattern.dispose();
    if (system === "pantheon/enraged") fx.sources[1].material.dispose();
    host?.geometry.dispose();
    host?.material.dispose();
    fx.dispose();
    if (fineGrid) renderer.setSize(256, 256);
    return result;
  };
  // A mean over a circle still detects the correct radius with half its arcs missing.
  window.scanRim = async (system, layer, ages, from, to, checkTint = false, scale = 1) => {
    const track = await library.load(system);
    const probe = new T.Scene(), side = 864, center = side / 2;
    probe.background = new T.Color(0);
    const eye = new T.OrthographicCamera(-center, center, center, -center, 1, 4000);
    eye.position.y = 2000;
    eye.up.set(0, 0, -1);
    eye.lookAt(0, 0, 0);
    const size = renderer.getSize(new T.Vector2());
    const gl = renderer.getContext(), pixels = new Uint8Array(side * side * 4);
    const actors = (checkTint ? [false, true] : [false]).map(enemy => {
      const fx = new ParticleActor(system, track);
      fx.onlyLayers = new Set([layer]);
      fx.enemyTint = enemy;
      fx.root.scale.setScalar(scale);
      fx.root.position.y = 30;
      return fx;
    });
    renderer.setSize(side, side);
    const result = [];
    try {
      for (const age of ages) {
        for (const fx of actors) fx.sample(age, "high", new Set());
        // Both casts share the loaded material. Repaint the ally after the enemy.
        for (const fx of checkTint ? [...actors, actors[0]] : actors) {
          probe.add(fx.root);
          renderer.render(probe, eye);
          gl.readPixels(0, 0, side, side, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          probe.remove(fx.root);
          let peak = 0, radius = 0, rgb;
          const levels = [];
          for (let r = from; r <= to; r++) {
            const sums = [0, 0, 0];
            for (let sample = 0; sample < 256; sample++) {
              const angle = sample * Math.PI / 128;
              const x = Math.floor(center + r * Math.cos(angle));
              const y = Math.floor(center + r * Math.sin(angle));
              for (let c = 0; c < 3; c++) sums[c] += pixels[(y * side + x) * 4 + c];
            }
            const level = Math.max(...sums);
            levels.push(level);
            if (level > peak) {
              peak = level;
              radius = r;
              rgb = sums.map(v => v / 256);
            }
          }
          // The red cage has a second bright track outside the shared GroundRing line.
          const peaks = levels.flatMap((v, i) =>
            v > levels[i - 1] && v >= levels[i + 1] && v >= peak * .9 ? [from + i] : []);
          result.push({ age, ...(checkTint ? { enemy: fx.enemyTint } : { peaks }), radius, rgb });
        }
      }
      return result;
    } finally {
      actors.forEach(fx => fx.dispose());
      renderer.setSize(size.x, size.y);
    }
  };
  window.redemptionRim = async (system) => {
    const track = await library.load(system), fx = new ParticleActor(system, track);
    fx.onlyLayers = new Set(track.layers.filter(l => l.name.includes("RingStatic")).map(l => l.name));
    const probe = new T.Scene(), span = 670, side = 640;
    probe.background = new T.Color(0x343a42);
    probe.add(fx.root);
    const eye = new T.OrthographicCamera(-span, span, span, -span, 1, 4000);
    eye.position.y = 2000;
    eye.up.set(0, 0, -1);
    eye.lookAt(0, 0, 0);
    const originalSize = renderer.getSize(new T.Vector2());
    renderer.setSize(side, side);
    const gl = renderer.getContext(), pixels = new Uint8Array(side * side * 4);
    const ages = system.endsWith("_red") ? [1.4, 1.5, 2, 2.3] : [.25, .75, 1.5, 2.3];
    try {
      for (const age of ages) {
        fx.sample(age, "high", new Set());
        renderer.render(probe, eye);
        gl.readPixels(0, 0, side, side, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        for (let degree = 0; degree < 360; degree++) {
          const theta = Math.PI * degree / 180;
          let peak = 0;
          // Include the halo around the four ornaments in the source texture.
          for (let r = 527; r <= 550; r++) {
            const x = Math.floor(side / 2 * (1 + r * Math.cos(theta) / span));
            const y = Math.floor(side / 2 * (1 + r * Math.sin(theta) / span));
            const offset = (y * side + x) * 4;
            for (let c = 0; c < 3; c++) peak = Math.max(peak, Math.abs(pixels[offset + c] - pixels[c]));
          }
          if (peak <= 2) throw Error(system + " missing rim at " + degree + " degrees, age " + age);
        }
      }
    } finally {
      renderer.setSize(originalSize.x, originalSize.y);
      fx.dispose();
    }
  };
  // With a fixed normal, the refracted red/blue boundary is a pixel ruler.
  window.bardWarpPixels = async () => {
    const sys = "stasis/native/impact", track = await library.load(sys);
    const fx = new ParticleActor(sys, track);
    fx.onlyLayers = new Set(["distort"]);
    fx.sample(0.25, "high", new Set());
    const room = new T.Scene(), eye = new T.OrthographicCamera(-400,400,400,-400,1,4000);
    eye.position.set(0,1000,0); eye.up.set(0,0,-1); eye.lookAt(0,0,0);
    const pattern = new T.DataTexture(new Uint8Array([255,0,0,255, 0,0,255,255]), 2, 1);
    const normal = new T.DataTexture(new Uint8Array([160,128,255,255]), 1, 1);
    pattern.needsUpdate = normal.needsUpdate = true;
    room.background = pattern; room.add(fx.root);
    const uniforms = track.materials[track.layers.findIndex(l => l.name === "distort")].uniforms;
    const saved = [uniforms.normalMap.value, uniforms.image.value, uniforms.ramp.value, uniforms.warp.value];
    uniforms.normalMap.value = normal; uniforms.image.value = uniforms.ramp.value = library.white;
    const gl = renderer.getContext();
    try {
      const shifts = [1,2].map(zoom => {
        eye.zoom = zoom; eye.updateProjectionMatrix();
        backdrop.capture(renderer, room, eye, fx.root, fx.inputs);
        renderer.render(room, eye);
        const row = new Uint8Array(128*4);
        gl.readPixels(0,128,128,1,gl.RGBA,gl.UNSIGNED_BYTE,row);
        let shift = 0;
        for (let i = 0; i < row.length; i += 4) if (row[i+2] > row[i]) shift++;
        return shift;
      });
      // Refracting an already blended ground rune at zero displacement must
      // return its screen colour. A linear offscreen blend is visibly brighter.
      const rune = new T.Mesh(new T.PlaneGeometry(800,800),
        new T.MeshBasicMaterial({ color: 0xffc24a, transparent: true, opacity: 0.45, depthWrite: false }));
      rune.rotation.x = -Math.PI / 2;
      room.add(rune);
      uniforms.warp.value = 0;
      const center = () => {
        renderer.render(room, eye);
        const pixel = new Uint8Array(4);
        gl.readPixels(115,128,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        return [...pixel];
      };
      fx.root.visible = false;
      const bare = center();
      fx.root.visible = true;
      backdrop.capture(renderer, room, eye, fx.root, fx.inputs);
      const neutral = center();
      rune.geometry.dispose(); rune.material.dispose();
      return { shifts, bare, neutral };
    } finally {
      [uniforms.normalMap.value, uniforms.image.value, uniforms.ramp.value, uniforms.warp.value] = saved;
      fx.dispose(); pattern.dispose(); normal.dispose();
    }
  };
  // Mark each source in the otherwise unused serial channel. Inspect the
  // actual index buffer, including after rewinding and reusing a larger batch.
  window.checkChildStrips = async system => {
    const track = await library.load(system);
    const result = {};
    for (const quality of ["high", "low"]) {
      const fx = new ParticleActor(system, track);
      let segments = 0, maxStrips = 0;
      for (const frame of [...Array.from({ length: 300 }, (_, i) => i), 50, 50, 10, 101]) {
        const age = frame / 60;
        fx.live.advanceTo(age);
        const { rows, offsets, trailEnds } = fx.live;
        for (const [i, ends] of trailEnds.entries()) {
          if (!ends) continue;
          let row = offsets[i];
          for (const [source, end] of ends.entries())
            while (row < end) rows[row++ * track.width] = source;
        }
        fx.sample(age, quality, new Set(), false);
        for (const [i, { mesh, data }] of fx.batches) {
          if (!trailEnds[i] || !mesh.visible) continue;
          const geo = mesh.geometry, indices = geo.index.array;
          const drawn = new Set();
          for (let j = 0; j < geo.drawRange.count; j += 6) {
            const source = data.array[indices[j] * track.width];
            for (let k = 1; k < 6; k++)
              if (data.array[indices[j + k] * track.width] !== source)
                throw Error(system + " connected child trails at frame " + frame);
            drawn.add(source);
            segments++;
          }
          maxStrips = Math.max(maxStrips, drawn.size);
        }
      }
      if (maxStrips < 3) throw Error(system + " lost simultaneous child trails");
      result[quality] = { segments, maxStrips };
      fx.dispose();
    }
    return result;
  };

  // A seek may have the end of a fast stride immediately. Playback can
  // paint the stopped trail before that endpoint reaches pose history.
  window.delayedStride = async () => {
    const name = "voidmite/hatch", track = await library.load(name);
    // On update five a static bit expires after the two trails emit.
    // The 32-slot pool first hits its limit and then falls back to 31.
    // A previous faster pose would already have grown it to 64.
    const burst = warm => {
      let speed = 2400;
      const distance = t => Math.min(t, .05) * 2200 + Math.max(t - .05, 0) * speed;
      const run = track.createSocketLive(distance)(79);
      if (warm) {
        run.advanceTo(.075);
        run.advanceTo(0);
      }
      speed = 1667;
      run.advanceTo(.0875);
      return [...run.offsets];
    };
    for (const warm of [false, true])
      if (burst(warm).join() !== "0,0,18,36") throw Error("missing hatch births when a bit expires");
    // Sett's hand at 50, 100 and 116.67 ms. Both variants fill 64 slots
    // on update seven before four old particles retire. Losing births
    // here also erases a later emitter, even on uninterrupted playback.
    for (const [system, d1, d2, d3, expected] of [
      ["sett/anim_w_max_swipe", 98.198, 137.428, 145.354, "0,2,3,4,31,62,66,71,72,73"],
      ["sett/anim_w_min_swipe", 80.685, 170.523, 179.450, "0,1,2,3,4,31,62,66,71,72"],
    ]) {
      const distance = t => Math.min(t * 20, 1) * d1 +
        Math.min(1, Math.max(0, t * 20 - 1)) * (d2 - d1) +
        Math.max(0, t * 60 - 6) * (d3 - d2);
      const swipe = (await library.load(system)).createSocketLive(distance)(79);
      for (const age of [.05, .1, .125, 0, .125]) {
        swipe.advanceTo(age);
        if (age === .125 && swipe.offsets.join() !== expected)
          throw Error(system + " lost births on the seventh update: " + swipe.offsets.join());
      }
    }
    const path = Array.from({ length: 28 }, (_, i) => ({
      age: i / 20, position: new T.Vector3(i * 3 + (i === 27 ? 25 : 0), 0, 0),
      orientation: new T.Quaternion(),
    }));
    function run(delayed) {
      const fx = new ParticleActor(name, track, "delayed HEAD");
      fx.root.scale.setScalar(.44);
      fx.root.position.copy(path.at(-1).position);
      fx.socketStopped = true;
      if (delayed) {
        fx.seedTrail(path.slice(0, -1), 0);
        fx.sample(1.3375, "high", new Set(), true, 40 / 30, false, true);
      }
      fx.seedTrail(path, 0);
      fx.sample(1.4, "high", new Set(), true, 40 / 30);
      const strips = ["Rip_texture_Trail", "Rip_blur_Trail"].map(layer => {
        const { mesh } = fx.batches.get(track.layers.findIndex(l => l.name === layer));
        const { attributes, drawRange } = mesh.geometry;
        if (!mesh.visible || drawRange.count < 6) throw Error(layer + " lost its last stride");
        const n = (drawRange.count / 6 + 1) * 2;
        return [n, ...attributes.position.array.slice(0, 3 * n), ...attributes.uv.array.slice(0, 2 * n)];
      });
      fx.dispose();
      return strips;
    }
    return [run(true), run(false)];
  };

  // Check the generated vertex stream as well as the material. Each
  // synthetic joint travels at 300 native units/s at two visual scales.
  window.posedWakes = async () => {
    const report = [];
    for (const [name, layer] of [
      ["sett/anim_w_max_swipe", "Pantheon"],
      ["sett/anim_w_min_swipe", "Pantheon1"],
      ["voidmite/hatch", "Rip_texture_Trail"],
      ["jax/idle_weapon_vfx", "Idle_Trail"],
      ["gwen/anim_q_hand_trail", "Strands_Ribbon"],
      ["teemo/bolt", "MAIN_TRAIL"],
    ]) {
      const track = await library.load(name);
      const index = track.layers.findIndex(l => l.name === layer);
      const config = track.layers[index].trail;
      const release = name === "teemo/bolt";
      const at = release ? .25 : .2;
      const stop = release ? .2 : Infinity;
      function run(scale, jump, speed = 300) {
        const fx = new ParticleActor(name, track, "moving joint");
        fx.root.scale.setScalar(scale);
        const joint = age => ({ age, position: new T.Vector3(Math.min(stop, age) * speed * scale, 0, 0),
          orientation: new T.Quaternion() });
        function draw(age, temporary = false) {
          fx.root.position.copy(joint(age).position);
          fx.sample(age, "high", new Set(), true, stop, false, temporary);
        }
        if (jump) fx.seedTrail([0,.05,.1,.15].map(joint), 0);
        else {
          for (let t = 0; t < 4; t++) {
            draw(t / 20);
            draw(t / 20 + .0125, true);
          }
          draw(.2);
        }
        draw(at);
        const mesh = fx.batches.get(index)?.mesh;
        const knots = mesh?.visible ? mesh.geometry.drawRange.count / 6 + 1 : 0;
        const u = [], vertices = [];
        const { rows, offsets } = fx.live;
        let error = 0;
        for (let i = 0; i < knots; i++) {
          const row = config.smoothing === 2 ? offsets[index] + i : offsets[index] + knots - 1 - i;
          const born = rows[row * track.width + 38];
          const value = mesh.geometry.attributes.uv.getX(2 * i);
          u.push(value);
          const xyz = mesh.geometry.attributes.position;
          for (const v of [2 * i, 2 * i + 1]) vertices.push(xyz.getX(v), xyz.getY(v), xyz.getZ(v));
          error = Math.max(error, Math.abs(value - speed * born / config.tiling.constant[0]));
        }
        fx.dispose();
        return { u, vertices, error };
      }
      const live = run(.44, false), seek = run(.44, true), larger = run(.8, true);
      const still = run(.44, false, 0);
      const delta = (a, b) => a.length !== b.length ? Infinity :
        Math.max(0, ...a.map((v, i) => Math.abs(v - b[i])));
      report.push({ name, n: live.u.length, still: still.u.length,
        error: Math.max(live.error, seek.error, larger.error),
        uv: Math.max(delta(live.u, seek.u), delta(live.u, larger.u)),
        vertices: delta(live.vertices, seek.vertices) });
    }
    return report;
  };

  // Lay two consecutive WAKE intervals flat. Read the real material
  // on both sides of their shared coordinate and compare the two interiors.
  window.trailSeam = async (system, layer) => {
    const track = await library.load(system);
    const index = track.layers.findIndex(l => l.name === layer);
    if (track.layers[index]?.trail?.mode !== 1)
      throw Error("Expected a WAKE layer: " + system + "/" + layer);
    const geo = new T.PlaneGeometry(2, 2);
    const uv = geo.getAttribute("uv");
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * 2);
    geo.setAttribute("color", new T.Float32BufferAttribute(new Float32Array(16).fill(1), 4));
    for (let i = 0; i < 10; i++) {
      const v = i === 1 ? [1,1,1,1] : i === 2 ? [1,1,1,0] : i === 5 ? [1,0,1,1] : [0,0,0,0];
      geo.setAttribute("p" + i, new T.Float32BufferAttribute([...v,...v,...v,...v], 4));
    }
    const swatchScene = new T.Scene();
    swatchScene.add(new T.Mesh(geo, track.materials[index]));
    const front = new T.OrthographicCamera(-1, 1, 1, -1, .1, 10);
    front.position.z = 2;
    const target = new T.WebGLRenderTarget(256, 256);
    renderer.setRenderTarget(target);
    function draw() {
      renderer.render(swatchScene, front);
      const pixels = new Uint8Array(256 * 256 * 4);
      renderer.readRenderTargetPixels(target, 0, 0, 256, 256, pixels);
      return pixels;
    }
    const pixels = draw();
    // Faint strips and masks can hide the wrong U range. Measure a known
    // gradient through the same shader and also check the actual texture.
    const minigun = system === "jinx/bullet" && layer === "Trail_Darkness";
    const ground = /^(ekko|gwen|lulu|missfortune|missfortune_w|teemo)\//.test(system);
    const ageScroll = minigun || system === "explosive_cask/flight";
    const image = track.materials[index].uniforms.image;
    const original = image.value;
    let gradient, contrast;
    if (minigun || ground) {
      // An additive glow with two low channels multiplies down to zero.
      // Keep alpha opaque for that blend and exercise alpha on the others.
      const additive = track.layers[index].blendMode === 4;
      const data = Uint8Array.from({ length: 256 * 4 }, (_, i) => additive && i % 4 === 3 ? 255 : i >> 2);
      gradient = new T.DataTexture(data, 256, 1);
      gradient.wrapS = T.RepeatWrapping;
      gradient.needsUpdate = true;
      image.value = gradient;
      contrast = draw();
    }
    let wrapError;
    if (system === "turret/blue_bolt" || ageScroll || ground) {
      // Cancel scroll with opposite WAKE travel. Blue bolts cross a wrap.
      // For cask and minigun, follow the first knot for 20 ticks at 120 Hz:
      // 1.5 cycles/s * 20/120 = 1/4 texture = 3.5 WAKE intervals.
      const live = track.createLive(345);
      const speed = layer === "trail3" ? 2 : 2.3;
      const frame = Math.ceil(60 / speed);
      const scroll = geo.getAttribute("p6");
      function phaseAt(time) {
        live.advanceTo(time);
        if (live.offsets[index] === live.offsets[index + 1]) throw Error("Missing knot: " + layer);
        const start = live.offsets[index] * track.width;
        if (ground && live.rows[start + 26] !== 0) throw Error("Unexpected WAKE frame: " + system + "/" + layer);
        return live.rows[start + 24];
      }
      function atPhase(phase) {
        for (let i = 0; i < scroll.count; i++) scroll.setX(i, phase);
        scroll.needsUpdate = true;
        return draw();
      }
      // Some emitters have non-linear age curves. Follow the same knot
      // over two live steps and undo its measured whole-texture scroll.
      const start = system === "missfortune_w/trail" ? 2 : 1;
      const first = phaseAt(ground ? start / track.liveHz : ageScroll ? 10 / 120 : (frame - 1) / 60);
      const last = phaseAt(ground ? (start + 2) / track.liveHz : ageScroll ? 30 / 120 : frame / 60);
      const before = atPhase(first);
      const shift = ground ? (last - first) / track.layers[index].cell[0] :
        ageScroll ? 3.5 : speed / (60 * track.layers[index].cell[0]);
      for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) - shift);
      uv.needsUpdate = true;
      const after = atPhase(last);
      wrapError = after.reduce((total, value, i) => total + Math.abs(value - before[i]), 0) / after.length;
    }
    image.value = original;
    gradient?.dispose();
    renderer.setRenderTarget(null);
    target.dispose();
    geo.dispose();
    function difference(a, b, data = pixels) {
      let total = 0;
      for (let y = 0; y < 256; y++) {
        for (let c = 0; c < 4; c++)
          total += Math.abs(data[4*(256*y+a)+c] - data[4*(256*y+b)+c]);
      }
      return total;
    }
    // Thin oblique strands also change sharply *within* each interval.
    // The join should have no more contrast than the neighboring slopes.
    const slope = (difference(126,127) + difference(128,129)) / 2;
    return { seam: difference(127,128), slope, interior: difference(48,176), wrapError,
      ...(contrast && { gradientInterior: difference(48,176,contrast), gradientSeam: difference(127,128,contrast),
        gradientRight: difference(151,225,contrast) }) };
  };

  // Skin0 selects a random yaw over a full turn and aims every streak along
  // its velocity. The first visible sample must already reflect that direction.
  window.fearStreaks = async () => {
    const track = await library.load("aatrox/r_fear");
    const run = track.createLive(79), slot = track.layers.findIndex(l => l.name === "Shockwave");
    run.advanceTo(1 / 30);
    const angles = [];
    for (let row = run.offsets[slot]; row < run.offsets[slot + 1]; row++) {
      const at = row * track.width, x = run.rows[at + 1], z = run.rows[at + 3];
      angles.push((x * run.rows[at + 13] + z * run.rows[at + 19]) / Math.hypot(x, z));
    }
    const frame = run.rows.slice(0, run.offsets.at(-1) * track.width);
    run.advanceTo(0.7);
    run.advanceTo(1 / 30);
    if (!frame.every((v, i) => v === run.rows[i])) throw Error("rewound burst differs");
    const other = track.createLive(80);
    other.advanceTo(1 / 30);
    if (frame.every((v, i) => v === other.rows[i])) throw Error("casts share a random stream");
    return angles;
  };

  window.jinxStreakTurn = async () => {
    const name = "jinx/passive_buff", track = await library.load(name);
    const speedLines = new ParticleActor(name, track);
    const sample = age => speedLines.sample(age, "high", new Set(), true);
    sample(0);
    sample(0.1);
    const axes = () => {
      const geo = speedLines.root.getObjectByName("Streaks").geometry;
      const ids = geo.getAttribute("p0"), p3 = geo.getAttribute("p3"), p4 = geo.getAttribute("p4");
      const result = new Map();
      for (let i = 0; i < geo.instanceCount; i++)
        result.set(ids.getX(i), new T.Vector3(p3.getX(i), p3.getW(i), p4.getZ(i)).applyQuaternion(speedLines.root.quaternion));
      return result;
    };
    const [first, before] = axes().entries().next().value;
    speedLines.root.rotation.y = Math.PI / 2;
    sample(0.2);
    const turn = before.angleTo(axes().get(first));
    speedLines.dispose();
    return turn;
  };

  // A packed skin and a skin with the original UVs must sample the same particle texels.
  // Use one mesh and one live instance so only the host UV encoding changes.
  window.packedSkinUv = async (name, age) => {
    const track = await library.load(name);
    const effect = new ParticleActor(name, track);
    const geometry = new T.PlaneGeometry(2, 2);
    const host = new T.Mesh(geometry, new T.MeshBasicMaterial());
    if (name === "aatrox/passive_sheathe") host.material.name = "Sword";
    effect.sources = [host];
    const probe = new T.Scene(), eye = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 5);
    eye.position.z = 2;
    probe.add(effect.root);
    const target = new T.WebGLRenderTarget(32, 32);
    renderer.setRenderTarget(target);
    const draw = () => {
      effect.sample(age, "high", new Set(), false);
      renderer.render(probe, eye);
      const pixels = new Uint8Array(32 * 32 * 4);
      renderer.readRenderTargetPixels(target, 0, 0, 32, 32, pixels);
      return pixels;
    };
    const original = draw(), uv = geometry.getAttribute("uv");
    const map = new T.Texture();
    map.offset.set(0.125, 0.25);
    map.repeat.set(16, 8);
    host.material.map = map;
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, (uv.getX(i) - map.offset.x) / map.repeat.x, (uv.getY(i) - map.offset.y) / map.repeat.y);
    }
    uv.needsUpdate = true;
    const packed = draw();
    renderer.setRenderTarget(null);
    target.dispose(); effect.dispose(); geometry.dispose(); map.dispose(); host.material.dispose();
    const channel = name === "stasis/native/body" ? 1 : 3;
    const shades = new Set(original.filter((_value, i) => i % 4 === channel));
    return { shades: shades.size, different: packed.filter((v, i) => Math.abs(v - original[i]) > 1).length };
  };

  // Feed one known index texel to the production fragment shader. Read back
  // the RGB sampled from Skin0's palette and check the untouched source alpha.
  window.swordPalette = async () => {
    const index = new T.DataTexture(new Uint8Array([198, 168, 33, 155]), 1, 1);
    index.needsUpdate = true;
    const probe = new T.Scene(), geometry = new T.PlaneGeometry(2, 2);
    const mesh = new T.Mesh(geometry);
    probe.add(mesh);
    const target = new T.WebGLRenderTarget(2, 2);
    target.texture.colorSpace = T.SRGBColorSpace;
    const pixel = new Uint8Array(4);
    const results = {};
    for (const name of ["aa_trail_01", "aa_trail_02", "aa_trail_03", "r_attack_01", "r_attack_02",
      "passive_trail", "passive_ready", "passive_hit"]) {
      const track = await library.load("aatrox/" + name);
      const rows = [];
      for (const [i, source] of track.materials.entries()) {
        if (!source.defines.NATIVE_PALETTE) continue;
        const material = source.clone();
        material.uniforms.paletteMap.value = source.uniforms.paletteMap.value;
        material.uniforms.image.value = index;
        material.uniforms.has.value.set(0, 0, 0, 0);
        material.uniforms.blendMode.value = 1;
        material.defines = { NATIVE_PALETTE: 1 };
        material.blending = T.NoBlending;
        material.side = T.DoubleSide; // The palette swatch uses a screen quad, not the native SCB winding.
        material.vertexShader = `varying vec2 at,at2,lookup; varying vec4 tint,frameUV;
          varying float nativeScale,erosion;
          void main(){at=at2=lookup=vec2(.5);tint=vec4(1.);frameUV=vec4(0.);
          nativeScale=1.;erosion=0.;gl_Position=vec4(position.xy,0.,1.);}`;
        mesh.material = material;
        renderer.setRenderTarget(target);
        renderer.render(probe, camera);
        renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
        rows.push({ layer: track.layers[i].name, pixel: [...pixel] });
        material.dispose();
      }
      results[name] = rows;
    }
    renderer.setRenderTarget(null);
    target.dispose(); index.dispose(); geometry.dispose();
    return results;
  };

  // The reference camera puts the outer edges of these quads on known
  // terrain pixels. Their bright or subtractive centers must still render.
  window.edgePixels = async (name, frame, probes) => {
    actor?.dispose();
    renderer.setSize(152, 132);
    Object.assign(camera, { left: -380, right: 380, top: 330, bottom: -330 });
    camera.position.set(0, 3240, 2351);
    camera.far = 13000;
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    scene.background = new T.Color(0x78857c);
    const track = await library.load(name);
    actor = new ParticleActor(name, track);
    scene.add(actor.root);
    actor.sample(frame / track.liveHz, "high", new Set(), false);
    backdrop.capture(renderer, scene, camera, actor.root, actor.inputs);
    renderer.render(scene, camera);
    const canvas = document.createElement("canvas");
    canvas.width = 152;
    canvas.height = 132;
    const pixels = canvas.getContext("2d");
    pixels.drawImage(renderer.domElement, 0, 0);
    const read = ([x, y]) =>
      Array.from(pixels.getImageData(x, y, 1, 1).data).slice(0, 3);
    return {
      edge: probes.map(read),
      corner: read([0, 0]),
      center: read([76, 66]),
    };
  };
  window.draw = async (name, layer, frame, mode) => {
    actor?.dispose();
    const track = await library.load(name);
    actor = new ParticleActor(name, track);
    scene.add(actor.root);
    const muted = new Set(
      track.layers.map((l) => l.name).filter((n) => n !== layer),
    );
    actor.sample((frame + 0.5) / track.liveHz, "high", muted, false);
    if (!actor.drawn) throw Error("No visible geometry for " + layer);
    actor.root.visible = mode !== "bare";
    scene.background = mode === "reference" ? ground : null;
    renderer.setClearColor(0, 0);
    if (["terrain", "rift", "bare"].includes(mode)) {
      const texture = await new T.TextureLoader().loadAsync(
        mode === "terrain" ? flatTerrain : "/play/media/battle/rift-arena.webp",
      );
      texture.colorSpace = T.SRGBColorSpace;
      scene.background = texture;
    }
    backdrop.capture(
      renderer,
      scene,
      camera,
      actor.root,
      actor.root.visible ? actor.inputs : 0,
    );
    renderer.render(scene, camera);
  };
}

const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL("../", import.meta.url)),
    contents: `import * as T from "three";
      import {ParticleLibrary, ParticleActor, ParticleBackdrop} from "./src/effects/particles/index";
      import {tapRange} from "./src/effects/bindings/pantheon";
      import {apexBeamFlight, beamWarmup} from "./src/effects/special/apex-artillery";
      import {apexBeamScale} from "./src/effects/size/calibration";
      import {worldPerParticleUnit} from "./src/effects/size/dimensions";
      import {missileOrientation} from "./src/effects/particles/index";
      Object.assign(window, {apexBeamFlight, beamWarmup, apexBeamScale, worldPerParticleUnit, missileOrientation});
      import {arrivalFlight} from "./src/effects/special/pantheon-arrival";
      import {arrivalScale} from "./src/bindings/pantheon-arrival";
      Object.assign(window, {arrivalFlight, arrivalScale});
      import {impactPixels} from "./tests/impact-centers.js";
      import {airModels} from "./tests/air-models.js";
      window.airModels = airModels;
      window.tapRange = tapRange;
      import {ruleEffectScale} from "./src/effects/size/calibration";
      import {GroundMarks} from "./src/models/unit-ground-marks";
      import {previewFloor} from "./src/terrain/terrain";
      window.previewFloor = previewFloor;
      import {HasteWind} from "./src/effects/special/movement";
      window.locketScale = ruleEffectScale.locket;
      import {fadedSurface} from "./src/models/surfaces";
      import {bodyFadeUniforms} from "./src/effects/special/body-fade";
      import {eventAnchors} from "./src/effects/event-anchors";
      (${installFixture.toString()})(T, ParticleLibrary, ParticleActor, ParticleBackdrop, GroundMarks, HasteWind, impactPixels, fadedSurface, bodyFadeUniforms, eventAnchors);`,
  },
  bundle: true,
  write: false,
});
async function run(browser) {
  const page = await browser.newPage({ viewport: { width: 256, height: 256 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.route("http://vfx.test/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === "/")
      return r.fulfill({
        contentType: "text/html",
        body: '<style>*{margin:0}body{background:#688060}canvas{display:block}</style><script defer src="/test.js"></script>',
      });
    if (path === "/test.js")
      return r.fulfill({
        contentType: "text/javascript",
        body: bundle.outputFiles[0].text,
      });
    if (path === "/play/media/battle/rift-arena.webp")
      return r.fulfill({
        path: fileURLToPath(
          new URL("../public/media/battle/rift-arena.webp", import.meta.url),
        ),
      });
    if (!/^\/play\/media\/models\/((kayle|kayle_ranged|aurelionsol|corki|voidling)\.glb|kayle-materials\/kayle_base_\w+\.png)$/.test(path) &&
        !/^\/play\/media\/vfx\/[a-f0-9]+\.(png|mesh\.json|vfx\.gz)$/.test(path))
      return r.abort();
    return r.fulfill({
      path: fileURLToPath(
        new URL("../public/" + path.slice(6), import.meta.url),
      ),
    });
  });
  await page.goto("http://vfx.test/");
  console.log("Air model wing and mesh beam samples", await page.evaluate(() => window.checkAirModels()));
  for (const args of [["samira/death_flash", "Temp_Mesh", .25], ["olaf/shield", "ShieldFacing1", .4]]) {
    const row = await page.evaluate(a => window.cameraMesh(...a), args);
    assert(row.facing && row.counts.every(n => n > 60), args[0] + " " + JSON.stringify(row));
    if (args[0] === "samira/death_flash") assert(row.single, "Keep the native backdrop culling");
  }
  for (const system of ["sona/cast", "sona/heal_self", "nocturne/cleave",
    "aurelionsol_r/tell", "aurelionsol_r/tell_enemy", "aurelionsol_r/strong_tell",
    "aurelionsol_r/impact", "aurelionsol_r/strong_impact", "corki/blast", "corki/big_blast", "corki/death",
    "teemo/blind", "tryndamere/rage", "samira/anim_sword_1", "garen/anim_q_land"]) {
    const rows = await page.evaluate(s => window.layerAlpha(s, false, true), system);
    assert.equal(rows.length, ["sona/heal_self", "tryndamere/rage"].includes(system) ? 2 : 1, system + " distortion layers");
    for (const row of rows)
      assert(row.peak > 0 && row.residual === 0, system + " " + JSON.stringify(row));
  }
  for (const [system, layer, expected] of [
    ["soul_tentacle/avatar", "Edges", [3.04, -4, 1]],
    ["aftershock/native/Buff", "RimLighting", [.59, -.5, 2]],
    ["fiddlesticks/idle_demon_arm_fresnel", "Avatar", [.1343]],
    ["void_gate/idle", "void1", [.835]],
  ]) {
    const actual = await page.evaluate(args => window.nativeReflection(...args), [system, layer]);
    assert.ok(actual.length === expected.length && expected.every((v, i) => Math.abs(actual[i] - v) < 1e-5), system + " " + layer);
  }
  for (const [system, layer] of [["void_spawn/glow", "blimp2"], ["ekko/end", "Lightning"]]) {
    const { simulated, drawn } = await page.evaluate(args => window.emptyMesh(...args), [system, layer]);
    console.log("empty native mesh", system, layer, simulated, drawn);
    assert(simulated > 0 && drawn.length > 0 && !drawn.includes(layer), system);
    if (system === "void_spawn/glow") assert.deepEqual(drawn, ["blimp", "blimp1"]);
  }
  console.log("impact centres", await page.evaluate(() => window.impactPixels()));
  const scrape = await page.evaluate(() => window.scrapeMotion());
  console.log("hand scrape, stone and spark counts and maximum errors", scrape);
  assert(scrape[0] > 0 && scrape[1] > 0 && scrape[2] < .001 && scrape[3] < .01);
  const drain = await page.evaluate(() => window.drainMotion());
  assert(drain.before && drain.after && drain.detached && drain.min > 0,
    "W_Tar sparks must travel along their birth +Z: " + JSON.stringify(drain));
  for (const [system, age, layer] of [
    ["sett/anim_ba_swipe_01", 0, "Temp_Mesh11"],
    ["sett/anim_ba_swipe_02", 0, "Temp_Mesh13"],
    ["ziggs/death", .012, "centerFlare"],
  ]) {
    const [release, nativeStep, later, seek] = await page.evaluate(args => window.firstUpdate(...args), [system, age]);
    assert(release.includes(layer), system + " missing " + layer);
    assert.deepEqual(release, nativeStep);
    assert.deepEqual(seek, release);
    if (system.startsWith("sett/")) assert.deepEqual(later, []);
    else assert(later.includes("Sparks1"), "delayed death particles");
  }
  // Birth at 1/30 s, lifetime .15 s. The next two displacements carry
  // weights 7/9 and 5/9 respectively, in their own world-space directions.
  const carried = [43.333, -8.333, 16.667];
  assert.deepEqual(await page.evaluate(() => window.carriedFlash()), [carried, carried]);
  const steam = (await page.evaluate(() => window.carriedSteam())).filter(p => p.born <= 7 / 60 + 1e-6);
  assert.ok(new Set(steam.map(p => p.life)).size > 1 && steam.some(p => p.dx > .01) && steam.some(p => Math.abs(p.dx) < .001),
    "sample both carried and detached steam " + JSON.stringify(steam));
  for (const {born, life, dx} of steam) {
    // The authored line runs from 0.2 to -4.8. A negative share does
    // not move the steam backwards as the caster steps forward.
    const expected = 60 * Math.max(0, .2 - 5 * (8 / 60 - born) / life);
    assert.ok(life >= .5 && life <= 1 && Math.abs(dx - expected) < .001, JSON.stringify({born, life, dx, expected}));
  }
  const [running, seeking, afterDeath] = await page.evaluate(() => window.pixContact());
  assert.ok(running.length > 1);
  assert.deepEqual(running, seeking, "detached Pix sparks keep their contact on a moving receiver");
  assert.deepEqual(running, afterDeath, "Pix sparks keep the contact if the receiver dies during a seek");
  for (const system of ["lulu/bolt", "lulu/pix"]) {
    const [flight, impact, next, later, done] = await page.evaluate(n => window.pixTail(n), system);
    assert.ok(flight.head && flight.particles > 0, system + " head and wake in flight");
    assert.ok(!impact.head && !next.head && impact.particles > 0 && next.particles > 0,
      system + " keeps the released layer through contact");
    assert.ok(next.particles <= impact.particles && later.particles <= next.particles);
    assert.equal(done.particles, 0);
    if (system === "lulu/pix") assert.equal(later.particles, 0);
  }
  const contact = await page.evaluate(() => window.beamContact());
  console.log("apex contact", contact);
  assert.deepEqual(contact, [[0, 0], [30, 22.5], [60, 35]]);
  const [rings, head] = await page.evaluate(() => window.beamBounds());
  console.log("apex beam", rings, head);
  assert(Math.abs(rings.width - 80) <= 6);
  assert(Math.abs(head.front - 270) <= 4);
  // A correct contact point alone also passes with a squashed arrowhead.
  assert(Math.abs(head.length - 123) <= 6 && Math.abs(head.width - 52) <= 5);
  assert.deepEqual(await page.evaluate(() => window.pillarRing()), [1,0].flatMap(ally =>
    [null, null, [110,ally,.15625], [110,ally,.5],
      ...[110,110,124.0625,155,185.9375,200,200,200,185.9375,155,124.0625,110,155,110].map(radius => [radius,ally,1])]));
  for (const args of [
    // Flat geometry at y=0 loses coverage in horizontal bands on an unbiased preview floor.
    ["imp/ghoul_activate", .75, ["groundFlash"], .1, true],
    // Both native W glows use premultiplied RGB with zero resulting alpha.
    ["tombstone/birth", .2, ["GroundGlow"], .75, true],
    ["tombstone/birth_enemy", .2, ["GroundGlow_Red"], .75, true],
    ["powder_keg/explosion", .5, ["sparks", "pop_spikes"]],
    ["corki/blast", 55 / 200, ["CenterFlare", "CenterFlare1"]],
    ["corki/big_blast", 55 / 300, ["CenterFlare", "CenterFlare1"]],
    ["aurelionsol/death", .4, ["StarRays"], .75],
  ]) for (const layer of await page.evaluate(a => window.burstDepth(...a), args)) {
    assert(layer.drawn > 0 && layer.lit > 0 && layer.clipped < 8, JSON.stringify(layer));
  }
  const pillar = await page.evaluate(() => window.pillarLayers());
  assert.equal(pillar.count, 11);
  for (const [layer, scale] of Object.entries(pillar.burst)) {
    if (!["ice_cracks", "smoke_fall", "black_circle"].includes(layer)) assert.equal(scale, .36);
  }
  for (const [layer, reference] of Object.entries({ice_cracks:350, smoke_fall:400, black_circle:385})) {
    assert(Math.abs(pillar.normal[layer] * reference - 110) < .01);
    assert(Math.abs(pillar.expanded[layer] * reference - 200) < .01);
  }
  for (const layer of ["ice_pillar", "falling_rocks", "rays", "base_glow"])
    assert.equal(pillar.expanded[layer], .36);
  for (const stage of [pillar.held, pillar.sinking]) {
    assert.deepEqual(Object.keys(stage).sort(), ["base_glow", "black_circle", "ice_cracks", "ice_pillar", "rays", "smoke_fall"]);
  }
  const flash = await page.evaluate(() => window.flashAxes());
  console.log("Flash quad", flash);
  assert.equal(flash.angles.length, 5);
  assert.equal(new Set(flash.angles).size, 5);
  const [w0, h0] = flash.vertical, [w90, h90] = flash.horizontal;
  assert(w0 > 0 && h0 > 2 * w0 && h90 > 0 && w90 > 2 * h90 && Math.max(h0, w90) < 256);
  assert(Math.abs(h0 - w90) <= 2 && Math.abs(w0 - h90) <= 2);
  const wake = await page.evaluate(() => window.spearWakePixels());
  console.log("spear wake", wake);
  assert(wake[0] === 0 && wake[1] >= 76 && wake[2] === 0 && wake[3] === wake[1], "spear wake handoff " + wake);
  const swipe = await page.evaluate(() => window.shieldSwipePixels());
  console.log("shield swipe", swipe);
  for (const { layer, counts } of swipe) {
    assert.deepEqual(counts.slice(0, 3), [0, 0, 0], layer + " premature shield arc");
    assert(counts[3] > 20 && counts[4] > 20, layer + " missing leading edge");
  }
  const spear = await page.evaluate(() => window.spearPixels());
  console.log("spear", spear);
  assert.equal(spear.length, 2);
  for (const { name, scale, width, heights } of spear) {
    assert.deepEqual([scale.scale, scale.scaleY], [1/3, .4]);
    const ordinary = name === "pantheon/tap";
    assert(Math.abs(width - (ordinary ? 28 : 60)) < 4, name + " highlight width");
    assert(Math.abs(heights[ordinary ? "Spear" : "Missile Head Blur"] - (ordinary ? 48 : 52)) < .01,
      name + " native height");
    assert.equal(heights[ordinary ? "Floor" : "Floor Glow"], 0);
  }
  const [minAlpha, maxAlpha] = await page.evaluate(() => window.flowPixels());
  console.log("Untargetable alpha", minAlpha, maxAlpha);
  assert.equal(minAlpha, 102, "the least opaque part must stay at 40%");
  assert.ok(Math.abs(maxAlpha / 255 - .84) < .005);
  // A pair in the model registry represents sides. Roster entries list forms.
  const modelCases = [
    ...Object.entries(models).map(([kind, entry]) => ({
      kind, hideDisk: teamDiskExemptions.has(kind) || (Array.isArray(entry) && entry[0].asset !== entry[1].asset),
    })),
    ...Object.entries(roster).flatMap(([kind, forms]) =>
      forms.map((_, i) => ({ kind, alternateForm: i > 0, hideDisk: teamDiskExemptions.has(kind) }))),
  ];
  const movement = await page.evaluate(rows => window.movementPixels(rows), modelCases);
  console.log("Ground marks verified for both teams", modelCases.length);
  console.log("movement", movement);
  for (const row of movement) {
    assert(row.over > 1000 && row.over > row.under*1.6, JSON.stringify(row));
    if (row.after) assert(row.after[0] > row.after[1] && row.after[1] > row.after[2] && row.after[3] === 0, JSON.stringify(row));
  }
  // Use the battle scale and measure the actual highlight against the project radius.
  const locketRim = await page.evaluate(() =>
    window.scanRim("locket", "ring", [.08, .125, .2, .3], 80, 340, false, window.locketScale));
  assert(locketRim.every(({ radius }) => Math.abs(radius - 270) <= 4));
  console.log("locket", JSON.stringify(locketRim));
  if (process.argv.includes("--sun-disc") || process.argv.includes("--pantheon")) {
    const { systems } = JSON.parse(readFileSync(new URL("../src/battle-effect-assets.json", import.meta.url)));
    const focus = process.argv.includes("--pantheon") ?
      ["anim_ba_1_swipe", "anim_ba_2_swipe", "tap", "tap_empowered", "tap_hit", "tap_hit_empowered",
        "enraged"].map(n => "pantheon/" + n) :
      Object.keys(systems).filter(n => n === "locket" || n.startsWith("sun_disc/"));
    for (const name of focus) {
      for (const light of [false, true]) {
        const rows = await page.evaluate(([n, l]) => window.layerAlpha(n, l), [name, light]);
        console.log(JSON.stringify({name, light, rows}));
        assert.equal(rows.length, systems[name].layers);
        for (const row of rows) {
          assert(row.peak > 0, name + "/" + row.name + " is invisible");
          assert.equal(row.residual, 0, name + "/" + row.name + " leaves pixels at zero alpha");
        }
      }
    }
    assert.deepEqual(errors, []);
    return;
  }
  const posed = await page.evaluate(() => window.posedWakes());
  const [delayed, complete] = await page.evaluate(() => window.delayedStride());
  assert.deepEqual(delayed, complete, "velocity wake changed when the final stride arrived late");
  console.log("posed wakes", posed);
  for (const row of posed) {
    assert(row.n >= 2 && row.error < .0001 && row.uv < .0001 && row.vertices < .001, JSON.stringify(row));
    if (row.name.startsWith("sett/")) assert.equal(row.still, 0, row.name);
    if (row.name === "voidmite/hatch") assert(row.still > 0 && row.n > row.still, row.name);
  }
  // Run the same probes in the default suite and in focused --wake checks.
  const requested = process.argv.slice(2).filter(arg => arg.startsWith("--wake="))
    .map(arg => arg.slice("--wake=".length));
  const strips = requested.length ? requested : [
    "event_horizon/warning/SparklesTrail", "event_horizon/warning_red/SparklesTrail",
    "turret/red_bolt/trail1",
    ...[2, 3, 4, 5, 6].map(n => "turret/blue_bolt/trail" + n),
    "explosive_cask/flight/Trail_Boost", "explosive_cask/flight/Trail_Glow",
    "aurelionsol/death_star/CometTrail", "aurelionsol/death_star/Trail1",
    "jinx/bullet/Trail_Darkness",
    "ekko/r-TimeDevice_Active/Trail_PlasmaAdd",
    "gwen/anim_ba_weapontrail01/DarkBG_Ribbon",
    "gwen/anim_ba_weapontrail01/MistTrail1_Add01",
    "gwen/anim_q_hand_trail/Energy_Ribbon",
    "gwen/anim_q_hand_trail/Line_Ribbon1",
    "gwen/anim_q_hand_trail/Strands_Ribbon",
    "gwen/anim_q_weapontrail_atk01/DarkBG_Ribbon",
    "gwen/anim_q_weapontrail_atk01/MistTrail1_Add01",
    "gwen/anim_w_weapontrail_generic/MistTrail",
    "gwen/anim_w_weapontrail_generic/Strands_Ribbon",
    "lulu/pix/Trail_Glow",
    "missfortune/bullet/SmokeTrail",
    "missfortune/bullet/SmokeTrail1",
    "missfortune_w/trail/SmokeTrail1",
    "teemo/blind/MAIN_TRAIL",
    "teemo/bolt/MAIN_TRAIL",
  ];
  const failed = [];
  for (const id of strips) {
    const split = id.lastIndexOf("/");
    assert(split > 0 && split < id.length - 1, "Expected --wake=system/layer");
    const sample = await page.evaluate(args => window.trailSeam(...args),
      [id.slice(0, split), id.slice(split + 1)]);
    console.log(id, sample);
    const continuous = sample.gradientInterior !== undefined
      ? sample.gradientInterior > 500 && sample.gradientRight > 200 &&
        sample.gradientSeam < sample.gradientInterior / 8 &&
        sample.seam < Math.max(100, sample.interior / 8, 1.5 * sample.slope)
      : sample.interior > 500 && sample.seam < sample.interior / 8;
    const scrollOK = sample.wrapError === undefined || sample.wrapError < 0.1;
    if (!continuous || !scrollOK) failed.push(id);
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(failed, [], "Repeated or discontinuous WAKE strips: " + failed.join(", "));
  if (requested.length) return;
  // Skin0's enemy border is magenta even with the blue wind disabled.
  // Compare channel ratios so the moving second texture can modulate intensity.
  for (const [system, base, flow] of [
    ["anivia/storm", [8, 103, 255], [82, 209, 255]],
    ["anivia/storm_red", [255, 34, 215], [220, 90, 255]],
  ]) {
    for (const [layer, tint] of [["IndicatorBG", base], ["IndicatorMULT", flow]]) {
      const [sample] = await page.evaluate(([name, layer]) =>
        window.scanRim(name, layer, [3], 390, 401), [system, layer]);
      const peak = Math.max(...sample.rgb);
      assert(peak > 10 && sample.rgb.every((v, i) => Math.abs(v / peak - tint[i] / 255) < .04),
        system + "/" + layer + " tint " + JSON.stringify(sample));
    }
  }
  const hweiRims = await page.evaluate(async () => ({
    bolt: await window.scanRim("severing_bolt/warning_red", "Ring_A", [.25, .5, .85, .95], 170, 290),
    pool: await window.scanRim("pool_of_reflection/area_red", "Ring_A", [.25, .8, 1.5, 2.5], 250, 400),
    clock: await window.scanRim("pool_of_reflection/area_red", "ring", [.25, .8, 1.5, 2.5], 250, 400),
  }));
  console.log("hweiRims", JSON.stringify(hweiRims));
  for (const [layer, expected] of [["bolt", 244], ["pool", 317], ["clock", 304]])
    for (const sample of hweiRims[layer])
      assert(Math.abs(sample.radius - expected) <= 1 && sample.rgb[0] > sample.rgb[2], JSON.stringify(sample));
  const rims = await page.evaluate(async () => {
    const out = {};
    for (const suffix of ["", "_red"]) {
      for (const [stage, age] of [["warning", .65], ["cage", .55]])
        out[stage + suffix] = await window.scanRim("event_horizon/" + stage + suffix, "GroundRing", stage === "cage" ? [.2, age, 1.5, 2.9] : [age], 320, 375);
      out["meteor" + suffix] = await window.scanRim("event_horizon/meteor" + suffix,
        suffix ? "Range2" : "Range", [.5, 1.1, 1.18], 165, 230);
    }
    return out;
  });
  console.log("veigarRims", JSON.stringify(rims));
  for (const [stage, samples] of Object.entries(rims))
    for (const { age, radius, peaks, rgb } of samples) {
      const expected = stage.startsWith("meteor") ? (age < 1 ? 207 : 199) : 348;
      assert(peaks.some(r => Math.abs(r - expected) <= 2), stage + " at " + age + " peaks " + peaks);
      if (stage === "cage_red") assert(Math.abs(radius - 362) <= 2);
      assert(stage.endsWith("_red") ? rgb[0] > rgb[2] : rgb[2] > rgb[0]);
    }
  const pulse = await page.evaluate(() => window.scanRim("convergent_pulse/pulse",
    "Indicator_OuterRing_Core", [.25, .4, .55], 340, 420, true));
  console.log("pulse", JSON.stringify(pulse));
  for (const [i, sample] of pulse.entries()) {
    assert(Math.abs(sample.radius - 378.6847) < 2, JSON.stringify(sample));
    const [red,,blue] = sample.rgb;
    assert(sample.enemy ? red > blue : blue > red, JSON.stringify(sample));
    if (i % 3 === 2) assert.deepEqual(sample, pulse[i - 2]);
  }
  for (const system of ["stellar_convergence/core", "stellar_convergence/core_red"])
    console.log(system, await page.evaluate(id => window.checkChildStrips(id), system));
  const catalog = JSON.parse(readFileSync(new URL("../src/battle-effect-assets.json", import.meta.url))).systems;
  for (const name of ["heal/warning", "heal/warning_red"])
    await page.evaluate(id => window.redemptionRim(id), name);
  for (const [system, asset] of Object.entries(catalog).filter(([id]) => id.startsWith("stellar_convergence/"))) {
    for (const light of [false, true]) {
      const rows = await page.evaluate(([id, light]) => window.layerAlpha(id, light), [system, light]);
      assert.equal(rows.length, asset.layers);
      for (const row of rows) {
        if (!row.peak) {
          // The empty star carriers and several very faint accents can fall
          // below the RGB threshold on this background.
          assert(["InteriorNoise_Minor", "DistortFAST1", "Star1_ChildParticle",
            "Star2_ChildParticle", "Star4", "Spawn_Star2"].includes(row.name), system + "/" + row.name);
          continue;
        }
        assert.equal(row.residual, 0, system + "/" + row.name + " leaves pixels at zero alpha");
      }
      console.log(system, light ? "light" : "dark", rows.filter(r => r.peak > 0).length, "visible layers");
      const boundary = rows.find(r => r.name === "Edge_Streaks" || r.name === "Ring_Alpha1");
      if (boundary) assert(boundary.vertexFade > 20, system + " missing native boundary gradient");
      if (system.endsWith("/execute")) assert.equal(rows.filter(r => r.fixedMask).length, 2);
    }
  }
  // Each row uses a different native SCB with nonuniform vertex alpha.
  const vertexMasks = new Map([
    ["pool_of_reflection/area/BaseL", 0], ["pool_of_reflection/area/swirl_mesh_dark1", 0],
    ["pool_of_reflection/break/CORETHICC", 0], ["severing_bolt/impact/scratchBlend", 0],
    ["aatrox/aa_trail_01/Trail", 0], ["aatrox/passive_trail/Temp_Mesh", 0],
    ["aatrox/r_fear/mesh", 0], ["aatrox/r_fear/Swirls", 0],
    ["jinx/rocket_ground/Trigger_", 0], ["jinx/rocket_ground/poolSphere_large", 0],
    ["jayce/first_hit_m/Dome_Energy_Big", 0],
    ...["impact/Trigger_", "impact/Face", "impact/SHOCKWAVE_FLAMES_1", "impact/MUSH_LIGHT_1",
      "impact/GROUND_COLOR_2", "missile/cone_add"].map(part => ["mega_inferno_bomb/" + part, 0]),
  ]);
  const fixedMasks = new Set(["pool_of_reflection/area_red/Ring_A", "severing_bolt/warning_red/Ring_A", "aatrox/passive_sheathe/Avatar", "gnar/wallop_cracks/Dust",
    "gnar/wallop_cracks/Clumps", "gnar/swoosh/Swoosh", "jinx/rocket_ground/Ring_A",
    ...["", "1", "2", "3", "4", "5", "6"].map(n => "corrosion/cast/Temp_Mesh" + n)]);
  const championFailures = [];
  for (const [system, asset] of Object.entries(catalog)) {
    if (!/^(aatrox|airdrop_bear|corrosion|gnar|heal|jayce|jinx|nexus|mega_inferno_bomb|stasis|severing_bolt|pool_of_reflection|voidfish_ranged|void_summoning)(?:\/|$)/.test(system)) continue;
    for (const light of [false, true]) {
      const rows = await page.evaluate(([id, light]) => window.layerAlpha(id, light), [system, light]);
      assert.equal(rows.length, asset.layers, system);
      for (const row of rows) {
        const key = system + "/" + row.name;
        if (vertexMasks.has(key)) vertexMasks.set(key, Math.max(row.vertexFade ?? 0, vertexMasks.get(key)));
        if (row.fixedMask) fixedMasks.delete(key);
        // The ranged voidling's parent only positions its visible child system.
        const carrier = key === "voidfish_ranged/hit/Parent_PositionOffset";
        if (carrier ? row.peak !== 0 : !row.peak || row.residual !== 0) championFailures.push([system, light, row]);
      }
    }
  }
  assert.deepEqual(championFailures, []);
  assert.deepEqual([...fixedMasks], [], "missing native fixed alpha paths");
  for (const [key, changed] of vertexMasks) assert.ok(changed > 0, key + " lost vertex alpha");
  for (const [system, count] of [["convergent_pulse/pulse", 19], ["convergent_pulse/ball", 12], ["convergent_pulse/hit", 5],
    ["final_spark/cast", 9], ["final_spark/beam", 39], ["final_spark/hit", 7]]) {
    for (const light of [false, true]) {
      const rows = await page.evaluate(([p, l]) => window.layerAlpha(p, l), [system, light]);
      assert.equal(rows.length, count);
      console.table(rows);
      for (const row of rows) {
        assert.ok(row.peak > 0, system + "/" + row.name + " never affected the background");
        assert.equal(row.residual, 0, system + "/" + row.name + " leaves pixels at zero alpha");
        if (row.name === "Floor_Aura" || row.name === "End_FloorAura") {
          assert.ok(row.vertexFade > 100, row.name + " ignores mesh alpha");
          assert.equal(row.reverseFace, 0, row.name + " shows through from below");
        }
      }
    }
  }
  const { shifts: [farWarp, nearWarp], bare, neutral } = await page.evaluate(() => window.bardWarpPixels());
  assert(bare.every((v,i) => Math.abs(v - neutral[i]) <= 1), "Bard zero-displacement flash: " + [bare, neutral]);
  console.log("Bard distortion, 1x and 2x zoom", farWarp, nearWarp);
  // A 310-unit ring at 256 px / 800 units, strength .2 and normal 160/255.
  const expected = 310 * 256 / 800 * 0.2 * (2 * 160 / 255 - 1);
  assert(Math.abs(farWarp - expected) <= 1 && Math.abs(nearWarp - 2 * expected) <= 1,
    "Bard distortion exceeds the projected ring calibration");
  const streaks = await page.evaluate(() => window.fearStreaks());
  assert.equal(streaks.length, 35);
  assert.ok(streaks.every(cosine => cosine > 0.99), "misaligned Skin0 fear streaks");
  assert.ok(await page.evaluate(() => window.jinxStreakTurn()) < 0.001, "released speed line rotated with Jinx");
  for (const [name, age] of [["stasis/native/body", 0.75], ["aatrox/passive_sheathe", 0.15]]) {
    const skin = await page.evaluate(([system, t]) => window.packedSkinUv(system, t), [name, age]);
    assert.ok(skin.shades > (name === "stasis/native/body" ? 20 : 2) && skin.different === 0, name + " skin UV decode " + JSON.stringify(skin));
  }
  const colors = await page.evaluate(() => window.swordPalette());
  for (const [name, rows] of Object.entries(colors)) {
    // Reference bytes sampled from Aatrox_Base_AA_Gradient_RGB.tex.
    const expected = {
      passive_ready: [[255, 219, 0]], passive_hit: [[255, 162, 0]], passive_trail: [[214, 0, 0]],
    }[name] ?? [[230, 0, 0], [255, 175, 0]];
    assert.equal(rows.length, expected.length, name);
    rows.forEach(({ layer, pixel }, i) => assert.ok(
      [...expected[i], 155].every((v, j) => Math.abs(v - pixel[j]) <= 2),
      name + "/" + layer + " palette pixel " + pixel,
    ));
  }
  const results = [];
  for (const [name, layer, frame, mode, reference = "reference"] of [
    ["aatrox/passive_hit", "flash", 2, "transparent"],
    ["lightning_spells/stormsurge", "Flash", 2, "transparent"],
    ["void_summoning", "Shockwaves1", 227, "terrain"],
    ["event_horizon/impact", "Distort1", 8, "terrain"],
    ["event_horizon/impact", "Distort1", 17, "rift", "bare"],
    ["severing_bolt/passive_hit", "Distort", 7, "rift", "bare"],
  ]) {
    const photos = [];
    for (const background of [mode, reference]) {
      await page.evaluate(
        (args) => window.draw(...args),
        [name, layer, frame, background],
      );
      photos.push((await page.screenshot()).toString("base64"));
    }
    const stats = await page.evaluate(async (frames) => {
      const images = await Promise.all(
        frames.map(async (src) => {
          const image = new Image();
          image.src = "data:image/png;base64," + src;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 256;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(image, 0, 0);
          return ctx.getImageData(0, 0, 256, 256).data;
        }),
      );
      let different = 0,
        shaded = 0,
        lit = 0;
      for (let i = 0; i < images[0].length; i += 4) {
        const [a, b] = images;
        if ([0, 1, 2].some((k) => Math.abs(a[i + k] - b[i + k]) > 2))
          different++;
        if (b[i] < 101 || b[i + 1] < 125 || b[i + 2] < 93) shaded++;
        if (b[i] > 107 || b[i + 1] > 131 || b[i + 2] > 99) lit++;
      }
      return { different, shaded, lit };
    }, photos);
    results.push({ name, layer, ...stats });
  }
  console.table(results);
  assert.deepEqual(errors, []);
  for (const item of results.slice(0, 4))
    assert.equal(item.different, 0, item.name);
  assert.ok(
    results[0].lit > 50 && results[1].lit > 50,
    "native flashes must remain visible",
  );
  assert.ok(results[2].shaded > 50, "native subtract must darken the ground");
  assert.equal(
    results[3].shaded + results[3].lit,
    0,
    "refraction of flat terrain preserves its color",
  );
  for (const result of results.slice(4))
    assert.ok(result.different > 50 && result.different < (256 * 256) / 2,
      result.name + " must visibly distort a bounded part of the textured map");
  for (const [id, frame, probes] of [
    [
      "ashe/hit",
      1,
      [
        [57, 57],
        [75, 84],
        [94, 75],
      ],
    ],
    [
      "kayle/native/sword",
      12,
      [
        [53, 52],
        [53, 110],
        [98, 97],
      ],
    ],
    [
      "corrosion/area",
      48,
      [
        [34, 9],
        [76, 9],
        [144, 116],
      ],
    ],
  ]) {
    const result = await page.evaluate(
      (args) => window.edgePixels(...args),
      [id, frame, probes],
    );
    for (const pixel of result.edge)
      assert.ok(
        pixel.every((v, i) => Math.abs(v - result.corner[i]) <= 2),
        id + " has a visible quad seam",
      );
    assert.notDeepEqual(
      result.center,
      result.corner,
      id + " must retain its center",
    );
  }
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  await run(browser);
} finally {
  await browser.close();
}
