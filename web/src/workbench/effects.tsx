import { tombstoneBirth, wallGlow, wallGroundAge } from "../bindings/tombstone";
import { hookPreview, setWristPath } from "./hook-preview";
import { walkerPreviews } from "./walker-previews";
import { standardAuraSystem, standardFlagScale, standardLandingSeconds } from "../bindings/demacian-standard";
import { QueenNestSigns, nestSignLayers, nestSignSeconds } from "../effects/special/queen-nest";
import { BurrowRocks } from "../effects/special/reksai-rocks";
import { nestTeamGlow } from "../bindings/reksai";
import { StandardAura, auraLayers } from "../effects/special/standard-aura";
import { MirrorPreview } from "./mirror-preview";
import { impactCenters } from "../effects/bindings/attack-impact";
import { alignStraightShot, missileWarmup, zForwardShots } from "../effects/bindings/units";
import { bindAxeGlow } from "../effects/bindings/olaf";
import { plantedSpearLayers, arrivalFlight, arrivalHandoff, arrivalSampleAge } from "../effects/special/pantheon-arrival";
import {
  arrivalIndicators, diveDistance, indicatorRadius, indicatorSeconds, spearDistance, spearHold, sweep, sweepDistance,
} from "../bindings/pantheon-arrival";
import { tapRange } from "../effects/bindings/pantheon";
import { tentacleAreas } from "../effects/bindings/tentacle";
import { soldierCastSound } from "../bindings/sand-soldier";
import { secondsAt, ticksAt } from "../battle/time";
import { bladeFlight, bladeTurnTicks } from "../effects/special/returning-blade";
import { bombFlight, scatterFlight } from "../effects/special/weapon-flights";
import { discDeathRate, discShieldRate, discShieldSeconds, discSpawnSeconds } from "../bindings/sun-disc";
import { voidBirth, voidEmpowerment, voidImpact, voidSplatOffsets } from "../bindings/void-spawn";
import { entrancePath } from "../effects/special/entrance-path";
import { effectClipPath } from "./effect-clip-path";
import { silencePreview } from "./mount-scene";
import { deathTracks } from "../effects/special/death-clip";
import { anchorBone } from "../geometry/anchors";
import { groundElevation } from "../geometry/model-height";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  OrthographicCamera,
  Scene,
  WebGLRenderer,
  GridHelper,
  AnimationMixer,
  BufferGeometry,
  Group,
  Matrix4,
  HemisphereLight,
  LineBasicMaterial,
  LineLoop,
  Vector3,
  Mesh,
  type Object3D,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import {
  ParticleActor,
  ParticleLibrary,
  ParticleBackdrop,
  missileOrientation,
  spellFlightPath,
  systems, particleSizeRules, nativeHitTerrain,
  type FlightPath,
  type ParticleQuality,
} from "../effects/particles/index";

import { type EffectRange, previewEmissionEnd, workbenchEffectRange } from "./effect-range";
import { rigProfile } from "./effect-rig";
import { axeGlowSpan, fishBirthAsset, layerSizeNote, linkPreviewSpan, previewScale, workbenchSizeNotes } from "./effect-size";
import { mountedFrames, sourceFrames, type PreviewFrame } from "./effect-framing";
import { GroundIntersection } from "../terrain/ground-intersection";
import { previewFloor } from "../terrain/terrain";
import { sizeDescription, sizePolicy } from "../effects/size/policy";
import { pillarCastRadius, pillarFadeSeconds, pillarRingFade, pillarSkillSeconds } from "../bindings/pillar-of-ice";
import { GroundMarks } from "../models/unit-ground-marks";
import {
  continuousEmission, effectPhase,
  freezeRimLayers,
  electrocute,
  electrocuteHeight,
  phaseScales,
  stormsurge,
  isStorm,
  stormsurgeBoltHeight,
  stormsurgeRayScale,
} from "../effects/size/calibration";
import { Choice } from "../controls";
import type { Skill } from "../platform/api";
import { ApexArtillery, apexBeamFlight, apexDeathPath, beamTravelTime, beamWarmup, blastHeight } from "../effects/special/apex-artillery";
import { customEffectLabels, wallLabels, workbenchEffectGroups, workbenchSystemNames, type EffectGroup } from "./effect-groups";
import { wardDeath, wardDeathPath } from "../effects/special/gold-ward";
import { VoidRegeneration } from "../effects/special/void-regeneration";
import { tidalLayerDistance, tidalTravelSeconds } from "../bindings/tidal-wave";
import battleRules from "../../../content/battle_rules.json" with { type: "json" };
import {
  attachmentHeight,
  effectBody,
  effectTuning,
  particleDimensions, referenceHeight, worldPerParticleUnit,
  usesNativeBoundSize,
} from "../effects/size/dimensions";
import { effectMounts, mountLabel, stageHost } from "./effect-mount";
import { modelSurfaces } from "../models/surfaces";
import { ActorModel, discBodyClip, ModelResources } from "../models/index";
import { stationaryLayers } from "../models/cue-layers";
import { attackClipMarker, castPack, clipTime, profileFor } from "../motion/index";
import { volleyReleaseTime } from "../motion/cast";
import recipes from "../../../content/effect_recipes.json" with { type: "json" };
import maps from "../../../content/maps.json" with { type: "json" };
import { receiverHitSystems, siegeCharge, wallopSwing } from "../effects/bindings/units";

const { sun_disc, demacian_standard, tidal_wave } = battleRules;

// Let the base rim finish appearing before the enhanced preview casts.
const pillarReady = battleRules.pillar_of_ice.deploy_time;
const pillarCast = pillarReady + pillarFadeSeconds;
const pillarActive = (time: number) => time >= pillarCast && time < pillarCast + pillarSkillSeconds;

const minZoom = 0.2;
const maxZoom = 4;
const mapTile = maps.find(map => map.id === "rift")!.tile;
const empowermentLayers = ["体表轮廓", "额角光球"];

type RangeToggle = { team?: number; showRange: boolean; onToggleRange: () => void };

export default function EffectPreview({
  kind,
  skills,
  members,
  ...rangeToggle
}: RangeToggle & {
  kind: string;
  skills: Skill[];
  members: string[];
}) {
  const groups = useMemo(() => {
    const related = workbenchSystemNames(kind, skills.map(s => s.id || s.name), members, Object.keys(systems));
    return workbenchEffectGroups(kind, skills, members, [...related].filter(n => systems[n]));
  }, [kind, skills, members]);
  if (kind === "mirror") return <MirrorPreview team={rangeToggle.team ?? 0} />;
  return groups.length ? (
    <EffectInspector
      key={kind}
      {...rangeToggle}
      kind={kind}
      members={members}
      groups={groups}
    />
  ) : (
    <p className="wb-empty">当前对象暂无已接入的特效。</p>
  );
}

function emitterPageSize() {
  return window.matchMedia("(min-width: 1000px) and (min-height: 740px)")
    .matches
    ? 12
    : 6;
}
function floorRangeGuide(contours: EffectRange["contours"]) {
  const group = new Group();
  group.name = "workbench-effect-range";
  group.visible = false;
  group.renderOrder = 1e6;
  const points = Array.from({ length: 192 }, (_, i) => {
    const angle = 2 * Math.PI * i / 192;
    return new Vector3(Math.cos(angle), 0, Math.sin(angle));
  });
  const ring = new BufferGeometry().setFromPoints(points);
  const strip = new BufferGeometry().setFromPoints([
    new Vector3(-0.5, 0, 0), new Vector3(0.5, 0, 0),
    new Vector3(0.5, 0, 1), new Vector3(-0.5, 0, 1),
  ]);
  const line = (color: number) => new LineBasicMaterial({
    color, transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
  });
  const boundary = line(0x79ffcf), core = line(0xffd77c);
  const outer = new LineLoop(ring, boundary), inner = new LineLoop(ring, core);
  const rectangle = new LineLoop(strip, boundary);
  group.add(outer, inner, rectangle);
  const outlines = (contours ?? []).map(({ points, center }) => {
    const geometry = new BufferGeometry().setFromPoints(points.map(([x, z]) => new Vector3(x, 0, z)));
    const outline = new LineLoop(geometry, center ? core : boundary);
    group.add(outline);
    return geometry;
  });
  return { group, outer, inner, rectangle, dispose() {
    for (const outline of outlines) outline.dispose();
    ring.dispose(); strip.dispose(); boundary.dispose(); core.dispose();
  } };
}

const EffectPicker = memo(function EffectPicker({ groups, value, select }: {
  groups: EffectGroup[];
  value: string;
  select: (name: string) => void;
}) {
  const [filter, setFilter] = useState("");
  const current = groups.find(g => g.name === filter && g.systems.includes(value));
  const items = (current ? [current] : groups).flatMap(g =>
    g.systems.map(id => ({ id, name: wallLabels[id] ?? walkerPreviews[id]?.label ?? customEffectLabels[id] ?? id,
      sectionLabel: !current && (groups.length > 1 || g.name === "预留素材") ? g.name : undefined })));
  const index = items.findIndex(item => item.id === value);
  function chooseGroup(group?: EffectGroup) {
    setFilter(group?.name ?? "");
    if (group && !group.systems.includes(value)) select(group.systems[0]);
  }
  return (
    <div className="wb-fx-picker">
      {groups.length > 1 && (
        <div className="wb-segments wb-fx-groups" role="group" aria-label="特效分组">
          <button type="button" aria-pressed={!current} onClick={() => chooseGroup()}>
            全部 <small>{groups.reduce((n, g) => n + g.systems.length, 0)}</small>
          </button>
          {groups.map(group => (
            <button key={group.name} type="button" aria-pressed={current === group}
              aria-current={!current && group.systems.includes(value) ? "true" : undefined}
              onClick={() => chooseGroup(group)}>
              {group.name} <small>{group.systems.length}</small>
            </button>
          ))}
        </div>
      )}
      <div className="wb-fx-switch">
        <Choice compact label={groups.some(g => g.systems.some(id => customEffectLabels[id])) ? "特效选择" : "原生特效"} value={value} onChange={select} items={items} />
        {items.length > 1 && <>
          <button type="button" aria-label="上一个特效" disabled={index <= 0}
            onClick={() => select(items[index - 1].id)}>‹</button>
          <output>{index + 1} / {items.length}</output>
          <button type="button" aria-label="下一个特效" disabled={index >= items.length - 1}
            onClick={() => select(items[index + 1].id)}>›</button>
        </>}
      </div>
    </div>
  );
});

export function EffectInspector({
  kind,
  members,
  groups,
  team = 0,
  showRange,
  onToggleRange,
}: RangeToggle & {
  kind: string;
  members: string[];
  groups: EffectGroup[];
}) {
  // Standalone objects can receive their skill groups after the first render.
  const [requested, select] = useState(() => new URLSearchParams(location.search).get("effect"));
  const name = requested && groups.some(g => g.systems.includes(requested)) ? requested : groups[0].systems[0];
  const standardAura = name === standardAuraSystem;
  const empowerment = name === voidEmpowerment.system;
  const custom = customEffectLabels[name];
  const nest = name === "queen_nest/sleep" || name === "queen_nest/anger" ? name : undefined;
  const shell = name === "apex_turret/shell";
  const laser = name === "heimerdinger/charged";
  const collapse = name === "apex_turret/death";
  const perfectTiming = kind === "gold_ward" && name === "stasis/native/body";
  const [firstLayer, setFirstLayer] = useState(0);
  const [pageSize, setPageSize] = useState(emitterPageSize);
  useEffect(() => {
    const resize = () => setPageSize(emitterPageSize());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const layerPage = Math.floor(firstLayer / pageSize);
  const recipe = (recipes as Record<string, { wad: string; entry: string }>)[
    name
  ];
  const [models] = useState(() => new ModelResources());
  const [skinName, setSkinName] = useState("");
  useEffect(() => () => models.dispose(), [models]);
  const [onModel, setOnModel] = useState(() => new URLSearchParams(location.search).get("mount") === "1");
  const [hostKey, setHostKey] = useState("");
  const memberKey = members.join("|");
  const mounts = useMemo(() => effectMounts(kind, memberKey ? memberKey.split("|") : [], name),
    [kind, memberKey, name]);
  const selected = mounts.find(m => mountLabel(m) === hostKey) ?? mounts.find(m => m.team === team) ?? mounts[0];
  // The rim is a surface shader. It always needs the real, animated rig.
  const mount = onModel || empowerment ? selected : undefined;
  const auraSide = standardAura ? selected?.team ?? team : undefined;
  const swipe = selected?.profile.asset === "tibbers" && name.startsWith("airdrop_bear/swipe") ? selected : undefined;
  const [playing, play] = useState(true),
    [age, seek] = useState(0),
    [duration, length] = useState(1);
  const continuous = empowerment || standardAura || nest === "queen_nest/sleep" || (!mount?.flight && continuousEmission(name));
  const [layers, list] = useState<string[]>([]),
    [muted, mute] = useState(new Set<string>());
  const previewMuted = useMemo(() => name === "freeze/iceborn"
    ? new Set([...muted, ...freezeRimLayers]) : muted, [name, muted]);
  const [quality, setQuality] = useState<ParticleQuality>("high"),
    [error, fail] = useState("");
  const [zoom, setZoom] = useState(1);
  const [enhanced, setEnhanced] = useState(false);
  const [showRegeneration, setShowRegeneration] = useState(true);
  const [normalRange, enhancedRange] = useMemo(() => [
    workbenchEffectRange(kind, name, false), workbenchEffectRange(kind, name, true),
  ], [kind, name]);
  const range = enhanced ? enhancedRange ?? normalRange : normalRange ?? enhancedRange;
  const measuredRange = name === "pillar_of_ice/pillar" && !pillarActive(age) ? normalRange : range;
  const baseScale = useMemo(() => custom ? 1 : previewScale(name, kind, members, team, selected),
    [name, kind, members, team, selected]);
  const hasVariant = normalRange && enhancedRange && normalRange.label !== enhancedRange.label;
  const impact = impactCenters[name];
  const sizeNotes = useMemo(() => custom ? [] : workbenchSizeNotes(kind, members, name, normalRange, enhancedRange),
    [kind, members, name, normalRange, enhancedRange]);
  const policy = custom ? "world" : sizePolicy(name);
  const hasBodyLayers = (["rig", "rigLayers", "body", "sourceLayers", "targetLayers"].includes(policy) || name === "baron/body");
  const layerRules = particleSizeRules(name);
  const variableProperties = Object.values(layerRules ?? {});
  const follows = [
    variableProperties.some(layer => layer.size) && "出生尺寸",
    variableProperties.some(layer => layer.offset) && "出生偏移",
  ].filter(Boolean).join("和");
  const layerPolicy = policy === "targetLayers" || policy === "sourceLayers";
  const controls = useRef<OrbitControls<OrthographicCamera>>(null);
  const canvas = useRef<HTMLCanvasElement>(null),
    time = useRef(0),
    options = useRef({ playing, muted: previewMuted, quality, range, showRange, baseScale, showRegeneration, team });
  options.current = { playing, muted: previewMuted, quality, range, showRange, baseScale, showRegeneration, team };
  function changeZoom(value: number) {
    const camera = controls.current?.object;
    if (camera) {
      camera.zoom = value;
      camera.updateProjectionMatrix();
    }
    setZoom(value);
  }
  function goto(t: number) {
    time.current = Math.max(0, continuous ? t : Math.min(duration, t));
    seek(time.current);
  }
  useEffect(() => {
    time.current = 0;
    seek(0);
    setFirstLayer(0);
    mute(new Set());
  }, [name]);
  useEffect(() => {
    const surface = canvas.current!;
    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ canvas: surface, antialias: true });
    } catch (e) {
      fail(String(e));
      return;
    }
    const scene = new Scene(),
      camera = new OrthographicCamera(-400, 400, 400, -400, 1, 16000);
    // Frame both variants on load so toggling the guide never moves the camera.
    const extentOf = (r?: EffectRange) => (r?.radius ?? 0) + Math.abs(r?.centerZ ?? 0);
    const maxRadius = Math.max(extentOf(normalRange), extentOf(enhancedRange));
    const stripLength = normalRange?.length ?? 0;
    const contours = normalRange?.contours ?? enhancedRange?.contours;
    const points = contours?.flatMap(c => c.points) ?? [];
    const arc = normalRange?.arc;
    // Show the whole approach from the foreground to the range guide at (0,0).
    const arcX = arc ? -0.6 * arc.distance : 0, arcZ = arc ? 0.8 * arc.distance : 0;
    const indicator = arrivalIndicators.includes(name);
    const margin = indicator ? indicatorRadius : 0;
    const minZ = Math.min(-margin, ...points.map(p => p[1]));
    const arrival = arrivalFlight(name, new Vector3(), -1, baseScale);
    const handoff = name === "pantheon/spear_impact" || name === "pantheon/aftershock";
    const travel = name === "pantheon/spear_flight" ? spearDistance :
      name === "pantheon/comet" ? diveDistance : sweepDistance;
    const maxZ = Math.max(stripLength, shell ? battleRules.apex_turret.range : 0, indicator ? sweep.range + margin : arrival ? travel / baseScale : arcZ,
      ...points.map(p => p[1]));
    const center = (minZ + maxZ) / 2;
    const elevation = 54 * Math.PI / 180;
    // Eggtimer1/2 start at Y=1000. The helix reaches 19.246 × 60 above
    // the floor. Leave space below the egg for the expanding terminal glow.
    const eggTimer = name === "anivia/egg_timer";
    const sourceHalfHeight = eggTimer ? 475 : 440;
    let halfHeight = Math.max(sourceHalfHeight, maxRadius * 1.12, (maxZ - minZ) * 0.60);
    let halfWidth = Math.max(maxRadius, Math.abs(arcX), (normalRange?.width ?? 0) / 2, ...points.map(p => Math.abs(p[0]))) * 1.12;
    const walkerSize = walkerPreviews[name]?.halfSize;
    if (walkerSize) halfWidth = halfHeight = walkerSize;
    if (custom) {
      halfHeight = nest ? 60 : standardAura ? maxRadius * 1.18 :
        shell ? battleRules.apex_turret.range * .61 : battleRules.apex_turret.splash_radius * 2;
      halfWidth = halfHeight;
    }
    let focusHeight = eggTimer ? 455 : nest ? 48 : shell ? blastHeight : 0;
    if (walkerSize) focusHeight = Math.min(60, walkerSize * .25);
    if (name === electrocute || name === stormsurge) {
      // Fit the strike top and the nearest edge of the radius guide in the same view.
      const highestPoint = name === stormsurge ? 1700 * stormsurgeRayScale : electrocuteHeight;
      const top = highestPoint / phaseScales[name] * Math.cos(elevation);
      const bottom = -maxRadius * Math.sin(elevation);
      focusHeight = (top + bottom) / (2 * Math.cos(elevation));
      halfHeight = Math.max(halfHeight, (top - bottom) * 0.56);
    }
    camera.position.set(0, focusHeight + 4000 * Math.sin(elevation), center + 4000 * Math.cos(elevation));
    const orbit = new OrbitControls(camera, surface);
    orbit.enablePan = false;
    orbit.minZoom = minZoom;
    orbit.maxZoom = maxZoom;
    orbit.target.set(0, focusHeight, center);
    function saveView(bounds?: PreviewFrame) {
      orbit.update();
      if (bounds) {
        const [width, below, above, right = 0] = bounds;
        halfWidth = Math.max(halfWidth, width);
        halfHeight = Math.max(halfHeight, (above + below) / 2);
        // The mounted view is oblique. Move the focus and camera in the
        // same plane so the angle, grid and emitter transforms stay fixed.
        const shift = new Vector3(right, (above - below) / 2, 0).applyQuaternion(camera.quaternion);
        camera.position.add(shift);
        orbit.target.add(shift);
        orbit.update();
      }
      orbit.saveState();
      // A mount can finish loading while the previous preview is zoomed.
      orbit.zoom0 = 1;
    }
    saveView(mount ? undefined : sourceFrames[name]);
    camera.zoom = zoom;
    camera.updateProjectionMatrix();
    const syncZoom = () => setZoom(camera.zoom);
    orbit.addEventListener("change", syncZoom);
    controls.current = orbit;
    renderer.setClearColor(0x18222a);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    const grid = new GridHelper(mapTile * 100, 100, 0x566671, 0x34414a);
    const sourceSpace = new Group();
    const intersection = new GroundIntersection(0.4);
    const floor = previewFloor();
    // VecGlow is authored below the shoulder joint. In isolation its local
    // origin is on the grid, where the depth plane would hide the entire glow.
    if (!mount && name === "azir/idle_right_shoulder_glow") floor.visible = false;
    intersection.bind(floor.material);
    // The guides and the depth floor share Y=0. Paint guides as background
    // before models and particles so coplanar depth tests cannot break the lines.
    grid.renderOrder = floor.renderOrder + 1;
    grid.material.depthTest = false;
    grid.material.depthWrite = false;
    const guide = floorRangeGuide(contours);
    scene.add(floor, grid, sourceSpace);
    sourceSpace.add(guide.group);
    const pillar = name === "pillar_of_ice/pillar";
    const ice = pillar || name === "freeze/iceborn" || name === "freeze/trundle" ? new GroundMarks(1) : undefined;
    const fieldRadius = () => {
      const r = options.current.range?.fieldRadius;
      return r === undefined ? undefined : pillarCastRadius(r, time.current - pillarCast);
    };
    if (ice) sourceSpace.add(ice.mesh);
    const library = new ParticleLibrary(),
      backdrop = new ParticleBackdrop(library);
    library.hitOcclusion.groundIntersection = intersection;
    let body: Object3D | undefined, mixer: AnimationMixer | undefined;
    let actor: ParticleActor | undefined,
      alive = true,
      raf = 0,
      previous = 0,
      lastRead = 0;
    const mountedActors: ParticleActor[] = [];
    const noMutedLayers = new Set<string>();
    let artillery: ApexArtillery | undefined;
    let aura: StandardAura | undefined;
    let nestSigns: QueenNestSigns | undefined;
    const rocks = name === "reksai/knockup" ? new BurrowRocks() : undefined;
    if (rocks) {
      rocks.prepare();
      sourceSpace.add(rocks.root);
    }
    let regeneration: VoidRegeneration | undefined;
    let rig: ActorModel | undefined;
    list([]);
    fail("");
    setSkinName("");
    const resumeClock = () => { previous = 0; };
    if (continuous) document.addEventListener("visibilitychange", resumeClock);
    function animate(duration: number, sample: () => number) {
      if (!continuous && time.current > duration) {
        time.current = 0;
        seek(0);
      }
      let timelineEnd = duration;
      length(timelineEnd);
      const draw = (now: number) => {
        if (!alive) return;
        const opt = options.current;
        // Mounted actors already use battlefield units. Isolated particles and
        // their range guides use source units; keep the ground ruler square.
        const scale = mount ? 1 : opt.range?.scale ?? opt.baseScale;
        grid.scale.setScalar(1 / scale);
        sourceSpace.scale.x = mount ? 1 : (opt.range?.scaleX ?? scale) / scale;
        sourceSpace.scale.y = mount ? 1 : (opt.range?.scaleY ?? scale) / scale;
        if (previous && opt.playing) {
          time.current += (now - previous) / 1000;
          if (!continuous) time.current %= duration;
        }
        if (continuous && time.current > timelineEnd) {
          timelineEnd = Math.ceil(time.current / duration) * duration;
          length(timelineEnd);
        }
        previous = now;
        const w = Math.max(1, surface.clientWidth),
          h = Math.max(1, surface.clientHeight);
        if (
          surface.width !== Math.floor(w * renderer.getPixelRatio()) ||
          surface.height !== Math.floor(h * renderer.getPixelRatio())
        )
          renderer.setSize(w, h, false);
        const span = Math.max(halfHeight, halfWidth * sourceSpace.scale.x * h / w);
        camera.left = (-span * w) / h;
        camera.right = -camera.left;
        camera.top = span;
        camera.bottom = -camera.top;
        camera.updateProjectionMatrix();
        guide.group.visible = false;
        if (pillar && ice) {
          ice.mesh.scale.setScalar(1 / scale);
          ice.previewIce(fieldRadius()!, 0, (mount?.team ?? opt.team) === 0, "pillar", pillarRingFade(time.current - pillarReady));
        }
        const drawn = sample();
        // The optional measuring guide follows the rule, including during the visual return.
        const r = pillar && !pillarActive(time.current) ? normalRange : opt.range;
        guide.group.visible = !!r && opt.showRange;
        if (r && opt.showRange) {
          guide.group.position.z = r.centerZ ?? 0;
          guide.rectangle.visible = !!r.width;
          guide.outer.visible = !!r.radius;
          guide.inner.visible = !!r.inner;
          guide.outer.scale.setScalar(r.radius ?? 1);
          guide.inner.scale.setScalar(r.inner ?? 1);
          guide.rectangle.scale.set(r.width ?? 1, 1, r.length ?? 1);
          if (mount) {
            // Ground contours follow the decal pivot. A weapon's local rotation
            // (e.g. Mega Gnar's swing) must not turn the forward hit area around.
            const socket = mount.sockets[0];
            guide.group.position.set(socket.x ?? 0, 0, (socket.z ?? 0) + (r.centerZ ?? 0) * mount.scale);
            guide.group.rotation.y = socket.ground ? socket.yaw ?? 0 : 0;
            const z = r.scale ?? mount.scale;
            guide.group.scale.set(r.scaleX ?? z, 1, z);
          }
        }
        renderer.render(scene, camera);
        surface.dataset.system = name;
        surface.dataset.particles = String(drawn);
        if (now - lastRead > 80) {
          seek(time.current);
          lastRead = now;
        }
        raf = requestAnimationFrame(draw);
      };
      raf = requestAnimationFrame(draw);
    }
    const showArtillery = (muzzle: Vector3, pose?: () => void) => {
      const round = artillery = new ApexArtillery(0, shell, 1);
      const { range, projectile_speed } = battleRules.apex_turret;
      const aim = new Vector3(0, blastHeight, mount || shell ? range : 0);
      const duration = shell ? range / projectile_speed : .5;
      if (!shell) round.root.position.z = aim.z;
      scene.add(round.root);
      list(round.root.children.map(layer => layer.name));
      animate(duration, () => {
        pose?.();
        const t = time.current / duration;
        if (shell) {
          round.root.position.lerpVectors(muzzle, aim, t);
          round.fly(muzzle, aim);
        } else round.burst(t);
        let drawn = 0;
        for (const layer of round.root.children) {
          layer.visible = !options.current.muted.has(layer.name);
          if (layer.visible) drawn++;
        }
        return drawn;
      });
    };
    async function showStandardAura(model?: ActorModel) {
      const flag = "demacian_standard/flag";
      const track = model ? await library.load(flag) : undefined;
      if (!alive) return;
      const ring = new StandardAura(auraSide ?? 0);
      aura = ring;
      scene.add(ring.root);
      list(auraLayers);
      surface.dataset.scale = String(ring.root.scale.x);
      surface.dataset.team = String(ring.side);
      const node = model?.socket("root");
      const cloth = track && new ParticleActor(flag, track);
      if (model && cloth) {
        if (!node) throw new Error("军旗缺少旗面挂骨");
        if (model.previewBanner) model.previewBanner.visible = false;
        mountedActors.push(cloth);
        cloth.root.scale.setScalar(standardFlagScale);
        scene.add(cloth.root);
        setSkinName("demacian_standard");
        surface.dataset.model = "demacian_standard";
      }
      const travel = Math.max(0, demacian_standard.deploy_time - standardLandingSeconds);
      animate(travel + demacian_standard.lifespan, () => {
        const opt = options.current;
        if (model && node && cloth && track) {
          model.mixer.setTime(time.current);
          model.root.updateMatrixWorld(true);
          node.getWorldPosition(cloth.root.position);
          node.getWorldQuaternion(cloth.root.quaternion);
          camera.getWorldDirection(cloth.viewDirection);
          cloth.sample(effectPhase(flag, time.current, track.duration), opt.quality, noMutedLayers, false);
        }
        return ring.sample(time.current, travel, opt.quality === "low", opt.muted);
      });
    }
    function showNestSign(system: keyof typeof nestSignSeconds) {
      const signs = nestSigns = new QueenNestSigns();
      scene.add(signs.root);
      list(nestSignLayers[system]);
      if (mount) {
        surface.dataset.model = mount.profile.asset;
        setSkinName(mount.profile.asset);
      }
      animate(nestSignSeconds[system], () =>
        signs.sample(system, 0, ticksAt(time.current), options.current.muted));
    }
    async function loadPreview() {
      if (empowerment && !mount) throw new Error("虚空强化缺少虚空兽模型");
      if (nest && !mount) return showNestSign(nest);
      if (standardAura && !mount) return showStandardAura();
      if (custom && !mount) {
        showArtillery(new Vector3(0, blastHeight, 0));
        return;
      }
      const track = custom ? undefined : await library.load(name);
      const stasisSeconds = battleRules.gold_ward.active_skills[0].duration;
      const layerNames = track?.layers.map(l => l.name) ?? [];
      if (rocks) layerNames.push(BurrowRocks.layer);
      const sampleRocks = (age: number) => {
        if (!rocks || !track) return 0;
        const opt = options.current;
        rocks.root.visible = opt.quality !== "off" && !opt.muted.has(BurrowRocks.layer);
        return rocks.root.visible ? rocks.preview(age, track, mount?.scale ?? 1) : 0;
      };
      const timer = eggTimer ? battleRules.anivia_egg.timed_revival_delay : undefined;
      const previewStop = previewEmissionEnd(name, normalRange);
      const sampleTime = () => {
        if (timer && track) return time.current * track.duration / timer;
        if (!perfectTiming || !track) return time.current;
        return time.current >= stasisSeconds ? track.duration : effectPhase(name, time.current, track.duration);
      };
      if (!alive) return;
      if (mount) {
        const asset = mount.profile.asset === "aatrox-alt" ? await models.worldEnder() :
          await models.body(mount.profile, mount.review ? "review" : "body");
        const pack = mount.clip && !asset.animations.some(c => c.name === mount.clip)
          ? castPack(mount.profile, mount.skill) : undefined;
        const extraClips = pack ? await models.pack(pack) : [];
        const avatarName = "soul_tentacle/avatar";
        const avatarTrack = mount.kind === "soul_tentacle" && name !== avatarName ? await library.load(avatarName) : undefined;
        if (!alive) return;
        const model = new ActorModel(mount.profile, asset);
        rig = model;
        model.resize({ kind: mount.kind, radius: mount.radius * mount.growth, alternateForm: mount.alternateForm });
        body = model.root;
        body.position.y = model.elevation;
        const tentacleAttack = tentacleAreas[name];
        if (tentacleAttack) body.rotation.y = mount.sockets[0].yaw ?? 0;
        const clips = [...asset.animations, ...extraClips];
        const clip = clips.find(c => c.name === mount.clip) ?? clips.find(c => c.name === mount.profile.idle);
        const clipStart = mount.sockets[0].ray && mount.skill && clip
          ? volleyReleaseTime(mount.profile, mount.skill, clip.duration) ?? 0 : mount.start ?? 0;
        const timed = mount.motion?.playback && mount.motion;
        const action = clip && !timed ? model.mixer.clipAction(clip).play() : undefined;
        const wallBirth = tombstoneBirth.includes(name);
        const spawnEnd = mount.motion?.key === "deploy" && (wallBirth || mount.sockets[0].scaleTime)
          ? mount.motion.end : undefined;
        const follow = spawnEnd !== undefined
          ? { clip: mount.profile.idle, at: secondsAt(spawnEnd) } : mount.continuation;
        const nextClip = follow && clips.find(c => c.name === follow.clip);
        const continuationLayers = nextClip && stationaryLayers(mount.profile.asset, nextClip,
          clips.find(c => c.name === mount.profile.idle));
        const second = nextClip && model.mixer.clipAction(continuationLayers?.cue ?? nextClip).play();
        const secondBody = continuationLayers && model.mixer.clipAction(continuationLayers.body).play();
        // Do not mix the catch or hit into the launch socket snapshot.
        // The preview clock enables the continuation at its own marker.
        if (second) second.enabled = false;
        if (secondBody) secondBody.enabled = false;
        if (second && follow?.duration) second.timeScale = second.getClip().duration / follow.duration;
        const gateSpit = name === "void_gate/spit";
        const leap = name === "void_spawn/energy" || name === "void_spawn/glow";
        const burst = name === "void_spawn/burst";
        const trail = name === "void_spawn/trail";
        const entrance = trail || name === "fiddlesticks/respawn_soul";
        const splat = name === "void_spawn/spawn";
        const deploySeconds = mount.kind === "void_spawn"
          ? battleRules.void_spawn.deploy_time : battleRules.void_spawn_single.deploy_time;
        const spawnRate = trail || splat ? voidBirth.duration / deploySeconds :
          spawnEnd && clip ? clip.duration / secondsAt(spawnEnd) : 1;
        // Preview time zero is the selected emitter's first frame (Daisy lands at f29).
        const spawnOffset = spawnEnd ? (mount.start ?? 0) / spawnRate : 0;
        const ordinaryDeath = name === "void_spawn/death";
        if (gateSpit) model.mixer.clipAction(clips.find(c => c.name === mount.profile.idle)!).play();
        const discBody = clip && mount.profile.asset === "sun_disc" && mount.profile.attacks.some(a => a.clip === clip.name)
          ? discBodyClip(clips.find(c => c.name === mount.profile.idle)!, clip) : undefined;
        if (discBody) model.mixer.clipAction(discBody).play();
        const effects = new Group();
        // The avatar replaces the opaque source mesh. Keep its layers separate
        // from the selected system's layer toggles and particle count.
        const avatar = avatarTrack && new ParticleActor(avatarName, avatarTrack);
        if (avatar) {
          mountedActors.push(avatar);
          avatar.sources = model.skinMeshes();
          avatar.root.scale.setScalar(worldPerParticleUnit);
          effects.add(avatar.root);
        }
        if (name === "voidfish_ranged/regeneration") {
          regeneration = new VoidRegeneration();
          effects.add(regeneration.root);
        }
        scene.add(body, effects, new HemisphereLight(0xffffff, 0xaec6db, 1.6));
        if (standardAura) return showStandardAura(model);
        const extent = asset.bounds.getSize(new Vector3()).multiplyScalar(body.scale.y);
        const mountedPolicy = name === "demacian_standard/shield" && mount.kind === "demacian_standard" ? "rig" : policy;
        // The hand-drawn shell and blast have no native particle definition.
        const dimensions = custom ? {scale: mount.scale, boundHeight: referenceHeight}
          : particleDimensions(mountedPolicy, name, mount.scale, model.effectBody);
        // Frame both warnings and the slam identically despite their different decal pivots.
        const reach = tentacleAttack ? battleRules.soul_tentacle.fixed_attack_length :
          Math.max(...[normalRange, enhancedRange].map(r => r ?
            Math.max(extentOf(r), r.length ?? 0, ...points.map(([x, z]) => Math.hypot(x, z))) * (r.scale ?? mount.scale) : 0));
        const channelDistance = mount.hook?.distance ?? mount.sockets[0].beamDistance;
        const distance = mount.flight?.distance ?? channelDistance ?? (custom ? mount.sockets[0].z ?? 0 : 0);
        halfHeight = Math.max(28, extent.length() * .61, laser ? 0 : reach * 1.14, distance * .8);
        if (walkerSize) halfHeight = Math.max(halfHeight, walkerSize * mount.scale);
        const focus = asset.bounds.getCenter(new Vector3()).multiplyScalar(body.scale.y).add(body.position);
        const silence = name === "garen/silence" ? silencePreview(model, mount.kind, mount.team) : undefined;
        if (silence) {
          focus.y = silence.top / 2;
          halfHeight = Math.max(halfHeight, silence.top * .58);
        }
        // The high five and the airborne Hatch start well above idle.
        // Fit the gesturing hand / falling head as well as the resting body.
        if ((name === "ivern/anim_r_cas_highfive" || name === "voidmite/hatch") && clip) {
          const node = model.socket(mount.sockets[0].bone!)!;
          const path = effectClipPath(model.root, node, clip, mount.start ?? 0, clip.duration, false);
          const point = new Vector3(), rotation = node.quaternion.clone();
          let top = focus.y + halfHeight;
          for (let i = 0; i <= 30; ++i) {
            path.pose(i * clip.duration / 30, point, rotation);
            top = Math.max(top, point.y + extent.y * .35);
          }
          const padding = (top - focus.y - halfHeight) / 2;
          focus.y += padding;
          halfHeight += padding;
        }
        if (eggTimer) {
          focus.set(0, focusHeight * dimensions.scale, 0);
          halfHeight = Math.max(halfHeight, sourceHalfHeight * dimensions.scale);
        } else if (name === "anivia/rebirth") {
          // The nova and snow stay at the egg while the restored bird flies above them.
          focus.set(0, focus.y / 2, 0);
          halfHeight = Math.max(halfHeight, focus.y + 85);
        }
        // Both Spawn clips start below ground and rise well above the idle bounds.
        // The higher crest is at y = 105.4 on Spawn1, frame 12.
        if (name === "imp/ghoul_activate") focus.y = 44;
        // Spawn travels from Z -114 to +5, and both jumps crest above Y 115.
        // Frame the full arc without following a moving joint during a seek.
        if (trail || splat || leap || burst) {
          if (trail || splat) focus.set(0, splat ? 35 : 48, splat ? -28 : -55);
          else focus.set(0, burst ? 94 : 70, burst ? 104 : 40);
          halfHeight = Math.max(halfHeight, splat || burst ? 100 : 143);
        }
        if (name === wardDeath.system) {
          // Death tosses the gem above the idle bounds before it shatters.
          focus.y += extent.y * .35;
          halfHeight = Math.max(halfHeight, extent.y * 1.95);
        }
        halfWidth = halfHeight;
        if (mount.flight || channelDistance || custom) focus.z = distance / 2;
        orbit.target.copy(focus);
        const nestView = nest || nestTeamGlow.includes(name);
        if (nestView || eggTimer) {
          if (nestView) body.rotation.y = mount.team * Math.PI;
          camera.position.copy(focus).add(new Vector3(0, 4000 * Math.sin(elevation), 4000 * Math.cos(elevation)));
        } else camera.position.copy(focus).add(new Vector3(1800, 1400, 2700));
        saveView(mountedFrames[name]);
        if (mount.flight || custom || splat || burst || ordinaryDeath || entrance) {
          // The return starts later, at the outbound throw's release height.
          const releaseTime = mount.flight?.blade === "back" ? clipStart - secondsAt(bladeTurnTicks) : clipStart;
          model.mixer.setTime(releaseTime);
          // Entering the firing clip releases Samira's idle holster snap.
          if (mount.flight && clip) model.applyClipVisibility(clip.name, releaseTime);
          model.root.updateMatrixWorld(true);
        }
        if (nest) return showNestSign(nest);
        if (empowerment) {
          setSkinName(mount.profile.asset);
          surface.dataset.model = mount.profile.asset;
          surface.dataset.growth = String(mount.growth);
          list(empowermentLayers);
          return animate(4, () => {
            const { muted } = options.current;
            model.mixer.setTime(time.current);
            return model.previewVoidEmpowerment(time.current,
              !muted.has(empowermentLayers[0]), !muted.has(empowermentLayers[1]));
          });
        }
        if (!track) {
          const start = mount.start ?? 0;
          const node = shell ? model.socket(mount.sockets[0].bone!) : model.root;
          if (!node) throw new Error("模型缺少炮口挂骨");
          surface.dataset.model = mount.profile.asset;
          setSkinName(mount.profile.asset);
          showArtillery(node.getWorldPosition(new Vector3()), () => model.mixer.setTime(start + time.current));
          return;
        }
        // PlagueBlock contains the model. Muting ice_pillar should leave just the field.
        if (name === "pillar_of_ice/pillar") model.root.visible = false;
        if (name === "demacian_standard/flag" && model.previewBanner) model.previewBanner.visible = false;
        const receivers = receiverHitSystems.has(name) && !burst ? new Map([[1, body]]) : undefined;
        const chargeMarker = mount.kind === "siege_minion" && clip && name === siegeCharge.cast
          ? attackClipMarker(mount.profile, clip.name) : undefined;
        const build = name === "sun_disc/spawn";
        const destruction = name === "sun_disc/death";
        const dying = mount.motion?.key === "death";
        // Wall debris follows Spawn. The team glow and collapse use world seconds.
        const wall = mount.kind === "tombstone";
        const deathClips = dying && !wall && clip
          ? deathTracks(mount.profile.asset, clip, model.root, bone => model.socket(bone),
              mount.profile.death.ticks, mount.profile.death.clipEnd)
          : undefined;
        const deaths = deathClips?.tracks;
        const deathRate = deathClips?.rate ?? 0;
        // Isolated playback shows the original six seconds. Mounting shows
        // the extended light and ground from the battle, with the same toggles.
        const glow = wallBirth && spawnEnd !== undefined ? new ParticleActor(name, track) : undefined;
        const mountedLayers = glow
          ? new Set(track.layers.map(layer => layer.name).filter(name => !wallGlow.has(name) && (!mount.onlyLayers || mount.onlyLayers.has(name))))
          : mount.onlyLayers;
        if (glow) {
          glow.onlyLayers = wallGlow;
          glow.root.scale.setScalar(dimensions.scale);
          effects.add(glow.root);
          mountedActors.push(glow);
        }
        const up = new Vector3(0, 1, 0);
        const bindings = mount.sockets.map(binding => {
          const node = binding.bone ? model.socket(binding.bone) : undefined;
          if (binding.bone && !node) throw new Error("模型缺少挂骨 " + binding.bone);
          const target = binding.targetBone ? model.socket(binding.targetBone) : undefined;
          if (binding.targetBone && !target) throw new Error("模型缺少目标挂骨 " + binding.targetBone);
          const native = new ParticleActor(name, track);
          mountedActors.push(native);
          native.root.scale.setScalar(dimensions.scale);
          native.boundHeight = dimensions.boundHeight;
          native.sources = model.skinMeshes();
          if (name === "tombstone/death") native.enemyTint = mount.team === 1;
          native.onlyLayers = mountedLayers;
          if (receivers) {
            native.hitReceiver = 1;
            native.hitOcclusion = library.hitOcclusion;
          }
          effects.add(native.root);
          const release = mount.flight && node ? node.getWorldPosition(new Vector3()) : undefined;
          // Snapshot one-shot joints before the creature walks or frame 24
          // moves the attack mesh off the field. The explosion stays put.
          const detached = (splat || burst || ordinaryDeath) && node ? {
            position: node.getWorldPosition(new Vector3()),
            rotation: node.getWorldQuaternion(node.quaternion.clone()).normalize(),
          } : undefined;
          if (splat && detached && clip) {
            const placement = model.root.matrixWorld.clone();
            const ground = entrancePath(clip, model.root, model.socket(voidBirth.ground)!, (_, matrix) => matrix.copy(placement));
            native.layerOffsets = voidSplatOffsets(ground, detached.position, detached.rotation, dimensions.scale);
          }
          if (name === "fiddlesticks/awaken" && node)
            native.seedTrail([{ age: 0, position: node.getWorldPosition(new Vector3()), orientation: node.quaternion.clone().identity() }], 0);
          const head = binding.anchor === "head" && anchorBone("head", bone => model.socket(bone));
          const historyNode = head || (mount.clipSocket && node);
          if (historyNode && clip && (native.hasBindingCurves ||
            track.layers.some(l => l.bind < 1 || l.quadType === 4 || l.quadType === 5))) {
            const next = follow && second ? {
              clip: second.getClip(), at: follow.at * spawnRate, rate: spawnRate,
            } : undefined;
            const path = effectClipPath(model.root, historyNode, clip,
              mount.start ?? 0, track.duration, continuous, next, discBody);
            const fixedYaw = head || binding.heightOnly ? 0 : binding.yaw;
            native.setFlightPath(fixedYaw !== undefined ? {
              ...path, pose(age, p, q) {
                path.pose(age, p, q);
                if (binding.heightOnly) p.set(0, p.y, 0);
                q.setFromAxisAngle(up, fixedYaw);
              },
            } : path);
          }
          if ((entrance || name === "fiddlesticks/hand_sparks") && clip && node) {
            const placement = model.root.matrixWorld.clone();
            const path = entrancePath(clip, model.root, node, (_, matrix) => matrix.copy(placement));
            native.setFlightPath(entrance ? path : {
              seconds: track.duration,
              pose: (age, p, q) => path.pose(age % clip.duration, p, q),
            });
          }
          const ray = laser && release ? apexBeamFlight(release, new Vector3(0, release.y, 0),
            new Vector3(0, 0, 1), missileOrientation) : undefined;
          const route = mount.flight;
          const warmup = route ? effectPhase(name, 0, track.duration) + missileWarmup(name, track.liveHz, true) : 0;
          const aim = binding.ray;
          const scatter = route?.scatter && aim && new Vector3(Math.sin(aim.angle), 0, Math.cos(aim.angle))
            .multiplyScalar(route.distance);
          const flight: FlightPath | undefined = route?.blade && release
            ? bladeFlight(new Vector3(), release, new Vector3(0, 0, 1), route.blade === "back")
            : route?.bomb
            ? bombFlight(new Vector3(0, 0, route.bomb.start), new Vector3(0, 0, route.distance),
                ticksAt(route.seconds), route.bomb.step, !route.bomb.start)
            : scatter && release ? scatterFlight(release, scatter.clone().setY(release.y), scatter)
            : route && release && !ray ? {
            seconds: route.seconds,
            pose(age, position, rotation) {
              if (aim || route.spawnOffset !== undefined) {
                const travel = route.distance * Math.min(1, (age + secondsAt(1)) / route.seconds);
                const angle = aim?.angle ?? 0;
                position.set((aim?.x ?? 0) + travel * Math.sin(angle), release.y,
                  (aim?.z ?? route.spawnOffset ?? 0) + travel * Math.cos(angle));
                alignStraightShot(position, release, mount.kind, !!aim, ticksAt(age));
              } else {
                position.copy(release);
                position.z += route.distance * Math.min(1, age / route.seconds);
              }
              rotation.setFromAxisAngle(up, aim?.angle ?? 0);
              if (!zForwardShots.has(mount.kind)) rotation.multiply(missileOrientation);
            },
          } : undefined;
          if (flight) native.setFlightPath(flight, warmup);
          if (ray) native.setFlightPath(ray);
          if (name === wardDeath.system && clip && node)
            native.setFlightPath(wardDeathPath(clip, secondsAt(mount.profile.death.ticks), node));
          if (collapse && clip) native.setFlightPath(apexDeathPath(clip, secondsAt(mount.profile.death.ticks),
            model.root.scale.y, model.root.position.clone(), model.root.quaternion.clone()));
          const death = deaths?.find(e => e.mark.system === name && e.mark.bone === binding.bone);
          if (death) native.setFlightPath(death.flight);
          if (name === "blitzcrank/qcas" && node && clip && mount.motion)
            setWristPath(mount.motion, clip, model, node, native, secondsAt(mount.motion.end!));
          const hook = mount.hook && node && clip && mount.motion
            ? hookPreview(mount.hook, mount.motion, clip, model, node, native, dimensions.scale) : undefined;
          return { binding, native, node, target, flight, ray, warmup, detached, death, hook };
        });
        const offset = new Vector3(), zero = new Vector3(), aim = new Matrix4();
        const tuning = effectTuning[name]?.offset;
        setSkinName(mount.profile.asset);
        list(layerNames.filter(n => !mountedLayers || mountedLayers.has(n)));
        surface.dataset.model = mount.profile.asset;
        surface.dataset.scale = String(dimensions.scale);
        surface.dataset.boundSize = String(dimensions.boundHeight);
        const duration = timer ?? mount.duration ?? (wall || name === "void_gate/spawn" ? track.duration :
          trail || splat || spawnEnd ? track.duration / spawnRate : laser ? beamTravelTime + 1 : collapse ? .95 :
          deaths && deathRate ? Math.max(secondsAt(mount.profile.death.ticks),
            ...bindings.map(b => (b.death?.last ?? 0) / deathRate)) :
          name === "sun_disc/shield" ? discShieldSeconds : destruction ? track.duration / discDeathRate :
          perfectTiming ? stasisSeconds : tapRange[name] ? track.duration :
          leap ? battleRules.void_spawn.sacrifice_delay : name === "fiddlesticks/respawn_soul" && clip ? clip.duration :
          mount.flight ? mount.flight.seconds : mount.motion?.end !== undefined ? secondsAt(mount.motion.end) :
          chargeMarker && clip ? clip.duration : track.duration);
        let lastTick = Infinity;
        animate(duration, () => {
          const opt = options.current;
          const tick = ticksAt(time.current);
          if (timed) {
            // Seed the outgoing pose on a late first frame or a backward seek.
            if (tick < lastTick) model.sample({ ...model.sequence.resolve(timed, 0), blend: 0 }, 0, false);
            model.sample(model.sequence.resolve(timed, tick), tick, false);
            lastTick = tick;
          } else {
            const clipAge = leap ? time.current / duration * voidImpact.seconds : mount.motion && clip
              ? clipTime(mount.motion, tick + ticksAt(spawnOffset), clip.duration)
              : time.current * (trail || splat ? spawnRate : 1) + clipStart;
            // Seeking to the last frame must not loop a one-shot back to its first pose.
            if (gateSpit && action && clip) action.enabled = clipAge < clip.duration;
            const hold = build || dying || mount.flight || tentacleAttack || tapRange[name] || name === "imp/ghoul_activate" || name === "gnar/wallop_cracks" ||
              ordinaryDeath || splat || entrance || name === "void_gate/death";
            if (action && follow && second) {
              // A single swipe spans the lead-in and contact. Sample the two
              // clips from the same marker, including on a backward scrub.
              const clock = spawnEnd === undefined ? clipAge : time.current + spawnOffset;
              second.enabled = clock >= follow.at;
              if (secondBody) secondBody.enabled = second.enabled;
              action.enabled = !second.enabled;
              const live = second.enabled ? second : action;
              const age = second.enabled ? clock - follow.at : clipAge;
              model.mixer.setTime(second.enabled && spawnEnd !== undefined
                ? age : Math.min(age, (live.getClip().duration - 1e-6) / live.timeScale));
              model.applyClipVisibility(live.getClip().name, live.time);
            } else {
              model.mixer.setTime(hold && clip ? Math.min(clipAge, clip.duration - 1e-6) : clipAge);
              if (clip) model.applyClipVisibility(clip.name, action?.time ?? 0);
            }
          }
          if (mount.flight?.blade && model.returningWeapon)
            model.returningWeapon.visible = mount.flight.blade === "back" && time.current >= mount.flight.seconds;
          if (dying || ordinaryDeath) model.root.visible = tick < mount.profile.death.ticks;
          if (burst) model.root.visible = false;
          const poseTime = action?.time ?? 0;
          model.root.updateMatrixWorld(true);
          let inputs = 0, drawn = 0;
          if (avatar) {
            // The body is fully visible at one second. Continue its UV scroll across contact.
            const age = 1 + time.current - secondsAt(mount.motion?.start ?? 0);
            avatar.tentacleSkin = { age };
            camera.getWorldDirection(avatar.viewDirection);
            avatar.sample(effectPhase(avatarName, age, avatar.track.duration), opt.quality, noMutedLayers, true);
            model.useTentacleAvatar(avatar.drawn > 0);
            inputs |= avatar.inputs;
          }
          for (const {binding, native, node, target, flight, ray, warmup, detached, death, hook} of bindings) {
            const root = native.root;
            let particleTime = leap ? poseTime : build ? time.current * discSpawnSeconds / duration :
              name === "sun_disc/shield" ? time.current * discShieldRate : destruction ? time.current * discDeathRate : sampleTime();
            if (!wallBirth && (trail || splat || spawnEnd)) particleTime = time.current * spawnRate;
            if (name === avatarName) {
              native.tentacleSkin = { age: time.current };
              particleTime = effectPhase(name, time.current, track.duration);
            }
            if (chargeMarker) {
              root.visible = poseTime < chargeMarker;
              if (!root.visible) continue;
              particleTime = siegeCharge.collapseSeconds * poseTime / chargeMarker;
            }
            if (opt.range) {
              const scale = opt.range.scale ?? dimensions.scale;
              root.scale.set(opt.range.scaleX ?? scale, opt.range.scaleY ?? scale, scale);
              native.innerFraction = opt.range.innerFraction;
              native.fieldRadius = fieldRadius();
            }
            if (death) {
              const local = time.current * deathRate;
              root.visible = local >= death.first && local < death.last;
              if (name === "kayle/dissolve")
                model.kayleWings?.dissolve(root.visible && opt.quality !== "off", opt.muted);
              if (!root.visible) continue;
              particleTime = (local - death.first) / death.clipPerParticle;
              death.flight.pose(particleTime, root.position, root.quaternion);
              if (name === "aurelionsol/death") model.showDragonBody(false);
            } else if (hook) {
              particleTime = hook.update(particleTime);
            } else if (ray) {
              particleTime += beamWarmup;
              ray.pose(particleTime, root.position, root.quaternion);
            } else if (flight) {
              flight.pose(particleTime, root.position, root.quaternion);
              particleTime += warmup;
            } else {
              if (detached) root.position.copy(detached.position);
              else if (silence) silence.place(camera, root.position);
              else if (binding.ground) root.position.set(binding.x ?? 0, (opt.range?.height ?? 0) * root.scale.y, binding.z ?? 0);
              else if (node && binding.heightOnly) root.position.set(0, node.getWorldPosition(offset).y, 0);
              else if (node && binding.localOffset) node.localToWorld(root.position.set(...binding.localOffset));
              else if (node) node.getWorldPosition(root.position);
              else if (binding.anchor) model.bodyPoint(binding.anchor, root.position);
              else root.position.copy(model.root.position);
              if (binding.useModelRotation || binding.heightOnly) model.root.getWorldQuaternion(root.quaternion);
              else if (binding.yaw !== undefined) root.rotation.set(0, binding.yaw, 0);
              else if (detached) root.quaternion.copy(detached.rotation);
              else if (node) node.getWorldQuaternion(root.quaternion).normalize();
              root.position.y -= attachmentHeight(binding, dimensions);
            }
            if (target && name === "olaf/buf_glow") {
              bindAxeGlow(native, root.position, root.quaternion, target, dimensions.scale);
            } else if (target || binding.beamDistance !== undefined) {
              if (target) target.getWorldPosition(offset);
              else offset.set(0, referenceHeight * worldPerParticleUnit / 2, binding.beamDistance!);
              offset.sub(root.position);
              native.beamLength = offset.length() / dimensions.scale;
              if (offset.lengthSq()) root.quaternion.setFromRotationMatrix(aim.lookAt(offset, zero, up));
            }
            if (tuning) root.position.add(offset.fromArray(tuning).multiplyScalar(dimensions.scale).applyQuaternion(root.quaternion));
            camera.getWorldDirection(native.viewDirection);
            if (glow && spawnEnd !== undefined) {
              glow.viewDirection.copy(native.viewDirection);
              glow.sample(particleTime, opt.quality === "off" ? "low" : opt.quality, opt.muted, false);
              inputs |= glow.inputs;
              drawn += glow.drawn;
              particleTime = wallGroundAge(particleTime, secondsAt(spawnEnd));
            }
            // A fixed stage origin has no travel history. Treating it as a
            // moving socket would drop all earlier knots on a backward seek.
            const moving = !!flight || !binding.ground || !!death || collapse;
            native.sample(particleTime, opt.quality, opt.muted,
              moving && !glow && name !== "demacian_standard/flag",
              trail ? voidBirth.duration :
              name === "void_gate/spawn" ? battleRules.void_gate.deploy_time :
              flight && (mount.flight?.scatter || mount.flight?.bomb || mount.flight?.blade) && particleTime >= flight.seconds + warmup
                ? flight.seconds + warmup :
              ray && particleTime >= ray.seconds ? ray.seconds :
              isStorm(name) && previewStop !== undefined && particleTime >= previewStop ? previewStop : Infinity);
            hook?.visibility();
            if (name === avatarName) model.useTentacleAvatar(native.drawn > 0);
            if (name === "aurelionsol/death" && !native.drawn) model.showDragonBody(true);
            inputs |= native.inputs;
            drawn += native.drawn;
          }
          if (regeneration) {
            regeneration.root.visible = opt.showRegeneration;
            if (opt.showRegeneration) {
              regeneration.root.position.copy(bindings[0].native.root.position);
              drawn += regeneration.sample(time.current, duration, model.effectBody.height);
            }
          }
          backdrop.capture(renderer, scene, camera, effects, inputs, [model.root], receivers);
          return drawn + sampleRocks(time.current);
        });
        return;
      }
      if (!track) return;
      const native = new ParticleActor(name, track);
      // Isolated beams have no recipient. Use the two authored glow
      // centres for the axe, or a two-body example for a targetable link.
      if (name === "olaf/buf_glow") {
        native.cableStart = new Vector3();
        native.cableEnd = new Vector3(0, axeGlowSpan, 0);
      } else if (!native.beamLength && track.layers.some(layer => layer.beam)) {
        native.beamLength = linkPreviewSpan;
      }
      if (track.layers.some(l => l.quadType === 11)) {
        const useRecipient = receiverHitSystems.has(name) || name === "tidal_wave/haste";
        const profile =
          profileFor({ kind: useRecipient ? "super_minion" : stageHost(kind, name) ?? members[0] ?? kind, team }) ??
          profileFor({ kind: "ashe", team: 0 })!;
        const model = await models.body(profile);
        if (!alive) return;
        body = model.scene;
        if (profile.asset === "pantheon") modelSurfaces(body, profile)?.(profile.idle, 0);
        // Every skinned layer uses the host's posed vertices. Convert GLB
        // units to the same native units as the isolated particles and grid.
        const host = new Group();
        host.scale.setScalar(profile.scale / baseScale);
        host.position.y = groundElevation(profile) / baseScale;
        host.add(body);
        sourceSpace.add(host);
        if (useRecipient || profile.asset === "pantheon")
          native.boundHeight = particleDimensions(policy, name, baseScale, effectBody(profile.asset, 0, 1)).boundHeight;
        setSkinName(profile.asset);
        mixer = new AnimationMixer(body);
        const idle = model.animations.find((c) => c.name === profile.idle);
        if (idle) mixer.clipAction(idle).play();
      }
      if (!alive) return;
      if (policy === "baseModel") {
        native.boundHeight = particleDimensions(policy, name, baseScale, effectBody(fishBirthAsset(kind), 0, 1)).boundHeight;
      } else if (name === "voidfish_ranged/regeneration") {
        native.boundHeight = particleDimensions(policy, name, baseScale, effectBody("voidfish_ranged", 0, 1)).boundHeight;
      } else if (policy === "rig" || policy === "sourceLayers" || policy === "targetLayers") {
        const owner = policy === "targetLayers" ? profileFor({ kind: "super_minion", team }) : rigProfile(name, kind, members, team);
        if (owner) native.boundHeight = particleDimensions(policy, name, baseScale, effectBody(owner.asset, 0, owner.scale)).boundHeight;
      } else if (policy === "rigLayers" && name.startsWith("jayce/")) {
        native.boundHeight = particleDimensions(policy, name, baseScale, effectBody("jayce", 0, 1)).boundHeight;
      } else if (name === "aatrox/passive_trail") {
        native.boundHeight = particleDimensions(policy, name, baseScale, effectBody("aatrox", 0, 1)).boundHeight;
      }
      const receivers = receiverHitSystems.has(name) ? new Map([[1, body ?? undefined]]) : undefined;
      if (receivers) {
        native.hitReceiver = 1;
        native.hitOcclusion = library.hitOcclusion;
      }
      actor = native;
      // The isolated ruler is in source units. Use the same launch steps and
      // tail cutoff as the mounted preview, without a weapon offset.
      const beamOrigin = new Vector3(0, referenceHeight, 0);
      const ray = laser ? apexBeamFlight(beamOrigin, beamOrigin,
        new Vector3(0, 0, 1 / (normalRange?.scale ?? baseScale)), missileOrientation) : undefined;
      const flight: FlightPath | undefined = ray ?? arrival ?? (normalRange?.tidal ? {
        seconds: tidalTravelSeconds(tidal_wave, name),
        pose(age, position, rotation) {
          position.set(0, 0, tidalLayerDistance(tidal_wave, name, age) / normalRange.scale!);
          rotation.copy(missileOrientation);
        },
      } : arc && spellFlightPath(arc.kind, arcX, arcZ, -arcX, -arcZ, arc.seconds,
        (arc.kind === "stasis" ? Math.tan(elevation) : 1) / arc.scale));
      const stopAt = laser ? beamTravelTime : arrival?.seconds ?? previewStop;
      if (flight) actor.setFlightPath(flight);
      if (handoff) arrivalHandoff(name, actor.root.position, actor.root.quaternion, -1, baseScale);
      if (indicator) actor.root.position.z = sweep.range;
      if (indicator || name === "pantheon/landing") actor.root.rotation.y = Math.PI;
      if (name === wallopSwing.system) actor.root.rotation.y = wallopSwing.yaw;
      sourceSpace.add(actor.root);
      if (body) {
        const meshes: Mesh[] = [];
        body.traverse((o) => {
          if (o instanceof Mesh && o.geometry.getAttribute("uv"))
            meshes.push(o);
        });
        actor.sources = meshes;
      }
      // TurretBasicAttack supplies 1200 native units/s for the isolated missile preview.
      const turretBolt = name === "turret/red_bolt" || name === "turret/blue_bolt";
      const previewSpeed = turretBolt ? 1200 : name === "evolution_turret/missile"
        ? battleRules.evolution_turret.projectile_speed / baseScale : track.missileSpeed;
      const replaced = name === "freeze/iceborn" ? freezeRimLayers : undefined;
      list(layerNames.filter(n => !replaced?.has(n)));

      animate(laser ? beamTravelTime + 1 : collapse ? .95 : indicator ? indicatorSeconds : perfectTiming ? stasisSeconds : timer ?? track.duration, () => {
        mixer?.setTime(time.current);
        if (body) sourceSpace.updateMatrixWorld(true);
        const opt = options.current;
        camera.getWorldDirection(native.viewDirection);
        const moving = !!flight || !!opt.range?.flight || name === "sona/wave" || previewSpeed !== undefined;
        if (ice && !pillar && opt.range?.radius) {
          const scale = opt.range.scale ?? 1;
          ice.mesh.scale.setScalar(1 / scale);
          ice.previewIce(opt.range.radius * scale, (opt.range.inner ?? 0) * scale, opt.team === 0);
          ice.mesh.visible = opt.quality !== "off";
        }
        native.innerFraction = opt.range?.innerFraction;
        native.enemyTint = opt.team === 1;
        native.fieldRadius = fieldRadius();
        if (flight) flight.pose(time.current + (laser ? beamWarmup : 0), native.root.position, native.root.quaternion);
        else if (moving) native.previewMotion(time.current, opt.range?.flight, previewSpeed);
        else if (!handoff) native.root.position.y = opt.range?.height ?? 0;
        if (!opt.range?.flight && (name === "ashe/arrow" || name === "ashe/volley"))
          native.root.quaternion.copy(missileOrientation);
        native.sample(
          laser ? time.current + beamWarmup : indicator || arrival || handoff || name === "pantheon/landing"
            ? arrivalSampleAge(time.current, indicator) : sampleTime(),
          opt.quality,
          name === "pantheon/spear_impact" && time.current >= spearHold
            ? new Set([...opt.muted, ...plantedSpearLayers]) : opt.muted,
          moving,
          stopAt !== undefined && time.current >= stopAt ? stopAt + (laser ? beamWarmup : 0) : Infinity,
          true,
        );
        backdrop.capture(
          renderer,
          scene,
          camera,
          native.root,
          native.inputs,
          body ? [body] : [],
          native.drawn ? receivers : undefined,
        );
        return native.drawn + sampleRocks(time.current);
      });
    }
    void loadPreview().catch((e) => {
      if (alive) fail(String(e));
    });
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", resumeClock);
      controls.current = null;
      orbit.removeEventListener("change", syncZoom);
      orbit.dispose();
      if (body) {
        mixer?.stopAllAction();
        mixer?.uncacheRoot(body);
        body.removeFromParent();
      }
      for (const native of mountedActors) native.dispose();
      aura?.dispose();
      nestSigns?.dispose();
      artillery?.dispose();
      regeneration?.dispose();
      rig?.dispose();
      actor?.dispose();
      backdrop.dispose();
      library.dispose();
      ice?.dispose();
      rocks?.retain(new Set());
      guide.dispose();
      grid.dispose();
      floor.geometry.dispose();
      floor.material.dispose();
      renderer.dispose();
      if (!surface.isConnected) renderer.forceContextLoss();
    };
  }, [name, continuous, normalRange, enhancedRange, mount, auraSide]);
  const hostSettings = <>
    {(mount || standardAura) && selected && mounts.length > 1 &&
      <Choice label={mount ? "挂载模型" : "光环阵营"} value={mountLabel(selected)} onChange={setHostKey}
        items={mounts.map(m => ({ id: mountLabel(m), name: mountLabel(m) }))} />}
    {measuredRange && showRange && (
      <div className="wb-fx-measure">
        <span>{!normalRange && enhancedRange ? "强化 · " : ""}{measuredRange.label}（战场单位）</span>
        {hasVariant && <button type="button" aria-pressed={enhanced} onClick={() => {
          if (name === "pillar_of_ice/pillar" && !enhanced && playing) goto(pillarCast);
          setEnhanced(!enhanced);
        }}>强化</button>}
      </div>
    )}
  </>;
  return (
    <section className="wb-fx">
      <aside>
        <EffectPicker groups={groups} value={name} select={select} />
        <div className="wb-fx-settings">
          <Choice
            label="画质"
            value={quality}
            onChange={(v) => setQuality(v as ParticleQuality)}
            items={[
              { id: "high", name: "高" },
              { id: "low", name: "低" },
            ]}
          />
          <label>
            缩放
            <input
              type="range"
              min={minZoom}
              max={maxZoom}
              step=".1"
              value={zoom}
              onChange={(e) => changeZoom(+e.target.value)}
            />
          </label>
        </div>
        {standardAura && <div className="wb-fx-settings">{hostSettings}</div>}
        <p>战场尺寸 · {empowerment ? `强化体型 ×${mount?.growth}` : layerPolicy ? (follows ?
          `带系数的发射器按${policy === "targetLayers" ? "目标" : "施法者"}${usesNativeBoundSize(name) ? "的原生绑定尺寸" : "身高"}调整${follows}` :
          "各层使用固定尺寸和偏移") : sizeDescription[policy]}</p>
        <div className="wb-size-basis" aria-label="实战缩放依据">
          {soldierCastSound(name) && <p>沙兵普攻用这一层触发音效。原皮只放了一张加色黑图，画面为空。</p>}
          {mount?.hook && <p>按抓取上限 {mount.hook.distance} 演示{mount.hook.returning ? "回收" : "出拳"}。实战中缆绳随右手和目标移动。</p>}
          {mount && name === "azir/beam" && <p>从法杖尖端连到射程末端的示例身体中心，实战按本次目标取高。</p>}
          {mount?.flight?.scatter && <p>六发霰弹同一步命中。这里展示无遮挡的完整射程，实战中每发停在自己的首碰点。</p>}
          {mount?.flight?.bomb && <p>以射程末端为首次落点，逐段展示飞行和落地后的烟尾。</p>}
          {name === "evolution_turret/cast" && <p>两式普攻都在第 8 帧从 Rocket 喷焰，第 12.775 帧出弹。</p>}
          {name === "evolution_turret/missile" && <p>从 Rocket 追踪目标。挂载时整组沿局部 Z 上移 52，弹速 {battleRules.evolution_turret.projectile_speed}。</p>}
          {name === "evolution_turret/spawn" && <p>仅在海克斯修复时播放，部署和唤醒时不播放。</p>}
          {shell && <p>Attack1 第 12.95 帧从武器骨出弹，射程 {battleRules.apex_turret.range}，速度 {battleRules.apex_turret.projectile_speed}。</p>}
          {nest === "queen_nest/sleep" && <p>巢穴就绪后，先浮起一个 Z，再依次出现第二个和第三个。女王出巢后停止。</p>}
          {nest === "queen_nest/anger" && <p>唤醒时替换睡眠标记，持续 {nestSignSeconds[nest]} 秒。空巢不再显示标记。</p>}
          {nestTeamGlow.includes(name) && <p>{name === nestTeamGlow[0] ? "己方青蓝" : "敌方红色"}光效从洞口根骨持续发射，女王出巢后继续显示。</p>}
          {standardAura && <p>落地时鼓舞波向外扩散，就绪后光环常驻，半径 {demacian_standard.haste_aura_radius / mapTile} 格。范围内友方部队和普通建筑攻速提升 {Math.round((demacian_standard.haste_aura_multiplier - 1) * 100)}%。</p>}
          {name === "apex_turret/blast" && <p>地面冲击环半径 {battleRules.apex_turret.splash_radius}，火团与余烬持续 0.5 秒。</p>}
          {laser && mount && <p>Attack_Beam 第 13 帧从武器骨出弹，沿炮台正前方穿透。</p>}
          {collapse && <p>挂载后随 Death 动作从 Root 发射，闪光和火星出生后脱离炮身。</p>}
          {name === wardDeath.system && <p>挂载后随死亡动作从 Ward_Tip 发射。冰片跟随挂点，闪光和雪花在出生后脱离。</p>}
          {perfectTiming && <p>完美时机持续 {battleRules.gold_ward.active_skills[0].duration} 秒，金身随守卫模型显示。</p>}
          {name === "pillar_of_ice/pillar" && <p>强化预览在第 {pillarCast} 秒施放冰封领域，持续 {pillarSkillSeconds} 秒。标尺显示当前判定范围。</p>}
          {sizeNotes.map(note => <p key={note}>{note}</p>)}
          {impact && <p>单播保留原生高度。挂载时以原生 Y = {impact.y}
            {impact.offsetLayer !== undefined && ` × 第 ${impact.offsetLayer + 1} 层的出生偏移倍率`} 为基准，整组下移，保留层间高差。</p>}
          {kind === "heal" && <p>通用治疗十字 · 受治疗者当前身高 ÷ 80</p>}
          {swipe && <p>{swipe.clip === "annietibbers_attack1" ? "Attack1 · 右爪下扫" : "Attack2 · 左爪上撩"} · 挂点 {swipe.sockets[0].bone} · 动作开始后 {swipe.start} 秒</p>}
          {kind === "airdrop_bear" && !swipe && name !== "tibbers/hit" && <p>外圈标出本次施放半径。提伯斯下落时，内圈从外沿收至落点。</p>}
          {kind === "lightning" && <p>地面预警圈直接取本次施放半径</p>}
          {name === "void_spawn/burst" && <p>攻城动作第 23 帧锁定引导骨。实战中爆炸位置取建筑近侧。</p>}
          {name === "void_spawn/spawn" && <p>出生动作第 18 帧锁定头顶骨。挂载时两圈扬尘分别对齐首次触地和回弹落点。</p>}
          {empowerment && <p>轮廓光沿模型表面明暗起伏，光球跟随额角。可切换待机和跑动查看。</p>}
        </div>
        {receiverHitSystems.has(name) && <p>受击遮挡 · {nativeHitTerrain.has(name)
          ? "可透过受击者，地面按各层原生深度设置遮挡，前景单位仍可遮挡。"
          : "可透过受击者和地面，前景单位和凸起地形仍可遮挡。"}</p>}
        {name === electrocute && <p>雷电起始高度 · 命中点上方 {electrocuteHeight} 战场单位，整组等比缩放</p>}
        {name === stormsurge && <p>主闪电高度 · {stormsurgeBoltHeight} 战场单位，四层雷光等比缩放</p>}
        {recipe && <details>
          <summary>原生来源</summary>
          <code className="wb-fx-path">
            {recipe.wad}
            <br />
            {recipe.entry}
          </code>
        </details>}
        {skinName && <p>附着模型 · {skinName}</p>}
        {mount && name === "sun_disc/death" &&
          <p>塔身在 {secondsAt(mount.profile.death.ticks)} 秒退场，沙尘和碎块继续消散。</p>}
        {mount && name === "sun_disc/spawn" && <p>随 {sun_disc.deploy_time} 秒部署动作播放，塔身升起时开始扬尘。</p>}
        {layers.length > 0 && <section className="wb-emitters">
          <div className="wb-title">
            <h2>{custom ? "绘制层" : "发射器"} · {layers.length}</h2>
            {layers.length > pageSize && (
              <div className="wb-row">
                <button
                  aria-label="上一页发射器"
                  disabled={!layerPage}
                  onClick={() => setFirstLayer((layerPage - 1) * pageSize)}
                >
                  ‹
                </button>
                <output>
                  {layerPage + 1} / {Math.ceil(layers.length / pageSize)}
                </output>
                <button
                  aria-label="下一页发射器"
                  disabled={(layerPage + 1) * pageSize >= layers.length}
                  onClick={() => setFirstLayer((layerPage + 1) * pageSize)}
                >
                  ›
                </button>
              </div>
            )}
          </div>
          <div className="wb-emitter-list">
            {layers
              .slice(layerPage * pageSize, (layerPage + 1) * pageSize)
              .map((n, i) => {
                const info = layerSizeNote(name, n, hasBodyLayers ? layerRules?.[layerPage * pageSize + i] : undefined);
                return <label key={i}>
                  <input
                    type="checkbox"
                    checked={!muted.has(n)}
                    onChange={() =>
                      mute((old) => {
                        const v = new Set(old);
                        if (v.has(n)) v.delete(n);
                        else v.add(n);
                        return v;
                      })
                    }
                  />
                  <span>{n}{info && <small>{info}</small>}</span>
                </label>;
              })}
          </div>
        </section>}
      </aside>
      <div className="wb-fx-stage">
        <canvas key={name + (mount ? mountLabel(mount) : "")} ref={canvas} aria-label={custom ? "自制特效预览" : "原生粒子预览"} />
        <div className="wb-fx-guides">
          <div>
            {mounts.length > 0 && !empowerment && <button type="button" aria-pressed={!!mount} onClick={() => setOnModel(v => !v)}>挂载到模型</button>}
            {mount && name === "voidfish_ranged/regeneration" &&
              <button type="button" aria-pressed={showRegeneration} onClick={() => setShowRegeneration(v => !v)}>自制持续光</button>}
            {range && <button type="button" aria-pressed={showRange} onClick={onToggleRange}>显示作用范围</button>}
            <button type="button" onClick={() => controls.current?.reset()}>复位视角</button>
          </div>
          <span className="wb-fx-grid-size">每格 {mapTile} × {mapTile} 战场单位</span>
          {!standardAura && hostSettings}
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="wb-row">
          <button onClick={() => play(!playing)}>
            {playing ? "暂停特效" : "播放特效"}
          </button>
          <button
            onClick={() => {
              play(false);
              goto(time.current - 0.05);
            }}
          >
            前一 Tick
          </button>
          <button
            onClick={() => {
              play(false);
              goto(time.current + 0.05);
            }}
          >
            后一 Tick
          </button>
          {standardAura && <button onClick={() => { goto(0); play(true); }}>重播建立</button>}
          <output>
            {continuous ? age.toFixed(2) + (empowerment || name.startsWith("baron/") ? " s · 强化持续至离场" : " s · 持续发射") : age.toFixed(2) + " / " + duration.toFixed(2) + " s"}
          </output>
        </div>
        <input
          aria-label="特效时间"
          type="range"
          min="0"
          max={duration}
          step="any"
          value={age}
          onChange={(e) => {
            play(false);
            goto(+e.target.value);
          }}
        />
      </div>
    </section>
  );
}
