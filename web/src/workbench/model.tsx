import { secondsAt } from "../battle/time";
import { nestGlowMount, nestTeamGlow } from "../bindings/reksai";
import { ParticleActor, ParticleLibrary } from "../effects/particles/index";
import { effectBody, particleDimensions } from "../effects/size/dimensions";
import { ownerScale } from "../effects/size/calibration";
import battleRules from "../../../content/battle_rules.json" with { type: "json" };
import { passiveSwordMaterial, applyWorldEnderBlade, worldEnderMaterial, isWorldEnderExit } from "../models/aatrox-materials";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  type AnimationAction,
  AnimationMixer,
  HemisphereLight,
  LoopOnce,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from "three";
import { groundElevation, modelElevation } from "../geometry/model-height";
import { AnchorOverlay, previewAnchors } from "./model-anchors";
import { previewFloor, openingRadius } from "../terrain/terrain";
import { ChoiceList } from "../controls";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { discBodyClip, loadModel, releaseAsset, modelSurfaces } from "../models/index";
import { stationaryLayers } from "../models/cue-layers";
import {
  alternateProfile,
  attackClipMarker,
  clipRoles,
  gnarBlendSeconds,
  motionBlendTicks,
  type ModelProfile,
} from "../motion/index";

const { aatrox: aatroxRules } = battleRules;

export default function ModelPreview({
  profile, team,
  children, showAnchors, toggleAnchors,
}: {
  profile: ModelProfile;
  team: number;
  children: ReactNode;
  showAnchors: boolean;
  toggleAnchors: () => void;
}) {
  const surface = useRef<HTMLCanvasElement>(null);
  const side = useRef(team);
  side.current = team;
  const overlay = useRef<SVGSVGElement>(null);
  const state = useRef({ clip: profile.idle, playing: true, time: 0 });
  const reset = useRef<(() => void) | undefined>(undefined);
  const [clips, setClips] = useState<{ name: string; duration: number }[]>();
  const [display, setDisplay] = useState({ ...state.current });
  const [error, setError] = useState("");
  const selected = clips?.find((c) => c.name === display.clip);
  const usage = clipRoles(profile);
  if (profile.asset === "aatrox-alt") usage.set("Aatrox_ULT_anm", "大灭剑身叠加姿势");
  const marker = attackClipMarker(profile, display.clip) ??
    Object.values(profile.casts ?? {}).find((action) => action.clip === display.clip)?.marker;
  function edit(value: Partial<typeof display>) {
    Object.assign(state.current, value);
    setDisplay({ ...state.current });
  }
  useEffect(() => {
    const canvas = surface.current!;
    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
    } catch {
      setError("WebGL 无法启动");
      return;
    }
    const scene = new Scene(),
      camera = new PerspectiveCamera(34, 1, 0.1, 6000);
    // Only sunken structures need an opening around their foundations.
    // Units can be inspected from underneath without an invisible floor.
    const radius = openingRadius(profile);
    const floor = radius ? previewFloor(radius / profile.scale) : undefined;
    if (floor) {
      floor.position.y = -groundElevation(profile) / profile.scale;
      scene.add(floor);
    }
    scene.add(new HemisphereLight(0xffffff, 0xc5d4d1, 2));
    const orbit = new OrbitControls(camera, canvas);
    const particles = profile.asset === "queen_nest" ? new ParticleLibrary() : undefined;
    const glows: ParticleActor[] = [];
    orbit.enablePan = false;
    let alive = true,
      asset: GLTF | undefined,
      mixer: AnimationMixer | undefined,
      frame = 0;
    let last = performance.now(),
      lastUI = 0,
      active = "";
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    const resize = new ResizeObserver(() => {
      const w = canvas.clientWidth,
        h = canvas.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    });
    resize.observe(canvas);
    void loadModel(profile, "review")
      .then((gltf) => {
        if (!alive) {
          releaseAsset(gltf);
          return;
        }
        asset = gltf;
        scene.add(asset.scene);
        const box = gltf.bounds;
        const tunnel = particles && gltf.scene.getObjectByName(nestGlowMount.bone);
        const muted = new Set<string>();
        let glowAge = 0;
        // Both teams share the same GLB and camera. Switch the emitter in place.
        if (particles && tunnel) for (const teamGlow of nestTeamGlow) {
          void particles.load(teamGlow).then(track => {
            if (!alive) return;
            const glow = new ParticleActor(teamGlow, track);
            const body = effectBody(profile.asset, box.max.y - box.min.y, profile.scale);
            const size = particleDimensions("rig", teamGlow, ownerScale[teamGlow], body);
            // This viewer displays the GLB in its unscaled model coordinates.
            glow.root.scale.setScalar(size.scale / profile.scale);
            glow.boundHeight = size.boundHeight;
            glow.root.visible = false;
            glows.push(glow);
            scene.add(glow.root);
          }).catch(() => { if (alive) setError("巢穴阵营光效加载失败"); });
        }
        const surfaces = modelSurfaces(asset.scene, profile);
        const sword = gltf.swordMask && passiveSwordMaterial(asset.scene, gltf.swordMask, false);
        const worldEnder = gltf.worldEnderMaps && worldEnderMaterial(asset.scene, gltf.worldEnderMaps, false);
        renderer.localClippingEnabled = true;
        const center = box.getCenter(new Vector3());
        const size = box.getSize(new Vector3()).length();
        orbit.target.copy(center);
        camera.near = Math.max(0.001, size / 2000);
        camera.far = Math.max(10, size * 10);
        camera.updateProjectionMatrix();
        camera.position
          .copy(center)
          .add(
            new Vector3(0.45, 0.26, 1).normalize().multiplyScalar(size * 2.05),
          );
        orbit.minDistance = size * 0.45;
        orbit.maxDistance = size * 3;
        orbit.update();
        orbit.saveState();
        mixer = new AnimationMixer(asset.scene);
        const blade = worldEnder && applyWorldEnderBlade(mixer);
        const air = worldEnder ? alternateProfile("aatrox") : undefined;
        const airClips = air && clipRoles(air);
        const timelineDuration = (clip: { name: string; duration: number }) =>
          clip.name === "ULT_out" && profile.asset.startsWith("aatrox") ? aatroxRules.revert_duration : clip.duration;
        setClips(
          asset.animations
            .slice()
            .sort(
              (a, b) =>
                Number(usage.has(b.name)) - Number(usage.has(a.name)) ||
                a.name.localeCompare(b.name, "en", { numeric: true }),
            )
            .map((c) => ({
              name: c.name,
              duration: timelineDuration(c),
            })),
        );
        const layers = new Map<AnimationAction, { from: number; to: number }>();
        let blendAge = 0, blendDuration = 0.3;
        const winged = gltf.airBounds && gltf.airBodyRange !== undefined
          ? { scene: gltf.scene, bounds: gltf.airBounds, bodyRange: gltf.airBodyRange } : gltf;
        const restY = modelElevation(profile, gltf.bodyRange.center, gltf.flightBaseY ?? box.min.y);
        let reference: typeof winged = gltf;
        let groundY = -restY / profile.scale;
        let updateAnchors: ReturnType<typeof previewAnchors> | undefined;
        let lastAnchorDraw = -Infinity, inspecting = false;
        function fitAnchorView() {
          if (groundY >= reference.bounds.min.y && reference === gltf) return;
          const full = reference.bounds.clone().expandByPoint(new Vector3(0, groundY, 0));
          const target = full.getCenter(new Vector3());
          const distance = Math.max(orbit.getDistance(), full.getSize(new Vector3()).length() * 2.05);
          orbit.maxDistance = Math.max(orbit.maxDistance, distance * 1.5);
          camera.far = Math.max(camera.far, distance * 3);
          camera.updateProjectionMatrix();
          camera.position.sub(orbit.target).normalize().multiplyScalar(distance).add(target);
          orbit.target.copy(target);
          orbit.update();
        }
        reset.current = () => {
          orbit.reset();
          if (inspecting) fitAnchorView();
        };
        function render(now: number) {
          const s = state.current;
          const clip = asset!.animations.find((c) => c.name === s.clip);
          if (clip) {
            const delta = Math.min((now - last) / 1000, 0.1);
            const overlay = !!blade && clip.name === "Aatrox_ULT_anm";
            const body = overlay ? asset!.animations.find(c => c.name === "Aatrox_ULT_Idle_anm")! : clip;
            const masked = stationaryLayers(profile.asset, body, asset!.animations.find(c => c.name === profile.idle));
            const action = mixer!.clipAction(masked?.cue ?? body);
            if (active !== s.clip) {
              const death = s.clip === profile.death.clip && profile.death.ticks > 0;
              blendDuration = death
                ? secondsAt(motionBlendTicks(profile, active, profile.death))
                : profile.asset === "sun_disc" ? 0 : profile.asset === "pantheon"
                  ? secondsAt(motionBlendTicks(profile, active, { clip: s.clip }))
                  : gnarBlendSeconds(profile.asset, active, s.clip) ?? 0.3;
              blendAge = active ? 0 : blendDuration;
              for (const [layer, weights] of layers) {
                weights.from = layer.getEffectiveWeight();
                weights.to = 0;
              }
              const enter = (layer: AnimationAction) => {
                const from = layers.get(layer)?.from ?? 0;
                layer.reset().setLoop(LoopOnce, 1).play();
                layer.paused = true;
                layers.set(layer, { from, to: 1 });
              };
              if (
                clip.name === profile.additive ||
                clip.name === profile.setupPose
              ) {
                const idle = asset!.animations.find(
                  (c) => c.name === profile.idle,
                );
                if (idle) enter(mixer!.clipAction(idle));
              }
              if (profile.asset === "sun_disc" && profile.attacks.some(a => a.clip === clip.name)) {
                const idle = asset!.animations.find(c => c.name === profile.idle)!;
                enter(mixer!.clipAction(discBodyClip(idle, clip)));
              }
              if (masked) enter(mixer!.clipAction(masked.body));
              enter(action);
              active = s.clip;
            }
            const duration = timelineDuration(clip);
            if (s.playing && duration > 0) s.time = (s.time + delta) % duration;
            const sourceTime = duration > 0 ? s.time * clip.duration / duration : 0;
            // Seeking shows the exact selected pose, even during a transition.
            blendAge = s.playing ? Math.min(blendDuration, blendAge + delta) : blendDuration;
            for (const [layer, { from, to }] of layers) {
              if (!to && blendAge === blendDuration) {
                layer.stop();
                layers.delete(layer);
                continue;
              }
              const end = layer.getClip().duration;
              layer.time =
                layer === action
                  ? sourceTime
                  : end
                    ? (to ? s.time : layer.time + delta) % end
                    : 0;
              layer.setEffectiveWeight(blendDuration ? from + ((to - from) * blendAge) / blendDuration : to);
            }
            const exit = isWorldEnderExit(clip.name);
            const airborne = overlay || exit || profile.asset === "aatrox-alt" || (!!airClips?.has(clip.name) && !usage.has(clip.name));
            if (air) {
              const next = airborne ? winged : gltf;
              if (reference !== next) {
                reference = next;
                updateAnchors = undefined;
                inspecting = false;
              }
              const t = duration > 0 ? Math.min(1, Math.max(0, s.time / duration)) : 1;
              const blend = clip.name === "Spell4" ? t : exit ? 1 - t : 1;
              const y = airborne ? modelElevation(air, next.bodyRange.center, gltf.flightBaseY!, air.scale, blend) : restY;
              groundY = -y / profile.scale;
            }
            if (blade) blade.enabled = airborne && !exit;
            worldEnder?.setActive(airborne);
            mixer!.update(0);
            if (tunnel) {
              const destroyed = clip.name === profile.death.clip;
              if (destroyed) glowAge = 0;
              else if (s.playing) glowAge += delta;
              for (const glow of glows) {
                glow.root.visible = !destroyed && glow.name === nestTeamGlow[side.current];
                if (!glow.root.visible) continue;
                tunnel.getWorldPosition(glow.root.position);
                gltf.scene.getWorldQuaternion(glow.root.quaternion);
                camera.getWorldDirection(glow.viewDirection);
                glow.sample(glowAge, "high", muted, true);
              }
            }
            surfaces?.(clip.name, sourceTime, airborne);
            sword?.update(s.time, ["Passive_Idle", "Passive_Run", "Passive_Attack", "Passive_Attack_Ult", "ULT_out_to_passive_idle"].includes(clip.name));
            worldEnder?.update(clip.name === "Spell4" ? s.time : 2 + s.time, isWorldEnderExit(clip.name) ? -s.time : Infinity);
            if (now - lastUI > 80 && s.playing) {
              setDisplay({ ...s });
              lastUI = now;
            }
          }
          const show = overlay.current?.style.display !== "none";
          if (show && overlay.current) {
            updateAnchors ??= previewAnchors(overlay.current, reference, profile);
            if (!inspecting) fitAnchorView();
            if (!inspecting || now - lastAnchorDraw >= 40) {
              updateAnchors(camera, canvas.clientWidth, canvas.clientHeight, groundY);
              lastAnchorDraw = now;
            }
          }
          inspecting = show;
          last = now;
          renderer.render(scene, camera);
          frame = requestAnimationFrame(render);
        }
        frame = requestAnimationFrame(render);
      })
      .catch((error) => {
        if (!alive) return;
        console.warn("Model preview unavailable", profile.asset, error);
        setError("模型加载失败");
      });
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      resize.disconnect();
      orbit.dispose();
      floor?.geometry.dispose();
      floor?.material.dispose();
      mixer?.stopAllAction();
      for (const glow of glows) glow.dispose();
      particles?.dispose();
      if (asset) {
        mixer?.uncacheRoot(asset.scene);
        releaseAsset(asset);
      }
      renderer.dispose();
      renderer.forceContextLoss();
      reset.current = undefined;
    };
  }, [profile]);
  return (
    <div className="wb-layout">
      <aside className="wb-tools">
        {children}
        <div className="wb-preview-controls">
          <div>动作片段</div>
          <ChoiceList
            label="动作片段"
            value={display.clip}
            onChange={(clip) => edit({ clip, time: 0, playing: true })}
            items={(clips ?? []).map((c) => ({
              id: c.name,
              name:
                c.name +
                " · " +
                (usage.get(c.name) ?? "未接入") +
                " · " +
                c.duration.toFixed(2) +
                " 秒",
              bound: usage.has(c.name),
            }))}
          />

          <label>
            时间轴{" "}
            <output>
              {display.time.toFixed(2)} / {(selected?.duration ?? 0).toFixed(2)}{" "}
              秒
            </output>
            <input
              aria-label="动作时间轴"
              type="range"
              min="0"
              max={selected?.duration ?? 0}
              step=".001"
              value={display.time}
              onChange={(e) =>
                edit({ playing: false, time: Number(e.target.value) })
              }
            />
          </label>
          <div className="wb-row">
            <button
              disabled={!selected}
              onClick={() => edit({ playing: !display.playing })}
            >
              {display.playing ? "暂停动作" : "继续动作"}
            </button>
            <button onClick={() => edit({ playing: true, time: 0 })}>
              重播
            </button>
            {marker !== undefined && (
              <button onClick={() => edit({ playing: false, time: marker })}>
                定位出手 · {marker.toFixed(2)} 秒
              </button>
            )}
            <button onClick={() => reset.current?.()}>复位视角</button>
          </div>
          <small>拖动模型旋转，滚轮缩放。</small>
        </div>
      </aside>
      <section className="wb-display">
        <div className="wb-view">
          <canvas ref={surface} aria-label="模型观察" />
          <AnchorOverlay overlay={overlay} visible={showAnchors && !!clips && !error} />
          <button type="button" className="wb-anchor-toggle" aria-pressed={showAnchors}
            disabled={!clips || !!error} onClick={toggleAnchors}>特效挂点</button>
          {error && <p role="alert">{error}</p>}
        </div>
      </section>
    </div>
  );
}
