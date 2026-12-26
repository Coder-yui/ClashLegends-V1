use super::*;
use crate::{movement, status::Empowerment, Activity};

// A fixed sequence local to each void field. Farthest-of-64 sampling keeps
// the cloud separated, clips candidates at the arena edge and consumes no
// game RNG, including when a simultaneous death triggers another fish.
pub(super) fn summon_offsets(game: &ClassicMatch, center: Point, s: &'static Value) -> Vec<Point> {
    // The original uses a card-local Godot PCG32 stream, including its
    // two-draw floating-point conversion. It never consumes the match seed.
    const MULTIPLIER: u64 = 6364136223846793005;
    const INCREMENT: u64 = 2885390081777926815;
    let mut state = (223069u64 + INCREMENT)
        .wrapping_mul(MULTIPLIER)
        .wrapping_add(INCREMENT);
    let mut next = || {
        let old = state;
        state = old.wrapping_mul(MULTIPLIER).wrapping_add(INCREMENT);
        let word = (((old >> 18) ^ old) >> 27) as u32;
        word.rotate_right((old >> 59) as u32)
    };
    let mut uniform = || {
        let exponent = next();
        if exponent == 0 {
            return 0.;
        }
        let significand = (next() | 0x80000001) as f32;
        f64::from(significand * 2f32.powi(-32 - exponent.leading_zeros() as i32))
    };
    let mut offsets = Vec::<Point>::new();
    let radius = number(s, "radius", 0.);
    let spread = radius * s["spawn_radius_ratio"].as_f64().unwrap();
    let body = super::super::units::unit(s["spawn_id"].as_str().unwrap()).radius;
    for _ in 0..number(s, "spawn_count", 0.) as usize {
        let mut best = Point::default();
        let mut score = -1.;
        for _ in 0..64 {
            let angle = uniform() * std::f64::consts::TAU;
            let p = Point::new(angle.cos(), angle.sin()) * (uniform().sqrt() * spread);
            let at = center + p;
            if at.x < body
                || at.x > game.battle.map.width - body
                || at.y < body
                || at.y > game.battle.map.height - body
            {
                continue;
            }
            let spacing = offsets
                .iter()
                .map(|o| (p - *o).length())
                .fold(f64::INFINITY, f64::min);
            if spacing > score {
                score = spacing;
                best = p;
            }
        }
        offsets.push(best);
    }
    offsets
}
impl SpellCast {
    fn spawn_fish(&self, game: &mut ClassicMatch, pos: Point) {
        let def = super::super::units::unit(self.spec["spawn_id"].as_str().unwrap());
        let blocks = movement::blockers(&game.battle.actors);
        let q = game.battle.placement_query(&def, &blocks);
        if let Some(p) = q
            .nearest(pos, if self.team == Team::Blue { -1. } else { 1. })
            .filter(|p| (*p - self.pos).length() <= number(self.spec, "radius", 0.))
        {
            if let Ok(id) = game.battle.spawn(self.team, p, def) {
                game.battle.inherit_owner(self.id, id);
                let a = game.battle.actors.get_mut(&id).unwrap();
                a.ready_tick =
                    game.battle.tick + nearest_ticks(number(self.spec, "spawn_deploy_time", 0.));
                a.activity = Activity::Deploying;
            }
        }
    }
    pub(super) fn field_step(&mut self, game: &mut ClassicMatch, changes: &mut Vec<Change>) {
        let tick = game.tick();
        let s = self.spec;
        let sk = self.skill;
        let elapsed = tick - self.impact;
        let radius = if self.kind == CardSpell::Bear && elapsed > 0 {
            number(sk, "radius", 0.)
        } else {
            number(s, "radius", 0.)
        };
        let sound = self.audio_source();
        if self.kind == CardSpell::Summoning {
            let first = nearest_ticks(number(s, "spawn_initial_delay", 0.));
            if elapsed >= first && (elapsed - first).is_multiple_of(self.interval) {
                if let Some(&offset) = self
                    .offsets
                    .get(((elapsed - first) / self.interval) as usize)
                {
                    self.spawn_fish(game, self.pos + offset);
                }
            }
            return;
        }
        let mut origin = game.map.sides[self.team.index()].nexus;
        let mut center = self.pos;
        let mut source = game.nexus[self.team.index()];
        let battle = &mut game.battle;
        if self.kind == CardSpell::Bear && elapsed > 0 {
            let Some(a) = self.bear.and_then(|id| battle.actors.get(&id)) else {
                self.bear = None;
                return;
            };
            if a.has(Control::Stasis)
                || !elapsed.is_multiple_of(nearest_ticks(number(sk, "tick_interval", 0.5)))
            {
                return;
            }
            source = a.id;
            origin = a.pos;
            center = a.pos;
        }
        if let Some((due, at)) = self.matter {
            if due == tick {
                battle.action_phase(sound, "spell:impact", at, None);
            }
        }
        let pulse = self.kind == CardSpell::Stellar
            && elapsed > 0
            && elapsed.is_multiple_of(nearest_ticks(number(s, "damage_interval", 0.25)));
        if pulse {
            self.contacted.clear();
            self.blocked.clear();
        }
        let previous_pulls = std::mem::take(&mut self.pull_starts);
        let ids: Vec<_> = battle.actors.keys().copied().collect();
        for id in ids {
            let a = &battle.actors[&id];
            if a.team == self.team || a.hp <= 0 {
                continue;
            }
            let pos = a.pos;
            let edge = (pos - center).length() - a.def.radius;
            let role = a.def.role;
            let damage =
                |spec| super::super::damage::spell(spec, "damage", "objective_damage", role);
            let allowed = Body::from(a).allows(self.team, origin);
            if self.kind == CardSpell::Horizon {
                if !allowed {
                    continue;
                }
                if let Some((due, at)) = self.matter {
                    if tick == due && (pos - at).length() <= number(sk, "radius", 0.) + a.def.radius
                    {
                        let dmg = damage(sk);
                        changes.push(Change::new(source, id, -dmg.round() as i32));
                    }
                }
                if tick >= self.last || a.def.role != Role::Troop || self.struck.contains(&id) {
                    continue;
                }
                let prev = self.previous.insert(id, pos).unwrap_or(pos);
                let delta = pos - prev;
                let t = if delta.dot(delta) > 0. {
                    ((center - prev).dot(delta) / delta.dot(delta)).clamp(0., 1.)
                } else {
                    0.
                };
                if (prev + delta * t - center).length() > radius + a.def.radius
                    || (prev - center).length().max((pos - center).length()) < radius - a.def.radius
                {
                    continue;
                }
                self.struck.insert(id);
                if battle.consume_effect_shield(id, changes) {
                    continue;
                }
                if battle
                    .apply_control(
                        id,
                        Control::Stun,
                        self.id,
                        nearest_ticks(number(s, "stun_duration", 0.)) as u32,
                        tick,
                    )
                    .is_ok()
                    && !sk.is_null()
                    && self.matter.is_none()
                    && self.contacted.is_empty()
                {
                    self.contacted.insert(id);
                    self.matter = Some((
                        tick + nearest_ticks(number(sk, "dark_matter_delay", 0.)),
                        pos,
                    ));
                    battle.action_phase(sound, "spell:meteor", pos, Some(id));
                }
                continue;
            }
            if !allowed || edge > radius {
                continue;
            }
            if self.kind == CardSpell::Bear && elapsed > 0 {
                changes.push(Change::new(source, id, -damage(sk).round() as i32));
                continue;
            }
            if self.contacted.insert(id) && battle.consume_effect_shield(id, changes) {
                self.blocked.insert(id);
            }
            let blocked = self.blocked.contains(&id);
            if self.kind == CardSpell::Stellar {
                if pulse && !blocked {
                    let carry = self.damage_remainder.entry(id).or_default();
                    *carry += super::super::damage::enhanced_spell(s, sk, role);
                    let damage = carry.round();
                    *carry -= damage;
                    if damage > 0. {
                        let hit = Change::delivered(source, id, -(damage as i32));
                        changes.push(if self.struck.insert(id) {
                            hit.on_sound(sound, "spell:hit")
                        } else {
                            hit
                        });
                    }
                }
                if !sk.is_null()
                    && edge <= number(s, "inner_radius", 0.)
                    && (role == Role::Troop || sk["execute_buildings"] == true)
                {
                    changes.push(
                        Change::execute(source, id, number(sk, "execute_health_ratio", 0.))
                            .on_sound(sound, "spell:execute"),
                    );
                }
                if !blocked
                    && tick < self.last
                    && role == Role::Troop
                    && !battle.resists(id, crate::resistance::Incoming::Attraction)
                    && battle.actors[&id].accepts_attraction()
                {
                    self.pull_starts
                        .insert(id, previous_pulls.get(&id).copied().unwrap_or(tick));
                    let delta = center - pos;
                    let step = delta.unit().unwrap_or_default()
                        * delta
                            .length()
                            .min(crate::time::per_tick(number(s, "pull_speed", 0.)));
                    let a = battle.actors.get_mut(&id).unwrap();
                    a.field_shift = a.field_shift + step;
                }
            } else if !blocked {
                changes.push(Change::delivered(source, id, -(damage(s)).round() as i32));
                if !sk.is_null() {
                    let _ = battle.apply_control(
                        id,
                        Control::Stun,
                        self.id,
                        nearest_ticks(number(sk, "stun_duration", 0.)) as u32,
                        tick,
                    );
                }
            }
        }
        if self.matter.is_some_and(|(due, _)| tick >= due) {
            self.matter = None;
        }
        if self.kind == CardSpell::Bear && elapsed == 0 {
            if let Ok(id) = battle.spawn_near(
                self.team,
                self.pos,
                super::super::units::unit(s["spawn_id"].as_str().unwrap()),
            ) {
                battle.inherit_owner(self.id, id);
                let delay = nearest_ticks(number(s, "spawn_deploy_time", 0.)) as u32;
                if delay > 0 {
                    battle.actors.get_mut(&id).unwrap().begin_deployment(delay);
                }
                if !sk.is_null() {
                    self.bear = Some(id);
                    battle
                        .actors
                        .get_mut(&id)
                        .unwrap()
                        .card_state
                        .lifecycle
                        .burning_aura = true;
                    battle.action_phase(sound, "spell:enraged", self.pos, None);
                    battle.actors.get_mut(&id).unwrap().empowerment = Some(Empowerment {
                        movement: 1000,
                        attack: (1000. * number(sk, "attack_speed_multiplier", 1.)).round() as u16,
                        damage: 1000,
                        until: tick + nearest_ticks(number(sk, "duration", 0.)),
                    });
                }
            }
        }
    }
}
impl ClassicMatch {
    pub(in crate::classic) fn spell_deaths(&mut self) {
        if self.battle.classic.deaths.is_empty() {
            return;
        }
        let casts = std::mem::take(&mut self.spells);
        let deaths = std::mem::take(&mut self.battle.classic.deaths);
        for d in &deaths {
            if d.burst_reward > 0 {
                self.grant_building_gold(d.owner_seat, d.sound, d.pos, d.burst_reward);
            }
            let team = d.team;
            let s = &rules()[d.key];
            for (side, field) in [
                (team, "death_owner_elixir"),
                (team.enemy(), "death_enemy_elixir"),
            ] {
                if d.suppress_enemy && side != team {
                    continue;
                }
                if let Some(n) = s[field].as_f64() {
                    if side == team {
                        self.grant_building_gold(d.owner_seat, d.sound, d.pos, n as u8);
                        continue;
                    }
                    self.battle
                        .action_phase(d.sound, "bounty:gain", d.pos, None);
                    let recipient = d
                        .killed_by
                        .filter(|&seat| super::super::seat_team(seat) == side);
                    if let Some(seat) = recipient {
                        let p = &mut self.players[seat];
                        p.gold = (p.gold + n as u8).min(10);
                    } else {
                        let share = n as u8 / (self.players.len() / 2) as u8;
                        for p in self.players.iter_mut().skip(side.index()).step_by(2) {
                            p.gold = (p.gold + share).min(10);
                        }
                    }
                }
            }
        }
        for cast in &casts {
            if cast.kind != CardSpell::Summoning || cast.skill.is_null() || self.tick() >= cast.last
            {
                continue;
            }
            for d in &deaths {
                let (key, role, pos) = (d.key, d.role, d.pos);
                if Some(key) != cast.spec["spawn_id"].as_str()
                    && role == Role::Troop
                    && (pos - cast.pos).length() <= number(cast.spec, "radius", 0.)
                {
                    cast.spawn_fish(self, pos);
                }
            }
        }
        self.spells = casts;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn summon_fields_use_the_configured_body_and_deployment_clock() {
        for (key, kind) in [
            ("airdrop_bear", CardSpell::Bear),
            ("void_summoning", CardSpell::Summoning),
        ] {
            let deck = crate::classic::representative_deck();
            let mut game = ClassicMatch::new(0, [deck, deck]).unwrap();
            let mut cast = SpellCast::new(
                &mut game,
                key,
                None,
                kind,
                Team::Blue,
                Point::new(340., 860.),
            );
            let mut spec = cast.spec.clone();
            spec["spawn_id"] = json!("melee_minion");
            spec["spawn_deploy_time"] = json!(0.4);
            if kind == CardSpell::Summoning {
                spec["spawn_initial_delay"] = json!(0.);
                spec["spawn_count"] = json!(3);
                spec["spawn_radius_ratio"] = json!(0.5);
            }
            cast.spec = Box::leak(Box::new(spec));
            if kind == CardSpell::Summoning {
                cast.offsets = summon_offsets(&game, cast.pos, cast.spec);
                assert_eq!(cast.offsets.len(), 3);
                assert!(cast
                    .offsets
                    .iter()
                    .all(|p| p.length() <= number(cast.spec, "radius", 0.) * 0.5));
            }
            cast.impact = game.tick();
            cast.field_step(&mut game, &mut vec![]);
            let actor = game
                .battle
                .actors
                .values()
                .find(|a| a.def.key == "melee_minion")
                .unwrap();
            assert_eq!(actor.ready_tick, game.tick() + 8);
        }
    }
}
