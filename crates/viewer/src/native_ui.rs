//! Desktop implementation of the project's version-one HUD layout.
use egui::{Align2, Color32, Context, RichText, Ui, Vec2};
use egui_wgpu_backend::{RenderPass, ScreenDescriptor};
use engine_core::Hud;
use engine_render::Renderer;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::Path,
    time::{Duration, Instant},
};
use winit::{event::WindowEvent, window::Window};

#[derive(Deserialize)]
struct Layout {
    version: u32,
    panels: Vec<Panel>,
    #[serde(default)]
    defaults: HashMap<String, bool>,
    #[serde(default)]
    theme: HashMap<String, String>,
    #[serde(default)]
    messages: HashMap<String, String>,
}
#[derive(Deserialize)]
struct Panel {
    id: String,
    anchor: String,
    layout: Option<String>,
    when: Option<Condition>,
    items: Vec<Widget>,
}
#[derive(Deserialize)]
struct Condition {
    path: String,
    equals: Value,
}
#[derive(Deserialize)]
struct Widget {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    text: Option<String>,
    label: Option<String>,
    variant: Option<String>,
    action: Option<String>,
    slot: Option<String>,
    when: Option<Condition>,
    value: Option<String>,
    max: Option<Value>,
}
pub(crate) struct Action {
    pub name: String,
    pub slot: String,
}
impl Action {
    fn new(name: &str, slot: Option<&str>) -> Self {
        Self {
            name: name.to_string(),
            slot: slot.unwrap_or("quick").to_string(),
        }
    }
}
fn value<'a>(root: &'a Value, path: &str, item: Option<&'a Value>) -> Option<&'a Value> {
    let mut keys = path.split('.');
    let first = keys.next()?;
    let mut result = if first == "item" {
        item?
    } else {
        root.get(first)?
    };
    for key in keys {
        result = result.get(key)?;
    }
    Some(result)
}
fn show(when: Option<&Condition>, root: &Value) -> bool {
    when.is_none_or(|rule| value(root, &rule.path, None) == Some(&rule.equals))
}
fn interpolate(format: &str, root: &Value, item: Option<&Value>) -> String {
    let mut remaining = format;
    let mut output = String::with_capacity(format.len());
    while let Some((prefix, rest)) = remaining.split_once('{') {
        let Some((key, suffix)) = rest.split_once('}') else {
            break;
        };
        output.push_str(prefix);
        match value(root, key, item) {
            Some(Value::String(text)) => output.push_str(text),
            Some(v @ (Value::Bool(_) | Value::Number(_))) => output.push_str(&v.to_string()),
            _ => {}
        }
        remaining = suffix;
    }
    output.push_str(remaining);
    output
}
fn anchor(name: &str) -> (Align2, Vec2) {
    let a = match name {
        "top-left" => Align2::LEFT_TOP,
        "top-center" => Align2::CENTER_TOP,
        "top-right" => Align2::RIGHT_TOP,
        "center-left" => Align2::LEFT_CENTER,
        "center" => Align2::CENTER_CENTER,
        "center-right" => Align2::RIGHT_CENTER,
        "bottom-left" => Align2::LEFT_BOTTOM,
        "bottom-center" => Align2::CENTER_BOTTOM,
        _ => Align2::RIGHT_BOTTOM,
    };
    let x = match a.x() {
        egui::Align::Min => 12.,
        egui::Align::Center => 0.,
        egui::Align::Max => -12.,
    };
    let y = match a.y() {
        egui::Align::Min => 12.,
        egui::Align::Center => 0.,
        egui::Align::Max => -12.,
    };
    (a, egui::vec2(x, y))
}
fn color(hex: &str) -> Option<Color32> {
    let raw = hex.strip_prefix('#')?;
    if !raw.is_ascii() {
        return None;
    }
    let expanded = if raw.len() == 3 || raw.len() == 4 {
        raw.chars().flat_map(|ch| [ch, ch]).collect()
    } else {
        raw.to_string()
    };
    if !matches!(expanded.len(), 6 | 8) {
        return None;
    }
    let byte = |i| u8::from_str_radix(&expanded[i..i + 2], 16).ok();
    Some(Color32::from_rgba_unmultiplied(
        byte(0)?,
        byte(2)?,
        byte(4)?,
        if expanded.len() == 8 { byte(6)? } else { 255 },
    ))
}

impl Layout {
    fn flag(&self, key: &str, default: bool) -> bool {
        self.defaults.get(key).copied().unwrap_or(default)
    }
    fn tint(&self, key: &str, fallback: Color32) -> Color32 {
        self.theme
            .get(key)
            .and_then(|v| color(v))
            .unwrap_or(fallback)
    }
    fn button(
        &self,
        ui: &mut Ui,
        text: String,
        name: &str,
        slot: Option<&str>,
        actions: &mut Vec<Action>,
    ) {
        let button =
            egui::Button::new(RichText::new(text).color(self.tint("buttonText", Color32::WHITE)))
                .fill(self.tint("button", Color32::from_rgb(33, 53, 73)))
                .min_size(egui::vec2(48., 36.));
        let enabled = name != "sound" || cfg!(target_os = "macos");
        let response = ui.add_enabled(enabled, button);
        if !enabled {
            response.on_disabled_hover_text("Audio is available on macOS and web");
        } else if response.clicked() {
            actions.push(Action::new(name, slot));
        }
    }
    fn widgets(&self, ui: &mut Ui, panel: &Panel, root: &Value, actions: &mut Vec<Action>) {
        for item in &panel.items {
            if !show(item.when.as_ref(), root) {
                continue;
            }
            ui.push_id(&item.id, |ui| {
                let label = interpolate(item.label.as_deref().unwrap_or(""), root, None);
                match item.kind.as_str() {
                    "text" => {
                        let t = interpolate(item.text.as_deref().unwrap_or(""), root, None);
                        match item.variant.as_deref() {
                            Some("title") => {
                                ui.strong(t);
                            }
                            Some("muted") => {
                                ui.weak(t);
                            }
                            _ => {
                                ui.label(t);
                            }
                        }
                    }
                    "button" => self.button(
                        ui,
                        label,
                        item.action.as_deref().unwrap_or(""),
                        item.slot.as_deref(),
                        actions,
                    ),
                    "meter" => {
                        let v = item
                            .value
                            .as_ref()
                            .and_then(|p| value(root, p, None))
                            .and_then(Value::as_f64)
                            .unwrap_or(0.);
                        let max = item
                            .max
                            .as_ref()
                            .and_then(|m| match m {
                                Value::String(p) => value(root, p, None)?.as_f64(),
                                _ => m.as_f64(),
                            })
                            .filter(|n| *n > 0.)
                            .unwrap_or(1.);
                        ui.label(label);
                        ui.add(
                            egui::ProgressBar::new((v / max).clamp(0., 1.) as f32)
                                .desired_width(150.)
                                .fill(self.tint("accent", Color32::LIGHT_BLUE)),
                        );
                    }
                    "list" => {
                        ui.label(label);
                        if let Some(rows) = item
                            .value
                            .as_ref()
                            .and_then(|p| value(root, p, None))
                            .and_then(Value::as_array)
                        {
                            for row in rows {
                                ui.label(interpolate(
                                    item.text.as_deref().unwrap_or(""),
                                    root,
                                    Some(row),
                                ));
                            }
                        }
                    }
                    _ => {}
                }
            });
        }
    }
    fn keyboard_menu(&self, ui: &mut Ui, bindings: &crate::native_input::Bindings, actions: &mut Vec<Action>) {
        ui.collapsing("Controls", |ui| {
            for (index, name) in crate::native_input::ACTIONS.iter().enumerate() {
                let keys = bindings.keys(index);
                let current = keys.iter().map(|key| format!("{key:?}")).collect::<Vec<_>>().join(" / ");
                egui::ComboBox::from_label(*name)
                    .selected_text(if current.is_empty() { "Unbound" } else { &current })
                    .show_ui(ui, |ui| {
                        if ui.selectable_label(keys.is_empty(), "Unbound").clicked() {
                            actions.push(Action::new(&format!("keyboard:{name}"), Some("")));
                        }
                        for key in crate::native_input::KEYS {
                            let code = format!("{key:?}");
                            if ui.selectable_label(keys.contains(key), &code).clicked() {
                                actions.push(Action::new(&format!("keyboard:{name}"), Some(&code)));
                            }
                        }
                    });
            }
            self.button(ui, "Restore default controls".into(), "keyboard:reset", None, actions);
        });
    }
    fn panels(
        &self,
        ctx: &Context,
        root: &Value,
        hud: &Hud,
        paused: bool,
        bindings: &crate::native_input::Bindings,
        feedback: Option<&str>,
    ) -> Vec<Action> {
        let mut actions = vec![];
        let panel_color = self.tint("panel", Color32::from_rgba_unmultiplied(20, 32, 44, 232));
        let frame = egui::Frame::new()
            .fill(panel_color)
            .corner_radius(8)
            .inner_margin(8);
        let ended = matches!(hud.status.as_str(), "won" | "lost");
        let locations = [
            "top-left",
            "top-center",
            "top-right",
            "center-left",
            "center",
            "center-right",
            "bottom-left",
            "bottom-center",
            "bottom-right",
        ];
        for pos in locations {
            let builtin = match pos {
                "top-left" => self.flag("hud", false),
                "top-right" => self.flag("menu", true),
                "center" => if ended { self.flag("result", true) } else { paused && self.flag("pause", self.flag("result", true)) },
                "bottom-center" => feedback.is_some(),
                _ => false,
            };
            let visible = || {
                self.panels
                    .iter()
                    .filter(|p| p.anchor == pos && show(p.when.as_ref(), root))
            };
            if !builtin && visible().next().is_none() {
                continue;
            }
            let (corner, offset) = anchor(pos);
            egui::Area::new(egui::Id::new(("sdk-ui", pos)))
                .anchor(corner, offset)
                .movable(false)
                .show(ctx, |ui| {
                    ui.set_max_width((ctx.screen_rect().width() - 24.).min(400.).max(40.));
                    for panel in visible() {
                        ui.push_id(&panel.id, |ui| {
                            frame.show(ui, |ui| {
                                if panel.layout.as_deref() == Some("row") {
                                    ui.horizontal_wrapped(|ui| {
                                        self.widgets(ui, panel, root, &mut actions)
                                    });
                                } else {
                                    self.widgets(ui, panel, root, &mut actions);
                                }
                            });
                        });
                    }
                    if builtin {
                        frame.show(ui, |ui| match pos {
                            "top-left" => {
                                ui.strong(&hud.title);
                                ui.label(&hud.objective);
                                ui.label(format!("Score {} · Lives {}", hud.score, hud.lives));
                            }
                            "top-right" => {
                                self.button(ui, "Pause".into(), "pause", None, &mut actions)
                            }
                            "center" => {
                                ui.heading(if ended { &hud.status } else { "Paused" });
                                ui.label(&hud.message);
                                if !ended {
                                    self.keyboard_menu(ui, bindings, &mut actions);
                                    self.button(ui, "Resume".into(), "resume", None, &mut actions);
                                }
                                if ended && !hud.action_label.is_empty() {
                                    self.button(
                                        ui,
                                        hud.action_label.clone(),
                                        "interact",
                                        None,
                                        &mut actions,
                                    );
                                }
                                #[cfg(target_os = "macos")]
                                {
                                    let muted = root["player"]["muted"] == true;
                                    self.button(ui, if muted { "Sound off" } else { "Sound on" }.into(), "sound", None, &mut actions);
                                }
                                self.button(ui, "Restart".into(), "restart", None, &mut actions);
                            }
                            "bottom-center" => {
                                ui.label(feedback.unwrap_or_default());
                            }
                            _ => {}
                        });
                    }
                });
        }
        actions
    }
}

pub(crate) struct NativeUi {
    layout: Layout,
    context: Context,
    input: egui_winit::State,
    painter: RenderPass,
    pub paused: bool,
    pub muted: bool,
    best: i32,
    feedback: Option<(String, Instant)>,
}
impl NativeUi {
    pub fn load(root: &Path, window: &Window, renderer: &Renderer) -> Result<Option<Self>, String> {
        let file = match std::fs::read(root.join("ui.json")) {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(err) => return Err(err.to_string()),
        };
        let layout: Layout = serde_json::from_slice(&file).map_err(|e| format!("ui.json: {e}"))?;
        if layout.version != 1 {
            return Err(format!("Unsupported UI version {}", layout.version));
        }
        let context = Context::default();
        let mut style = (*context.style()).clone();
        style.visuals.override_text_color = Some(layout.tint("text", Color32::WHITE));
        context.set_style(style);
        let input = egui_winit::State::new(
            context.clone(),
            egui::ViewportId::ROOT,
            window,
            Some(window.scale_factor() as f32),
            window.theme(),
            Some(renderer.device.limits().max_texture_dimension_2d as usize),
        );
        Ok(Some(Self {
            layout,
            context,
            input,
            painter: RenderPass::new(&renderer.device, renderer.format(), 1),
            paused: false,
            muted: !cfg!(target_os = "macos"),
            best: 0,
            feedback: None,
        }))
    }
    pub fn event(&mut self, w: &Window, event: &WindowEvent) -> bool {
        self.input.on_window_event(w, event).consumed
    }
    pub fn feedback(&mut self, key: &str, fallback: &str, error: Option<&str>) {
        let mut message = self
            .layout
            .messages
            .get(key)
            .cloned()
            .unwrap_or_else(|| fallback.to_string());
        if let Some(error) = error {
            message.push_str(" · ");
            message.push_str(error);
        }
        self.feedback = Some((message, Instant::now() + Duration::from_secs(3)));
    }
    pub fn draw(
        &mut self,
        r: &Renderer,
        target: &wgpu::TextureView,
        window: &Window,
        hud: &Hud,
        tick: u64,
        bindings: &crate::native_input::Bindings,
        actions: &mut Vec<Action>,
    ) -> Result<(), String> {
        self.best = self.best.max(hud.score);
        let data = json!({"tick":tick,"hud":hud,"player":{"paused":self.paused,"muted":self.muted,"best":self.best}});
        let feedback = self
            .feedback
            .as_ref()
            .filter(|(_, expires)| *expires > Instant::now())
            .map(|(text, _)| text.as_str());
        let raw = self.input.take_egui_input(window);
        let output = self.context.run(raw, |ctx| {
            *actions = self.layout.panels(ctx, &data, hud, self.paused, bindings, feedback);
        });
        self.input
            .handle_platform_output(window, output.platform_output);
        let meshes = self
            .context
            .tessellate(output.shapes, output.pixels_per_point);
        let size = window.inner_size();
        let screen = ScreenDescriptor {
            physical_width: size.width,
            physical_height: size.height,
            scale_factor: output.pixels_per_point,
        };
        self.painter
            .add_textures(&r.device, &r.queue, &output.textures_delta)
            .map_err(|e| e.to_string())?;
        self.painter
            .update_buffers(&r.device, &r.queue, &meshes, &screen);
        let mut encoder = r.device.create_command_encoder(&Default::default());
        self.painter
            .execute(&mut encoder, target, &meshes, &screen, None)
            .map_err(|e| e.to_string())?;
        r.queue.submit(Some(encoder.finish()));
        self.painter
            .remove_textures(output.textures_delta)
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn relay_layout_and_bindings() {
        let layout: Layout =
            serde_json::from_str(include_str!("../../../examples/relay/ui.json")).unwrap();
        let data =
            json!({"hud":{"values":{"count":2},"status":"playing"},"player":{"paused":false}});
        assert_eq!(
            interpolate(
                "Count {hud.values.count}, {item.name}",
                &data,
                Some(&json!({"name":"lamp"}))
            ),
            "Count 2, lamp"
        );
        assert_eq!(interpolate("{hud.values.missing}", &data, None), "");
        let radio = layout.panels.iter().find(|p| p.id == "radio").unwrap();
        assert!(show(radio.when.as_ref(), &data));
        assert!(!show(radio.when.as_ref(), &json!({"hud":{"status":"won"}})));
        assert_eq!(
            color("#abc8"),
            Some(Color32::from_rgba_unmultiplied(170, 187, 204, 136))
        );
    }
    #[test]
    fn desktop_widgets_accept_pointer_and_keyboard() {
        let layout: Layout = serde_json::from_value(json!({
            "version":1,"defaults":{"menu":false,"result":false},
            "panels":[{"id":"menu","anchor":"top-left","layout":"row","items":[
                {"id":"scan","type":"button","label":"Scan","action":"command:scan"},
                {"id":"store","type":"button","label":"Save","action":"save","slot":"mission"}
            ]}]
        }))
        .unwrap();
        let context = Context::default();
        let data = json!({"hud":{"status":"playing"},"player":{"paused":false}});
        let hud = Hud::default();
        let mut time = 0.;
        let mut input = |events| {
            time += 1. / 60.;
            let raw = egui::RawInput {
                screen_rect: Some(egui::Rect::from_min_size(
                    egui::Pos2::ZERO,
                    egui::vec2(800., 600.),
                )),
                time: Some(time),
                events,
                focused: true,
                ..Default::default()
            };
            let mut actions = Vec::new();
            let _ = context.run(raw, |ctx| {
                actions = layout.panels(ctx, &data, &hud, false, &Default::default(), None)
            });
            actions
        };
        input(vec![]);
        input(vec![]);
        let pos = egui::pos2(45., 35.);
        let pointer = |pressed| egui::Event::PointerButton {
            pos,
            button: egui::PointerButton::Primary,
            pressed,
            modifiers: Default::default(),
        };
        input(vec![egui::Event::PointerMoved(pos), pointer(true)]);
        let clicks = input(vec![pointer(false)]);
        assert_eq!(
            clicks.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(),
            ["command:scan"]
        );
        let key = |key, pressed| egui::Event::Key {
            key,
            physical_key: None,
            pressed,
            repeat: false,
            modifiers: Default::default(),
        };
        let mut activated = Vec::new();
        // Tab moves through native focusable controls, including the area itself.
        for _ in 0..6 {
            input(vec![key(egui::Key::Tab, true)]);
            input(vec![key(egui::Key::Tab, false)]);
            activated.extend(input(vec![key(egui::Key::Enter, true)]));
            activated.extend(input(vec![key(egui::Key::Enter, false)]));
            if activated.iter().any(|a| a.name == "save") {
                break;
            }
        }
        assert!(activated
            .iter()
            .any(|a| a.name == "save" && a.slot == "mission"));
    }
}
