import { slowLifetime, slowSystem } from "../../battle/status-effects";
import { HitOcclusion } from "./hit-occlusion";
import { tombstoneBirth } from "../../bindings/tombstone";
import { trenchDistance } from "../../bindings/pantheon-arrival";
import { sourceSize } from "../size/spell-references";
import type { EmissionSampler } from "../../generated/ltk-particles";
import * as T from "three";
import { MeshSurfaceSampler } from "three/examples/jsm/math/MeshSurfaceSampler.js";
import { electrocute, voidfishBirth } from "../size/calibration";
import { jinxFlightSpeed, jinxMinigun } from "../bindings/jinx-effects";
import { type Layer, type UV, type Track, type Header, systems, particleSizeRules, testsHitTerrain } from "./format";
import { vertex, fragment } from "./shaders";

// three's sampler exposes this method before its companion type declarations do.
declare module "three/examples/jsm/math/MeshSurfaceSampler.js" {
  interface MeshSurfaceSampler {
    setRandomGenerator(random: () => number): this;
  }
}

const base = "/play/media/vfx/";
// Reviewed distortion_ps and distortion_mesh_ps paths. Both replace alpha
// with normal.a * particleColor.a. A transparent colour sprite can refract.
const nativeDistortion = new Set([
  "aurelionsol_r/impact", "aurelionsol_r/strong_impact", "aurelionsol_r/strong_tell",
  "aurelionsol_r/tell", "aurelionsol_r/tell_enemy",
  "corki/big_blast", "corki/blast", "corki/death",
  "ekko/end", "ekko/hit_3", "ekko/r-ChargeUp", "ekko/r-Tar", "ekko/r-Tar_Impact",
  "garen/anim_q_jump", "garen/anim_q_jump_blur", "garen/anim_q_land",
  "heal/impact", "heal/impact_red",
  "hecarim/cas", "hecarim/death_flash",
  "kassadin/vanish",
  "kayn/assassin_sweep", "kayn/sweep",
  "malphite/aoe",
  "masteryi/rush",
  "mega_inferno_bomb/impact", "mega_inferno_bomb/missile",
  "nocturne/cleave",
  "ornn/idle_horn_smoke",
  "samira/anim_sword_1", "samira/anim_sword_2", "samira/death_flash",
  "scuttle_crab/randuin",
  "sett/max", "sett/min",
  "severing_bolt/warning",
  "sona/cast", "sona/heal_self",
  "sun_disc/shield",
  "teemo/blind", "teemo/death_explosion",
  "tryndamere/rage",
  "xinzhao/crescent", "xinzhao/guard",
  "ziggs/hit",
]);

// The impact composition reads emitter names, spawn offsets and lifetime from the packed BIN.
type PackedField<T> = { hash: string; value: T };
type PackedValue = {
  type: string;
  value?: unknown;
  values?: number[];
  fields?: PackedField<PackedValue>[];
};
type PackedEmitter = { fields: PackedField<PackedValue>[] };

function spawnOffset(emitter?: PackedEmitter) {
  const shape = emitter?.fields.find(f => f.hash === "0x3bf0b4ed")?.value;
  const translation = shape?.fields?.find(f => f.hash === "0xe5f268dd")?.value;
  return translation?.fields?.find(f => f.hash === "0xb4b427aa")?.value.values;
}
type PackedHeader = Header & {
  definition: { root: { fields: PackedField<{ items?: PackedEmitter[] }>[] } };
};

function complexEmitters(source: PackedHeader) {
  return source.definition.root.fields.find(f => f.hash === "0x868eb76a")?.value.items;
}

// A single connected texture spans several authored WAKE intervals.
// DarkBG_Ribbon clamps at the far edge of the mask. It does not repeat.
const wakeStrips: Record<string, readonly string[]> = {
  "aurelionsol/death_star": ["CometTrail", "Trail1"],
  "ekko/r-TimeDevice_Active": ["Trail_PlasmaAdd"],
  "explosive_cask/flight": ["Trail_Boost", "Trail_Glow"],
  "gwen/anim_ba_weapontrail01": ["MistTrail1_Add01", "DarkBG_Ribbon"],
  "gwen/anim_q_hand_trail": ["Strands_Ribbon", "Energy_Ribbon", "Line_Ribbon1"],
  "gwen/anim_q_weapontrail_atk01": ["MistTrail1_Add01", "DarkBG_Ribbon"],
  "gwen/anim_w_weapontrail_generic": ["MistTrail", "Strands_Ribbon"],
  [jinxMinigun.flight]: ["Trail_Darkness"],
  "lulu/pix": ["Trail_Glow"],
  "missfortune/bullet": ["SmokeTrail", "SmokeTrail1"],
  "missfortune_w/trail": ["SmokeTrail1"],
  "teemo/blind": ["MAIN_TRAIL"],
  "teemo/bolt": ["MAIN_TRAIL"],
};

function uvInfo(uv: UV) {
  return new T.Vector4(
    ...([
      ...(uv.center ?? [0.5, 0.5]),
      Number(!!uv.flipU),
      Number(!!uv.flipV),
    ] as [number, number, number, number]),
  );
}
function quad() {
  const g = new T.PlaneGeometry(1, 1);
  const color = new Uint8Array(g.attributes.position.count * 4).fill(255);
  g.setAttribute("color", new T.Uint8BufferAttribute(color, 4, true));
  return g;
}
export class ParticleLibrary {
  readonly hitOcclusion = new HitOcclusion();
  private readonly plane = quad();
  private readonly white = new T.DataTexture(
    new Uint8Array([255, 255, 255, 255]),
    1,
    1,
  );
  private readonly textures = new Map<string, Promise<T.Texture>>();
  private readonly shapes = new Map<string, Promise<T.BufferGeometry>>();
  private readonly tracks = new Map<string, Promise<Track>>();
  private siegeGlow?: ReturnType<ParticleLibrary["readDefinition"]>;
  private controller = new AbortController();
  private alive = true;
  readonly earlyScreen = { value: null as T.Texture | null };
  readonly sceneDepth = { value: null as T.DepthTexture | null };
  readonly terrainDepth = { value: null as T.DepthTexture | null };
  readonly unproject = { value: new T.Matrix4() };
  readonly cameraRange = { value: new T.Vector2() };
  readonly screen = { value: null as T.Texture | null };
  readonly screenEncoded = { value: 0 };
  readonly size = { value: new T.Vector2(1, 1) };
  readonly hasScreen = { value: 0 };
  constructor() {
    this.white.needsUpdate = true;
  }
  private readonly loader = new T.TextureLoader();
  private texture(file?: string, cube = false) {
    if (!file) return Promise.resolve(this.white);
    const key = cube ? "cube/" + file : file;
    let promise = this.textures.get(key);
    if (!promise) {
      promise = this.loader.loadAsync(base + file)
        .then(async (tex: T.Texture) => {
          if (cube) {
            // Single-level BC1, decoded into six square faces in DDS order.
            const strip = tex.image as HTMLImageElement;
            const size = strip.width;
            if (strip.height !== 6 * size) throw Error("Invalid cubemap " + file);
            const faces = await Promise.all(Array.from({ length: 6 }, (_, i) =>
              createImageBitmap(strip, 0, i * size, size, size, { colorSpaceConversion: "none" })));
            tex.dispose();
            tex = new T.CubeTexture(faces);
            tex.generateMipmaps = false;
            tex.minFilter = T.LinearFilter;
            tex.needsUpdate = true;
            tex.addEventListener("dispose", () => faces.forEach(face => face.close()));
          } else {
            tex.flipY = false;
            tex.wrapS = tex.wrapT = T.RepeatWrapping;
          }
          if (!this.alive) tex.dispose();
          return tex;
        })
        .catch((e) => {
          this.textures.delete(key);
          throw e;
        });
      this.textures.set(key, promise);
    }
    return promise;
  }
  private async read(file: string) {
    const response = await fetch(base + file, {
      signal: this.controller.signal,
    });
    if (!response.ok)
      throw Error("VFX resource " + file + " HTTP " + response.status);
    return response;
  }
  private shape(file?: string, pivot?: Layer["meshPivot"], mirrorX = true): Promise<T.BufferGeometry> {
    if (!file) return Promise.resolve(this.plane);
    const key = (mirrorX ? "" : "native-x/") + file + (pivot ? "/" + pivot.join(",") : "");
    let promise = this.shapes.get(key);
    if (!promise) {
      const geometry = pivot
        ? this.shape(file, undefined, mirrorX).then(base => {
            const g = base.clone();
            g.translate(mirrorX ? pivot[0] : -pivot[0], -pivot[1], -pivot[2]);
            if (!this.alive) g.dispose();
            return g;
          })
        : this.read(file)
        .then((r) => r.json())
        .then((d) => {
          const g = new T.BufferGeometry();
          const xyz = new Float32Array(d.vertices);
          if (mirrorX) for (let j = 0; j < xyz.length; j += 3) xyz[j] *= -1;
          g.setAttribute("position", new T.BufferAttribute(xyz, 3));
          if (d.indices) g.setIndex(d.indices);
          if (d.poses) {
            g.userData.poseTimes = d.times;
            g.morphAttributes.position = d.poses.map((pose: number[]) =>
              new T.Float32BufferAttribute(pose.map((v, n) => mirrorX && n % 3 === 0 ? -v : v), 3));
          }
          g.setAttribute("uv", new T.Float32BufferAttribute(d.uv, 2));
          g.setAttribute(
            "color",
            new T.Uint8BufferAttribute(
              d.colors ?? new Uint8Array((xyz.length / 3) * 4).fill(255),
              4,
              true,
            ),
          );
          if (!this.alive) g.dispose();
          return g;
        });
      promise = geometry.catch((e) => {
        this.shapes.delete(key);
        throw e;
      });
      this.shapes.set(key, promise);
    }
    return promise;
  }
  private async material(l: Layer, system: string) {
    // QUAD_PS_FixedAlphaUV has no ALPHA_EROSION permutation. A mesh with
    // separate alpha UVs still uses MESH_PS, which can sample its erosion map.
    const fixedAlphaQuad = l.fixedAlphaUV && !l.meshFile && l.quadType !== 11;
    const erosion = fixedAlphaQuad ? undefined : l.erosion;
    const [image, map2, ramp, mask, normal, paletteMap] = await Promise.all(
      [l.textureFile, l.multFile, l.colorFile, erosion ? l.erosionFile : undefined, l.normalFile, l.paletteFile].map(
        (f) => this.texture(f),
      ),
    );
    const reflection = l.cubeReflection ?? l.whiteReflection;
    const cube = l.cubeReflection && await this.texture(l.reflectionFile, true);
    const beam = l.beam;
    const rim = l.attachedFresnel ?? l.meshFresnel ?? l.sphereRim;
    const soft = l.soft;
    const warps = l.phases.warpsEarly || l.phases.warpsLate;
    // Only verified strips span multiple WAKE tiles. A divided sprite atlas
    // still needs to wrap within the selected frame.
    const continuousTrailU = l.trail?.mode === 1 && l.cell[0] < 1 && (
      system === "turret/blue_bolt" || system === "turret/red_bolt" ||
      wakeStrips[system]?.includes(l.name) ||
      (l.name === "SparklesTrail" && l.cell[0] === 1 / 24)
    );
    // The last column of W_Swipes_Leading_Edge has alpha up to 39/255.
    // A transparent border keeps it from painting the arc ahead of the shield.
    const shieldEdge = system === "pantheon/anim_ba_2_swipe" &&
      (l.name === "Temp_Mesh" || l.name === "Temp_Mesh1");
    const pulseColor = !warps && (system === "convergent_pulse/pulse" || system === "convergent_pulse/ball" || system === "tombstone/death");
    const bias = l.depthBias.some(Boolean)
      ? l.depthBias
      : l.projection || l.quadType === 11
        ? [-1, -1]
        : [0, 0];
    const m = new T.ShaderMaterial({
      defines: {
        ...(testsHitTerrain(system, l) ? { HIT_TEST_TERRAIN: 1 } : {}),
        ...(warps ? { WARP: 1 } : {}),
        ...(pulseColor && { PULSE_COLOR: 1 }),
        // Only these two emitters explicitly author a zero-alpha additive ramp.
        ...(tombstoneBirth.includes(system) && (l.name === "GroundGlow" || l.name === "GroundGlow_Red") &&
          { WALL_GROUND_GLOW: 1 }),
        ...(continuousTrailU ? { CONTINUOUS_TRAIL_U: 1 } : {}),
        ...(rim ? { SPHERE_RIM: 1 } : {}),
        ...(l.attachedFresnel ? { ATTACHED_FRESNEL: 1 } : {}),
        ...(reflection ? { NATIVE_REFLECTION: 1 } : {}),
        ...(cube ? { CUBE_REFLECTION: 1 } : {}),
        ...(l.meshFresnel ? { MESH_FRESNEL: 1 } : {}),
        ...(l.cameraFacingMesh ? { CAMERA_FACING_MESH: 1 } : {}),
        ...(system === voidfishBirth.system && l.billboard ? { MODEL_SCALED_BILLBOARD: 1 } : {}),
        ...(l.screenUV ? { SCREEN_UV: 1 } : {}),
        ...(l.fixedAlphaUV ? { FIXED_ALPHA_UV: 1 } : {}),
        ...(l.paletteFile ? { NATIVE_PALETTE: 1 } : {}),
        ...(soft ? { SOFT_DEPTH: 1 } : {}),
        ...(l.projection ? { DECAL: 1 } : {}),
      },
      polygonOffset: bias.some(Boolean),
      polygonOffsetFactor: bias[0],
      polygonOffsetUnits: bias[1],
      vertexShader: vertex,
      fragmentShader: fragment,
      vertexColors: true,
      transparent: true,
      // Ordinary SCBs mirror X. Mesh beams also run from max Z to min Z
      // in the vertex shader, reversing the winding a second time.
      side: l.meshFace ? ((l.meshFace === "front") === (l.quadType === 6) ? T.FrontSide : T.BackSide)
        : l.sphereRim ? T.BackSide : T.DoubleSide,
      forceSinglePass: true,
      depthWrite: false,
      depthTest: !(l.miscRenderFlags & 1),
      uniforms: {
        ...(pulseColor && { enemyPulse: { value: false } }),
        ...(rim && { sphereRim: { value: new T.Vector4(...rim) } }),
        ...(cube && { reflectionMap: { value: cube } }),
        ...(reflection && {
          reflectionParams: { value: new T.Vector3(...reflection.params) },
          reflectionTint: { value: new T.Vector3(...reflection.tint) },
        }),
        flags: {
          value: new T.Vector4(
            l.quadType,
            Number(!!l.billboard),
            Number(!!l.meshFile),
            Number([4, 5].includes(l.quadType)),
          ),
        },
        uvInfo: { value: uvInfo(l.uv) },
        uv2Info: { value: uvInfo(l.multUv) },
        cells: { value: new T.Vector2().fromArray(l.cell ?? [1, 1]) },
        cells2: { value: new T.Vector2().fromArray(l.cellMult ?? [1, 1]) },
        reach: { value: l.reach ?? 2 },
        pivot: { value: l.pivotUp ? 0.5 : 0 },
        cable: { value: 0 },
        cableStart: { value: new T.Vector3() },
        cableEnd: { value: new T.Vector3() },
        beamStart: {
          value: new T.Vector3()
            .fromArray(beam?.sourceOffset ?? [0, 0, 0])
            .multiply(new T.Vector3(-1, 1, 1)),
        },
        beamEnd: {
          value: new T.Vector3()
            .fromArray(beam?.targetOffset ?? [0, 0, 0])
            .multiply(new T.Vector3(-1, 1, 1)),
        },
        beamLength: { value: 0 },
        beamMeshZ: { value: new T.Vector2(-10, 10) },
        channelMeshLength: { value: 0 },
        directed: { value: Number(!!l.directionOriented) },
        image: { value: image },
        map2: { value: map2 },
        ramp: { value: ramp },
        ...(l.palette && {
          paletteMap: { value: paletteMap },
          paletteMix: { value: new T.Vector4().fromArray(l.palette.mix) },
          paletteRow: { value: l.palette.row },
          paletteAddress: { value: l.palette.address },
          paletteShift: { value: new T.Vector2().fromArray(l.palette.shift) },
        }),
        mask: { value: mask },
        normalMap: { value: normal },
        has: {
          value: new T.Vector4(
            Number(!!l.multFile),
            Number(!!l.colorFile && !erosion && !(fixedAlphaQuad && l.multFile)),
            Number(!!erosion),
            0,
          ),
        },
        erosionMixer: {
          value: new T.Vector4().fromArray(
            erosion?.mixer.constant ?? [0, 0, 0, 1],
          ),
        },
        erosionAddress: { value: erosion?.addressMode ?? l.uv.addressMode ?? 0 },
        band: {
          value: new T.Vector3(
            erosion?.sliceWidth ?? 0,
            1 / Math.max(1e-8, erosion?.featherIn ?? 1),
            1 / Math.max(1e-8, erosion?.featherOut ?? 1),
          ),
        },
        address: {
          value: new T.Vector2(
            shieldEdge ? 3 : l.uv.addressMode ?? 0,
            l.multUv.addressMode ?? 0,
          ),
        },
        alphaRef: { value: l.alphaRef ?? 0 },
        warp: { value: warps ? (l.distortion?.strength ?? 0) : 0 },
        pushPull: { value: l.depthPushPull },
        sceneDepth:
          l.groundLayer || l.phases.warpsEarly
            ? this.terrainDepth
            : this.sceneDepth,
        terrainDepth: this.terrainDepth,
        unproject: this.unproject,
        cameraRange: this.cameraRange,
        heightFade: {
          value: new T.Vector2(l.projection?.yRange, l.projection?.fading),
        },
        softRange: {
          value: soft
            ? new T.Vector4(
                soft.beginIn,
                soft.beginOut > 0 ? soft.beginOut : 1e8,
                1 / Math.max(soft.deltaIn, 1e-8),
                1 / Math.max(soft.deltaOut, 1e-8),
              )
            : new T.Vector4(),
        },
        softChannels: {
          value: new T.Vector2(
            Number(soft?.target !== 2),
            Number(soft?.target !== 1),
          ),
        },
        blendMode: { value: l.blendMode },
        backdrop: l.phases.warpsEarly ? this.earlyScreen : this.screen,
        backdropEncoded: l.phases.warpsEarly ? { value: 0 } : this.screenEncoded,
        screenSize: this.size,
        hasBackdrop: this.hasScreen,
      },
    });
    if (!warps) {
      m.blending = T.CustomBlending;
      m.blendSrc =
        l.blendMode === 2
          ? T.ZeroFactor
          : l.blendMode === 8
            ? T.OneMinusDstAlphaFactor
            : [1, 4].includes(l.blendMode)
              ? T.SrcAlphaFactor
              : T.OneFactor;
      m.blendDst =
        l.blendMode === 2
          ? T.OneMinusSrcColorFactor
          : l.blendMode === 8
            ? T.DstAlphaFactor
            : [1, 5].includes(l.blendMode)
              ? T.OneMinusSrcAlphaFactor
              : T.OneFactor;
      m.blendEquation =
        l.blendMode === 6
          ? T.MinEquation
          : l.blendMode === 7
            ? T.MaxEquation
            : T.AddEquation;
      // Light and modulation change destination RGB without covering the terrain.
      const keepCoverage = [0, 2, 4].includes(l.blendMode);
      m.blendSrcAlpha = keepCoverage ? T.ZeroFactor : T.OneFactor;
      m.blendDstAlpha =
        keepCoverage || l.blendMode === 8
          ? T.OneFactor
          : T.OneMinusSrcAlphaFactor;
      m.blendEquationAlpha = T.AddEquation;
      if (l.blendMode === 3) {
        m.blending = T.NoBlending;
        m.transparent = false;
        m.depthWrite = true;
      }
    }
    if (l.groundLayer) m.transparent = system === slowSystem;
    if (l.phases.warpsEarly) {
      m.transparent = false;
      m.blending = T.CustomBlending;
      m.blendSrc = T.SrcAlphaFactor;
      m.blendDst = T.OneMinusSrcAlphaFactor;
      m.blendSrcAlpha = T.OneFactor;
      m.blendDstAlpha = T.OneMinusSrcAlphaFactor;
    }
    m.userData.beforeLate =
      l.groundLayer ||
      l.phases.warpsEarly ||
      l.phases.colour === "under" ||
      l.blendMode === 3;
    if (!this.alive) m.dispose();
    return m;
  }
  load(name: string) {
    let promise = this.tracks.get(name);
    if (!promise) {
      promise = this.decode(name).catch((e) => {
        this.tracks.delete(name);
        throw e;
      });
      this.tracks.set(name, promise);
    }
    return promise;
  }
  release(name: string) {
    const track = this.tracks.get(name);
    this.tracks.delete(name);
    if (track)
      void track.then(
        (t) => t.materials.forEach((m) => m.dispose()),
        () => {},
      );
  }
  private async readDefinition(name: string) {
    const res = await this.read(systems[name].file);
    // Static hosts serve either a gzip file or an HTTP gzip response which
    // fetch has already decoded. Inspect the payload before unpacking it.
    const file = await res.blob();
    const signature = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    const buf =
      signature[0] === 0x1f && signature[1] === 0x8b
        ? await new Response(
            file.stream().pipeThrough(new DecompressionStream("gzip")),
          ).arrayBuffer()
        : await file.arrayBuffer();
    const view = new DataView(buf),
      n = view.getUint32(8, true);
    const version = view.getUint32(4, true);
    if (view.getUint32(0) !== 0x43564658 || version !== 2 || buf.byteLength !== 12 + Math.ceil(n / 4) * 4)
      throw Error("Invalid particle definition: " + name);
    const header: PackedHeader = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 12, n)));
    return { header, bytes: n };
  }

  private siegeGlowDefinition() {
    return this.siegeGlow ??= this.readDefinition("baron/siege_glow").catch(error => {
      this.siegeGlow = undefined;
      throw error;
    });
  }

  private async decode(name: string): Promise<Track> {
    const { header, bytes } = await (name === "baron/siege_glow"
      ? this.siegeGlowDefinition() : this.readDefinition(name));
    const { definition, ...h } = header;
    if (name === "apex_turret/death") {
      // Remove the last emitter before simulation and texture loading, for
      // both battle and workbench. Preserve the first four native indices.
      const emitters = complexEmitters(header);
      if (emitters?.length !== 5 || h.layers.length !== 5 || h.layers[4].name !== "smoke_column")
        throw Error("Unexpected MegaTurret_Die emitter layout");
      emitters.pop();
      h.layers.pop();
    }
    if (name === "pillar_of_ice/pillar") {
      // Only these ambient emitters outlive the spell's native 6/7 s window.
      // Keep particle lifetimes, the delayed rock burst and all one-shots intact.
      for (const emitter of complexEmitters(header) ?? []) {
        const key = emitter.fields.find(f => f.hash === "0x3d25b8ce")?.value.value;
        if (key === "smoke_fall" || key === "rays")
          emitter.fields = emitter.fields.filter(f => f.hash !== "0x5212abee");
      }
    }
    if (name === "powder_keg/hit") {
      // Detonate has an open-ended spark emitter. Stop births with the
      // half-second flash, leaving up to another half-second for their tails.
      const sparks = complexEmitters(header)?.[1];
      if (!sparks || h.layers[1].name !== "sparks") throw Error("Unexpected Detonate emitters");
      sparks.fields.push({ hash: "0x5212abee", value: { type: "number", value: .5 } });
    }
    if (name === slowSystem) {
      // This instance's decoded Global_Slow has one WAKE emitter. Stretch
      // both clocks together without retiming emission, motion or UVs.
      const fields = complexEmitters(header)?.[0]?.fields;
      const lifetime = fields?.find(f => f.hash === "0x2a552694")?.value.fields
        ?.find(f => f.hash === "0xb4b427aa")?.value; // particleLifetime.constantValue
      const linger = fields?.find(f => f.hash === "0x2431d42c")?.value; // particleLinger
      if (lifetime?.value !== 2 || linger?.value !== 2) throw Error("Unexpected Global_Slow lifetime");
      lifetime.value = linger.value = slowLifetime;
    }
    const speed = jinxFlightSpeed(name);
    if (speed !== undefined) h.missileSpeed = speed;
    if (name === "baron/siege_hit") {
      // Compose the white flash into the splash instance before simulation, including in previews.
      const glow = (await this.siegeGlowDefinition()).header;
      const hit = complexEmitters(header);
      const named = (emitters: PackedEmitter[] | undefined, name: string) =>
        emitters?.find(e => e.fields.some(f => f.hash === "0x3d25b8ce" && f.value.value === name));
      const flash = structuredClone(named(complexEmitters(glow), "handglow"));
      const flashOffset = spawnOffset(flash);
      const coreOffset = spawnOffset(named(hit, "Glow"));
      const layer = glow.layers.find(l => l.name === "handglow");
      if (!hit || !flash || !layer || flashOffset?.length !== 3 || coreOffset?.length !== 3)
        throw Error("Missing Baron impact emitter or spawn offset");
      // The impact copy inherits the purple core's height. The shared glow keeps its native offset.
      flashOffset[1] = coreOffset[1];
      h.layers.push({ ...layer, emitterKey: String(hit.length) });
      // Emit for a short impact pulse. Born particles retain their native lifetime and colour curve.
      hit.push({ ...flash, fields: [...flash.fields.filter(f => f.hash !== "0x5212abee"),
        {hash: "0x5212abee", value: {type: "number", value: .15}}] }); // lifetime
    }
    const { prepareLive } = await import("../../generated/ltk-particles");
    const emissionMeshes = new Map<number, EmissionSampler>();
    await Promise.all(h.layers.map(async (layer, index) => {
      if (!layer.emissionMeshFile) return;
      const geometry = await this.shape(layer.emissionMeshFile);
      const sampler = new MeshSurfaceSampler(new T.Mesh(geometry)).build();
      const point = new T.Vector3(), normal = new T.Vector3();
      let random: { unitFloat(): number };
      sampler.setRandomGenerator(() => random.unitFloat());
      emissionMeshes.set(index, {
        sample(_time, rng, out) {
          random = rng;
          sampler.sample(point, normal);
          // shape() mirrors X for Three. Simulation births use the original
          // SCB basis; the reflection also reverses triangle winding.
          point.setX(-point.x).toArray(out.position);
          normal.set(normal.x, -normal.y, -normal.z).toArray(out.normal);
          return true;
        },
      });
    }));
    const createLive = prepareLive(definition, h.layers, h, particleSizeRules(name), emissionMeshes,
      name === "pantheon/slide" ? trenchDistance : undefined);
    // These three Skin0 systems use rateByVelocity on a moving joint.
    // Each instance has its own posed path, even for simultaneous hatches.
    const createSocketLive = name === "sett/anim_w_max_swipe" || name === "sett/anim_w_min_swipe" ||
      name === "voidmite/hatch" ? (distance: (seconds: number) => number) =>
        prepareLive(definition, h.layers, h, particleSizeRules(name), emissionMeshes, distance) : undefined;
    const createShards = name === "reksai/knockup"
      ? prepareLive(definition, [{ name: "rockShard_Spike", bind: 0 }], h) : undefined;
    // Tibbers' GLB retains the SKL's X axis. Both double-sided swipe meshes
    // are authored in that same space, including attack2's 180° birth yaw.
    const mirrorX = name !== "airdrop_bear/swipe1" && name !== "airdrop_bear/swipe2";
    const shapes = await Promise.all(
      h.layers.map((l) => this.shape(l.meshFile, l.meshPivot, mirrorX)),
    );
    const materials = await Promise.all(h.layers.map((l) => this.material(l, name)));
    // Native columns span -500..1500. Stop at the hit plane even when it is
    // airborne, without stretching the texture or clipping the impact sparks.
    if (name === electrocute) {
      for (const [i, layer] of h.layers.entries())
        if (["Bolt", "Bolt1", "boltSmokeStag"].includes(layer.name))
          materials[i].defines.ELECTROCUTE_COLUMN = 1;
    }
    if (nativeDistortion.has(name) || name.startsWith("stasis/native/"))
      for (const [i, l] of h.layers.entries())
        if (l.distortion) {
          materials[i].defines.QUAD_DISTORTION = 1;
          // The shader multiplies this by the stage scale to recover the battle radius.
          if (name === "stasis/native/impact")
            materials[i].defines.BARD_WARP_RADIUS = sourceSize.stasisImpact.value;
          else if (name.startsWith("stasis/native/landing"))
            materials[i].defines.BARD_WARP_RADIUS = sourceSize.stasisRing.value;
        }
    // The keg's large spark billboards and radial spikes cross the lane.
    // Keep the sprite edges intact without drawing through units or towers.
    if (name === "powder_keg/explosion") {
      for (const [i, layer] of h.layers.entries())
        if (layer.name === "sparks" || layer.name === "pop_spikes")
          materials[i].defines.LANE_FLOOR_DEPTH = 1;
    }
    // The R flashes are upright billboards centred on the point of contact.
    // Clamp their lower halves to the lane. The shockwaves, crack, debris and
    // foreground bodies keep their own depth tests.
    if (name === "corki/blast" || name === "corki/big_blast") {
      for (const [i, layer] of h.layers.entries())
        if (layer.name === "CenterFlare" || layer.name === "CenterFlare1")
          materials[i].defines.LANE_FLOOR_DEPTH = 1;
    }
    // On small recipients the shell, initial flash and child sparks cross the lane.
    // Preserve the model overlays and lightning strikes at their original depth.
    if (name === "medium_lightning/shield") {
      for (const [i, layer] of h.layers.entries())
        if (materials[i].depthTest && ["StartWipe", "darkBubbleBack", "etheralWaves", "edgeGlow", "flash", "spark", "spark1"].includes(layer.name))
          materials[i].defines.LANE_FLOOR_DEPTH = 1;
    }
    if (name === "sun_disc/shield" || name === "sun_disc/pop" ||
        name === "pool_of_reflection/shield" || name === "pool_of_reflection/break") {
      for (const material of materials)
        if (material.depthTest) material.defines.LANE_FLOOR_DEPTH = 1;
    }
    if (name === "explosive_cask/native_end") {
      const warp = h.layers.findIndex(l => l.name === "DistortFAST");
      if (warp >= 0) materials[warp].defines.CASK_DISTORT_FAST = 1;
    }
    if (name === "pantheon/slide")
      for (const [i, layer] of h.layers.entries())
        if (layer.name.startsWith("MakerTrench")) materials[i].defines.ARRIVAL_GROUND = 1;
    return { ...h, createLive, createSocketLive, createShards, definitionBytes: bytes, lateScreen: this.screen,
      lateScreenEncoded: this.screenEncoded, shapes, materials };
  }
  dispose() {
    this.alive = false;
    this.controller.abort();
    for (const p of this.tracks.values())
      void p.then(
        (t) => t.materials.forEach((m) => m.dispose()),
        () => {},
      );
    for (const p of this.shapes.values())
      void p.then(
        (g) => g.dispose(),
        () => {},
      );
    for (const p of this.textures.values())
      void p.then(
        (t) => t.dispose(),
        () => {},
      );
    this.hitOcclusion.dispose();
    this.white.dispose();
    this.plane.dispose();
    this.tracks.clear();
    this.siegeGlow = undefined;
    this.shapes.clear();
    this.textures.clear();
  }
}
