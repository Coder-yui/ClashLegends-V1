import { clipParts } from "./clip-parts.ts";
import { worldEnderWingHideTime } from "./aatrox-materials";
import { type GeometryGroup, type Material, Mesh, Matrix4, Object3D, SkinnedMesh } from "three";
import { type ModelProfile } from "../motion/index";
import { type BodyFade, flowFragment, flowVertex } from "../effects/special/body-fade";

// Use the same posed mesh and cutouts for depth and colour. Otherwise the
// back of a folded turret or the inside of a tentacle blends over itself.
export function fadedSurface(source: Material, fade: BodyFade) {
  const faded = source.clone();
  faded.transparent = true;
  faded.forceSinglePass = true;
  faded.customProgramCacheKey = () => source.customProgramCacheKey() + "/fade/" + source.transparent;
  faded.onBeforeCompile = (shader, renderer) => {
    source.onBeforeCompile(shader, renderer);
    Object.assign(shader.uniforms, fade);
    shader.vertexShader = flowVertex + shader.vertexShader.replace(
      "#include <project_vertex>", "#include <project_vertex>\nlocateFlow(transformed);",
    );
    // Opaque GLBs may store unrelated data in texture alpha.
    shader.fragmentShader = flowFragment + shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      `vec2 current = bodyFlow();
       outgoingLight = bodySheen(outgoingLight, current.y);
       #include <opaque_fragment>
       gl_FragColor.a ${source.transparent ? "*=" : "="} current.x;`,
    );
  };
  if (!source.transparent && source.depthWrite) {
    const depth = source.clone();
    depth.colorWrite = false;
    depth.onBeforeCompile = source.onBeforeCompile;
    depth.customProgramCacheKey = () => source.customProgramCacheKey();
    faded.onBeforeRender = (renderer, scene, camera, geometry, object, group) => {
      // Three passes a geometry group here, despite the Object3D Group typing.
      renderer.renderBufferDirect(camera, scene, geometry, depth, object, group as unknown as GeometryGroup);
    };
    faded.addEventListener("dispose", () => depth.dispose());
  }
  return faded;
}

// Each instance owns its mesh visibility. Materials and textures stay shared.
export function modelSurfaces(root: Object3D, profile: ModelProfile) {
  // Three caches the first skinned pose's sphere. It can be hundreds of
  // units from the landed body (Daisy, Tristana), or miss just a weapon
  // at the edge of the camera. Leave animated triangles to GPU clipping.
  root.traverse(o => {
    if (o instanceof SkinnedMesh) o.frustumCulled = false;
  });
  // Godot disambiguated the weapon materials from like-named joints.
  // Skin0's muzzle overlay specifies only Pistol, never Revolver or Body.
  if (profile.asset === "samira") root.traverse(o => {
    if (!(o instanceof Mesh)) return;
    const slots = Array.isArray(o.material) ? o.material : [o.material];
    for (const slot of slots)
      if (/^(Pistol|Revolver|Sword)2$/.test(slot.name))
        slot.userData.nativeSubmesh = slot.name.slice(0, -1);
  });
  if (profile.asset === "kayle" || profile.asset === "kayle_ranged") {
    const wings: Mesh[] = [];
    // The ranged GLB kept the three skin groups but dropped their slot names.
    // Recover them from the weighted bones, independently of primitive order.
    root.traverse(o => {
      if (!(o instanceof SkinnedMesh)) return;
      if (Array.isArray(o.material)) return;
      let name = o.material.userData.nativeSubmesh ?? o.material.name;
      if (!name) {
        const ids = o.geometry.getAttribute("skinIndex"), weights = o.geometry.getAttribute("skinWeight");
        for (let i = 0; i < ids.count && !name; i++) {
          for (let j = 0; j < 4; j++) {
            if (!weights.getComponent(i, j)) continue;
            const bone = o.skeleton.bones[ids.getComponent(i, j)].name;
            const part = /^[LR]_Wing_(Up|Mid|Lo)_/i.exec(bone)?.[1].toLowerCase();
            if (part) {
              name = "wings_" + (part === "lo" ? "bot" : part);
              o.material.userData.nativeSubmesh = name;
              break;
            }
          }
        }
      }
      if (name.startsWith("wings_")) wings.push(o);
    });
    return (clip: string, time: number) => {
      for (const mesh of wings) mesh.visible = clip !== "Death" || time * 30 < 103;
    };
  }
  if (profile.asset === "pantheon") {
    const helmet = root.getObjectByName("C_Helmet");
    const anchor = root.getObjectByName("C_Helmet_Snap");
    const parts = new Map<string, Mesh>();
    root.traverse(o => {
      if (!(o instanceof Mesh)) return;
      const name = o.material.name;
      parts.set(name, o);
      // Godot disambiguates these material slots from the bones of the same name.
      if (name === "Spear2" || name === "Shield2") o.material.userData.nativeSubmesh = name.slice(0, -1);
    });
    const head = parts.get("Head"), covered = parts.get("HeadHelmet");
    if (!helmet?.parent || !anchor || !head || !covered) throw Error("Missing Pantheon death parts");
    const parent = helmet.parent;
    return (clip: string, time: number) => {
      // Skin0 Death: JointSnap covers the entire clip. Only the submesh
      // switch starts at frame 77. The mixer has already scaled source time.
      const death = clip === profile.death.clip;
      const exposed = death && time >= 77 / 30;
      head.visible = exposed;
      covered.visible = !exposed;
      if (death) {
        // Override the rendered matrix only. Keep the animated local pose
        // intact so leaving Death or seeking backwards needs no bind reset.
        anchor.updateWorldMatrix(true, false);
        parent.updateWorldMatrix(true, false);
        helmet.matrixAutoUpdate = false;
        helmet.matrix.copy(parent.matrixWorld).invert().multiply(anchor.matrixWorld);
        helmet.matrixWorldNeedsUpdate = true;
      } else if (!helmet.matrixAutoUpdate) {
        helmet.matrixAutoUpdate = true;
        helmet.updateMatrix();
      }
    };
  }
  const parts = clipParts(root, profile.asset);
  if (parts) return parts;
  if (profile.asset === "aurelionsol") {
    // Skin0 hides this shell. Only Avatar's draw-always material renders its skinned geometry.
    root.traverse(o => {
      if (o instanceof Mesh && [o.material].flat().every(m => m.name === "AurelionSolFX")) o.visible = false;
    });
    return;
  }
  if (profile.asset === "gnar-alt") {
    const rocks: Mesh[] = [];
    root.traverse(o => {
      if (o instanceof Mesh && [o.material].flat().some(m => m.name === "GnarBig_Rock")) rocks.push(o);
    });
    return (clip: string) => {
      // Skin0 hides the boulder by default. The model library also exposes its Q rock poses.
      for (const rock of rocks) rock.visible = /Spell1/i.test(clip);
    };
  }
  if (profile.asset === "gnar") {
    type Visibility = { startFrame?: number; endFrame?: number; hideSubmeshList?: number[]; showSubmeshList?: number[] };
    const graph: Record<string, Visibility[]> = root.getObjectByName("Skeleton")?.userData.submeshVisibilityEvents ?? {};
    const props: [Mesh, boolean][] = [];
    root.traverse(o => {
      if (!(o instanceof Mesh)) return;
      const material = [o.material].flat()[0].name;
      if (material === "Gnar_Weapon" || material === "Gnar_Boomerang") props.push([o, material === "Gnar_Weapon"]);
    });
    return (clip: string, time: number) => {
      const frame = time * 30;
      // Both normal attack nodes have the frame-7 hide, including Attack2
      // whose ANM has no event metadata in the prepared reference scene.
      const attack = /^(Gnar_Attack[12]_anm|Attack[12]_(BASE|UPPER))$/.test(clip);
      const events = graph[clip.replace(/_anm$/, ".anm")] ?? [];
      for (const [prop, weapon] of props) {
        const triggered = events.some(e => frame >= (e.startFrame ?? 0) && frame <= (e.endFrame ?? Infinity) &&
          (weapon ? e.hideSubmeshList?.includes(3120080224) : e.showSubmeshList?.includes(1923235508)));
        prop.visible = weapon ? !(triggered || (attack && frame >= 7)) : triggered;
      }
    };
  }
  if (profile.asset === "aatrox" || profile.asset === "aatrox-alt") {
    const weapon = root.getObjectByName("Weapon"),
      anchor = root.getObjectByName("Weapon_World");
    const snap = new Set([
      "Aatrox_sheath_run01_anm",
      "Unsheath_to_Passive",
      "Attack_INTO_Run",
      "Aatrox_Passive_Q1_INTO_Run1_anm",
      "Aatrox_ReSheath_fullbody_anm",
      "Run_Base",
      "Run_Ult",
      "Passive_Attack",
      "Passive_Attack_Ult",
      "Passive_Idle",
      "Passive_Run",
      "Passive_Attack_out",
      "Spell4",
      "Aatrox_ULT_into_anm",
      "ULT_out",
    ]);
    if (weapon?.parent && anchor) {
      const local = new Matrix4();
      const wings: Mesh[] = [], shoulders: Mesh[] = [];
      root.traverse((o) => {
        if (!(o instanceof Mesh)) return;
        for (const material of [o.material].flat()) {
          if (material.name === "Wings") wings.push(o);
          if (material.name === "Shoulder") shoulders.push(o);
        }
      });
      return (clip: string, time: number, airborne = profile.asset === "aatrox-alt") => {
        const folding = clip === "ULT_out" && time < worldEnderWingHideTime;
        for (const wing of wings) wing.visible = airborne && clip !== "Death" && (clip !== "ULT_out" || folding);
        for (const shoulder of shoulders) shoulder.visible = !folding;
        if (!snap.has(clip) && !(clip === "Resheath_To_Idle" && time >= 29 / 30)) return;
        anchor.updateWorldMatrix(true, false);
        weapon.parent!.updateWorldMatrix(true, false);
        local
          .copy(weapon.parent!.matrixWorld)
          .invert()
          .multiply(anchor.matrixWorld);
        local.decompose(weapon.position, weapon.quaternion, weapon.scale);
        weapon.updateMatrix();
      };
    }
  }
  if (!profile.surfaceMode) return undefined;
  const meshes: Mesh[] = [];
  root.traverse((o) => {
    if (o instanceof Mesh) meshes.push(o);
  });
  return (clip: string, time: number) => {
    for (const mesh of meshes) {
      const material = Array.isArray(mesh.material)
        ? mesh.material[0].name
        : mesh.material.name;
      if (profile.surfaceMode === "tower") {
        const stage = clip.startsWith("NativeBreak")
          ? Number(clip.slice(-1))
          : clip === "Destroyed"
            ? 3
            : clip === "State3"
              ? 2
              : clip === "State2"
                ? 1
                : 0;
        mesh.visible =
          material === "InnerFoundation" ||
          material === ["Base", "Stage1", "Stage2", "Rubble"][stage] ||
          (clip.startsWith("NativeBreak") && material === "Broken" + stage);
      } else if (profile.surfaceMode === "crystal") {
        const broken =
          clip === profile.death.clip ||
          clip.toLowerCase().includes("idle_death");
        mesh.visible = (material === "Destroyed") === broken;
      } else if (
        ["R_Demon_Arm", "L_Demon_Arm", "Tongue", "Lantern"].includes(material)
      ) {
        const frame = Math.floor(time * 30);
        const idle = clip === "fiddlesticks_idle1";
        const start =
          clip === "fiddlesticks_respawn"
            ? [91, 99]
            : clip === "fiddlesticks_idlein1"
              ? [29, 61]
              : clip === "fiddlesticks_spell2_channel_toidle"
                ? [25, 58]
                : undefined;
        mesh.visible =
          material === "Tongue"
            ? idle && frame >= 64 && frame < 91
            : material === "L_Demon_Arm"
              ? false
              : idle ||
                (!!start && frame >= start[material === "Lantern" ? 1 : 0]);
      }
    }
  };
}
// Only the solid parts of each native objective should shade the dock floor.
export function enableStructureShadows(root: Object3D) {
  root.traverse((child) => {
    if (child instanceof Mesh) {
      child.castShadow = [child.material].flat().every(
        (material) => !material.transparent && material.name !== "InnerFoundation",
      );
    }
  });
}
