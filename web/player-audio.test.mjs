import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlayerAudio} from './player-audio.mjs';

function param(value = 0) {
  return {
    value,
    setValueAtTime(v) { this.value = v; },
    exponentialRampToValueAtTime(v) { this.value = v; },
    linearRampToValueAtTime(v) { this.value = v; },
    cancelScheduledValues() {},
  };
}

function installAudioHarness() {
  const gains = [];
  const panners = [];
  const sources = [];
  let time = 0;
  let state = 'running';
  const listener = {
    position: [0, 0, 0],
    setPosition(x, y, z) { this.position = [x, y, z]; },
    setOrientation(fx, fy, fz, ux, uy, uz) {
      this.forward = [fx, fy, fz];
      this.up = [ux, uy, uz];
    },
  };

  class GainNode {
    constructor() {
      this.gain = param(1);
      this.links = [];
      gains.push(this);
    }
    connect(node) { this.links.push(node); return node; }
    disconnect() { this.links.length = 0; }
  }

  class PannerNode {
    constructor() {
      this.panningModel = 'equalpower';
      this.distanceModel = 'inverse';
      this.refDistance = 1;
      this.maxDistance = 10000;
      this.rolloffFactor = 1;
      this.position = [0, 0, 0];
      this.links = [];
      panners.push(this);
    }
    setPosition(x, y, z) { this.position = [x, y, z]; }
    connect(node) { this.links.push(node); return node; }
    disconnect() { this.links.length = 0; }
  }

  class BufferSourceNode {
    constructor() {
      this.buffer = null;
      this.loop = false;
      this.onended = null;
      this.started = false;
      this.stopped = false;
      this.links = [];
      sources.push(this);
    }
    connect(node) { this.links.push(node); return node; }
    disconnect() { this.links.length = 0; }
    start() { this.started = true; }
    stop() { this.stopped = true; this.onended?.(); }
  }

  class OscillatorNode {
    constructor() {
      this.frequency = param(440);
      this.links = [];
    }
    connect(node) { this.links.push(node); return node; }
    disconnect() { this.links.length = 0; }
    start() {}
    stop() {}
  }

  const destination = {name: 'destination'};

  class FakeAudioContext {
    constructor() {
      this.destination = destination;
      this.listener = listener;
      this.closed = false;
    }
    get currentTime() { return time; }
    get state() { return state; }
    resume() { state = 'running'; return Promise.resolve(); }
    suspend() { state = 'suspended'; return Promise.resolve(); }
    close() { this.closed = true; state = 'closed'; return Promise.resolve(); }
    createGain() { return new GainNode(); }
    createPanner() { return new PannerNode(); }
    createBufferSource() { return new BufferSourceNode(); }
    createOscillator() { return new OscillatorNode(); }
    async decodeAudioData() {
      return {length: 1024, numberOfChannels: 1, duration: 0.02};
    }
  }

  const prevWindow = globalThis.window;
  const prevFetch = globalThis.fetch;
  const prevWarn = console.warn;
  globalThis.window = {AudioContext: FakeAudioContext};
  return {
    gains, panners, sources, listener, destination,
    setTime(t) { time = t; },
    setState(s) { state = s; },
    restore() {
      globalThis.window = prevWindow;
      globalThis.fetch = prevFetch;
      console.warn = prevWarn;
    },
  };
}

function memory() {
  const data = new Map();
  return () => ({
    getItem: k => data.get(k),
    setItem: (k, v) => data.set(k, v),
  });
}

const root = new URL('https://game.example/assets/');

test('rejects cross-origin play_sound URLs', async () => {
  const h = installAudioHarness();
  try {
    const player = createPlayerAudio(root, 't-origin', memory());
    player.unlock();
    const fetches = [];
    globalThis.fetch = async () => { fetches.push(1); return {ok: true, arrayBuffer: async () => new ArrayBuffer(8)}; };
    await player.update({
      camera: {eye: [0, 0, 0], target: [0, 0, 1]},
      game_events: [{kind: 'play_sound', name: 'https://evil.test/s.wav'}],
    });
    assert.equal(fetches.length, 0);
    player.dispose();
  } finally {
    h.restore();
  }
});

test('3D play_sound routes through spatial panner and listener', async () => {
  const h = installAudioHarness();
  try {
    const player = createPlayerAudio(root, 't-3d', memory());
    player.unlock();
    globalThis.fetch = async () => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(16),
    });
    await player.update({
      camera: {eye: [1, 2, 3], target: [1, 2, 10]},
      game_events: [{kind: 'play_sound', name: 'step.wav', position: [4, 0, -2]}],
    });
    assert.equal(h.sources.length, 1);
    assert.equal(h.sources[0].started, true);
    assert.equal(h.panners.length, 1);
    assert.deepEqual(h.panners[0].position, [4, 0, -2]);
    assert.deepEqual(h.listener.position, [1, 2, 3]);
    player.dispose();
  } finally {
    h.restore();
  }
});

test('play_sound without position still decodes and plays', async () => {
  const h = installAudioHarness();
  try {
    const player = createPlayerAudio(root, 't-flat', memory());
    player.unlock();
    globalThis.fetch = async () => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(16),
    });
    await player.update({
      camera: {eye: [0, 0, 0], target: [0, 0, 1]},
      game_events: [{kind: 'play_sound', name: 'ui.wav'}],
    });
    assert.equal(h.sources.length, 1);
    assert.equal(h.panners.length, 1);
    player.dispose();
  } finally {
    h.restore();
  }
});

test('stop, mute and dispose clean spatial voices and abort loads', async () => {
  const h = installAudioHarness();
  try {
    const store = memory();
    const player = createPlayerAudio(root, 't-life', store);
    player.unlock();
    let aborted = false;
    globalThis.fetch = async (_url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        aborted = true;
        reject(new DOMException('aborted', 'AbortError'));
      });
      setTimeout(() => resolve({
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(8),
      }), 50);
    });
    const play = player.update({
      camera: {eye: [0, 0, 0], target: [0, 0, 1]},
      game_events: [{kind: 'play_sound', name: 'slow.wav', position: [1, 0, 0]}],
    });
    assert.equal(typeof play.then, 'function');
    player.stop();
    assert.equal(h.sources.filter(s => s.started).length, 0);
    player.setMuted(true);
    const saved = JSON.parse(store().getItem('engine-sdk.v1.t-life'));
    assert.equal(saved.muted, true);
    player.dispose();
    await play;
    assert.ok(aborted);
    player.dispose();
  } finally {
    h.restore();
  }
});

test('scene release stops prior positional voices', async () => {
  const h = installAudioHarness();
  try {
    const player = createPlayerAudio(root, 't-scene', memory());
    player.unlock();
    globalThis.fetch = async () => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(16),
    });
    assert.equal(player.scene('level-a'), 'level-a');
    await player.update({
      camera: {eye: [0, 0, 0], target: [0, 0, 1]},
      game_events: [{kind: 'play_sound', name: 'amb.wav', position: [2, 0, 0]}],
    });
    assert.equal(h.sources.filter(s => s.started).length, 1);
    player.scene('level-b');
    assert.ok(h.sources.every(s => s.stopped));
    const beforeMute = h.sources.length;
    player.setMuted(true);
    await player.update({
      camera: {eye: [0, 0, 0], target: [0, 0, 1]},
      game_events: [{kind: 'play_sound', name: 'amb.wav', position: [2, 0, 0]}],
    });
    assert.equal(h.sources.length, beforeMute);
    player.dispose();
  } finally {
    h.restore();
  }
});

test('cue uses oscillator path without spatial play', () => {
  const h = installAudioHarness();
  try {
    const player = createPlayerAudio(root, 't-cue', memory());
    player.unlock();
    player.cue(880);
    assert.equal(h.sources.length, 0);
    assert.ok(h.gains.length >= 1);
    player.dispose();
  } finally {
    h.restore();
  }
});

test('fetch failure surfaces as handled playSound error', async () => {
  const h = installAudioHarness();
  try {
    const player = createPlayerAudio(root, 't-err', memory());
    player.unlock();
    const warns = [];
    console.warn = (...args) => warns.push(args.join(' '));
    globalThis.fetch = async () => ({ok: false, status: 404});
    await player.update({
      camera: {eye: [0, 0, 0], target: [0, 0, 1]},
      game_events: [{kind: 'play_sound', name: 'missing.wav'}],
    });
    assert.ok(warns.some(w => w.includes('Audio clip:') && w.includes('404')));
    player.dispose();
  } finally {
    h.restore();
  }
});

test('unlock surfaces spatial setup errors instead of swallowing them', () => {
  const prevWindow = globalThis.window;
  try {
    class BrokenContext {
      constructor() { this.destination = {}; this.state = 'running'; this.currentTime = 0; }
      createGain() { return {gain: param(1), connect() { return this; }, disconnect() {}}; }
      createBufferSource() { return {connect() { return this; }, disconnect() {}, start() {}, stop() {}}; }
      close() { return Promise.resolve(); }
      // missing createPanner — createSpatialAudio must throw
    }
    globalThis.window = {AudioContext: BrokenContext};
    const player = createPlayerAudio(root, 't-setup', memory());
    assert.throws(() => player.unlock(), TypeError);
    player.dispose();
  } finally {
    globalThis.window = prevWindow;
  }
});
