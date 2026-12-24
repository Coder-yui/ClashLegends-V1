import type { RefObject } from "react";
import { Box3, type Camera, Mesh, Object3D, Raycaster, Vector2, Vector3 } from "three";
import { anchorBone } from "../geometry/anchors";
import { referenceAnchorHeight } from "../models/index";
import { dynamicBodyPoint, type BodyRange } from "../models/model-body";
import type { ModelProfile } from "../motion/index";

// Return the visible mesh contact along the camera ray through the supplied point.
function modelSurfaceContact(root: Object3D, camera: Camera, point: Vector3) {
  const screen = point.clone().project(camera);
  const ray = new Raycaster();
  ray.setFromCamera(new Vector2(screen.x, screen.y), camera);
  const meshes: Mesh[] = [];
  root.traverseVisible(node => { if (node instanceof Mesh) meshes.push(node); });
  const contact = ray.intersectObjects(meshes, false).find(hit => {
    const material = (hit.object as Mesh).material;
    return (Array.isArray(material) ? material[hit.face?.materialIndex ?? 0] : material)?.visible;
  });
  if (contact) point.copy(contact.point);
  return !!contact;
}

const markers = [
  { id: "overhead", label: "头顶", note: "血条上方 · 眩晕、嘲讽、沉默", color: "#edbe70", left: true, row: 0 },
  { id: "head", label: "头部", note: "头骨或轮廓高度的 85% · 致盲", color: "#f397ba", left: false, row: 0 },
  { id: "surface", label: "模型表面", note: "可见网格取样 · 受击闪色、冰冻覆层", color: "#86d6ad", left: true, row: 1 },
  { id: "top", label: "主体上缘", note: "参考姿势的有效顶部", color: "#81dfe1", left: false, row: 1 },
  { id: "center", label: "静态主体中心", note: "上下缘中点 · 战斗提示、常规受击、追踪弹终点", color: "#ffdc85", left: false, row: 2 },
  { id: "bottom", label: "主体下缘", note: "参考姿势的有效底部", color: "#81dfe1", left: false, row: 3 },
  { id: "modelBase", label: "脚边", note: "模型下缘 · 回血、移速、减攻速", color: "#a3c9ff", left: true, row: 2 },
  { id: "ground", label: "地面", note: "战场高度 0 · 落地点与地面法术", color: "#c4b3ea", left: false, row: 4 },
  { id: "dynamicCenter", label: "动态主体中心", note: "按模型形态选骨 · 外加护盾", color: "#8fe4ff", left: true, row: 3 },
] as const;

export function AnchorOverlay({ overlay, visible }: { overlay: RefObject<SVGSVGElement | null>; visible: boolean }) {
  return <svg ref={overlay} role="img" aria-label="当前模型的通用特效挂点" className="wb-anchor-overlay"
    style={{ display: visible ? undefined : "none" }}>
    {markers.map(({ id, label, note, color }) => <g key={id} data-anchor={id} color={color}>
      <title>{label} · {note}</title>
      <path />
      {(id === "top" || id === "center" || id === "bottom") &&
        <line className="wb-body-guide" />}
      <circle r={id === "ground" ? 6 : 4} />
      <text>{label}{id === "overhead" ? " · HUD" : id === "surface" ? " · 取样" : ""}</text>
    </g>)}
  </svg>;
}

// The preview uses the original GLB units. Ground is expressed relative to
// its origin so a flying model and its battlefield floor stay distinct.
export function previewAnchors(svg: SVGSVGElement, model: { scene: Object3D; bounds: Box3; bodyRange: BodyRange },
  profile: ModelProfile, mounted?: { overhead: () => number; shieldCenter: (out: Vector3) => Vector3 }) {
  const { scene, bounds, bodyRange } = model;
  const centerY = bodyRange.center;
  const bones = new Map<string, Object3D>();
  const meshes: Mesh[] = [];
  scene.traverse(node => {
    if (node.type === "Bone") bones.set(node.name.toLowerCase(), node);
    if (node instanceof Mesh && node.geometry.getAttribute("position")?.count) meshes.push(node);
  });
  const head = anchorBone("head", name => bones.get(name.toLowerCase()));
  const joint = bodyRange.joint ? bones.get(bodyRange.joint) : undefined;
  const corners: Vector3[] = [];
  for (const x of [bounds.min.x, bounds.max.x])
    for (const y of [bounds.min.y, bounds.max.y])
      for (const z of [bounds.min.z, bounds.max.z]) corners.push(new Vector3(x, y, z));
  const point = new Vector3(), sample = new Vector3(), right = new Vector3();
  const nodes = markers.map(marker => {
    const group = svg.querySelector<SVGGElement>(`[data-anchor="${marker.id}"]`)!;
    return { ...marker, group, guide: group.querySelector("line"), line: group.querySelector("path")!, dot: group.querySelector("circle")!, text: group.querySelector("text")! };
  });
  return (camera: Camera, w: number, h: number, groundY: number) => {
    camera.updateMatrixWorld();
    scene.updateMatrixWorld(true);
    for (const {id, label, row, left, group, guide, line, dot, text} of nodes) {
      point.set(0, centerY, 0);
      if (id === "dynamicCenter") {
        if (mounted) mounted.shieldCenter(point);
        else dynamicBodyPoint(bodyRange, joint, scene, point);
      }
      else if (id === "head" && head) head.getWorldPosition(point);
      else if (id === "head" || id === "modelBase" || id === "center")
        point.y = Math.max(id === "modelBase" ? groundY : -Infinity, referenceAnchorHeight(id, bounds, centerY));
      else if (id === "top" || id === "bottom") point.y = bodyRange[id];
      else if (id === "ground") point.y = groundY;
      else if (id === "surface") {
        if (mounted) scene.localToWorld(point);
        right.setFromMatrixColumn(camera.matrixWorld, 0);
        point.addScaledVector(right, -(bounds.max.x - bounds.min.x) * .15 * scene.scale.x);
        if (!modelSurfaceContact(scene, camera, point)) {
          // A central ray can miss an open or asymmetric model. Sample an
          // actual posed vertex on a visible mesh in that case.
          const mesh = meshes.find(m => {
            for (let p: Object3D | null = m; p; p = p.parent) if (!p.visible) return false;
            return [m.material].flat().some(mat => mat.visible);
          });
          if (!mesh) { group.style.display = "none"; continue; }
          mesh.localToWorld(mesh.getVertexPosition(0, point));
        }
      }
      if (id === "overhead" && profile.barHeight !== undefined)
        point.y = groundY + profile.barHeight / profile.scale;
      if (guide) {
        const elevation = (point.y - groundY) * (mounted ? scene.scale.y : profile.scale);
        text.textContent = label + "  " + elevation.toFixed(1);
      }
      if (mounted && id !== "dynamicCenter" && id !== "surface" && !(id === "head" && head))
        scene.localToWorld(point);
      point.project(camera);
      if (!mounted && id === "overhead" && profile.barHeight === undefined)
        point.y = Math.max(...corners.map(corner => sample.copy(corner).project(camera).y));
      const x = (point.x + 1) * w / 2;
      const y = mounted && id === "overhead" ? mounted.overhead() : (1 - point.y) * h / 2 - (id === "overhead" ? 14 : 0);
      group.style.display = point.z < -1 || point.z > 1 || x < 0 || x > w || y < 0 || y > h ? "none" : "";
      const tx = left ? 14 : w - 14, ty = h * (left ? .18 + row * .21 : .15 + row * .175);
      const end = left ? tx + text.getComputedTextLength() + 6 : tx - text.getComputedTextLength() - 6;
      text.setAttribute("x", String(tx));
      text.setAttribute("y", String(ty));
      text.setAttribute("text-anchor", left ? "start" : "end");
      dot.setAttribute("cx", String(x));
      dot.setAttribute("cy", String(y));
      const reach = guide ? Math.max(0, Math.min(w * .135, end - x - 16)) : 0;
      if (guide) {
        guide.setAttribute("x1", String(x - reach));
        guide.setAttribute("x2", String(x + reach));
        guide.setAttribute("y1", String(y));
        guide.setAttribute("y2", String(y));
      }
      line.setAttribute("d", `M${x + reach} ${y} L${end + (left ? 12 : -12)} ${ty} H${end}`);
    }
  };
}
