# Orbit Breaker reference project for Godot 4

This independent Godot port uses the board data from `examples/arcade/scene.json`. The matching file in this directory is included in the export so the project can run on its own. Refresh it from the SDK example after a geometry or camera change. Both engines run physics at 60 Hz. Each uses its own physics solver, material implementation and HUD; frame-by-frame physics can differ.

```sh
godot --headless --path . --fixed-fps 60 -- --autoplay
godot --headless --path . --fixed-fps 60 -- --autoplay --miss
mkdir -p dist
godot --headless --editor --path . --import
godot --headless --path . --export-release Web dist/index.html
```

Export requires matching Web release templates. Serve the output over HTTP. Arrow keys or A/D move the paddle, Space serves, R restarts. The game sets `window.__benchReady` on its second rendered process frame and `window.__firstActionMs` on the first accepted movement or serve. `window.__arcadeState` reports the most recent score/lives/status change.
