import * as T from "three";
import { sceneDepthInput, terrainInput, lateColorInput } from "./format";
import type { ParticleLibrary } from "./library";

// Snapshot terrain alone for projectors and early distortion, opaque scene depth
// for soft particles, and the scene with its under-layers for late distortion.
export class ParticleBackdrop {
  private targets = new Map<number, T.WebGLRenderTarget>();
  private canvasColor?: T.FramebufferTexture;
  constructor(private library: ParticleLibrary) {}
  capture(
    renderer: T.WebGLRenderer,
    scene: T.Scene,
    camera: T.Camera,
    effects: T.Object3D,
    needs: number,
    characters: readonly T.Object3D[] = [],
    hitReceivers?: ReadonlyMap<number, T.Object3D | undefined>,
  ) {
    const lib = this.library;
    lib.hasScreen.value = 0;
    if (hitReceivers && !hitReceivers.size && lib.hitOcclusion.slots.size) lib.hitOcclusion.idle();
    if (!needs && !hitReceivers?.size) return;
    const size = renderer.getDrawingBufferSize(lib.size.value);
    const view = camera as T.OrthographicCamera | T.PerspectiveCamera;
    lib.cameraRange.value.set(view.near, view.far);
    camera.updateMatrixWorld();
    lib.unproject.value.multiplyMatrices(
      camera.matrixWorld,
      camera.projectionMatrixInverse,
    );
    const previous = renderer.getRenderTarget();
    const hidden: T.Object3D[] = [];
    const hide = (o: T.Object3D) => {
      if (o.visible) {
        hidden.push(o);
        o.visible = false;
      }
    };
    const restore = () => {
      for (const o of hidden) o.visible = true;
      hidden.length = 0;
    };
    const capture = (key: number) => {
      let target = this.targets.get(key);
      if (!target) {
        target = new T.WebGLRenderTarget(size.x, size.y, {
          colorSpace: T.SRGBColorSpace,
        });
        if (key !== lateColorInput)
          target.depthTexture = new T.DepthTexture(
            size.x,
            size.y,
            T.UnsignedIntType,
          );
        this.targets.set(key, target);
      }
      target.setSize(size.x, size.y);
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      return target;
    };
    try {
      if (needs & terrainInput) {
        hide(effects);
        characters.forEach(hide);
        const terrain = capture(terrainInput);
        lib.terrainDepth.value = terrain.depthTexture;
        lib.earlyScreen.value = terrain.texture;
        restore();
      }
      if (needs & sceneDepthInput) {
        effects.traverse((o) => {
          if (
            (o instanceof T.Mesh || o instanceof T.Sprite) &&
            (!o.material.depthWrite || o.material.defines?.SOFT_DEPTH)
          )
            hide(o);
        });
        lib.sceneDepth.value = capture(sceneDepthInput).depthTexture;
        restore();
      }
      lib.hasScreen.value = 1;
      if (hitReceivers?.size) lib.hitOcclusion.capture(renderer, scene, camera, effects, hitReceivers, size);
      if (needs & lateColorInput) {
        effects.traverse((o) => {
          if ((o instanceof T.Mesh || o instanceof T.Sprite) && !o.material.userData.beforeLate) hide(o);
        });
        if (previous) {
          lib.screen.value = capture(lateColorInput).texture;
          lib.screenEncoded.value = 0;
        } else {
          // The canvas blends particles in output space. A separate linear
          // render target changes the rune brightness even at zero displacement.
          if (this.canvasColor?.image.width !== size.x || this.canvasColor?.image.height !== size.y) {
            this.canvasColor?.dispose();
            this.canvasColor = new T.FramebufferTexture(size.x, size.y);
            this.canvasColor.minFilter = this.canvasColor.magFilter = T.LinearFilter;
          }
          renderer.setRenderTarget(null);
          renderer.render(scene, camera);
          renderer.copyFramebufferToTexture(this.canvasColor);
          lib.screen.value = this.canvasColor;
          lib.screenEncoded.value = Number(renderer.outputColorSpace === T.SRGBColorSpace);
        }
      }
    } finally {
      restore();
      renderer.setRenderTarget(previous);
    }
  }
  dispose() {
    this.canvasColor?.dispose();
    for (const target of this.targets.values()) target.dispose();
    this.targets.clear();
  }
}
