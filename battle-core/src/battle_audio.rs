//! Sound cues consume the same committed action as the model.
use crate::{ActionOrigin, Battle, Fact, Id, Point};
impl ActionOrigin {
    pub fn audio_cue(self, phase: &str) -> Option<&'static str> {
        crate::audio_layers::cue(self, phase)
    }
}
impl Battle {
    pub(crate) fn action_phase(
        &mut self,
        source: ActionOrigin,
        phase: &'static str,
        point: Point,
        target: Option<Id>,
    ) {
        self.emit(Fact::ActionPhase {
            source,
            phase,
            position: point,
            target,
        });
    }
    pub(crate) fn unit_phase(&mut self, id: Id, phase: &'static str, target: Option<Id>) {
        if let Some(a) = self.actors.get(&id) {
            let pos = target
                .and_then(|t| self.actors.get(&t))
                .map_or(a.pos, |t| t.pos);
            self.action_phase(a.action_origin(), phase, pos, target);
        }
    }
}
