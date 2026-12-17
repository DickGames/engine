# Практический гид по модулям `web/2d`

Автономные браузерные модули из `LIBRARY_MODULES` (`tools/web-library.mjs`), фильтр `2d/`.
В примерах объекты вроде `canvas` и `atlas` считаются объявленными хостом.

## Кадр, цикл и отрисовка

### `2d/tap`

Первичный tap по пикселям буфера canvas; длинные drag игнорируются.

```js
import {createTap} from './2d/tap.mjs'
const tap = createTap(canvas, (x, y) => { /* клетка */ }, {deadZone: 8})
// tap.dispose()
```

### `2d/commands`

Плотный буфер спрайтов: 9 float на спрайт (xywh, uv, opacity).

```js
import {createCommands} from './2d/commands.mjs'
const cmds = createCommands(256)
cmds.reset()
cmds.sprite(0, 0, 32, 32, 0, 0, 32, 32, 1)
```

### `2d/canvas`

Canvas 2D backend: draw по буферу commands и dispose.

```js
import {createCanvas} from './2d/canvas.mjs'
const backend = createCanvas(canvas, atlas)
backend.draw(cmds)
```

### `2d/loop`

Игровой цикл: event/invalidate или fixed step с интерполяцией.

```js
import {createLoop} from './2d/loop.mjs'
const loop = createLoop({
  mode: 'fixed', stepMs: 1000 / 60,
  update: (dt) => {}, draw: (alpha) => {},
})
loop.start()
```

### `2d/frame`

Структурный кадр v1: спрайты, страницы атласа, фильтр и clip.

```js
import {createFrame} from './2d/frame.mjs'
const frame = createFrame(512)
frame.sprite(10, 20, 32, 32, {u: 0, v: 0, uw: 32, vh: 32, page: 0})
```

### `2d/paint`

Отрисовка structural frame через Canvas 2D и страницы атласа.

```js
import {createPaint} from './2d/paint.mjs'
const paint = createPaint(canvas, [atlas])
paint.draw(frame)
```

### `2d/gl-frame`

Тот же structural frame на WebGL2.

```js
import {createGLFrame} from './2d/gl-frame.mjs'
const glFrame = createGLFrame(canvas, [atlas])
glFrame.draw(frame)
```

### `2d/gpu-frame`

Structural frame на WebGPU (async create, restore при потере устройства).

```js
import {createGPUFrame} from './2d/gpu-frame.mjs'
const gpuFrame = await createGPUFrame(canvas, [atlas])
gpuFrame.draw(frame)
```

### `2d/webgl2`

Тонкий WebGL2 backend под буфер createCommands.

```js
import {createWebGL2} from './2d/webgl2.mjs'
const gl = createWebGL2(canvas, atlas)
gl.draw(cmds)
```

### `2d/webgpu`

Тонкий WebGPU backend под буфер createCommands.

```js
import {createWebGPU} from './2d/webgpu.mjs'
const gpu = await createWebGPU(canvas, atlas)
gpu.draw(cmds)
```

## Ввод и камера

### `2d/input`

Viewport, действия, указатели и фокус в одной обвязке.

```js
import {createViewport, createInput} from './2d/input.mjs'
const viewport = createViewport({width: 320, height: 180})
const input = createInput(canvas, {
  viewport,
  bindings: {jump: {keyboard: ['Space'], gamepad: [0]}},
})
input.actions.poll(navigator.getGamepads?.())
```

### `2d/camera`

Камера мира: pan/zoom, HUD, проекция клеток, hit-тест.

```js
import {createCamera} from './2d/camera.mjs'
const cam = createCamera({width: 320, height: 180, zoom: 1})
cam.setPosition(64, 48)
const world = cam.cssToWorld(clientX, clientY)
```

## Сцены и режимы

### `2d/scene`

Дерево узлов, слои world/hud/modal, таймеры и hit.

```js
import {createScene} from './2d/scene.mjs'
const scene = createScene()
const node = scene.group({x: 16, y: 24, layer: 'world'})
scene.tick(performance.now())
```

### `2d/director`

Стек сцен с async load, abort и pause оверлеев.

```js
import {createDirector} from './2d/director.mjs'
const director = createDirector({
  load: async (id, signal) => ({dispose() {}, pause() {}, resume() {}}),
})
await director.replace('menu')
```

### `2d/scene-state`

Снимок и восстановление дерева сцены с опциональными codecs.

```js
import {captureScene, restoreScene} from './2d/scene-state.mjs'
const snap = captureScene(scene)
const again = restoreScene(snap, () => freshScene)
```

### `2d/scene-doc`

Раскрытие prefab-документа сцены в плоский список узлов.

```js
import {expandScene} from './2d/scene-doc.mjs'
const nodes = expandScene({version: 1, nodes: [{id: 'hero', x: 0, y: 0}]})
```

### `2d/instance`

Инстансы по path/тегам поверх scene.group с фабриками компонентов.

```js
import {createInstance} from './2d/instance.mjs'
const inst = createInstance(scene, [{path: 'hero', x: 8, y: 8}], {
  sprite: (node, opts) => {},
})
inst.find('hero')
```

### `2d/board`

Детерминированная клеточная доска: apply хода и compose в commands.

```js
import {createBoard} from './2d/board.mjs'
const board = createBoard(1)
board.apply({type: 'select', index: 0})
board.compose(cmds, {x: 0, y: 0, cell: 32})
```

## Ресурсы и потоковая подгрузка

### `2d/resources`

Кеш ресурсов со scope retain/release и лимитом байт.

```js
import {createAssetCache} from './2d/resources.mjs'
const cache = createAssetCache({
  load: async (key, signal) => fetch(key, {signal}).then((r) => r.blob()),
  bytes: (_k, v) => v.size,
})
const scope = cache.scope()
await scope.load('atlas.png')
```

### `2d/asset-cache`

Кеш с revision, preload commit/rollback и handle.release.

```js
import {createAssetCache} from './2d/asset-cache.mjs'
const cache = createAssetCache({
  load: async (key, signal, revision) => fetch(key, {signal}).then((r) => r.arrayBuffer()),
})
const handle = await cache.retain('tile.png')
handle.release()
```

### `2d/regions`

Окно чанков вокруг фокуса: load/release по координатам сетки.

```js
import {createRegions} from './2d/regions.mjs'
const regions = createRegions({
  load: (x, y, signal) => ({cx: x, cy: y}),
  limit: 16,
})
await regions.focus(2, 3, 1)
```

## Мир, тайлы и навигация

### `2d/tilemap`

Слои тайлов, объекты, анимации; ортогональ/изометрия.

```js
import {createTilemap} from './2d/tilemap.mjs'
const map = createTilemap({
  width: 8, height: 8, tileWidth: 32, tileHeight: 32,
  layers: [{name: 'ground', type: 'tile', data: new Uint16Array(64)}],
})
```

### `2d/path`

Сеточная навигация: path, field, range, los по стоимости клеток.

```js
import {createGrid} from './2d/path.mjs'
const grid = createGrid(8, 8)
const costs = new Uint8Array(64).fill(1)
const route = grid.path(0, 63, costs)
```

### `2d/formation`

Пакетный план путей для нескольких агентов с revision и отменой.

```js
import {createFormation} from './2d/formation.mjs'
const form = createFormation(8, 8)
const plan = form.plan([{from: 0, to: 63}], new Uint8Array(64).fill(1))
```

### `2d/navmesh`

Полигональные регионы и связи: route, locate, setEnabled.

```js
import {createNavMesh} from './2d/navmesh.mjs'
const nav = createNavMesh(
  [{id: 'a', points: [[0, 0], [10, 0], [10, 10], [0, 10]]}],
  [],
)
nav.route([1, 1], [9, 9])
```

### `2d/terrain`

Редактируемая сетка id/mask с dirty-чанками; опционально hex.

```js
import {createTerrain} from './2d/terrain.mjs'
const terrain = createTerrain(16, 16, new Uint8Array(256), {chunkSize: 8})
terrain.set(3, 4, 2)
```

### `2d/worldgen`

Процедурные высоты/стоимость/тайлы и чанки по seed.

```js
import {createWorldgen} from './2d/worldgen.mjs'
const gen = createWorldgen({seed: 7, size: 32})
const chunk = gen.chunk(0, 0)
```

## Движение, контакты и физика

### `2d/motion`

Треки tween/clip/seq/par и player.advance по хост-часам.

```js
import {createPlayer, tween, easeInOutQuad} from './2d/motion.mjs'
const player = createPlayer(tween(300, (e) => { opacity = e }, easeInOutQuad))
player.advance(performance.now())
```

### `2d/contacts`

AABB/круг, слои, ray/sweep и пространственный индекс.

```js
import {createContacts} from './2d/contacts.mjs'
const contacts = createContacts()
contacts.set({id: 'box', x: 0, y: 0, w: 16, h: 16})
contacts.overlaps('box')
```

### `2d/character`

Контроллер AABB по поверхностям: склоны, oneWay, dropThrough.

```js
import {createCharacter} from './2d/character.mjs'
const body = createCharacter({x: 0, y: 0, width: 12, height: 24})
const hit = body.move(2, 4, [{id: 'floor', x: 0, y: 40, w: 200, h: 8}])
```

### `2d/rapier`

Обёртка Rapier WASM: тела, step, contacts, joints.

```js
import {createPhysics} from './2d/rapier.mjs'
const world = await createPhysics(wasmBytes, {gravity: 9.81})
const id = world.add({kind: 'dynamic', x: 0, y: 0, width: 1, height: 1})
world.step(1 / 60)
```

## Анимация и скелет

### `2d/animation-graph`

Клипы позы и переходы: advance с событиями.

```js
import {createAnimationGraph} from './2d/animation-graph.mjs'
const graph = createAnimationGraph({
  idle: {duration: 1000, keys: [{time: 0, values: {frame: 0}}]},
}, 'idle')
graph.advance(16.67)
```

### `2d/rig`

2D кости: joint, IK solve, skin вершин.

```js
import {createRig} from './2d/rig.mjs'
const rig = createRig([
  {id: 'root', x: 0, y: 0, angle: 0, length: 0},
  {id: 'arm', parent: 'root', x: 16, y: 0, angle: 0, length: 16},
])
rig.solve('root', 'arm', 24, 8)
```

### `2d/rig-limits`

Ограничение углов позы и CPU-skin draw на canvas.

```js
import {constrainPose} from './2d/rig-limits.mjs'
const pose = constrainPose({arm: {angle: 2}}, {arm: [-0.5, 0.5]})
```

## Графика и эффекты

### `2d/shapes`

Векторные примитивы и стабильный orderSprites.

```js
import {createShapes} from './2d/shapes.mjs'
const shapes = createShapes(canvas)
shapes.circle(20, 20, 12, {fill: '#345'})
```

### `2d/panels`

Nine-slice в frame.sprite и перенос/отрисовка текста в box.

```js
import {drawText} from './2d/panels.mjs'
drawText(ctx, 'Старт', {x: 8, y: 8, w: 120, h: 40}, {align: 'center', valign: 'middle'})
```

### `2d/surfaces`

Offscreen surface: pass эффектов и present в целевой ctx.

```js
import {createSurface} from './2d/surfaces.mjs'
const surface = createSurface({width: 128, height: 128})
surface.pass((c) => { c.fillRect(0, 0, 128, 128) })
surface.present(ctx)
```

### `2d/particles`

CPU-пул частиц фиксированной ёмкости с gravity и draw в frame.

```js
import {createParticles} from './2d/particles.mjs'
const fx = createParticles(64, {gravityY: 40})
fx.emit({x: 16, y: 16, vx: 10, vy: -20, life: 0.4, size: 2})
fx.update(1 / 60)
fx.draw(frame)
```

### `2d/particle-step`

Эталонный CPU-шаг [x,y,vx,vy] как WGSL fract-интеграция.

```js
import {stepParticles} from './2d/particle-step.mjs'
const data = new Float32Array([0.1, 0.2, 0.5, -0.25])
stepParticles(data, 1 / 60)
```

### `2d/lights`

2D visibility polygon и canvas-освещение по сегментам.

```js
import {createLights, visibility} from './2d/lights.mjs'
const poly = visibility(40, 40, 80, [[0, 0, 100, 0]])
const lights = createLights(canvas)
lights.draw(ctx, {
  lights: [{x: 40, y: 40, radius: 80}],
  segments: [[0, 0, 100, 0]],
})
```

### `2d/normal-light`

CPU нормали из heightfield и точечный normal-light по RGBA.

```js
import {heightfieldToNormals, normalLight} from './2d/normal-light.mjs'
const normals = heightfieldToNormals(heights, w, h)
normalLight(color, normals, w, h, {x: 16, y: 16, radius: 32})
```

### `2d/material`

WebGL2 material pass и framebuffer под пользовательский fragment.

```js
import {createMaterialPass} from './2d/material.mjs'
const pass = createMaterialPass(gl, fragmentSource)
pass.draw({input: texture, width: 128, height: 128})
```

### `2d/lit-pass`

Упаковка lights и lit-pass для WebGPU/WebGL2.

```js
import {packLights, createLitPass} from './2d/lit-pass.mjs'
const packed = packLights({
  ambient: [0.1, 0.1, 0.1],
  lights: [{x: 0.5, y: 0.5, radius: 0.4, power: 1}],
})
const lit = await createLitPass(device, 'bgra8unorm')
```

## Звук

### `2d/sound`

WebAudio без автоплея: группы, mute, pause reasons, play/tone.

```js
import {createSound} from './2d/sound.mjs'
const sound = createSound({groups: {sfx: 1}, voiceLimit: 16})
await sound.unlock()
sound.tone(440, 120, {group: 'sfx'})
```

### `2d/mixer`

Шины, фильтр/компрессор и голоса на готовом AudioContext.

```js
import {createMixer} from './2d/mixer.mjs'
const mixer = createMixer(audioContext)
mixer.bus('sfx')
mixer.play('sfx', audioBuffer)
```

### `2d/acoustics`

Пространственный wet/dry send по зонам на host AudioContext.

```js
import {createAcoustics} from './2d/acoustics.mjs'
const fx = createAcoustics(audioContext, {zones: [{x: 0, y: 0, radius: 64, wet: 0.4}]})
source.connect(fx.input)
fx.listener(10, 4)
```

## Системы и расширения

### `2d/systems`

Фазовый schedule систем с after-зависимостями.

```js
import {createSchedule} from './2d/systems.mjs'
const schedule = createSchedule([
  {id: 'move', phase: 'simulation', run: (ctx, dt) => {}},
])
schedule.step(world, 1 / 60)
```

### `2d/parallel-systems`

Параллельный schedule с лимитом и step по фазам.

```js
import {createParallelSchedule} from './2d/parallel-systems.mjs'
const parallel = createParallelSchedule([
  {id: 'ai', phase: 'simulation', run: async (ctx, dt, signal) => {}},
], {limit: 4})
await parallel.step(world, 1 / 60)
```

### `2d/extensions`

Реестр плагинов: requires, topo install, rollback dispose.

```js
import {createExtensions} from './2d/extensions.mjs'
const ext = createExtensions(1)
ext.install([{id: 'hud', api: 1, setup: (host) => () => {}}], game)
```

## Фоновые вычисления

### `2d/work-queue`

Очередь worker-задач с revision invalidation и transfer.

```js
import {createWorkQueue} from './2d/work-queue.mjs'
const queue = createWorkQueue(worker, {limit: 2})
const out = await queue.submit(revision, buffer)
```

### `2d/wasm-field`

Мост к WASM field: bind exports или instantiate из bytes.

```js
import {createWasmField} from './2d/wasm-field.mjs'
const field = await createWasmField(wasmBytes)
const costs = new Uint8Array(64).fill(1)
field.field(8, 8, 0, costs)
```

### `2d/compute`

GPU-частицы WebGPU: step/read с восстановлением устройства.

```js
import {createParticlesGPU} from './2d/compute.mjs'
const gpu = await createParticlesGPU(canvas, new Float32Array(4 * 64))
gpu.step(1 / 60)
const snapshot = await gpu.read()
```

### `2d/gpu-timer`

Замеры GPU time через EXT_disjoint_timer_query_webgl2.

```js
import {createGpuTimer} from './2d/gpu-timer.mjs'
const timer = createGpuTimer(gl)
timer.begin('sprites')
// …draw…
timer.end()
const samples = timer.poll()
```

### `2d/gpu-clock`

Аппаратное время прохода WebGPU. При недоступном timestamp-query чтение вернёт null.

```js
import {createGpuClock} from './2d/gpu-clock.mjs'
const clock = createGpuClock(device)
const pass = encoder.beginRenderPass({...descriptor, timestampWrites: clock.begin()})
pass.end()
clock.resolve(encoder)
device.queue.submit([encoder.finish()])
const milliseconds = await clock.read()
clock.dispose()
```

## Отладка и локализация

### `2d/timeline`

Трассировка complete/instant/counter событий по tick.

```js
import {createTimeline} from './2d/timeline.mjs'
const tl = createTimeline()
const leave = tl.enter('cpu', 'turn', tick)
leave()
tl.mark('cpu', 'tap', tick, {x: 1, y: 2})
```

### `2d/trace`

Журнал хешей тиков и firstDivergence двух серий.

```js
import {createTrace, firstDivergence} from './2d/trace.mjs'
const trace = createTrace()
trace.begin(tick)
trace.measure('sim', () => {})
trace.end(hash)
const gap = firstDivergence(expected, actual)
```

### `2d/locale`

Каталог строк с fallback локали, plural и {name} подстановкой.

```js
import {createLocale} from './2d/locale.mjs'
const i18n = createLocale({
  ru: {hi: 'Привет, {name}'},
  en: {hi: 'Hello, {name}'},
}, 'ru', 'en')
i18n.t('hi', {name: 'капитан'})
```
