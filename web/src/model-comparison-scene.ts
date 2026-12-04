import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { ActorModel, ModelResources, reviewMesh } from "./battle-models";
import { BattleTerrain } from "./battle-terrain";
import { castPack } from "./battle-motion";
import {
  board,
  cols,
  rows,
  sceneScale,
  specs,
  type Piece,
  type Spec,
} from "./model-comparison-data";

interface Display {
  piece: Piece;
  spec: Spec;
  root: T.Group;
  outline: T.LineLoop;
  ring: T.LineLoop;
  label: HTMLSpanElement;
  actor?: ActorModel;
  points?: Float32Array;
}
function line(points: T.Vector3[]) {
  return new T.BufferGeometry().setFromPoints(points);
}
export function comparisonScene(
  canvas: HTMLCanvasElement,
  labels: HTMLElement,
  select: (id: string) => void,
  move: (id: string, col: number, row: number) => void,
) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.localClippingEnabled = true;
  renderer.setClearColor(0x192d28);
  const scene = new T.Scene(),
    terrain = new BattleTerrain(),
    resources = new ModelResources();
  scene.add(terrain.root, new T.HemisphereLight(0xffffff, 0xc5d4d1, 2));
  const { width, height, tile } = board;
  const gridPoints: T.Vector3[] = [];
  for (let i = 0; i <= cols; i++) {
    const x = i * tile - width / 2;
    gridPoints.push(
      new T.Vector3(x, 0.06, -height / 2),
      new T.Vector3(x, 0.06, height / 2),
    );
  }
  for (let i = 0; i <= rows; i++) {
    const z = i * tile - height / 2;
    gridPoints.push(
      new T.Vector3(-width / 2, 0.06, z),
      new T.Vector3(width / 2, 0.06, z),
    );
  }
  const grid = new T.LineSegments(
    line(gridPoints),
    new T.LineBasicMaterial({ color: 0x546b5d }),
  );
  scene.add(grid);
  const circle = line(
    Array.from({ length: 96 }, (_, i) => {
      const a = (i * Math.PI) / 48;
      return new T.Vector3(Math.cos(a), 0, Math.sin(a));
    }),
  );
  const square = line(
    [
      [-0.5, -0.5],
      [0.5, -0.5],
      [0.5, 0.5],
      [-0.5, 0.5],
    ].map(([x, z]) => new T.Vector3(x, 0, z)),
  );
  const rim = new T.LineBasicMaterial({
    color: 0xffce68,
    depthTest: false,
    depthWrite: false,
  });
  const highlight = new T.LineBasicMaterial({
    color: 0xffffff,
    depthTest: false,
    depthWrite: false,
  });
  const footprints = [0x58a9d7, 0xd78979].map(
    (color) => new T.LineBasicMaterial({ color }),
  );
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 1, 7000);
  const controls = new OrbitControls(camera, canvas);
  controls.maxPolarAngle = Math.PI / 2 - 0.05;
  controls.minZoom = 0.45;
  controls.maxZoom = 10;
  controls.target.set(-55, 43, 0);
  camera.position.set(1445, 1070, 0);
  controls.update();
  controls.saveState();
  const displays = new Map<string, Display>();
  let selected: string | undefined,
    scheduled = 0;
  const matrix = new T.Matrix4();
  function paint() {
    scheduled = 0;
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    const worldWidth = Math.max(1330, (700 * w) / h);
    camera.left = -worldWidth / 2;
    camera.right = -camera.left;
    camera.top = (worldWidth * h) / w / 2;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    const vp = new T.Matrix4().multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse,
    );
    for (const d of displays.values()) {
      if (!d.actor || !d.points) continue;
      const m = matrix.multiplyMatrices(vp, d.actor.root.matrixWorld).elements;
      let left = Infinity,
        right = -Infinity,
        top = -Infinity;
      for (let i = 0; i < d.points.length; i += 3) {
        const x = d.points[i],
          y = d.points[i + 1],
          z = d.points[i + 2];
        const px = m[0] * x + m[4] * y + m[8] * z + m[12];
        left = Math.min(left, px);
        right = Math.max(right, px);
        top = Math.max(top, m[1] * x + m[5] * y + m[9] * z + m[13]);
      }
      d.label.style.left = (1 + (left + right) / 2) * 50 + "%";
      d.label.style.top = (1 - top) * 50 + "%";
    }
  }
  function draw() {
    if (!scheduled) scheduled = requestAnimationFrame(paint);
  }
  const resize = new ResizeObserver(() => {
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    draw();
  });
  resize.observe(canvas);
  controls.addEventListener("change", draw);
  function position(d: Display) {
    const p = d.piece,
      s = d.spec;
    d.root.position.set(
      (p.col + s.width / 2) * tile - width / 2,
      0,
      (p.row + s.depth / 2) * tile - height / 2,
    );
    d.ring.scale.setScalar(p.radius);
    d.ring.visible = p.radius > 0;
    d.outline.material = p.id === selected ? highlight : footprints[s.team];
    d.label.classList.toggle("selected", p.id === selected);
    if (d.actor) {
      const factor = sceneScale(p, s);
      d.actor.root.scale.setScalar(factor);
      d.actor.root.position.y = s.profile.air
        ? d.actor.elevation
        : (s.profile.groundOffset * factor) / s.profile.scale;
    }
  }
  async function load(d: Display) {
    const p = d.spec.profile;
    let asset =
      p.asset === "aatrox-alt"
        ? await resources.worldEnder()
        : await resources.body(p);
    if (p.asset === "jinx-alt") {
      const pack = await resources.pack(castPack(p, "jinx.switcheroo")!);
      asset = { ...asset, animations: [...asset.animations, ...pack] };
    }
    if (displays.get(d.piece.id) !== d) return;
    const actor = (d.actor = new ActorModel(p, asset));
    actor.sample({ clip: p.idle, key: "idle", start: 0 }, 4, false);
    actor.root.scale.setScalar(1);
    actor.root.updateMatrixWorld(true);
    const points: number[] = [],
      point = new T.Vector3();
    actor.root.traverseVisible((o) => {
      if (!(o instanceof T.Mesh) || !reviewMesh(o, p.asset)) return;
      if (o instanceof T.SkinnedMesh) o.computeBoundingSphere();
      for (let i = 0; i < o.geometry.attributes.position.count; i++) {
        o.getVertexPosition(i, point).applyMatrix4(o.matrixWorld);
        if (point.y >= 0) points.push(point.x, point.y, point.z);
      }
    });
    d.points = new Float32Array(
      points.length ? points : [0, asset.bounds.max.y, 0],
    );
    actor.root.rotation.y = Math.PI / 2 + (p.yaw ?? 0);
    d.root.add(actor.root);
    d.label.hidden = false;
    position(d);
    draw();
  }
  function remove(d: Display) {
    displays.delete(d.piece.id);
    d.actor?.dispose();
    d.root.removeFromParent();
    d.label.remove();
  }
  function update(pieces: Piece[], id?: string) {
    selected = id;
    const ids = new Set(pieces.map((p) => p.id));
    for (const d of displays.values()) if (!ids.has(d.piece.id)) remove(d);
    const units = pieces.map((p) => {
      const s = specs.get(p.spec)!;
      let d = displays.get(p.id);
      if (!d) {
        const root = new T.Group(),
          ring = new T.LineLoop(circle, rim),
          outline = new T.LineLoop(square, footprints[s.team]);
        outline.scale.set(s.width * tile, 1, s.depth * tile);
        outline.position.y = 0.12;
        ring.position.y = 0.18;
        ring.renderOrder = 2_000_000_000;
        root.add(ring, outline);
        scene.add(root);
        const label = document.createElement("span");
        label.textContent = s.name;
        label.className = "comparison-tag";
        label.hidden = true;
        labels.append(label);
        d = { piece: p, spec: s, root, outline, ring, label };
        displays.set(p.id, d);
        void load(d).catch((error) => {
          if (!displays.has(p.id)) return;
          label.hidden = false;
          label.textContent = s.name + " · 加载失败";
          label.title = String(error);
          const point = root.position.clone().project(camera);
          label.style.left = (1 + point.x) * 50 + "%";
          label.style.top = (1 - point.y) * 50 + "%";
        });
      }
      d.piece = p;
      position(d);
      return {
        kind: s.kind,
        team: s.team,
        alternateForm: s.alternateForm,
        x: d.root.position.x + width / 2,
        y: d.root.position.z + height / 2,
        openingScale: sceneScale(p, s) / s.profile.scale,
      };
    });
    terrain.update({ map: board, units }, 0);
    draw();
  }
  const ray = new T.Raycaster(),
    plane = new T.Plane(new T.Vector3(0, 1, 0), 0);
  function pointer(e: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    ray.setFromCamera(
      new T.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((e.clientY - rect.top) / rect.height) * 2,
      ),
      camera,
    );
    return ray.ray.intersectPlane(plane, new T.Vector3());
  }
  let drag: { pointer: number; d: Display; offset: T.Vector3 } | undefined;
  function down(e: PointerEvent) {
    if (drag || e.button !== 0 || !e.isPrimary) return;
    const at = pointer(e);
    if (!at) return;
    const list = [...displays.values()];
    let target = list
      .slice()
      .reverse()
      .find((d) => {
        const box = d.label.getBoundingClientRect();
        return (
          !d.label.hidden &&
          e.clientX >= box.left &&
          e.clientX <= box.right &&
          e.clientY >= box.top &&
          e.clientY <= box.bottom
        );
      });
    if (!target) {
      const meshes: T.Object3D[] = [];
      for (const d of list)
        d.actor?.root.traverseVisible((o) => {
          if (o instanceof T.Mesh) {
            o.userData.comparisonId = d.piece.id;
            meshes.push(o);
          }
        });
      const hit = ray
        .intersectObjects(meshes, false)
        .find((hit) => hit.point.y >= 0);
      target = hit && displays.get(hit.object.userData.comparisonId);
    }
    target ??= list
      .slice()
      .reverse()
      .find(
        (d) =>
          Math.abs(d.root.position.x - at.x) <= (d.spec.width * tile) / 2 &&
          Math.abs(d.root.position.z - at.z) <= (d.spec.depth * tile) / 2,
      );
    if (!target) return;
    e.stopImmediatePropagation();
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(e.pointerId);
    drag = {
      pointer: e.pointerId,
      d: target,
      offset: at.sub(target.root.position),
    };
    controls.enabled = false;
    select(target.piece.id);
  }
  function motion(e: PointerEvent) {
    if (!drag || drag.pointer !== e.pointerId) return;
    const at = pointer(e)?.sub(drag.offset);
    if (!at) return;
    const s = drag.d.spec;
    const col = Math.round((at.x + width / 2) / tile - s.width / 2);
    const row = Math.round((at.z + height / 2) / tile - s.depth / 2);
    move(drag.d.piece.id, col, row);
  }
  function end(e: PointerEvent) {
    if (e.pointerId !== drag?.pointer) return;
    drag = undefined;
    controls.enabled = true;
    if (canvas.hasPointerCapture(e.pointerId))
      canvas.releasePointerCapture(e.pointerId);
  }
  canvas.addEventListener("pointerdown", down, true);
  canvas.addEventListener("pointermove", motion);
  for (const name of [
    "pointerup",
    "pointercancel",
    "lostpointercapture",
  ] as const)
    canvas.addEventListener(name, end);
  return {
    update,
    reset: () => controls.reset(),
    dispose() {
      canvas.removeEventListener("pointerdown", down, true);
      canvas.removeEventListener("pointermove", motion);
      for (const name of [
        "pointerup",
        "pointercancel",
        "lostpointercapture",
      ] as const)
        canvas.removeEventListener(name, end);
      resize.disconnect();
      controls.dispose();
      for (const d of displays.values()) remove(d);
      resources.dispose();
      grid.geometry.dispose();
      grid.material.dispose();
      circle.dispose();
      square.dispose();
      rim.dispose();
      highlight.dispose();
      footprints.forEach((m) => m.dispose());
      terrain.dispose();
      cancelAnimationFrame(scheduled);
      renderer.dispose();
    },
  };
}
