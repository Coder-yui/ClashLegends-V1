import {
  CanvasTexture,
  Group,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector3,
} from "three";

// The project card wraps its normal missile in a violet halo and five short
// trailing highlights. The launch and the hit use separate expanding rings.
export class BaronProjectiles {
  private readonly halo = new Group();
  private readonly arrivals = new Map<
    number,
    { position: Vector3; tick: number }
  >();
  private used = 0;
  private readonly map: CanvasTexture;
  constructor(parent: Group) {
    parent.add(this.halo);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d")!;
    const color = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    color.addColorStop(0, "rgba(176,68,255,0)");
    color.addColorStop(0.4, "rgba(176,68,255,0.05)");
    color.addColorStop(0.61, "rgba(235,164,255,.89)");
    color.addColorStop(0.72, "rgba(174,62,255,.60)");
    color.addColorStop(1, "rgba(120,15,220,0)");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 64, 64);
    this.map = new CanvasTexture(canvas);
    this.map.colorSpace = SRGBColorSpace;
  }
  begin() {
    this.used = 0;
  }
  private circle(position: Vector3, diameter: number, opacity: number) {
    let sprite = this.halo.children[this.used++] as Sprite | undefined;
    if (!sprite) {
      sprite = new Sprite(
        new SpriteMaterial({
          map: this.map,
          transparent: true,
          depthWrite: false,
          toneMapped: false,
        }),
      );
      this.halo.add(sprite);
    }
    sprite.position.copy(position);
    sprite.scale.setScalar(diameter);
    sprite.material.opacity = opacity;
    sprite.visible = true;
    return sprite;
  }
  flight(
    position: Vector3,
    direction: Vector3,
    radius: number,
    muzzle: Vector3 | undefined,
    ageTicks: number,
  ) {
    this.circle(position, radius * 4, 0.95);
    for (let i = 1; i <= 5; i++) {
      const fraction = i / 5;
      this.circle(
        position,
        radius * (1.9 - 1.1 * fraction),
        0.32 - 0.2 * fraction,
      ).position.addScaledVector(direction, -3.8 * radius * fraction);
    }
    if (muzzle && ageTicks >= 0 && ageTicks < 4)
      this.circle(muzzle, 9 * (0.8 + ageTicks * 0.5), 1 - ageTicks / 4);
  }
  impact(id: number, position: Vector3, tick: number) {
    this.arrivals.set(id, { position: position.clone(), tick });
  }
  finish(tick: number) {
    for (const [id, arrival] of this.arrivals) {
      const age = (tick - arrival.tick) / 6;
      if (age < 0 || age >= 1) this.arrivals.delete(id);
      else this.circle(arrival.position, 34 * (0.4 + age), 1 - age);
    }
    for (let i = this.used; i < this.halo.children.length; i++)
      this.halo.children[i].visible = false;
  }
  dispose() {
    this.halo.removeFromParent();
    for (const sprite of this.halo.children as Sprite[])
      sprite.material.dispose();
    this.map.dispose();
    this.arrivals.clear();
  }
}
