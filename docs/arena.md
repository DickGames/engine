# Arena protocol 2

Use one engine_core::arena::Session per match seat. Supply a WebSocket transport from your platform. The adapter has no networking dependency and works with a headless HostedScene.

1. Connect to the host-provided endpoint. Pass the current ticket to Session::open and send its JSON value.
2. Decode incoming JSON and call receive. Forward the returned resend frames in order. Apply view through the game's projection inside HostedScene::step_fixed. Treat result as terminal.
3. Submit game commands with input and send the returned frame. Wait for the initial server acknowledgement before input. Keep the same Session across reconnects. Detach previous socket callbacks before opening a replacement.
4. The host handles lobby admission, ticket refresh, disconnect policy and persistence across process restarts. Only unacknowledged commands in the current session can be replayed automatically.

The [native table example](../crates/core/examples/arena_table.rs) reads context and socket frames from stdin. Its stdout is reserved for outgoing JSON. Connect it using the [Arena browser acceptance harness](https://github.com/DickGames/arena/tree/main/examples/tabletop). A Rust seat plays against a real browser seat on the same tic-tac-toe release. The separate arena_replay example checks smooth position updates in a recorded beacon match.

Run locally with stable Rust.

```sh
cargo test --locked -p engine-core --no-default-features --lib arena
cargo build --locked -p engine-core --no-default-features --example arena_table
```
