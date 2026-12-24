// Both the battlefield and the canvas fallback sample these two painted rims.
// Keep the crests inside the circle. The last few pixels of each tile are clear
// so filtering never picks up the opposite team's colour.
export const rimTile = 768;
const radius = 360;
export const rimDiameter = 2 * radius;
let atlas: HTMLCanvasElement | undefined;

export function pillarRims() {
  if (atlas) return atlas;
  const canvas = document.createElement("canvas");
  canvas.width = rimTile * 2;
  canvas.height = rimTile;
  const g = canvas.getContext("2d")!;
  const palettes = [
    ["#10396c", "#198bf2", "#67ccff", "#d5faff"],
    ["#7b2135", "#f34243", "#ff8269", "#ffe3c2"],
  ];
  function facet(color: string, alpha: number, ...xy: number[]) {
    g.beginPath();
    g.moveTo(xy[0], xy[1]);
    for (let j = 2; j < xy.length; j += 2) g.lineTo(xy[j], xy[j + 1]);
    g.closePath();
    g.fillStyle = color;
    g.globalAlpha = alpha;
    g.fill();
  }
  for (const [side, [shade, deep, ice, light]] of palettes.entries()) {
    g.setTransform(1, 0, 0, 1, (side + .5) * rimTile, rimTile / 2);
    const wash = g.createRadialGradient(0, 0, radius - 38, 0, 0, radius);
    wash.addColorStop(0, deep + "00");
    wash.addColorStop(.75, deep + "48");
    wash.addColorStop(1, ice + "98");
    g.beginPath();
    g.arc(0, 0, radius, 0, 2 * Math.PI);
    g.fillStyle = wash;
    g.globalAlpha = 1;
    g.fill();
    // A fractured inner edge, with short exposed faces and gaps between them.
    for (let i = 0; i < 64; i++) {
      g.rotate(Math.PI / 32);
      const reach = [13, 22, 9, 14, 26, 12, 18, 10][i % 8];
      const y = 4 - radius;
      facet(ice, .22, -18, y, 18, y, -8, y + reach);
      facet(light, .32, -18, y, -8, y + reach, -16, y + 6);
    }
    function arc(r: number, width: number, color: string, alpha: number) {
      g.beginPath();
      g.arc(0, 0, r, 0, Math.PI * 2);
      g.lineWidth = width;
      g.strokeStyle = color;
      g.globalAlpha = alpha;
      g.stroke();
    }
    arc(radius - 3, 6, shade, .56);
    arc(radius - 2.5, 4, ice, .98);
    arc(radius - 1.4, 1.2, light, .94);
    for (let i = 0; i < 4; i++) {
      g.rotate(Math.PI / 2);
      g.save();
      g.translate(0, -radius);
      // Two swept shards cradle one split crystal at each compass point.
      for (const sign of [-1, 1]) {
        g.save();
        g.scale(sign, 1);
        facet(shade, .8, 0, 1, 49, 7, 15, 14, 0, 32);
        facet(ice, .96, 6, 4, 49, 7, 17, 11, 9, 23);
        facet(light, .92, 6, 4, 49, 7, 17, 8);
        facet(deep, .8, 6, 4, 17, 8, 9, 23);
        g.restore();
      }
      facet(shade, 1, 0, 0, 13, 13, 0, 39, -13, 13);
      facet(ice, 1, 0, 1, 11, 13, 0, 35, -11, 13);
      facet(light, 1, 0, 1, 0, 18, -11, 13);
      facet(deep, 1, 0, 18, 11, 13, 0, 35);
      facet(light, .8, 0, 1, 11, 13, 0, 7);
      g.restore();
    }
  }
  return atlas = canvas;
}
