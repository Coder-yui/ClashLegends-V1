//! Project world state, then redact private targets for the observing team.
use super::*;

impl Battle {
    pub fn snapshot(&self) -> Snapshot {
        // The windup belongs to the pending summon. An interrupt or death removes
        // it, while a successful release commits the remaining sound tail.
        let mut effect_paths = self.effect_paths.clone();
        // The grant owns the flight, including its cancellation and deadline.
        effect_paths.extend(self.classic.grants.iter().filter_map(|g| g.flight(self)));
        for job in self.classic.casts.iter() {
            if job.spec["id"] == "inhibitor.super-reinforcements" {
                if let Some(caster) = self.actors.get(&job.ctx.caster) {
                    effect_paths.push(caster.reinforcement_flash(job.due));
                }
            }
        }
        Snapshot {
            effect_paths,
            detached_bleeds: self
                .actors
                .values()
                .flat_map(|a| {
                    a.card_state
                        .status
                        .bleed
                        .keys()
                        .map(|&source| (source, a.id))
                })
                .filter(|(source, _)| !self.actors.contains_key(source))
                .collect(),
            tick: self.tick,
            projectiles: self.shots.clone(),
            summons: self.classic.summon_flights.iter().map(|f| f.view).collect(),
            waves: self.classic.attack_waves.iter().map(|w| w.view()).collect(),
            areas: self
                .areas
                .values()
                .map(|a| a.view)
                .chain(self.classic.zones.iter().map(|z| z.view(self.tick)))
                .collect(),
            units: self
                .actors
                .values()
                .map(|a| UnitView {
                    frozen_pose: a.frozen_pose.clone(),
                    visual: a.visual_state(self.tick),
                    bar: a.bar_indicators(self.tick),
                    dormant: a.activity == Activity::Dormant,
                    attack_context: a.attack_context(self.tick),
                    cast_action: a.card_state.cast.action,
                    audio_states: a.audio_states(self.tick),
                    audio_kind: a.base_kind(),
                    deployment_group: a.card_state.lifecycle.deployment_group,
                    sight: a.def.sight,
                    range: a.attack_range(),
                    radius: a.def.radius,
                    max_hp: a.def.hp,
                    id: a.id,
                    cast_end: a.card_state.cast.end,
                    skill: a
                        .card_state
                        .equipped_skill
                        .filter(|_| a.card_state.cast.end > self.tick),
                    form_changed: a.card_state.forms.changed,
                    kind: a.def.key,
                    name: a.def.rules.and_then(|s| s["name"].as_str()),
                    structure: a.def.role.structure(),
                    footprint: a.def.lifecycle.footprint.max(1),
                    air: a.def.layer == Layer::Air,
                    in_flight: a.flight.is_some(),
                    knocked_back: a
                        .flight
                        .is_some_and(|f| f.kind == motion::MotionKind::Knockback),
                    team: a.team,
                    position: a.pos,
                    facing: a.facing,
                    hp: a.hp,
                    target: a.target,
                    activity: a.activity,
                    action_serial: a.action_serial,
                    attack: a.attack,
                    cast_start: a.card_state.cast.start,
                    impact_tick: a.card_state.cast.impact_tick,
                    since: a.since,
                    deploy_start: a.deploy_start,
                    ready_tick: a.ready_tick,
                    rounds: a.rounds,
                    reload_left: a.reload_left,
                    shield: a.shields.total(),
                    effect_shield: a.effect_shield_until > self.tick,
                    controls: a.controls.types(),
                    hidden: a.hidden_until > 0,
                    movement_rate: a.rates().0,
                    attack_rate: a.rates().1,
                    damage_rate: a.rates().2,
                })
                .collect(),
        }
    }
    pub fn snapshot_for(&self, team: Team) -> Snapshot {
        let mut field = self.snapshot();
        let hidden = |id: &Id| {
            self.actors
                .get(id)
                .is_some_and(|a| !a.visible_to(team, self.tick))
        };
        field.units.retain(|u| !hidden(&u.id));
        field.detached_bleeds.retain(|(_, target)| !hidden(target));
        for u in &mut field.units {
            if u.target.as_ref().is_some_and(hidden) {
                u.target = None
            }
        }
        field.projectiles.retain_mut(|shot| {
            if hidden(&shot.owner) || shot.tracked_target().is_some_and(|id| hidden(&id)) {
                return false;
            }
            if hidden(&shot.target) {
                // An independently flying shot may be visible without revealing its initial aim.
                shot.target = 0;
            }
            true
        });
        for unit in &mut field.units {
            unit.visual.drain_targets.retain(|id| !hidden(id));
        }
        field.effect_paths.retain(|p| {
            p.target.is_none_or(|id| !hidden(&id))
                && (matches!(p.kind, "pantheon" | "reksai") || !hidden(&p.owner))
        });
        field.summons.retain(|f| !hidden(&f.source));
        field.waves.retain(|wave| !hidden(&wave.caster));
        field.areas.retain(|area| !hidden(&area.caster));
        field
    }
}
