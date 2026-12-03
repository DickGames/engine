# Platform contracts

Game rules are Rust code compiled as a native library and as WebAssembly. Scene data and fixed-step input have the same shape on both. Authoring uses a separate Node CLI/MCP process. The browser distribution consists of static files and does not include Node or Blender.

| Target | Runner and release checks |
|---|---|
| Web | WebGPU when available, WebGL 2 fallback. Static files, keyboard, pointer controls, touch, gamepad; Web Audio unlocked by input. Test both backends, device pixel ratio, loss of focus and reopening. |
| macOS | wgpu Metal with a winit window and offscreen capture. A project links its Rust game into the runner. macOS supports the authored HUD and local file slots. Browser touch overlays and Web Audio remain web adapters. |
| Windows | Portable winit/wgpu runner, platform build in CI. Check D3D12 presentation, the authored HUD, controller, file slots, suspend/resume and packaging on hardware before shipping. |
| Linux / Steam Deck | The Linux build uses winit/wgpu. Validate Vulkan, controller and focus in Steam Game Mode, 1280×800 layout, frame pacing on handheld hardware and return from sleep. |
| iOS / Android native | The headless Rust game/scene API can be embedded behind platform hosts. Swift/Metal and Android lifecycle/surface, touch, audio focus, save sandbox, store packaging and real-device testing are separate delivery steps. Safari/Chrome web builds are independently testable. |

Use the platform-neutral game package for score, victory, levels and physics. Keep platform I/O, display/input callbacks, persistence and audio device creation in the host.

Local checks include real macOS Metal window presentation for the blank project and both games, plus Safari in iOS 17.2 and iOS 26.5 simulators. Both simulated browsers accepted movement and rendered with WebGL 2. Simulator timings depend on the Mac. Physical-device heat, battery impact and operating-system memory pressure require dedicated measurements.
