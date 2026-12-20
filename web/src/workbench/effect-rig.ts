import { skinIdleHost, wallopSwing } from "../effects/bindings/units";
import { particleOwners } from "../effects/size/calibration";
import { profileFor } from "../motion/index";
import models from "../model-effect-scales.json" with { type: "json" };

export const rigScales: Readonly<Record<string, number>> = models;

export function rigProfile(name: string, kind: string, members: string[], team: number) {
  const family = name.split("/")[0];
  const owner = particleOwners[name as keyof typeof particleOwners];
  const shared = name === "thorn_spitter/buff" && kind === "vine_lasher" ? kind :
    name.startsWith("kayn/") && kind === "kayn_slayer" ? kind : undefined;
  const host = owner ?? shared ?? skinIdleHost(name) ?? (family === "airdrop_bear" ? "tibbers" :
    family === "turret" ? "princess_tower" : profileFor({ kind: family, team: 0 }) ? family : members[0] ?? kind);
  const mega = name === wallopSwing.system || name === "gnar/grow" || name === "gnar/transform";
  return profileFor({ kind: host, team, alternateForm: mega });
}
