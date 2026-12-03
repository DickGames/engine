//! Complete reference games. This crate is an optional consumer of the public SDK.
#[path = "../../../examples/arcade/src/logic.rs"]
mod arcade;
#[path = "../../../examples/puzzle/src/logic.rs"]
mod puzzle;
pub use arcade::Arcade;
pub use puzzle::Puzzle;
