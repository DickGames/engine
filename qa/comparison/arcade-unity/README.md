# Orbit Breaker reference project for Unity 6

The board uses a copy of the SDK arcade's `scene.json` in `Assets/Resources`. Refresh it from `examples/arcade/scene.json` after gameplay asset changes. Z is mirrored for Unity's coordinate system. Steering, serve, score, life count and victory rules use the same values as the Rust game. Unity's own physics solver and renderer can produce different ball trajectories and lighting.

With Unity 6000.0.43f1 and Web build support installed, run from this project root:

```sh
Unity -batchmode -quit -projectPath "$PWD" -executeMethod BuildOrbit.Export -logFile -
```

Serve `dist/` over HTTP. Arrow keys or A/D steer, Space serves, R restarts. `window.__benchReady` and `window.__firstActionMs` mark the second Update and first accepted action respectively. This project has source-only validation until run on a machine with the Editor, its license and Web module.
