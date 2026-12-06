//! Window input, game-specific defaults and platform output for the shared HUD.
use egui::{Context, Ui};
use engine_core::Hud;
use engine_render::Renderer;
use engine_ui::{Action, Layout, Painter};
use serde_json::{json, Value};
use std::{
    path::Path,
    time::{Duration, Instant},
};
use winit::{event::WindowEvent, window::Window};
struct Desktop<'a>(&'a Layout);
impl std::ops::Deref for Desktop<'_> {
    type Target = Layout;
    fn deref(&self) -> &Layout {
        self.0
    }
}
impl Desktop<'_> {
    fn keyboard_menu(
        &self,
        ui: &mut Ui,
        bindings: &crate::native_input::Bindings,
        actions: &mut Vec<Action>,
    ) {
        ui.collapsing("Controls", |ui| {
            for (index, name) in crate::native_input::ACTIONS.iter().enumerate() {
                let keys = bindings.keys(index);
                let current = keys
                    .iter()
                    .map(|key| format!("{key:?}"))
                    .collect::<Vec<_>>()
                    .join(" / ");
                egui::ComboBox::from_label(*name)
                    .selected_text(if current.is_empty() {
                        "Unbound"
                    } else {
                        &current
                    })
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
            self.button(
                ui,
                "Restore default controls".into(),
                "keyboard:reset",
                None,
                actions,
            );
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
        let ended = matches!(hud.status.as_str(), "won" | "lost");
        self.show_with(
            ctx,
            root,
            |pos| match pos {
                "top-left" => self.flag("hud", false),
                "top-right" => self.flag("menu", true),
                "center" => {
                    if ended {
                        self.flag("result", true)
                    } else {
                        paused && self.flag("pause", self.flag("result", true))
                    }
                }
                "bottom-center" => feedback.is_some(),
                _ => false,
            },
            |pos, ui, actions| match pos {
                "top-left" => {
                    ui.strong(&hud.title);
                    ui.label(&hud.objective);
                    ui.label(format!("Score {} · Lives {}", hud.score, hud.lives));
                }
                "top-right" => self.button(ui, "Pause".into(), "pause", None, actions),
                "center" => {
                    ui.heading(if ended { &hud.status } else { "Paused" });
                    ui.label(&hud.message);
                    if !ended {
                        self.keyboard_menu(ui, bindings, actions);
                        self.button(ui, "Resume".into(), "resume", None, actions);
                    }
                    if ended && !hud.action_label.is_empty() {
                        self.button(ui, hud.action_label.clone(), "interact", None, actions);
                    }
                    #[cfg(target_os = "macos")]
                    {
                        let muted = root["player"]["muted"] == true;
                        self.button(
                            ui,
                            if muted { "Sound off" } else { "Sound on" }.into(),
                            "sound",
                            None,
                            actions,
                        );
                    }
                    self.button(ui, "Restart".into(), "restart", None, actions);
                }
                "bottom-center" => {
                    ui.label(feedback.unwrap_or_default());
                }
                _ => {}
            },
        )
    }
}
pub(crate) struct NativeUi {
    layout: Layout,
    context: Context,
    input: egui_winit::State,
    painter: Painter,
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
        let mut layout = Layout::parse(&file)?;
        if !cfg!(target_os = "macos") {
            layout.set_disabled("sound", Some("Audio is available on macOS and web"));
        }
        let context = Context::default();
        layout.configure(&context);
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
            painter: Painter::new(&renderer.device, renderer.format()),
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
            .message(key)
            .map(str::to_owned)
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
            *actions =
                Desktop(&self.layout).panels(ctx, &data, hud, self.paused, bindings, feedback);
        });
        let size = window.inner_size();
        let platform = self.painter.paint(
            &self.context,
            output,
            &r.device,
            &r.queue,
            target,
            [size.width, size.height],
        )?;
        self.input.handle_platform_output(window, platform);
        Ok(())
    }
}
