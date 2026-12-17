//! Native winit host for island-demo (320×240 virtual, letterboxed).

use mauri_2d::gpu;
mod tone;

use island_demo::Game;
use mauri_2d::FixedClock;
use std::{
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
use winit::{
    application::ApplicationHandler,
    event::{ElementState, MouseButton, WindowEvent},
    event_loop::{ActiveEventLoop, ControlFlow, EventLoop},
    keyboard::{KeyCode, PhysicalKey},
    window::{Fullscreen, Window, WindowId},
};

const VW: f32 = 320.;
const VH: f32 = 240.;
fn save_path() -> Option<PathBuf> {
    std::env::var_os("MAURI_SAVE").map(PathBuf::from)
}

fn persist(game: &Game) {
    if let Some(path) = save_path() {
        let _ = std::fs::write(path, game.save());
    }
}

fn load_game(game: &mut Game) {
    if let Some(path) = save_path() {
        if let Ok(bytes) = std::fs::read(path) {
            let _ = game.load(&bytes);
        }
    }
}

fn letterbox(win_w: u32, win_h: u32) -> (f32, f32, f32) {
    let sw = win_w as f32 / VW;
    let sh = win_h as f32 / VH;
    let scale = sw.min(sh);
    let ox = (win_w as f32 - VW * scale) * 0.5;
    let oy = (win_h as f32 - VH * scale) * 0.5;
    (scale, ox, oy)
}

fn to_virtual(win_w: u32, win_h: u32, px: f32, py: f32) -> Option<(f32, f32)> {
    let (scale, ox, oy) = letterbox(win_w, win_h);
    let vx = (px - ox) / scale;
    let vy = (py - oy) / scale;
    if vx >= 0. && vy >= 0. && vx < VW && vy < VH {
        Some((vx, vy))
    } else {
        None
    }
}

struct App {
    check: bool,
    game: Game,
    window: Option<Arc<Window>>,
    renderer: Option<gpu::Renderer>,
    win_w: u32,
    win_h: u32,
    focused: bool,
    fullscreen: bool,
    dirty: bool,
    clock: FixedClock,
    last_tick: Instant,
    check_done: bool,
    cursor: Option<(f32, f32)>,
}

impl App {
    fn new(check: bool) -> Self {
        let mut game = Game::new(0);
        if !check {
            load_game(&mut game);
        }
        Self {
            check,
            game,
            window: None,
            renderer: None,
            win_w: 640,
            win_h: 480,
            focused: true,
            fullscreen: false,
            dirty: true,
            clock: FixedClock::new(),
            last_tick: Instant::now(),
            check_done: false,
            cursor: None,
        }
    }

    fn drain_sound(&mut self) {
        tone::play(self.game.sound());
    }

    fn dispatch(&mut self, action: u32) {
        let old_mode = self.game.mode();
        if self.game.input(action) {
            if old_mode != self.game.mode() {
                self.last_tick = Instant::now();
                self.clock.reset();
            }
            self.dirty = true;
            persist(&self.game);
        }
        self.drain_sound();
        if let Some(w) = &self.window {
            w.request_redraw();
        }
    }

    fn pointer_action(&mut self, px: f32, py: f32) {
        let Some((vx, vy)) = to_virtual(self.win_w, self.win_h, px, py) else {
            return;
        };
        if let Some(action) = self.game.action_at(vx, vy) {
            self.dispatch(action);
        }
    }

    fn paint(&mut self) {
        let Some(renderer) = self.renderer.as_mut() else {
            return;
        };
        let frame = self.game.frame();
        if let Err(e) = renderer.draw(frame) {
            if self.check {
                panic!("Render failed: {e}");
            }
            eprintln!("Render failed: {e}");
            self.dirty = true;
            return;
        }
        self.dirty = false;
    }
}

impl ApplicationHandler for App {
    fn resumed(&mut self, el: &ActiveEventLoop) {
        if self.window.is_some() {
            return;
        }
        let window = Arc::new(
            el.create_window(
                Window::default_attributes()
                    .with_title("Island Demo")
                    .with_inner_size(winit::dpi::LogicalSize::new(640u32, 480u32)),
            )
            .expect("window"),
        );
        let size = window.inner_size();
        self.win_w = size.width.max(1);
        self.win_h = size.height.max(1);
        let mut renderer = pollster::block_on(gpu::Renderer::new(
            Arc::clone(&window),
            [VW as u32, VH as u32],
            [16, 1],
            island_demo::PALETTE.as_flattened(),
        ))
        .expect("renderer");
        renderer.resize(self.win_w, self.win_h);
        self.window = Some(window);
        self.renderer = Some(renderer);
        self.dirty = true;
        self.window.as_ref().unwrap().request_redraw();
    }

    fn window_event(&mut self, el: &ActiveEventLoop, _: WindowId, event: WindowEvent) {
        match event {
            WindowEvent::CloseRequested => {
                persist(&self.game);
                el.exit();
            }
            WindowEvent::Resized(size) if size.width > 0 && size.height > 0 => {
                self.win_w = size.width;
                self.win_h = size.height;
                if let Some(r) = self.renderer.as_mut() {
                    r.resize(size.width, size.height);
                }
                self.dirty = true;
                if let Some(w) = &self.window {
                    w.request_redraw();
                }
            }
            WindowEvent::Focused(focused) => {
                self.focused = focused;
                if !focused {
                    self.clock.reset();
                    self.last_tick = Instant::now();
                } else {
                    self.last_tick = Instant::now();
                }
            }
            WindowEvent::KeyboardInput { event, .. } => {
                if !self.focused || event.state != ElementState::Pressed || event.repeat {
                    return;
                }
                let PhysicalKey::Code(code) = event.physical_key else {
                    return;
                };
                match code {
                    KeyCode::Space | KeyCode::Enter => self.dispatch(64),
                    KeyCode::Escape => self.dispatch(65),
                    KeyCode::KeyR => self.dispatch(66),
                    KeyCode::Tab => self.dispatch(67),
                    KeyCode::KeyF => {
                        self.fullscreen = !self.fullscreen;
                        if let Some(w) = &self.window {
                            if self.fullscreen {
                                w.set_fullscreen(Some(Fullscreen::Borderless(None)));
                            } else {
                                w.set_fullscreen(None);
                            }
                        }
                    }
                    _ => {}
                }
            }
            WindowEvent::MouseInput {
                state: ElementState::Pressed,
                button: MouseButton::Left,
                ..
            } if self.focused => {
                if let Some((x, y)) = self.cursor {
                    self.pointer_action(x, y);
                }
            }
            WindowEvent::CursorMoved { position, .. } => {
                self.cursor = Some((position.x as f32, position.y as f32));
            }
            WindowEvent::RedrawRequested => {
                if self.check && !self.check_done {
                    self.paint();
                    assert_eq!(self.game.hash(), 2873752171);
                    for action in [57, 41, 64] {
                        assert!(self.game.input(action));
                    }
                    self.paint();
                    let save = self.game.save();
                    let saved = self.game.hash();
                    assert!(self.game.input(67) && self.game.input(64));
                    for _ in 0..60 {
                        self.game.tick();
                    }
                    self.paint();
                    let flight = self.game.hash();
                    assert!(self.game.load(&save));
                    assert_eq!(self.game.hash(), saved);
                    self.paint();
                    println!("wgpu mission {saved} flight {flight} resume OK");
                    self.check_done = true;
                    el.exit();
                    return;
                }
                if self.focused && (self.dirty || self.game.mode() == 1) {
                    self.paint();
                }
            }
            _ => {}
        }
    }

    fn about_to_wait(&mut self, el: &ActiveEventLoop) {
        let Some(window) = self.window.clone() else {
            return;
        };
        if self.check {
            window.request_redraw();
            el.set_control_flow(ControlFlow::Poll);
            return;
        }
        if !self.focused {
            el.set_control_flow(ControlFlow::Wait);
            return;
        }
        if self.game.mode() == 1 {
            let now = Instant::now();
            let dt = now.duration_since(self.last_tick);
            self.last_tick = now;
            let steps = self.clock.advance(dt.as_secs_f64());
            for _ in 0..steps {
                self.game.tick();
                self.drain_sound();
            }
            if steps > 0 {
                self.dirty = true;
            }
            if self.dirty {
                window.request_redraw();
            }
            el.set_control_flow(ControlFlow::WaitUntil(
                now + Duration::from_nanos(16_666_667),
            ));
        } else if self.dirty {
            window.request_redraw();
            el.set_control_flow(ControlFlow::Wait);
        } else {
            el.set_control_flow(ControlFlow::Wait);
        }
    }
}

fn main() {
    let check = std::env::args().any(|a| a == "--check");
    let el = EventLoop::new().expect("event loop");
    let mut app = App::new(check);
    el.run_app(&mut app).expect("run");
}
