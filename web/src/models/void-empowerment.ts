import { AdditiveBlending, Sprite, SpriteMaterial } from "three";

// The reference unit's empowered_mote.gdshader is a billboard on the Horn bone.
export function voidHornLight() {
  const material = new SpriteMaterial({
    blending: AdditiveBlending,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader =
      "varying vec2 hornUV;\n" +
      shader.vertexShader.replace(
        "#include <uv_vertex>",
        "#include <uv_vertex>\n hornUV = uv * 2. - 1.;",
      );
    shader.fragmentShader =
      "varying vec2 hornUV;\n" +
      shader.fragmentShader.replace(
        "#include <map_fragment>",
        `
        float r = length(hornUV);
        float halo = exp(-r*r*5.) * (1.-smoothstep(.75,1.,r));
        float body = 1.-smoothstep(.12,.62,r);
        float heart = exp(-dot(hornUV,hornUV)*65.);
        diffuseColor.rgb = mix(mix(vec3(.21,.025,.65), vec3(.65,.12,1.), body), vec3(.95,.72,1.), heart);
        diffuseColor.a *= .55*halo + .45*body;`,
      );
  };
  const orb = new Sprite(material);
  orb.scale.setScalar(0.9);
  orb.position.set(0.48, 0.14, 0);
  return orb;
}
