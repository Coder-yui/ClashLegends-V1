//! A collision can trigger an independent area, or await one recipient's
//! defense. Only the latter may emit a defended or successful contact.
use crate::{
    targeting::{AttackFilter, Body, Perception},
    vitals::{Change, Impacts},
    Battle, Fact, Id, Layer, Point, Projectile,
};

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ContactPath {
    Homing,
    First,
    Pierce,
    Return,
    Ground,
}
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProjectileTrigger {
    /// This recipient passed defense, even if its HP shield absorbed everything.
    Recipient,
    /// Collision created an area. The interceptor may block its own share.
    FirstContact,
}
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Defense {
    Dodge,
    Shield,
}

/// A swept collision is provisional until its own change reaches the defense gate.
/// Keep it paired with that change even for many pellets against one target.
pub(crate) struct Contact {
    pub(crate) scatter: Option<Id>,
    pub(super) path: ContactPath,
    pub(super) attack: crate::AttackContext,
    pub(super) direction: Option<Point>,
    pub(crate) filter: AttackFilter,
    pub(super) splash: Option<(Point, f64, bool)>,
    pub(super) volley: bool,
    pub(super) position: Point,
    pub(super) source_kind: &'static str,
    pub(super) projectile: Id,
    pub(super) target: Id,
}

/// Information that must survive the shooter, including for an area
/// created only after a recipient has admitted the primary hit.
#[derive(Clone, Copy)]
pub(crate) struct ContactSource {
    pub filter: AttackFilter,
    pub kind: &'static str,
    pub form: bool,
}

impl From<&crate::Actor> for ContactSource {
    fn from(actor: &crate::Actor) -> Self {
        Self {
            filter: AttackFilter::from(actor),
            kind: actor.base_kind(),
            form: actor.card_state.forms.changed,
        }
    }
}

impl Contact {
    pub(crate) fn source(&self) -> ContactSource {
        ContactSource {
            filter: self.filter,
            kind: self.source_kind,
            form: self.attack.form,
        }
    }

    pub(crate) fn defended(self, battle: &mut Battle, defense: Defense) {
        battle.emit(Fact::ProjectileDefended {
            projectile: self.projectile,
            target: self.target,
            form: self.attack.form,
            position: self.position,
            path: self.path,
            defense,
        });
    }
    pub(crate) fn resolve(self, battle: &mut Battle) {
        if !battle.actors.get(&self.target).is_some_and(|a| a.hp > 0) {
            if self.path == ContactPath::Homing {
                battle.emit(Fact::ProjectileLost(self.projectile));
            }
            return;
        }
        let Self {
            path,
            scatter: _,
            attack,
            direction,
            filter,
            splash,
            volley,
            position,
            source_kind,
            projectile,
            target,
        } = self;
        let team = filter.team;
        if let Some((center, _, _)) = splash {
            battle.projectile_blast(source_kind, projectile, team, center);
        }
        battle.emit(Fact::ProjectileHit {
            trigger: ProjectileTrigger::Recipient,
            action: None,
            path,
            attack,
            direction,
            team,
            splash,
            volley,
            position,
            source_kind,
            projectile,
            target,
        });
    }
}

pub(super) struct Touch {
    pub body: Body,
    pub position: Point,
    pub path: ContactPath,
}

impl Touch {
    pub(super) fn submit(
        self,
        shot: &Projectile,
        filter: AttackFilter,
        direction: Option<Point>,
        view: &Perception,
        changes: &mut Impacts,
        events: &mut Vec<Fact>,
    ) {
        use crate::classic::attack::AttackArea;
        let Self {
            body,
            position,
            path,
        } = self;
        let area = shot.on_hit.area();
        if let Some(AttackArea::FirstContact(radius)) = area {
            // The interceptor fixes the point, but does not own the blast.
            events.push(Fact::ProjectileHit {
                trigger: ProjectileTrigger::FirstContact,
                action: (!shot.cast_action.is_empty()).then_some(shot.cast_action),
                path,
                attack: shot.attack_context,
                direction: None,
                team: shot.team,
                splash: Some((position, radius, body.layer == Layer::Air)),
                volley: true,
                position,
                source_kind: shot.source_kind,
                projectile: shot.id,
                target: body.id,
            });
            let circle = crate::Shape::Circle { radius };
            view.nearby(position, radius, |victim| {
                if filter.accepts(victim)
                    && circle.hits(victim.pos - position, shot.release_facing, victim.radius)
                {
                    changes.push(Change::strike(
                        shot.owner,
                        victim.id,
                        shot.damage,
                        shot.on_hit.strike_type(),
                    ));
                }
            });
            return;
        }
        let splash = match area {
            // A dependent splash is centered on the body, not on its hull.
            Some(AttackArea::AppliedSplash(radius)) => {
                Some((body.pos, radius, body.layer == Layer::Air))
            }
            _ => None,
        };
        changes.projectile(
            Change::attack(shot.owner, body.id, shot.damage, shot.on_hit),
            Contact {
                scatter: None,
                path,
                attack: shot.attack_context,
                direction,
                filter,
                splash,
                volley: shot.volley.is_some(),
                position,
                source_kind: shot.source_kind,
                projectile: shot.id,
                target: body.id,
            },
        );
    }
}
