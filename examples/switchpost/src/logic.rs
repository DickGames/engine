//! Two engineers carry interchangeable lenses between the observatory stations.
use engine_core::{Camera, Contact, GameLogic, Input, NavAgent, NavProfile, NavStatus, World, DT};

const IDS: [&str; 2] = ["ada", "lev"];
const NAMES: [&str; 2] = ["Ада", "Лев"];
const PADS: [&str; 2] = ["west-pad", "east-pad"];
const PLACES: [&str; 2] = ["Янтарь", "Лазурь"];

struct Engineer {
    agent: NavAgent,
    delivered: usize,
    destination: Option<usize>,
    greet: u32,
}
impl Default for Engineer {
    fn default() -> Self {
        Self {
            agent: NavAgent::new(
                NavProfile {
                    radius: 0.24,
                    height: 1.42,
                    ..Default::default()
                },
                0.,
            ),
            delivered: 0,
            destination: None,
            greet: 0,
        }
    }
}
impl Engineer {
    fn order(&self, index: usize) -> usize {
        (1 + index + self.delivered) % 2
    }
}
#[derive(Default)]
pub struct Observatory {
    crew: [Engineer; 2],
    selected: usize,
    closed: bool,
    portrait: bool,
    camera: Camera,
    next_key: u64,
}
impl Observatory {
    fn display(&self, w: &mut World) {
        let assignments: Vec<_> = self
            .crew
            .iter()
            .enumerate()
            .map(|(i, e)| {
                let place = if e.delivered == 2 {
                    "готово"
                } else {
                    PLACES[e.order(i)]
                };
                format!("{} — {}", NAMES[i], place)
            })
            .collect();
        w.hud
            .values
            .insert("orders".into(), assignments.join("   ·   ").into());
        w.hud.values.insert("closed".into(), self.closed.into());
        w.hud
            .values
            .insert("selected".into(), IDS[self.selected].into());
        let gate = if self.closed {
            "закрыта"
        } else {
            "открыта"
        };
        w.hud.message = format!(
            "Выбран: {} · Заслонка {} · Доставлено {}/4 · Запас {}",
            NAMES[self.selected], gate, w.hud.score, w.hud.lives
        );
    }
    fn dispatch(&mut self, w: &World, dest: usize) {
        let e = &mut self.crew[self.selected];
        if e.delivered == 2 {
            return;
        }
        if let Some(mut goal) = w.position(PADS[dest]) {
            goal[1] = 0.;
            goal[2] += if self.selected == 0 { -0.5 } else { 0.5 };
            e.agent.set_target(goal);
            e.destination = Some(dest);
            e.greet = 0;
        }
    }
    fn command(&mut self, w: &mut World, action: &str) {
        match action {
            "ada" => self.selected = 0,
            "lev" => self.selected = 1,
            "east" => self.dispatch(w, 1),
            "west" => self.dispatch(w, 0),
            "camera" => self.portrait = !self.portrait,
            "gate" => {
                if !self.closed
                    && IDS
                        .iter()
                        .filter_map(|id| w.position(id))
                        .any(|p| p[0].abs() < 0.50 && p[2].abs() < 1.25)
                {
                    w.hud.message = "Проход занят. Дождитесь выхода инженера.".into();
                    return;
                }
                self.closed = !self.closed;
                w.navigation_mut()
                    .expect("authored navigation surface")
                    .set_obstacle_enabled("gate", self.closed);
                w.set_position("shutter", [0., if self.closed { 0.59 } else { -3. }, 0.]);
                w.set_visible("shutter", self.closed);
            }
            _ => return,
        }
        self.display(w);
    }
}
impl GameLogic for Observatory {
    fn start(&mut self, w: &mut World) {
        self.camera = w.camera.clone();
        self.display(w);
    }
    fn fixed_update(&mut self, w: &mut World, input: Input, _: &[Contact]) {
        if w.hud.status != "playing" {
            return;
        }
        for action in w.ui_actions().to_vec() {
            self.command(w, &action);
        }
        if w.tick >= self.next_key {
            let action = if input.x < -0.4 {
                "west"
            } else if input.x > 0.4 {
                "east"
            } else if input.z < -0.4 {
                "ada"
            } else if input.z > 0.4 {
                "lev"
            } else if input.interact {
                "gate"
            } else {
                ""
            };
            if !action.is_empty() {
                self.command(w, action);
                self.next_key = w.tick + 12;
            }
        }
        let mut refresh = false;
        for (i, id) in IDS.into_iter().enumerate() {
            let e = &mut self.crew[i];
            let before = w.position(id).unwrap();
            let status = e.agent.advance(w, id, 2.2, DT);
            let after = w.position(id).unwrap();
            let (dx, dz) = (after[0] - before[0], after[2] - before[2]);
            let mut pose = "idle";
            if dx * dx + dz * dz > 0.000001 {
                let angle = dx.atan2(dz) * 0.5;
                w.set_rotation(id, [0., angle.sin(), 0., angle.cos()]);
                pose = "walk";
            }
            if status == NavStatus::Arrived {
                if let Some(dest) = e.destination.take() {
                    e.agent.stop();
                    if dest == e.order(i) {
                        e.delivered += 1;
                        w.hud.score += 1;
                        e.greet = 64;
                    } else {
                        w.hud.lives -= 1;
                    }
                    refresh = true;
                }
            }
            if e.greet > 0 {
                e.greet -= 1;
                pose = "wave";
            }
            w.set_animation_state(id, pose)
                .expect("authored engineer state");
            let key = if i == 0 { "adaReplans" } else { "levReplans" };
            if w.hud.values.get(key).and_then(|v| v.as_u64()) != Some(e.agent.replans()) {
                w.hud.values.insert(key.into(), e.agent.replans().into());
            }
        }
        if self.portrait {
            w.follow_camera(IDS[self.selected], [1.5, 1.75, 3.5], [0., 0.7, 0.]);
            w.camera.ortho_height = Some(2.8);
            w.camera.ortho_min_width = Some(2.5);
        } else {
            w.camera.clone_from(&self.camera);
        }
        if refresh {
            if w.hud.score == 4 {
                w.hud.status = "won".into();
            } else if w.hud.lives <= 0 {
                w.hud.status = "lost".into();
            }
            self.display(w);
        }
    }
}
