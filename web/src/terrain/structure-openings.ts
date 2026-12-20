import * as T from "three";
import rigScales from "../model-effect-scales.json" with { type: "json" };
import type { Frame, Unit } from "../battle/frame";
import { profileFor, type ModelProfile } from "../motion/index";

export function openingRadius(profile?: ModelProfile) {
  // Convert the calibrated well in GLB space to its current world radius.
  if (profile?.asset.startsWith("nexus-")) return profile.scale * (54 / 0.2136);
  if (profile?.surfaceMode === "crystal") return profile.scale * (32.8 / 30.4);
  if (profile?.surfaceMode === "tower" || profile?.asset === "sun_disc") {
    // import_building_models.add_ruin embeds the tower in the disc's rig units.
    const ratio = profile.asset === "sun_disc" ? rigScales.sun_disc / rigScales["princess_tower-blue"] : 1;
    return profile.scale * ratio * (41.6 / 0.4);
  }
  return 0;
}

export type TerrainFrame = Pick<Frame, "map" | "ruinedTowers"> & {
  discBases?: readonly Pick<Unit, "x" | "y">[];
  units: readonly (Pick<Unit, "kind" | "team" | "x" | "y" | "alternateForm"> & { openingScale?: number })[];
};

/** Screen-space cutouts let the sunken portion of a structure meet the ground. */
export class StructureOpenings {
  private wellData = new T.DataTexture(
    new Float32Array(4),
    1,
    1,
    T.RGBAFormat,
    T.FloatType,
  );
  readonly uniforms = {
    wells: { value: this.wellData },
    wellCount: { value: 0 },
  };
  update(frame: TerrainFrame, me: number) {
    const { map } = frame;
    const openings: number[] = [];
    const sign = me ? -1 : 1;
    const add = (x: number, y: number, r: number) =>
      openings.push(
        sign * (x - map.width / 2),
        sign * (y - map.height / 2),
        r,
        0,
      );
    for (const u of frame.units) {
      if (u.kind === "sun_disc" && frame.ruinedTowers?.some((r) => r.x === u.x && r.y === u.y)) continue;
      const radius = openingRadius(profileFor(u, undefined, me));
      if (radius) add(u.x, u.y, radius * (u.openingScale ?? 1));
    }
    for (const base of frame.discBases ?? [])
      add(base.x, base.y, openingRadius(profileFor({kind: "sun_disc", team: 0})));
    for (const r of frame.ruinedTowers ?? [])
      add(r.x, r.y, openingRadius(profileFor({ kind: "princess_tower", team: r.team }, undefined, me)));
    const count = openings.length / 4;
    if (count > this.wellData.image.width) {
      this.wellData.dispose();
      const width = 2 ** Math.ceil(Math.log2(count));
      this.wellData = new T.DataTexture(
        new Float32Array(width * 4),
        width,
        1,
        T.RGBAFormat,
        T.FloatType,
      );
      this.uniforms.wells.value = this.wellData;
    }
    const pixels = this.wellData.image.data as Float32Array;
    if (
      count !== this.uniforms.wellCount.value ||
      openings.some((v, i) => pixels[i] !== Math.fround(v))
    ) {
      pixels.set(openings);
      this.wellData.needsUpdate = true;
    }
    this.uniforms.wellCount.value = count;
  }
  dispose() {
    this.wellData.dispose();
  }
}
