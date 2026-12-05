import { useEffect, useMemo, useRef, useState } from "react";
import {
  OrthographicCamera,
  Scene,
  WebGLRenderer,
  GridHelper,
  AnimationMixer,
  FrontSide,
  BufferGeometry,
  Group,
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
  systems,
  type ParticleQuality,
} from "./native-particles";

import { type EffectRange, workbenchEffectRange } from "./workbench-effect-range";
import { layerSizeNote, workbenchSizeNotes } from "./workbench-effect-size";
import { GroundIntersection } from "./ground-intersection";
import { previewFloor } from "./battle-terrain";
import { sizeDescription, sizePolicy } from "./effect-size-policy";
import { continuousEmission, electrocute, electrocuteHeight, phaseScales, stormsurge, stormsurgeBoltHeight, stormsurgeRayScale } from "./effect-calibration";
import { Choice } from "./controls";
import { ModelResources } from "./battle-models";
import { profileFor } from "./battle-motion";
import recipes from "../../content/effect_recipes.json";
import { associatedSystems, receiverHitSystems, skinIdleHost } from "./effect-bindings";

const minZoom = 0.2;
const maxZoom = 4;

type RangeToggle = { showRange: boolean; onToggleRange: () => void };

export default function EffectPreview({
  kind,
  skills,
  members,
  ...rangeToggle
}: RangeToggle & {
  kind: string;
  skills: string[];
  members: string[];
}) {
  const related = Array.from(
    new Set([
      ...associatedSystems(kind, skills, members),
      ...Object.keys(systems).filter(
        (n) => n === kind || n.startsWith(kind + "/"),
      ),
    ]),
  )
    .filter((n) => systems[n])
    .sort();
  return related.length ? (
    <EffectInspector
      key={kind}
      {...rangeToggle}
      kind={kind}
      members={members}
      related={related}
    />
  ) : (
    <p className="wb-empty">{kind === "mirror" ? "镜像分晶 · 项目绘制于施放中心，地面画布 112 × 144 战场单位，固定尺寸。" : "当前对象暂无已接入的特效。"}</p>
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

export function EffectInspector({
  kind,
  members,
  related,
  showRange,
  onToggleRange,
}: RangeToggle & {
  kind: string;
  members: string[];
  related: string[];
}) {
  const [name, select] = useState(kind === "heal" ? "heal/warning" : related[0]);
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
  const [playing, play] = useState(true),
    [age, seek] = useState(0),
    [duration, length] = useState(1);
  const continuous = continuousEmission(name);
  const [layers, list] = useState<string[]>([]),
    [muted, mute] = useState(new Set<string>());
  const [quality, setQuality] = useState<ParticleQuality>("high"),
    [error, fail] = useState("");
  const [zoom, setZoom] = useState(1);
  const [enhanced, setEnhanced] = useState(false);
  const [manualRadius, setManualRadius] = useState(300);
  const [normalRange, enhancedRange] = useMemo(() => [
    workbenchEffectRange(kind, name, false), workbenchEffectRange(kind, name, true),
  ], [kind, name]);
  const range = enhanced ? enhancedRange ?? normalRange : normalRange ?? enhancedRange;
  const hasVariant = normalRange && enhancedRange && normalRange.label !== enhancedRange.label;
  const sizeNotes = useMemo(() => workbenchSizeNotes(kind, members, name, normalRange, enhancedRange),
    [kind, members, name, normalRange, enhancedRange]);
  const policy = sizePolicy(name);
  const hasBodyLayers = ["rig", "body", "sourceLayers", "targetLayers"].includes(policy);
  const layerRules = systems[name].sizeLayers;
  const variableProperties = Object.values(layerRules ?? {});
  const follows = [
    variableProperties.some(layer => layer.size) && "出生尺寸",
    variableProperties.some(layer => layer.offset) && "出生偏移",
  ].filter(Boolean).join("和");
  const layerPolicy = policy === "targetLayers" || policy === "sourceLayers";
  const controls = useRef<OrbitControls<OrthographicCamera>>(null);
  const canvas = useRef<HTMLCanvasElement>(null),
    time = useRef(0),
    options = useRef({ playing, muted, quality, range, showRange, manualRadius });
  options.current = { playing, muted, quality, range, showRange, manualRadius };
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
    const maxRadius = Math.max(normalRange?.radius ?? 0, enhancedRange?.radius ?? 0);
    const stripLength = normalRange?.length ?? 0;
    const contours = normalRange?.contours ?? enhancedRange?.contours;
    const points = contours?.flatMap(c => c.points) ?? [];
    const arc = normalRange?.arc;
    // Show the whole approach from the foreground to the range guide at (0,0).
    const arcX = arc ? -0.6 * arc.distance : 0, arcZ = arc ? 0.8 * arc.distance : 0;
    const minZ = Math.min(0, ...points.map(p => p[1]));
    const maxZ = Math.max(stripLength, arcZ, ...points.map(p => p[1]));
    const center = (minZ + maxZ) / 2;
    const elevation = 54 * Math.PI / 180;
    let halfHeight = Math.max(440, maxRadius * 1.12, (maxZ - minZ) * 0.60);
    const halfWidth = Math.max(maxRadius, Math.abs(arcX), (normalRange?.width ?? 0) / 2, ...points.map(p => Math.abs(p[0]))) * 1.12;
    let focusHeight = 0;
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
    orbit.update();
    orbit.saveState();
    camera.zoom = zoom;
    camera.updateProjectionMatrix();
    const syncZoom = () => setZoom(camera.zoom);
    orbit.addEventListener("change", syncZoom);
    controls.current = orbit;
    renderer.setClearColor(0x18222a);
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    const grid = new GridHelper(4000, 40, 0x566671, 0x34414a);
    const intersection = new GroundIntersection(0.4);
    const floor = previewFloor();
    intersection.bind(floor.material);
    // The guides and the depth floor share Y=0. Paint guides as background
    // before models and particles so coplanar depth tests cannot break the lines.
    grid.renderOrder = floor.renderOrder + 1;
    grid.material.depthTest = false;
    grid.material.depthWrite = false;
    // The depth-only floor must not hide the effect when viewed from underneath.
    floor.material.side = FrontSide;
    const guide = floorRangeGuide(contours);
    scene.add(floor, grid, guide.group);
    const library = new ParticleLibrary(),
      backdrop = new ParticleBackdrop(library);
    library.hitOcclusion.groundIntersection = intersection;
    let body: Object3D | undefined, mixer: AnimationMixer | undefined;
    let actor: ParticleActor | undefined,
      alive = true,
      raf = 0,
      previous = 0,
      lastRead = 0;
    time.current = 0;
    seek(0);
    list([]);
    setFirstLayer(0);
    mute(new Set());
    fail("");
    setSkinName("");
    const resumeClock = () => { previous = 0; };
    if (continuous) document.addEventListener("visibilitychange", resumeClock);
    function animate(duration: number, sample: () => number) {
      let timelineEnd = duration;
      length(timelineEnd);
      const draw = (now: number) => {
        if (!alive) return;
        const opt = options.current;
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
        const span = Math.max(halfHeight, halfWidth * h / w);
        camera.left = (-span * w) / h;
        camera.right = -camera.left;
        camera.top = span;
        camera.bottom = -camera.top;
        camera.updateProjectionMatrix();
        guide.group.visible = false;
        const drawn = sample();
        guide.group.visible = opt.showRange;
        if (opt.showRange) {
          const r = opt.range;
          guide.rectangle.visible = !!r?.width;
          guide.outer.visible = !r?.contours && !guide.rectangle.visible;
          guide.inner.visible = !!r?.inner;
          guide.outer.scale.setScalar(r?.radius ?? opt.manualRadius);
          guide.inner.scale.setScalar(r?.inner ?? 1);
          guide.rectangle.scale.set(r?.width ?? 1, 1, r?.length ?? 1);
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
    void library.load(name).then(async (track) => {
      if (!alive) return;
      if (track.layers.some((l) => l.quadType === 11)) {
        const profile =
          profileFor({ kind: skinIdleHost(name) ?? members[0] ?? kind, team: 0 }) ??
          profileFor({ kind: "ashe", team: 0 })!;
        const model = await models.body(profile);
        if (!alive) return;
        body = model.scene;
        scene.add(body);
        setSkinName(profile.asset);
        mixer = new AnimationMixer(body);
        const idle = model.animations.find((c) => c.name === profile.idle);
        if (idle) mixer.clipAction(idle).play();
      }
      if (!alive) return;
      const native = new ParticleActor(name, track);
      const receivers = receiverHitSystems.has(name) ? new Map([[1, body ?? undefined]]) : undefined;
      if (receivers) {
        native.hitReceiver = 1;
        native.hitOcclusion = library.hitOcclusion;
      }
      actor = native;
      const flight = arc && spellFlightPath(arc.kind, arcX, arcZ, -arcX, -arcZ, arc.seconds,
        (arc.kind === "stasis" ? Math.tan(elevation) : 1) / arc.scale);
      if (flight) actor.setFlightPath(flight);
      scene.add(actor.root);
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
      const previewSpeed = turretBolt ? 1200 : track.missileSpeed;
      list(track.layers.map((l) => l.name));

      animate(track.duration, () => {
        mixer?.setTime(time.current);
        const opt = options.current;
        camera.getWorldDirection(native.viewDirection);
        const moving = !!flight || !!opt.range?.flight || name === "sona/wave" || previewSpeed !== undefined;
        native.innerFraction = opt.range?.innerFraction;
        native.fieldRadius = opt.range?.fieldRadius;
        if (flight) flight.pose(time.current, native.root.position, native.root.quaternion);
        else if (moving) native.previewMotion(time.current, opt.range?.flight, previewSpeed);
        else native.root.position.y = opt.range?.height ?? 0;
        if (opt.range?.tidal) native.root.quaternion.copy(missileOrientation);
        if (!opt.range?.flight && (name === "ashe/arrow" || name === "ashe/volley"))
          native.root.quaternion.copy(missileOrientation);
        native.sample(
          time.current,
          opt.quality,
          opt.muted,
          moving,
          flight && time.current >= flight.seconds ? flight.seconds : Infinity,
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
        return native.drawn;
      });
    }).catch((e) => {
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
      actor?.dispose();
      backdrop.dispose();
      library.dispose();
      guide.dispose();
      grid.dispose();
      floor.geometry.dispose();
      floor.material.dispose();
      renderer.dispose();
      if (!surface.isConnected) renderer.forceContextLoss();
    };
  }, [name, continuous, normalRange, enhancedRange]);
  return (
    <section className="wb-fx">
      <aside>
        <Choice
          label="原生特效"
          value={name}
          onChange={select}
          items={related.map((id) => ({ id, name: id }))}
        />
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
        <p>战场尺寸 · {layerPolicy ? (follows ?
          `带系数的发射器按${policy === "targetLayers" ? "目标" : "施法者"}身高调整${follows}` :
          "各层使用固定尺寸和偏移") : sizeDescription[policy]}</p>
        <div className="wb-size-basis" aria-label="实战缩放依据">
          {sizeNotes.map(note => <p key={note}>{note}</p>)}
          {kind === "heal" && <p>通用治疗十字 · 受治疗者当前身高 ÷ 80</p>}
          {(kind === "airdrop_bear" || kind === "lightning") && <p>地面预警圈直接取本次施放半径</p>}
        </div>
        {receiverHitSystems.has(name) && <p>受击遮挡 · 可透过受击者和地面，前景单位和凸起地形仍可遮挡。</p>}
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
        {layers.length > 0 && <section className="wb-emitters">
          <div className="wb-title">
            <h2>发射器 · {layers.length}</h2>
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
        <canvas key={name} ref={canvas} aria-label="原生粒子预览" />
        <div className="wb-fx-guides">
          <div>
            <button type="button" aria-pressed={showRange} onClick={onToggleRange}>作用半径</button>
            <button type="button" onClick={() => controls.current?.reset()}>复位视角</button>
          </div>
          {showRange && (range ? (
            <div className="wb-fx-measure">
              <span>{!normalRange && enhancedRange ? "强化 · " : ""}{range.label}（战场单位）</span>
              {hasVariant && <button type="button" aria-pressed={enhanced} onClick={() => setEnhanced(!enhanced)}>强化</button>}
            </div>
          ) : (
            <label className="wb-fx-measure">
              参考半径 {manualRadius}（素材单位）
              <input aria-label="参考半径（素材单位）" type="range" min={1} max={2000}
                value={manualRadius} onChange={(e) => setManualRadius(+e.target.value)} />
            </label>
          ))}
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
          <output>
            {continuous ? age.toFixed(2) + " s · 持续发射" : age.toFixed(2) + " / " + duration.toFixed(2) + " s"}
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
