#[path = "../crates/gameplay/src/convoy.rs"]
mod convoy;

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    assert!(convoy::valid(convoy::INITIAL));
    let mut args = std::env::args().skip(1).map(|v| v.parse::<i32>().unwrap());
    let mut state = std::array::from_fn(|_| args.next().unwrap());
    if !convoy::valid(state) {
        std::process::exit(2)
    }
    while let Some(a) = args.next() {
        state = convoy::step(state, a, args.next().unwrap()).unwrap();
        println!("{state:?}");
    }
}
#[cfg(target_arch = "wasm32")]
mod web {
    use super::convoy;
    use std::cell::Cell;
    thread_local! {static STATE:Cell<[i32;9]>=const{Cell::new(convoy::INITIAL)};}
    #[no_mangle]
    pub extern "C" fn restore(
        v: i32,
        t: i32,
        p: i32,
        s: i32,
        n: i32,
        e: i32,
        h: i32,
        d: i32,
        w: i32,
    ) -> bool {
        let state = [v, t, p, s, n, e, h, d, w];
        if !convoy::valid(state) {
            return false;
        }
        STATE.set(state);
        true
    }
    #[no_mangle]
    pub extern "C" fn get(i: usize) -> i32 {
        STATE.get()[i]
    }
    #[no_mangle]
    pub extern "C" fn tick(a: i32, b: i32) -> bool {
        let Ok(state) = convoy::step(STATE.get(), a, b) else {
            return false;
        };
        STATE.set(state);
        true
    }
}
