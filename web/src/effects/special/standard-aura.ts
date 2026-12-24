import {
  CanvasTexture, DoubleSide, DynamicDrawUsage, InstancedBufferAttribute,
  InstancedBufferGeometry, Mesh, PlaneGeometry, ShaderMaterial,
} from "three";
import rules from "../../../../content/battle_rules.json" with { type: "json" };

export const auraLayers = ["范围金边", "羽翼剑徽", "四向流光", "上升光粒", "鼓舞能量波"];
const palettes = [
  { light: "#fff7c6", gold: "#ffdc77", cream: "#fff8db", hi: "#a2f6ff", main: "#29c9ff", core: "#0094ea", dark: "#063c63", shade: "#071f39" },
  { light: "#fff1ac", gold: "#ffca5e", cream: "#fff8dc", hi: "#ffb39a", main: "#ff4f45", core: "#e12a30", dark: "#791a22", shade: "#3c151a" },
];
const turn = Math.PI * 2;
const artRadius = 160; // Coordinates in the approved A design. The rule scales the entire drawing.
const width = 1536, height = 768;
type Tile = readonly [number, number, number, number]; // centre, width and height in atlas pixels
const rim: Tile = [376, 384, 736, 736], crest: Tile = [888, 96, 240, 160];
const streak: Tile = [888, 324, 128, 248], spark: Tile = [888, 516, 112, 112];
const goldDust: Tile = [824, 656, 96, 96], teamDust: Tile = [952, 656, 96, 96];
const wave: Tile = [1280, 260, 504, 504], seed: Tile = [1280, 640, 224, 224];
const tint = (color: string, a: number) => color + Math.round(a * 255).toString(16).padStart(2, "0");

// Paint once. Moving quads share the same premultiplied atlas, including across
// multiple allied standards. No canvas updates or image uploads while sampling.
function makeAtlas(side: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext("2d")!, c = palettes[side];
  function origin([x, y]: Tile, scale: number) {
    g.setTransform(scale, 0, 0, scale, x, y);
  }
  function line(r: number, w: number, color: string, a: number, from = 0, to = turn) {
    g.strokeStyle = tint(color, a);
    g.lineWidth = w;
    g.beginPath();
    g.arc(0, 0, r, from, to);
    g.stroke();
  }
  function poly(pts: number[], color: string, a: number, edge?: string, weight = 1) {
    g.fillStyle = tint(color, a);
    g.beginPath();
    g.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
    g.closePath();
    g.fill();
    if (edge) {
      g.strokeStyle = edge;
      g.lineWidth = weight;
      g.stroke();
    }
  }
  function halo(start: number, end: number, stops: [number, string, number][]) {
    const gradient = g.createRadialGradient(0, 0, start, 0, 0, end);
    for (const [k, color, a] of stops) gradient.addColorStop(k, tint(color, a));
    g.fillStyle = gradient;
    g.fillRect(-end, -end, end * 2, end * 2);
  }
  function flare(w: number, h: number, color: string, alpha: number) {
    g.save();
    g.scale(w, h);
    halo(0, 1, [[0, color, alpha], [.15, color, .8 * alpha], [.38, color, .42 * alpha],
      [.7, color, .115 * alpha], [1, color, 0]]);
    g.restore();
  }
  function star(r: number) {
    flare(3.7 * r, 3.7 * r, c.cream, .45);
    g.save();
    g.scale(r, r);
    poly([0,-1.7, .2,-.22, 1.2,0, .2,.2, 0,1.7, -.2,.2, -1.2,0, -.2,-.22], c.cream, 1);
    g.restore();
  }

  origin(rim, 2);
  halo(0, 170, [[0,c.core,.01], [.6,c.main,.022], [.88,c.core,.06], [.952,c.dark,.26], [.977,c.hi,.1], [1,c.core,0]]);
  halo(136, 167, [[0,c.dark,0], [.73,c.core,.26], [.79,c.main,.25], [1,c.main,0]]);
  line(159, 3.8, c.shade, .36);
  line(159, 2.2, c.main, .68);
  line(160, .95, c.cream, .66);
  line(151.4, .9, c.light, .35);
  for (let i = 0; i < 4; i++) {
    for (const [x,y] of [[.17,.61],[.64,.76],[.81,.93],[.96,Math.PI/2-.17]]) {
      line(155.5, 2.15, c.dark, .51, x, y);
      line(155.45, 1.5, c.gold, .86, x, y);
    }
    g.save();
    g.rotate(Math.PI / 4);
    g.translate(0, -155.4);
    poly([0,-4.3, 5,0, 0,4.3, -5,0], c.shade, .91, tint(c.gold,.96), 1.1);
    poly([0,-2.6, 3,0, 0,2.6, -3,0], c.hi, .98);
    g.restore();
    g.rotate(Math.PI / 2);
  }

  origin(crest, 4);
  flare(26, 18, c.core, .63);
  flare(15, 10, c.hi, .36);
  g.lineJoin = "round";
  for (const flip of [-1,1]) {
    g.save();
    g.scale(flip, 1);
    poly([2,-3,9,-4,26,-6,20,1,15,3,16,4,6,10,1,7], c.shade, .80);
    poly([3,-3,11,-3.5,25,-5,18,.4,7,2.7], c.gold, .9);
    poly([4,-3,25,-5,18,-2,7,0], c.cream, .9);
    poly([5,2,17,.6,13,4.8,5,7.6], c.main, .9);
    poly([6,2,17,.6,11,3.7,5,5.3], c.hi, .9);
    poly([4,7,12,5,5,10.7], c.gold, .9);
    g.restore();
  }
  poly([0,-11,4,-3,6,0,3.5,6,0,18,-3.5,6,-6,0,-4,-3], c.shade, .93, tint(c.gold,.82), 1.25);
  poly([0,17,-2.6,5.5,0,6.5,2.6,5.5], c.gold, .97);
  poly([0,17,0,6,2.7,5], c.cream, .95);
  poly([-4,0,0,-7,4,0,0,6], c.core, .98, tint(c.light,.96), 1.25);
  poly([-3,0,0,-5.8,0,4], c.hi, .95);
  origin(spark, 3);
  star(4.2);

  // Local crop centred at (145,-27) around the leading glint at (159,0).
  origin(streak, 2);
  g.translate(-145, 27);
  for (let j = 0; j < 24; j++) {
    const f = j / 24, a = (f - 1) * .45, b = a + .45 / 24 + .004;
    line(159, 4.3, c.main, f * f * .52, a, b);
    line(159, 2.2, c.cream, f * f, a, b);
    if (j > 10) line(153, .95, c.hi, f * .78, a - .09, b - .09);
  }
  g.translate(159, 0);
  flare(9, 25, c.hi, .86);
  flare(4, 12, c.cream, .89);
  star(3.5);
  for (const tile of [goldDust, teamDust]) {
    origin(tile, 8);
    const color = tile === goldDust ? c.light : c.hi;
    flare(3.7, 4.5, color, .39);
    poly([0,-1.7,.71,0,0,1.7,-.71,0], color, 1);
  }
  // B's outward pulse only. The stationary boundary and emblems belong to A.
  origin(wave, 1.4);
  halo(160 - 46 * (1 + 160 / 360), 172, [[0,c.core,0], [.54,c.main,.07],
    [.69,c.main,.19], [.76,c.hi,.2], [.81,c.gold,.41], [.84,c.light,.44],
    [.9,c.gold,.08], [1,c.gold,0]]);
  line(160, 2.1, c.light, .86);
  line(155, 1.1, c.gold, .64);
  line(148, 1.3, c.hi, .48);
  for (let i = 0; i < 8; i++) {
    line(152, 2, c.main, .67, 0, .39);
    line(145, .85, c.light, .42, .1, .32);
    g.rotate(turn / 8);
  }
  origin(seed, 1.5);
  flare(70, 70, c.gold, .4);
  line(28, 1.1, c.gold, .69);

  const texture = new CanvasTexture(canvas);
  texture.flipY = false;
  texture.premultiplyAlpha = true;
  return { texture, users: 0 };
}

const atlases = new Map<number, ReturnType<typeof makeAtlas>>();
const fract = (n: number) => n - Math.floor(n);
const random = (n: number) => fract(Math.sin(n * 317.9331 + 4.213) * 7834.13471);
const motes = Array.from({ length: 18 }, (_, i) => {
  const angle = turn * random(i + 90), r = Math.sqrt(.08 + random(2*i + 31)*.83) * 151;
  return { x: r * Math.cos(angle), z: r * Math.sin(angle), phase: random(i),
    opacity: .58 + .38 * random(i*23), size: 12 * (.9 + random(i*18)) };
});
function smooth(x: number) {
  const u = Math.max(0, Math.min(1, x));
  return u * u * (3 - 2 * u);
}

const specks = Array.from({ length: 50 }, (_, i) => ({
  angle: (i + random(63 + i)) * turn / 50,
  lag: random(i + 20) * 28,
  size: i % 5 ? 2 + 6 * random(i + 12) : 1.9 + random(i) * 1.4,
}));
const capacity = 1 + 4 * 3 + motes.length + 2 + specks.length;
const attribute = (size: number) => new InstancedBufferAttribute(
  new Float32Array(capacity * size), size,
).setUsage(DynamicDrawUsage);

export class StandardAura {
  readonly root: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly rect = attribute(4);
  private readonly tile = attribute(4);
  private readonly spin = attribute(4);
  drawn = 0;

  constructor(readonly side: number, readonly start = 0) {
    let atlas = atlases.get(side);
    if (!atlas) atlases.set(side, atlas = makeAtlas(side));
    atlas.users++;
    const quad = new PlaneGeometry(1, 1);
    const geometry = new InstancedBufferGeometry();
    geometry.setIndex(quad.index);
    geometry.setAttribute("position", quad.attributes.position);
    geometry.setAttribute("rect", this.rect);
    geometry.setAttribute("tile", this.tile);
    geometry.setAttribute("spin", this.spin);
    const material = new ShaderMaterial({
      transparent: true, depthTest: true, depthWrite: false, toneMapped: false,
      premultipliedAlpha: true, side: DoubleSide, forceSinglePass: true,
      uniforms: { atlas: { value: atlas.texture } },
      vertexShader: `
        attribute vec4 rect, tile;
        attribute vec4 spin;
        varying vec2 coord;
        varying float opacity;
        void main() {
          vec2 p = rect.xy + rect.zw * position.xy;
          p = mat2(spin.x, spin.y, -spin.y, spin.x) * p;
          coord = tile.xy + tile.zw * position.xy;
          opacity = spin.z;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p.x, .4 + spin.w, p.y, 1.);
        }`,
      fragmentShader: `
        uniform sampler2D atlas;
        varying vec2 coord;
        varying float opacity;
        void main() { gl_FragColor = texture2D(atlas, coord) * opacity; }`,
    });
    this.root = new Mesh(geometry, material);
    this.root.scale.setScalar(rules.demacian_standard.haste_aura_radius / artRadius);
    this.root.renderOrder = -110; // Under the team disks, ahead of the terrain.
    this.root.frustumCulled = false;
  }

  private add(tile: Tile, x: number, z: number, w: number, h: number, angle = 0, alpha = 1, rise = 0) {
    const i = this.drawn++;
    this.rect.setXYZW(i, x, z, w, h);
    this.tile.setXYZW(i, tile[0] / width, tile[1] / height, tile[2] / width, tile[3] / height);
    this.spin.setXYZW(i, Math.cos(angle), Math.sin(angle), alpha, rise);
  }

  // The pole lands before the passive becomes active. The front reaches the
  // exact radius at readiness, then hands it over to the permanent rim.
  private opening(elapsed: number, travel: number, low: boolean) {
    if (travel <= 0 || elapsed <= 0 || elapsed >= travel + .2) return;
    const f = Math.min(1, elapsed / travel);
    const r = 15 + (artRadius - 15) * (1 - (1 - f) ** 1.32);
    const opacity = smooth(f / .12) * smooth((travel + .2 - elapsed) / .2);
    const span = 360 * r / artRadius;
    this.add(seed, 0, 0, 148, 148, 0, opacity * (1 - smooth(f)));
    this.add(wave, 0, 0, span, span, elapsed * turn / 8, opacity);
    for (let i = 0; i < specks.length; i += low ? 2 : 1) {
      const { angle, lag, size } = specks[i], radius = r - lag;
      if (radius <= 25) continue;
      const flicker = (.5 + .5 * Math.sin(elapsed * turn * 2 + i)) ** 3;
      const a = opacity * (.36 + .62 * flicker) * smooth((radius - 25) / 40);
      this.add(i % 5 ? (i % 3 ? goldDust : teamDust) : spark, 0, -radius,
        i % 5 ? 12 : 8 * size, i % 5 ? 7 * size : 8 * size, angle + turn / 4, a);
    }
  }

  sample(elapsed: number, travel: number, low: boolean, muted?: ReadonlySet<string>) {
    this.drawn = 0;
    if (!muted?.has(auraLayers[4])) this.opening(elapsed, travel, low);
    const seconds = elapsed - travel;
    if (seconds >= 0) this.permanent(seconds, low, muted);
    this.root.geometry.instanceCount = this.drawn;
    this.rect.needsUpdate = this.tile.needsUpdate = this.spin.needsUpdate = true;
    return this.drawn;
  }

  private permanent(seconds: number, low: boolean, muted?: ReadonlySet<string>) {
    const reveal = smooth(seconds / .2);
    const p = fract(seconds / 1.2), v = Math.min(1, p / .81);
    const sweep = smooth(v / .13) * smooth((1 - v) / .22);
    const glint = (.5 + .5 * Math.cos(turn * (p - .82))) ** 7;
    if (!muted?.has(auraLayers[0])) this.add(rim, 0, 0, 368, 368, 0, reveal * (.97 - .03 * Math.cos(turn * p)));
    for (let i = 0; i < 4; i++) {
      const a = i * turn / 4;
      if (!muted?.has(auraLayers[2]) && sweep > 0)
        this.add(streak, 145, -27, 64, 124, a + .09 + v * 1.46, reveal * sweep);
      if (!muted?.has(auraLayers[1])) {
        this.add(crest, 0, -155, 60, 40, a, reveal * (.95 + .05 * glint));
        const size = 20 + glint * 17;
        this.add(spark, 0, -155.5, size, size, a, reveal * (.38 + glint * .6));
      }
    }
    if (!muted?.has(auraLayers[3])) for (let i = 0; i < motes.length; i += low ? 2 : 1) {
      const m = motes[i], v = fract(seconds / (i % 2 ? 2 : 3) + m.phase);
      // Rise in world Y so the motes stay inside the circle at every camera angle.
      this.add(i % 4 ? goldDust : teamDust, m.x + 3 * Math.sin(v * Math.PI + i), m.z,
        m.size, m.size, 0, reveal * Math.sin(v * Math.PI) ** 2 * m.opacity, 30 * v);
    }
  }

  dispose() {
    this.root.removeFromParent();
    this.root.geometry.dispose();
    this.root.material.dispose();
    const atlas = atlases.get(this.side)!;
    if (--atlas.users === 0) {
      atlas.texture.dispose();
      atlases.delete(this.side);
    }
  }
}
