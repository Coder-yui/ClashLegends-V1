// A blocker pass can omit the walking surface while retaining raised scenery.
// Its regular colour, depth and decal passes still render the complete terrain.
import type { Material } from "three";

export class GroundIntersection {
  readonly ignoredBelow = { value: -1e20 };
  constructor(private surfaceHeight: number) {}

  withoutGround(draw: () => void) {
    const previous = this.ignoredBelow.value;
    this.ignoredBelow.value = this.surfaceHeight;
    try { draw(); } finally { this.ignoredBelow.value = previous; }
  }

  bind(material: Material) {
    const compile = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.customProgramCacheKey = () => key + "/ground-intersection";
    material.onBeforeCompile = (shader, renderer) => {
      compile.call(material, shader, renderer);
      shader.uniforms.ignoredBelow = this.ignoredBelow;
      shader.vertexShader = "varying float groundWorldY;\n" + shader.vertexShader.replace(
        "#include <project_vertex>",
        "#include <project_vertex>\ngroundWorldY = cameraPosition.y + dot(viewMatrix[1].xyz, mvPosition.xyz);",
      );
      shader.fragmentShader = "uniform float ignoredBelow; varying float groundWorldY;\n" + shader.fragmentShader.replace(
        "#include <clipping_planes_fragment>",
        "#include <clipping_planes_fragment>\nif (groundWorldY <= ignoredBelow) discard;",
      );
    };
  }
}
