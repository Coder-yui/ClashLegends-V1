import { GreaterDepth, Mesh, PlaneGeometry, ShaderMaterial } from "three";
import type { EffectPath, Frame } from "../../battle/frame";

// Both copies share a ground plane. Each diamond's four facets separate as it fades.
export class MirrorCast {
  private face = new ShaderMaterial({
    transparent: true, depthWrite: false, toneMapped: false,
    uniforms: { age: { value: 0 }, enemy: { value: 0 }, covered: { value: 0 } },
    vertexShader: `
      varying vec2 p;
      void main() {
        p = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      varying vec2 p;
      uniform float age, enemy, covered;
      float line(float distance, float halfWidth) {
        float aa = max(fwidth(distance) * .5, .15);
        return 1. - smoothstep(halfWidth - aa, halfWidth + aa, distance);
      }
      vec4 crystal(float side, float split, float scatter, vec3 tint, vec3 glint) {
        vec2 center = vec2(side * (17. * split + 9. * scatter), side * 5. * split - 6. * scatter);
        float angle = side * split * .18;
        vec2 q = mat2(cos(angle), -sin(angle), sin(angle), cos(angle)) * (p - center);
        q /= mix(.45, 1., smoothstep(0., .15, age));

        // Pull the four triangular faces away from their common vertex.
        vec2 gap = scatter * vec2(7., 12.);
        vec2 face = max(abs(q) - gap, 0.);
        float edge = (face.x / 17. + face.y / 35. - 1.) * 15.;
        float inside = line(edge, 0.);
        float cut = mix(1., line(max(gap.x - abs(q.x), gap.y - abs(q.y)), 0.),
                        smoothstep(0., .14, scatter));
        float rim = line(abs(edge), 1.1);
        float ridge = .52 * line(min(face.x, face.y), .72) * inside;
        float plane = .28 + .29 * step(0., q.x * side) + .18 * step(q.y, 0.);
        float band = q.x * side + .34 * q.y - mix(-22., 24., smoothstep(.29, .68, age));
        float sweep = line(abs(band), 2.) * inside * smoothstep(.24, .35, age) * (1. - smoothstep(.64, .74, age));
        float shine = max(max(.80 * rim, ridge), sweep);
        vec3 color = mix(tint * plane, glint, shine);
        float halo = .16 * line(abs(edge), 3.4);
        // Preserve just the edges and glint where an opaque deployment covers the ground.
        float alpha = mix(max(halo, max(.80 * inside, rim)), .60 * shine, covered) * cut;
        return vec4(color * alpha, alpha);
      }
      void main() {
        float split = smoothstep(.15, .49, age);
        float scatter = smoothstep(.68, 1., age);
        vec3 tint = mix(vec3(.16, .88, 1.), vec3(1., .19, .31), enemy);
        vec3 glint = mix(vec3(.82, .98, 1.), vec3(1., .80, .51), enemy);
        vec4 first = crystal(-1., split, scatter, tint, glint);
        vec4 echo = crystal(1., split, scatter, tint, glint) * smoothstep(0., .48, split);
        vec4 result = echo + first * (1. - echo.a);
        float fade = smoothstep(0., .08, age) * (1. - smoothstep(.72, 1., age));
        if (result.a * fade <= .001) discard;
        gl_FragColor = vec4(result.rgb / result.a, result.a * fade);
      }`,
  });
  private engraving = this.face.clone();
  readonly root = new Mesh(new PlaneGeometry(112, 144).rotateX(-Math.PI / 2), this.face);

  constructor() {
    this.engraving.uniforms.age = this.face.uniforms.age;
    this.engraving.uniforms.enemy = this.face.uniforms.enemy;
    this.engraving.uniforms.covered.value = 1;
    this.engraving.depthFunc = GreaterDepth;
    const covered = new Mesh(this.root.geometry, this.engraving);
    this.root.renderOrder = covered.renderOrder = 100;
    this.root.add(covered);
  }

  sample(path: EffectPath, tick: number, map: Frame["map"], seat: number) {
    const point = path.path[0], sign = seat ? -1 : 1;
    this.root.position.set(sign * (point.x - map.width / 2), .75, sign * (point.y - map.height / 2));
    this.face.uniforms.age.value = (tick - path.start) / (path.end - path.start);
    this.face.uniforms.enemy.value = Number(Number(path.team === "Red") !== seat);
  }

  dispose() {
    this.root.removeFromParent();
    this.root.geometry.dispose();
    this.face.dispose();
    this.engraving.dispose();
  }
}
