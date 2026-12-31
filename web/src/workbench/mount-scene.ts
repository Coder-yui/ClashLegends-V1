import { ticksAt, ticksPerSecond } from "../battle/time";
import { controlRow, moveStatus, slowLifetime, slowSystem, WalkPath } from "../battle/status-effects";
import {
  CanvasTexture,
  Group,
  HemisphereLight,
  OrthographicCamera,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { sourceSize } from "../effects/size/spell-references";
import rules from "../../../content/battle_rules.json" with { type: "json" };
import maps from "../../../content/maps.json" with { type: "json" };
import { eventHeight } from "../geometry/anchors";
import { drawCombatText, type CombatTextKind } from "../field/combat-text";
import type { Unit } from "../battle/frame";
import type { Skill } from "../platform/api";
import { ActorModel, loadModel, releaseAsset } from "../models/index";
import { clipRoles, type ModelProfile } from "../motion/index";
import { openingRadius, previewFloor } from "../terrain/terrain";
import { AttackSlow } from "../effects/special/attack-slow";
import { ambientEffects, controlEffects, receiverHitSystems } from "../effects/bindings/units";
import { nestGlowMount, nestTeamGlow } from "../bindings/reksai";
import { effectPhase } from "../effects/size/calibration";
import { discShieldRate } from "../bindings/sun-disc";
import { attachmentHeight, particleDimensions, referenceHeight, worldPerParticleUnit } from "../effects/size/dimensions";
import { dynamicBodyPoint, type ShieldFit } from "../models/model-body";
import { sizeGroups, sizePolicy } from "../effects/size/policy";
import { GroundIntersection } from "../terrain/ground-intersection";
import { drawControlMarks, drawHealthBar, visualRadius } from "../models/health-bars";
import { skillIcons, skillMarkProgress } from "../models/skill-mark";
import { GroundMarks } from "../models/unit-ground-marks";
import { ParticleActor, ParticleBackdrop, ParticleLibrary, systems } from "../effects/particles/index";
import { RestorationHeal, restorationDuration } from "../effects/special/restoration-heal";
import { HasteWind } from "../effects/special/movement";
import { stageSizing, receiverSocket } from "./effect-mount";
import { previewAnchors } from "./model-anchors";

export type MountOptions = {
  kind: string; team: number; alternateForm: boolean; clip: string; growth: number;
  playing: boolean; speed: number; duration: number; enabled: ReadonlySet<string>;
  skill?: Skill;
  combatText?: CombatTextKind;
  shield?: ShieldFit & { guide: boolean };
};
type MoveStats = { type?: string; radius?: number; speed?: number };
const stats: Record<string, MoveStats & { transformed_stats?: MoveStats }> = rules;
const muted = new Set<string>();
const controlsByName = new Set(Object.values(controlEffects));
const projection = maps[0].projection;
const vertical = Math.sqrt(1 - projection ** 2);

// Put the .wb-view gradient in the framebuffer, where multiply layers and
// refraction can read it just as they read the terrain in battle.
function mountBackground() {
  const tile = document.createElement("canvas");
  tile.width = tile.height = 256;
  const ctx = tile.getContext("2d")!;
  ctx.scale(256, 256 * 1.3);
  const gradient = ctx.createRadialGradient(.5, .5, 0, .5, .5, Math.SQRT1_2);
  gradient.addColorStop(0, "#526267");
  gradient.addColorStop(.6, "#27343a");
  gradient.addColorStop(1, "#18242c");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 1, 1);
  const texture = new CanvasTexture(tile);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

export function mountIsStructure(kind: string, alternateForm?: boolean) {
  const rule = stats[kind];
  const form = alternateForm ? rule?.transformed_stats : undefined;
  return kind === "princess_tower" || kind === "nexus" || (form?.type ?? rule?.type) === "building";
}

function previewUnit(o: Pick<MountOptions, "kind" | "team" | "alternateForm" | "enabled" | "growth" | "clip">, profile: ModelProfile): Unit {
  const { kind, team, alternateForm, enabled } = o;
  const rule = stats[kind];
  const form = alternateForm ? rule?.transformed_stats : undefined;
  const radius = form?.radius ?? rule?.radius ?? 50;
  const controls = ["Stun", "Taunt", "Freeze"].filter(id => enabled.has(id));
  for (const [control, system] of Object.entries(controlEffects))
    if (enabled.has(system)) controls.push(control);
  const slow = enabled.has("moveSlow"), haste = enabled.has("moveHaste");
  return {
    id: 1, kind, team, alternateForm, radius: radius * o.growth, air: profile.air,
    hidden: enabled.has("stealth"),
    structure: mountIsStructure(kind, alternateForm),
    x: 0, y: 0, facing: { x: 0, y: 1 }, hp: enabled.has("bar") ? 680 : 1000, maxHp: 1000,
    controls, activity: o.clip === profile.run && profile.run !== profile.idle ? "March" : "Idle",
    frozen: controls.includes("Freeze") || controls.includes("Stasis"),
    since: 0, skill: null, attack: null, target: null, castStart: 0, castEnd: 0, impactTick: 0, actionSerial: 0,
    movementRate: slow ? 500 : haste ? 1500 : 1000,
    shield: enabled.has("shieldBar") ? 220 : 0,
    visual: { blind: enabled.has("blind"), moveSlow: slow },
    bar: { shieldCapacity: 220, bleedStacks: enabled.has("bleed") ? 3 : 0, wounds: enabled.has("wounds"),
      forged: enabled.has("forged"), rounds: null, recoveryTicks: 0, resource: null, untargetable: enabled.has("untargetable") },
  };
}

function previewBar(rig: ActorModel, u: Unit, camera: OrthographicCamera, centerHeight: number) {
  return rig.head(u, projection) + centerHeight * (camera.matrixWorld.elements[5] - vertical) / projection;
}

function placeSilence(out: Vector3, camera: OrthographicCamera, bar: number, row: ReturnType<typeof controlRow>, v: Vector3) {
  out.setFromMatrixColumn(camera.matrixWorld, 1).multiplyScalar(bar * projection + row.lift);
  out.addScaledVector(v.setFromMatrixColumn(camera.matrixWorld, 0), row.silenceX);
}

// The single-effect inspector and the combined mount view share the same
// clearance above the projected bar, including when the camera is tilted.
export function silencePreview(rig: ActorModel, kind: string, team: number) {
  const u = previewUnit({ kind, team, alternateForm: false, clip: rig.profile.idle,
    growth: 1, enabled: new Set([controlEffects.Silence]) }, rig.profile);
  const row = controlRow(u), v = new Vector3();
  return {
    top: (rig.head(u, projection) * projection + row.lift + 16) / vertical,
    place(camera: OrthographicCamera, out: Vector3) {
      camera.updateMatrixWorld();
      const bar = previewBar(rig, u, camera, rig.bodyPoint("center", v).y);
      placeSilence(out, camera, bar, row, v);
    },
  };
}

export function mountScene(profile: ModelProfile, canvas: HTMLCanvasElement, hud: HTMLCanvasElement,
  svg: SVGSVGElement, options: {current: MountOptions}, clock: {current: number},
  ui: {ready: (clips: {name: string; duration: number}[], bones: string[]) => void; fail: (error: string) => void; time: (time: number) => void}) {
  let renderer: WebGLRenderer;
  try { renderer = new WebGLRenderer({canvas, alpha: true, antialias: true}); }
  catch { ui.fail("WebGL 无法启动"); return; }
  renderer.localClippingEnabled = true;
  const ctx = hud.getContext("2d")!;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const scene = new Scene(), camera = new OrthographicCamera(-1,1,1,-1,.1,12000);
  const background = scene.background = mountBackground();
  const orbit = new OrbitControls(camera, canvas);
  orbit.enablePan = false;
  orbit.minZoom = .2;
  orbit.maxZoom = 8;
  const effects = new Group(), floor = previewFloor(openingRadius(profile));
  const ground = new GroundMarks(1), icon = skillIcons();
  const library = new ParticleLibrary(), backdrop = new ParticleBackdrop(library);
  const intersection = new GroundIntersection(.4);
  intersection.bind(floor.material);
  library.hitOcclusion.groundIntersection = intersection;
  const heal = new RestorationHeal(), fatigue = new AttackSlow();
  const wind = new HasteWind(), slowPath = new WalkPath("slow");
  heal.begin(1, 0, 0);
  effects.add(heal.root, fatigue.root, wind.root);
  scene.add(effects, floor, ground.mesh, new HemisphereLight(0xffffff, 0xaec6db, 1.6));
  let alive = true, raf = 0, previous = 0, lastUI = 0, lastAnchor = -Infinity;
  let model: ActorModel | undefined, asset: Awaited<ReturnType<typeof loadModel>> | undefined;
  const pending = new Set<string>(), failed = new Set<string>();
  const actors = new Map<string, {actor: ParticleActor; scale: number; socket: ReturnType<typeof receiverSocket>}>();
  let width = 1, height = 1, extent = 100, overhead = 0;
  const v = new Vector3();
  function resize() {
    width = Math.max(1, canvas.clientWidth);
    height = Math.max(1, canvas.clientHeight);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(width, height, false);
    hud.width = canvas.width; hud.height = canvas.height;
    const half = extent * Math.max(1, height / width);
    camera.top = half; camera.bottom = -half;
    camera.right = half * width / height; camera.left = -camera.right;
    camera.updateProjectionMatrix();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  function syncActors(enabled: ReadonlySet<string>, rig: ActorModel) {
    for (const name of failed) if (!enabled.has(name)) {
      failed.delete(name);
      if (!failed.size) ui.fail("");
    }
    for (const [name, {actor}] of actors) if (!enabled.has(name)) {
      actor.root.removeFromParent();
      actor.dispose();
      library.release(name);
      actors.delete(name);
    }
    for (const name of enabled) {
      if (!systems[name] || actors.has(name) || pending.has(name) || failed.has(name)) continue;
      pending.add(name);
      void library.load(name).then(track => {
        if (!alive) return;
        if (!options.current.enabled.has(name)) {library.release(name); return;}
        const family = name.split("/")[0];
        const socket: ReturnType<typeof receiverSocket> = nestTeamGlow.includes(name) ? nestGlowMount : ambientEffects.soul_tentacle.includes(name)
          ? { ground: true } : receiverSocket(family, name);
        const {scale} = stageSizing(family, name);
        // Match the battle instance seed for a shield granted to unit 1 at tick 0.
        const actor = new ParticleActor(name, track, socket.anchor === "dynamicCenter" ? "unit/1/" + name + "/0" : undefined);
        actor.sources = rig.skinMeshes();
        if (receiverHitSystems.has(name)) {
          actor.hitReceiver = 1;
          actor.hitOcclusion = library.hitOcclusion;
        }
        effects.add(actor.root);
        actors.set(name, {actor, scale, socket});
      }).catch(e => {if (alive) { failed.add(name); ui.fail(name + " 加载失败 · " + String(e)); }})
        .finally(() => pending.delete(name));
    }
  }
  void loadModel(profile, "review").then(data => {
    if (!alive) { releaseAsset(data); return; }
    asset = data;
    const rig = model = new ActorModel(profile, data);
    const body = rig.root;
    scene.add(body);
    body.position.y = rig.elevation;
    const bounds = profile.air ? data.airBounds ?? data.bounds : data.bounds;
    const focus = bounds.getCenter(v).multiplyScalar(profile.scale).add(body.position);
    orbit.target.copy(focus);
    camera.position.copy(focus).addScaledVector(new Vector3(0, projection, vertical), 3000);
    orbit.update();
    orbit.saveState();
    resize();
    const bodyRange = profile.air ? data.airBodyRange ?? data.bodyRange : data.bodyRange;
    const bones: string[] = [];
    body.traverse(node => { if (node.type === "Bone") bones.push(node.name.toLowerCase()); });
    const shieldCenter = (out: Vector3) => {
      const fit = options.current.shield;
      return fit ? dynamicBodyPoint(bodyRange, fit.joint ? rig.socket(fit.joint) : undefined, body, out)
        : rig.bodyPoint("dynamicCenter", out);
    };
    const anchors = previewAnchors(svg, {scene: body, bounds, bodyRange}, profile,
      {overhead: () => overhead, shieldCenter});
    const receivers = new Map([[1, body]]);
    const usage = clipRoles(profile);
    const clips = data.animations.map(({name,duration}) => ({name,duration})).sort((a,b) => Number(usage.has(b.name)) - Number(usage.has(a.name)) || a.name.localeCompare(b.name));
    ui.ready(clips, [...new Set(bones)].sort());
    canvas.dataset.model = profile.asset;
    let lastGrowth = 0, lastShow = false, lastShieldClip = "", lastHud = 0, lastDisk = false;
    let poseAge: number | undefined;
    function draw(now: number) {
      if (!alive) return;
      const o = options.current, {enabled} = o;
      const u = previewUnit(o, profile);
      const stasis = u.controls.includes("Stasis");
      syncActors(enabled, rig);
      if (o.playing && !pending.size) clock.current += Math.min(.1, (now - (previous || now)) / 1000) * o.speed;
      previous = now;
      // Persistent rain continues across the scrubber loop. Seeking still
      // sets this same clock.
      const age = clock.current > o.duration ? clock.current % o.duration : clock.current;
      const tick = ticksAt(age), elapsedTick = ticksAt(clock.current);
      // Hold the last displayed pose while the gold skin keeps scrolling.
      if (!stasis || poseAge === undefined) poseAge = u.controls.includes("Freeze") ? 0 : age;
      // Run, then show the existing ground trace fading under the idle rig.
      const stop = o.duration - slowLifetime;
      const resting = enabled.has("moveSlow") && o.clip === profile.run && poseAge >= stop;
      const clip = !resting && rig.actions.has(o.clip) ? o.clip : profile.idle;
      const show = svg.style.display !== "none";
      if (o.growth !== lastGrowth) {
        rig.setBodyGrowth(o.growth);
        body.position.y = rig.elevation;
      }
      if (canvas.dataset.clip !== clip) canvas.dataset.clip = clip;
      // A finite clip clock can seek backwards. The normal combat loop accumulates only positive deltas.
      const period = ticksAt(rig.actions.get(clip)?.getClip().duration ?? 0);
      const motionTick = ticksAt(resting ? poseAge - stop : poseAge);
      const pose = !period ? 0 : motionTick <= period ? motionTick : motionTick % period;
      rig.sample({clip, key: clip, start: 0, end: period, blend: 0}, pose, false);
      const shieldRadius = o.shield ? o.shield.radius * body.scale.y : rig.effectBody.bodyRadius;
      const shieldClip = sizeGroups.bodyShield.some(name => enabled.has(name)) ? clip : "";
      const disk = enabled.has("teamDisk");
      ground.mesh.visible = disk;
      if (disk) ground.update([u], [], 0, 0, 0, tick);
      const healthBar = !!(o.skill || enabled.has("bar") || u.shield || u.bar?.wounds || u.bar?.forged || u.bar?.bleedStacks || u.bar?.untargetable);
      // Keep the same camera framing when stasis masks the selected mounts.
      const row = controlRow(u);
      const reserveHud = !shieldClip || healthBar || u.controls.some(c => c !== "Stasis") || enabled.has("blind")
        ? row.lift + (u.controls.includes("Silence") ? 16 : 9) : 0;
      if (o.growth !== lastGrowth || show !== lastShow || shieldClip !== lastShieldClip || reserveHud !== lastHud || disk !== lastDisk) {
        const box = bounds.clone();
        box.min.multiplyScalar(body.scale.y);
        box.max.multiplyScalar(body.scale.y);
        box.translate(body.position);
        if (show) box.expandByPoint(v.set(0,0,0));
        if (disk) {
          const r = Math.max(visualRadius(u), 16.8);
          box.expandByPoint(v.set(-r, 0, -r));
          box.expandByPoint(v.set(r, 0, r));
        }
        if (reserveHud) box.max.y = Math.max(box.max.y, (rig.head(u, projection) * projection + reserveHud) / vertical);
        const center = box.getCenter(v);
        camera.position.sub(orbit.target).add(center);
        orbit.target.copy(center);
        orbit.update();
        box.getSize(v);
        extent = Math.max(60, v.x * .72, v.y * .5, v.z * .7, Math.hypot(v.x, v.y * vertical, v.z) * .55);
        // The sphere can extend below the feet. Fit once per pose selection,
        // leaving room for the expanding edge without chasing the moving bone.
        if (shieldClip) {
          // Keep the camera fixed while comparing trial bones and radii.
          extent = Math.max(extent, orbit.target.distanceTo(rig.bodyPoint("dynamicCenter", v)) + rig.effectBody.bodyRadius * 1.25);
        }
        resize();
        lastGrowth = o.growth; lastShow = show; lastShieldClip = shieldClip; lastHud = reserveHud; lastDisk = disk;
      }
      const pixels = height * camera.zoom / (camera.top - camera.bottom);
      // Match .wb-arena's full-map framing in this viewport before magnification.
      const map = maps[0];
      const battlePixels = Math.min(width / map.width, height / ((map.height + 2 * map.backMargin) * projection));
      rig.updateSurface(tick, u, 0, true, pixels / battlePixels, enabled.has("flash") ? 0 : -Infinity);
      body.updateMatrixWorld(true);
      camera.updateMatrixWorld();
      // Keep the battle head clearance as the inspection camera tilts around the model.
      const centerHeight = rig.bodyPoint("center", v).y;
      const bar = previewBar(rig, u, camera, centerHeight);
      const bodyHeight = rig.effectBody.height;
      heal.root.visible = !stasis && enabled.has("heal") && age < restorationDuration;
      fatigue.root.visible = !stasis && enabled.has("attackSlow");
      let drawn = 0, inputs = 0, hit = false, avatar = false;
      if (heal.root.visible) {
        rig.bodyPoint("modelBase", heal.root.position);
        heal.root.scale.setScalar(bodyHeight / (referenceHeight * worldPerParticleUnit));
        drawn += heal.sample(age);
      }
      if (fatigue.root.visible) {
        rig.bodyPoint("modelBase", fatigue.root.position).y += bodyHeight / 2;
        drawn += fatigue.sample(u.id, elapsedTick, bodyHeight, rig.effectBody.bodyRadius);
      }
      wind.root.visible = false;
      const status = moveStatus(u);
      if (status) {
        const path = status === "slow" ? slowPath : wind.path;
        // A stationary preview rig has no world history. Rebuild the same
        // walk on seek as on play, ending at the origin.
        const walker = {...u};
        path.points.length = 0;
        // Preview the wearer's own stride for haste, including slow, bulky rigs.
        const rule = stats[o.kind];
        const formSpeed = o.alternateForm ? rule?.transformed_stats?.speed : undefined;
        const speed = status === "haste" ? formSpeed ?? rule?.speed ?? 56 : 56;
        const speedPerTick = speed * u.movementRate / 1000 / ticksPerSecond;
        const travel = status === "slow" ? ticksAt(Math.min(age, stop)) : path.duration;
        const history = Math.min(path.duration, travel);
        for (let step = Math.ceil(history); step >= 0; step--) {
          const t = step / path.duration;
          const d = speedPerTick * Math.min(step, history);
          walker.x = status === "slow" ? 0 : d * (.3 + .48*t);
          walker.y = status === "slow" ? -d : -d * (1 - .25*t);
          path.sample(walker, -Math.min(step, history), undefined);
        }
        // Only the tiled ground wake needs distance from before the retained path.
        if (travel > history) {
          const offset = (travel - history) * speedPerTick;
          for (const point of path.points) point.distance += offset;
        }
        if (status === "haste") {
          rig.bodyPoint("modelBase", wind.root.position);
          drawn += wind.sample(age, u.radius, 0, bodyHeight);
        }
      }
      for (const [name, {actor, scale, socket}] of actors) {
        const root = actor.root;
        root.visible = (!stasis || name === controlEffects.Stasis) &&
          !(nestTeamGlow.includes(name) && clip === profile.death.clip);
        if (!root.visible) continue;
        if (name === slowSystem) {
          root.visible = status === "slow" && slowPath.points.length >= 2;
          if (!root.visible) continue;
          root.position.set(body.position.x, 0, body.position.z);
          root.scale.setScalar(worldPerParticleUnit);
          const phase = effectPhase(name, Math.min(age, stop), systems[name].duration);
          actor.setWalkPath(slowPath.points, phase, 0);
          camera.getWorldDirection(actor.viewDirection);
          actor.sample(phase + Math.max(0, age - stop), "high", muted, true, resting ? phase : undefined);
          root.visible = actor.drawn > 0;
          inputs |= actor.inputs;
          drawn += actor.drawn;
          continue;
        }
        const control = controlsByName.has(name);
        const shield = socket.anchor === "dynamicCenter";
        const dimensions = particleDimensions(sizePolicy(name), name,
          name.startsWith("medium_lightning/tower_") ? u.radius / sourceSize.skySplitter.value : scale,
          shield && o.shield ? {...rig.effectBody, bodyRadius: shieldRadius} : rig.effectBody);
        root.scale.setScalar(dimensions.scale);
        actor.boundHeight = dimensions.boundHeight;
        if (control) {
          root.position.copy(body.position);
          if (name === controlEffects.Silence) placeSilence(root.position, camera, bar, row, v);
        } else if (socket.bone) {
          const node = rig.socket(socket.bone);
          if (!node) { root.visible = false; continue; }
          node.getWorldPosition(root.position);
          if (socket.useModelRotation) body.getWorldQuaternion(root.quaternion);
          else if (socket.yaw !== undefined) root.rotation.set(0, socket.yaw, 0);
          else node.getWorldQuaternion(root.quaternion);
        } else if (socket.ground) root.position.set(0,eventHeight(name, u.air),0);
        else {
          if (shield) shieldCenter(root.position);
          else rig.bodyPoint(socket.anchor!, root.position);
          root.position.y -= attachmentHeight(socket, dimensions);
        }
        camera.getWorldDirection(actor.viewDirection);
        if (name === "soul_tentacle/avatar") actor.tentacleSkin = { age: clock.current };
        const phase = name === controlEffects.Stasis || ambientEffects.soul_tentacle.includes(name) || nestTeamGlow.includes(name)
          ? effectPhase(name, clock.current, systems[name].duration) :
          name === "sun_disc/shield" ? age * discShieldRate :
          control || socket.anchor === "dynamicCenter" && name.endsWith("/shield") ? effectPhase(name, age, systems[name].duration) : age;
        actor.sample(phase, "high", muted, true);
        if (name === "soul_tentacle/avatar") avatar = actor.drawn > 0;
        inputs |= actor.inputs;
        drawn += actor.drawn;
        hit ||= !!actor.hitReceiver;
      }
      rig.useTentacleAvatar(avatar);
      backdrop.capture(renderer, scene, camera, effects, inputs, [body, ground.mesh], hit ? receivers : undefined);
      renderer.render(scene, camera);
      // The battle HUD is drawn in field units before the screen's vertical projection.
      const origin = v.set(0,0,0).project(camera);
      const x = (1 + origin.x) * width / 2, y = (1 - origin.y) * height / 2;
      const hudPoint = (anchor: "head" | "center") => {
        const point = rig.bodyPoint(anchor, v).project(camera);
        return { x: ((1 + point.x) * width / 2 - x) / pixels,
          y: ((1 - point.y) * height / 2 - y) / (pixels * projection) };
      };
      const headPoint = hudPoint("head");
      overhead = y - (bar * projection + row.lift) * pixels;
      ctx.resetTransform();
      ctx.clearRect(0, 0, hud.width, hud.height);
      ctx.scale(hud.width / width, hud.height / height);
      if (!stasis && o.shield?.guide) {
        // An orthographic sphere has a circular outline at any camera angle.
        const point = shieldCenter(v).project(camera);
        const radius = pixels * shieldRadius;
        ctx.save();
        ctx.translate((point.x + 1) * width / 2, (1 - point.y) * height / 2);
        ctx.strokeStyle = "#ffe69b";
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, 2 * Math.PI);
        ctx.moveTo(-5, 0); ctx.lineTo(5, 0);
        ctx.moveTo(0, -5); ctx.lineTo(0, 5);
        ctx.stroke();
        ctx.setLineDash([4, 5]);
        ctx.beginPath();
        ctx.ellipse(0, 0, radius, radius * Math.abs(camera.matrixWorld.elements[6]), 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      ctx.translate(x,y);
      ctx.scale(pixels,pixels * projection);
      if (healthBar)
        drawHealthBar(ctx, u, u.team === 0, 0, 0, projection, bar, tick, {head: headPoint},
          o.skill && {skill: o.skill, image: icon(o.skill), highlighted: false, progress: skillMarkProgress(clock.current * 1000)});
      else if (!stasis)
        drawControlMarks(ctx, u, 0, 0, bar, projection, tick, {head: headPoint});
      if (!stasis && o.combatText) {
        const point = hudPoint("center");
        drawCombatText(ctx, o.combatText, tick, point.x, point.y, projection, reducedMotion.matches);
      }
      if (show && now - lastAnchor > 36) {
        anchors(camera, width, height, -body.position.y / body.scale.y);
        lastAnchor = now;
      }
      if (now - lastUI > 70) {
        canvas.dataset.particles = String(drawn);
        const names = [...actors.keys()].filter(name => actors.get(name)!.actor.root.visible);
        if (fatigue.root.visible) names.push("status/attack_slow");
        if (wind.root.visible) names.push("status/move_haste");
        canvas.dataset.systems = names.join(",");
        canvas.dataset.growth = String(rig.effectBody.growth);
        canvas.dataset.shieldRadius = String(shieldRadius);
        canvas.dataset.shieldJoint = o.shield?.joint ?? bodyRange.joint ?? "";
        if (o.playing) ui.time(age);
        lastUI = now;
      }
      raf = requestAnimationFrame(draw);
    }
    raf = requestAnimationFrame(draw);
  }).catch(e => {if (alive) ui.fail("模型加载失败 · " + String(e));});
  return {
    reset() {
      const center = orbit.target.clone();
      orbit.reset();
      camera.position.sub(orbit.target).add(center);
      orbit.target.copy(center);
      orbit.update();
    },
    dispose() {
      alive = false;
      cancelAnimationFrame(raf);
      observer.disconnect();
      orbit.dispose();
      for (const {actor} of actors.values()) actor.dispose();
      fatigue.dispose(); heal.dispose();
      wind.dispose();
      ground.dispose();
      backdrop.dispose(); library.dispose();
      model?.dispose();
      if (asset) releaseAsset(asset);
      floor.geometry.dispose(); floor.material.dispose();
      background.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
