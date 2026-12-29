import { usesTeamDisk } from "../../src/models/unit-ground-marks";
import art from "../../src/model-art-scales.json";

export const awakening = "imp/ghoul_activate";

export function tombstoneChecks({ m, seat, check, capture, world, almost, approach, effectSeeks, movementVertices }) {
  const fx = m.effects;
  const walkerContacts = [], walkerBirths = new Map();

  function walkers(f, tick) {
    for (const {seq, tick: start, effectSource, fact: {kind, data}} of f.cues) {
      if (kind === "spawned" && f.units.some(u => u.id === data && u.kind === "imp")) {
        check("walker publishes its own birth pose", effectSource?.id === data && effectSource.kind === "imp");
        if (effectSource) walkerBirths.set("event/" + seq, {start, at: world(effectSource, f)});
      }
      if (kind !== "damage" || data.source_kind !== "imp" || !data.contact) continue;
      walkerContacts.push([tick, data.lost, m.actors.get(data.source)?.playing().clip]);
      check("walker deals damage without a contact particle", !fx.instances.has("contact/" + seq));
    }
    for (const [key, {start, at}] of walkerBirths) {
      if (tick - start >= 60) continue;
      const burst = fx.instances.get(key);
      check("one fixed awakening per walker", burst?.name === awakening && burst.start === start &&
        almost(at, burst.position.toArray()) && approach(burst.scale, art.imp * 40, .0001));
      if (tick - start === 4) {
        check("awakening visible after deployment", burst?.actor?.drawn > 0);
        if (burst?.actor?.drawn) effectSeeks.set(awakening + "/" + key, {
          f, key, start, position: burst.position.clone(), rotation: burst.rotation.clone(),
          drawn: burst.actor.drawn, vertices: movementVertices(burst),
        });
      }
    }
    check("no duplicate or unregistered awakening", [...fx.instances].every(([key, item]) =>
      item.name !== awakening || walkerBirths.has(key)));
    check("walker reserves stay in the inspector", ![...fx.instances.values()].some(i =>
      i.name === "yorick/ghoul_hit" || (i.name.startsWith("imp/") && i.name !== awakening)));
  }

  function wall(u, f, tick) {
    const name = u.team === seat ? "tombstone/birth" : "tombstone/birth_enemy";
    const glow = fx.instances.get("wall-glow/" + u.id);
    const dirt = fx.instances.get("wall/" + u.id);
    check("wall uses the viewing side without a disk or health arc", !usesTeamDisk(u) &&
      glow?.name === name && dirt?.name === name && ![...fx.instances.values()].some(i => i.name.startsWith("tombstone/health")));
    const age = (tick - u.deployStart) / 20;
    check("wall debris follows Spawn while team light stays at native speed",
      approach(glow?.sampleAge, age, 1e-5) && approach(dirt?.sampleAge, Math.min(age * 50 / 30, 4), 1e-5));
    if (tick >= u.deployStart + 10) {
      check("team light survives the original wall lifetime", glow?.actor?.drawn === 3 &&
        approach(glow.actor.root.scale.x, .2, .00001) && almost(glow.position.toArray(), world(u, f, 0)));
    }
    if (tick > u.deployStart + 60)
      check("only the crater remains after the dust burst", dirt?.actor?.drawn === 1 && dirt.actor.drawsLayer("Ground_Mesh"));
    const gathering = u.castStart > 0 && tick >= u.castStart && tick < u.castStart + 10;
    const flashes = [...fx.instances.values()].filter(i => i.owner === u.id && i.name === "tombstone/damage");
    check("only the active summon flashes the wall once for half a second", flashes.length === Number(gathering));
    if (gathering) {
      const flash = flashes[0];
      check("gather uses the current wall skin", flash?.start === u.castStart &&
        flash.actor?.overlays.get("0/0")?.meshes.some(m => m.isSkinnedMesh && m.visible));
      if (tick === u.castStart + 3) capture("wall-gather");
    }
    if (tick === 60) capture("wall");
  }

  function collapse(tick) {
    for (const actor of m.actors.values()) {
      if (actor.profile.asset !== "tombstone" || actor.death == null || tick < actor.death) continue;
      const u = actor.lastUnit, age = tick - actor.death;
      const death = [...fx.instances.values()].filter(i => i.owner === u.id && i.name === "tombstone/death");
      check("one collapse with the correct team tint", death.length === 1 && death[0].enemyTint === (seat !== u.team) &&
        death[0].start === actor.death && approach(death[0].sampleAge, age / 20));
      const ground = fx.instances.get("wall/" + u.id);
      check("crater fades once on collapse with no glow left", !fx.instances.has("wall-glow/" + u.id) &&
        (age < 12 ? ground?.actor?.drawn === 1 : !ground));
      if (age === 6) {
        check("the death textures use the posed wall", ["4/0", "5/0"].every(key =>
          death[0]?.actor?.overlays.get(key)?.meshes.some(mesh => mesh.visible && mesh.isSkinnedMesh)));
        capture("wall-death");
      }
    }
  }

  function report() {
    return {
      ...(walkerContacts.length && { walkerContacts }),
      ...(walkerBirths.size && { walkerBirths: [...walkerBirths.values()] }),
    };
  }

  return { walkers, wall, collapse, report };
}
