# Arena protocol 1

Use one multiplayer_client::Session per match seat. Supply a WebSocket transport from your platform. The adapter has no networking dependency and works with a headless HostedScene.

Enable the `arena-protobuf` Cargo feature for networked games. Offer `multiplayer_client::PROTOBUF_PROTOCOLS` when opening the socket. If the server selects `arena.protobuf.v1`, create one mutable `multiplayer_client::wire::Codec::default()` for this socket. Encode authentication with `codec.encode`. Pass every binary message to `codec.decode` in arrival order. Consume the initial `schema` message in the transport and forward subsequent session frames to `Session::receive`. The codec remembers the release schema, match ID and round fields. Discard it on reconnect, retaining the seat session. Verify the match and pinned release in the schema frame before accepting game data. First-party games offer only the binary protocol. Reject an empty or unrequested selection. Arena developers may explicitly select `arena.json.v1` for text frames. Repeat negotiation on reconnect. The session consumes the same values for both formats.

1. Connect to the host-provided endpoint. Pass the current ticket to Session::open and send the resulting frame.
2. Decode incoming frames and call receive. Forward the returned resend frames in order. Apply view through the game's projection inside HostedScene::step_fixed. Treat result as terminal.
3. Submit game commands with input and send the returned frame. Wait for the initial server acknowledgement before input. Keep the same Session across reconnects. Detach previous socket callbacks before opening a replacement.
4. The host handles lobby admission, ticket refresh, disconnect policy and persistence across process restarts. Only unacknowledged commands in the current session can be replayed automatically.

The [native table example](https://github.com/mauri-labs/multiplayer-sdk/blob/main/clients/rust/examples/arena_table.rs) reads context and socket frames from stdin. Its stdout is reserved for outgoing JSON over the local pipe. The socket bridge handles network encoding. Connect it using the [Arena browser acceptance harness](https://github.com/mauri-labs/arena/tree/main/examples/tabletop). A Rust seat plays against a real browser seat on the same tic-tac-toe release. The separate arena_replay example checks smooth position updates in a recorded beacon match.

Run locally with stable Rust.

```sh
cd ../multiplayer-sdk/clients/rust
cargo test --locked --all-features --all-targets
cargo build --example arena_table
```
