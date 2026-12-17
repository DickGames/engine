//! Standalone wasm32 ABI: no imports, plain `extern "C"` exports, linear memory.
use super::{Game, PALETTE};
use std::cell::{Cell, RefCell};

const LOAD_CAP: usize = 65536;

thread_local! {
    static GAME: RefCell<Option<Game>> = const { RefCell::new(None) };
    static SPRITES: Cell<u32> = const { Cell::new(0) };
    static SAVE: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static LOAD: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn init(mode: u32) {
    GAME.with(|g| *g.borrow_mut() = Some(Game::new(mode)));
    SPRITES.set(0);
}

#[no_mangle]
pub extern "C" fn input(action: u32) -> u32 {
    GAME.with(|g| {
        g.borrow_mut()
            .as_mut()
            .map(|game| u32::from(game.input(action)))
            .unwrap_or(0)
    })
}

#[no_mangle]
pub extern "C" fn tick() {
    GAME.with(|g| {
        if let Some(game) = g.borrow_mut().as_mut() {
            game.tick();
        }
    });
}

/// Pointer into the game frame buffer; valid until the next `render`.
#[no_mangle]
pub extern "C" fn render() -> *const f32 {
    GAME.with(|g| {
        let mut slot = g.borrow_mut();
        let Some(game) = slot.as_mut() else {
            SPRITES.set(0);
            return std::ptr::null();
        };
        let data = game.frame();
        SPRITES.set((data.len() / 9) as u32);
        data.as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn count() -> u32 {
    SPRITES.get()
}

#[no_mangle]
pub extern "C" fn palette() -> *const u8 {
    PALETTE.as_ptr().cast()
}

#[no_mangle]
pub extern "C" fn hash() -> u32 {
    GAME.with(|g| g.borrow().as_ref().map(Game::hash).unwrap_or(0))
}

#[no_mangle]
pub extern "C" fn mode() -> u32 {
    GAME.with(|g| g.borrow().as_ref().map(Game::mode).unwrap_or(0))
}

#[no_mangle]
pub extern "C" fn sound() -> u32 {
    GAME.with(|g| g.borrow_mut().as_mut().map(Game::sound).unwrap_or(0))
}

#[no_mangle]
pub extern "C" fn save() -> *const u8 {
    let bytes = GAME.with(|g| g.borrow().as_ref().map(Game::save).unwrap_or_default());
    SAVE.with(|s| {
        let mut buf = s.borrow_mut();
        *buf = bytes;
        buf.as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn save_len() -> u32 {
    SAVE.with(|s| s.borrow().len() as u32)
}

#[no_mangle]
pub extern "C" fn load_ptr() -> *mut u8 {
    LOAD.with(|l| {
        let mut buf = l.borrow_mut();
        if buf.len() < LOAD_CAP {
            buf.resize(LOAD_CAP, 0);
        }
        buf.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn load(len: u32) -> u32 {
    GAME.with(|g| {
        LOAD.with(|l| {
            let buf = l.borrow();
            let n = len as usize;
            if n > buf.len() {
                return 0;
            }
            g.borrow_mut()
                .as_mut()
                .map(|game| u32::from(game.load(&buf[..n])))
                .unwrap_or(0)
        })
    })
}

#[no_mangle]
pub extern "C" fn action_at(x: f32, y: f32) -> i32 {
    GAME.with(|g| {
        g.borrow()
            .as_ref()
            .and_then(|game| game.action_at(x, y))
            .map_or(-1, |v| v as i32)
    })
}
