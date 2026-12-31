//! Public frame fields are projected once per seat. Each connection supplies its own delivery cursor.
use super::*;
pub(super) const PROTOCOL: u32 = 4;

pub(super) struct SeatFrame {
    world: Value,
    pub history: presentation::History,
}
impl SeatFrame {
    pub fn pending(&self) -> bool {
        self.world["started"] == false
    }
    pub fn new(sim: &Simulation, seat: usize, started: bool) -> Self {
        Self {
            world: field_frame(
                &sim.game,
                &sim.views[seat],
                seat,
                started,
                &sim.streams[seat],
            ),
            history: sim.streams[seat].history(),
        }
    }
    #[cfg(test)]
    pub fn full_window_bytes(&mut self, history: Value) -> usize {
        self.world["presentation"] = history;
        self.world.to_string().len()
    }
    pub fn encode(&self, delivered: Option<u64>) -> String {
        #[derive(Serialize)]
        struct Packet<'a> {
            #[serde(flatten)]
            world: &'a Value,
            presentation: presentation::Window<'a>,
        }
        serde_json::to_string(&Packet {
            world: &self.world,
            presentation: self.history.since(delivered),
        })
        .expect("JSON battle frame")
    }
}

pub(super) fn field_frame(
    game: &ClassicMatch,
    view: &MatchView,
    seat: usize,
    started: bool,
    stream: &presentation::Stream,
) -> Value {
    let hand = &view.own;
    let map = clash_battle_core::classic::maps()
        .iter()
        .find(|m| m.id == game.map().id)
        .unwrap();
    let surveyed = !game.map().sides[0].routes.is_empty();
    let red = clash_battle_core::classic::seat_team(seat).index() == 1;
    let terrain = if red {
        map.terrain_red.as_ref().or(map.terrain.as_ref())
    } else {
        map.terrain.as_ref()
    };
    let mut map_frame = json!({
        "id": map.id, "surveyed": surveyed, "width": map.width, "height": map.height, "tile": map.tile,
        "terrain": terrain, "projection": map.projection, "backMargin": map.back_margin,
        "backdropWidth": map.backdrop_width,
    });
    if !surveyed {
        map_frame["obstacles"] = json!(map.obstacles);
    }
    let ruins = game
        .ruined_towers()
        .map(|(id, team, p)| json!({"id":id, "team":team.index(), "x":p.x, "y":p.y}));
    let mut frame = json!({
        "type": "frame", "protocol": PROTOCOL, "started": started, "tick": game.tick(),
        "map": map_frame, "ruinedTowers": ruins.collect::<Vec<_>>(),
        "remaining": view.remaining_ticks, "overtime": view.overtime,
        "result": outcome(game),
        "units": view.field.units.iter().map(|u| unit(u,stream)).collect::<Vec<_>>(),
        "shots": view.field.projectiles.iter().map(|p| stream.shot(p)).collect::<Vec<_>>(),
        "effectPaths": view.field.effect_paths, "areas": view.field.areas, "waves": view.field.waves, "summons": view.field.summons,
        "spells": game.spell_views(&view.field).collect::<Vec<_>>(), "soundLayers": stream.layers(),
        "pending": game.pending_for(seat).collect::<Vec<_>>(), "ack": hand.acknowledged,
        "hand": hand.hand, "handForms": hand.forms, "costs": hand.costs, "spellOptions": hand.spell_options, "lastCard": hand.last, "activeCards": hand.active_keys,
        "next": hand.next, "nextCost": hand.next_cost, "gold": hand.gold, "version": hand.version,
        "skillResource": view.skill_resource, "activeWait": view.active_wait, "activeCost": view.active_cost,
        "active": hand.active.map(|a| a.map(|v| json!({"caster":v.caster, "uses":v.uses}))),
        "buttons": view.buttons.each_ref().map(|b| b.as_ref().map(|b| json!({
            "locked":b.locked, "cooldownLeft":b.cooldown_left, "cooldownTotal":b.cooldown_total, "freeRecast":b.free_recast
        }))),
    });
    if !stream.scatter_releases.is_empty() {
        frame["scatterReleases"] = json!(stream.scatter_releases);
    }
    if !stream.burrow_hits.is_empty() {
        for (index, path) in view.field.effect_paths.iter().enumerate() {
            if path.kind == "reksai" && stream.burrow_hits.contains(&path.owner) {
                frame["effectPaths"][index]["burrowHit"] = json!(true);
            }
        }
    }
    if let Some(growth) = hand.kayn_growth {
        frame["kaynGrowth"] = json!(growth);
        // A queued mirror has its own locked source. It may still offer
        // the original Kayn when the next real deployment has upgraded.
        if hand.next == "kayn" || (hand.next == "mirror" && hand.last == Some("kayn")) {
            frame["nextForm"] = json!(hand.next_form);
        }
    }
    if !stream.skill_uses.is_empty() {
        frame["skillUses"] = json!(stream.skill_uses);
    }
    let impacts = stream.impact_tails().collect::<Vec<_>>();
    if !impacts.is_empty() {
        frame["impactTails"] = json!(impacts);
    }
    let tails = stream.spell_tails(game.tick()).collect::<Vec<_>>();
    if !tails.is_empty() {
        frame["spellTails"] = json!(tails);
    }
    if surveyed {
        frame["deploymentZones"] = json!(game.deployment_zones_for(seat));
    } else {
        frame["deployment"] = json!(game.deployment_regions_for(seat));
    }
    frame
}
fn unit(u: &clash_battle_core::UnitView, stream: &presentation::Stream) -> Value {
    let mut result = json!({
        "id":u.id, "kind":u.kind, "name":u.name, "audioKind":u.audio_kind, "team":u.team.index(),
        "x":u.position.x, "y":u.position.y, "facing":u.facing, "target":u.target, "radius":u.radius,
        "hp":u.hp, "maxHp":u.max_hp, "shield":u.shield, "bar":u.bar, "structure":u.structure,
        "footprint":u.footprint, "air":u.air, "inFlight":u.in_flight,
        "movementRate":u.movement_rate, "controls":u.controls, "hidden":u.hidden, "dormant":u.dormant,
        "frozen":u.controls.contains(&clash_battle_core::Control::Freeze),
        "visual":u.visual, "alternateForm":u.form_changed, "activity":u.activity, "attack":u.attack,
        "actionSerial":u.action_serial, "since":u.since, "readyTick":u.ready_tick, "deployStart":u.deploy_start,
        "skill":u.skill, "impactTick":u.impact_tick, "castStart":u.cast_start, "castEnd":u.cast_end,
    });
    stream.pose_fields(u.id, &mut result);
    if u.knocked_back {
        result["knockedBack"] = json!(true);
    }
    if let Some(pose) = &u.frozen_pose {
        result["frozenPose"] = json!(pose);
    }
    result
}
pub(super) fn shot(p: &clash_battle_core::Projectile) -> Value {
    use clash_battle_core::Trajectory;
    let direction = match &p.trajectory {
        Trajectory::Line { direction, .. } | Trajectory::Ground { direction, .. } => {
            Some(direction)
        }
        _ => None,
    };
    let bounce = p.trajectory.bounce_index();
    let mut shot = json!({
        "bounce":bounce,"id":p.id, "born":p.born, "releaseRadius":p.release_radius, "sourceKind":p.source_kind, "team":p.team.index(),
        "owner":p.owner, "target":p.target, "origin":p.origin, "position":p.position, "direction":direction,
        "cycle":p.attack_context.cycle, "segment":p.attack_context.segment, "buff":p.attack_context.buff, "empowered":p.attack_context.empowered, "form":p.attack_context.form,
        "volley":p.volley.is_some(), "group":p.volley, "action":p.cast_action,
    });
    if let Some(arc) = p.ground_arc() {
        shot["groundArc"] = json!(arc);
    }
    if p.attack_context.baron {
        shot["baron"] = Value::Bool(true);
    }
    if matches!(
        p.source_kind,
        "apex_turret"
            | "evolution_turret"
            | "jack_in_the_box"
            | "thorn_spitter"
            | "ranged_minion"
            | "siege_minion"
            | "gnar"
            | "sun_disc"
            | "anivia"
            | "corki"
            | "kayle_ranged"
            | "lulu"
            | "malzahar"
            | "pix"
            | "pix_single"
            | "sona"
            | "ashe"
            | "ivern"
            | "jinx"
            | "missfortune"
            | "samira"
            | "sivir"
            | "teemo"
            | "tristana"
            | "twisted_fate"
            | "twitch"
    ) {
        shot["releaseFacing"] = json!(p.release_facing);
    }
    if p.source_kind == "sun_disc" {
        shot["releaseReadyTick"] = json!(p.release_ready_tick);
    }
    shot
}
