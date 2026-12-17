// Project-scoped sound playback, independent of the built-in HUD.
import {createSpatialAudio} from './spatial-audio.mjs';

const SFX_BUS = 'sfx';
const MUTE_REASON = 'mute';

export function createPlayerAudio(root, saveKey, storage) {
  let audio, spatial, muted = false, generation = 0;
  const key = 'engine-sdk.v1.' + saveKey;
  try { muted = JSON.parse(storage().getItem(key) || '{}').muted === true; } catch {}
  function ensureSpatial() {
    if (!audio || spatial) return;
    spatial = createSpatialAudio(audio, {voiceLimit: 12});
    spatial.bus(SFX_BUS);
  }
  function unlock() {
    if (muted || !window.AudioContext) return;
    if (!audio) {
      try {
        audio = new window.AudioContext();
      } catch {
        return;
      }
    }
    if (audio.state === 'suspended') void audio.resume().catch(()=>{});
    ensureSpatial();
  }
  function cue(hz) {
    if (!audio || audio.state !== 'running' || muted) return;
    const osc = audio.createOscillator(), gain = audio.createGain();
    const time = audio.currentTime;
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(.035, time);
    gain.gain.exponentialRampToValueAtTime(.001, time + .1);
    osc.connect(gain).connect(audio.destination);
    osc.onended = () => { osc.disconnect(); gain.disconnect(); };
    osc.start(time); osc.stop(time + .11);
  }
  const clips = new Map(), pending = new Map();
  const abort = new AbortController();
  const budget = 8 * 1024 * 1024;
  let resident = 0;
  async function playSound(event) {
    if (!audio || audio.state !== 'running' || muted) return;
    ensureSpatial();
    if (!spatial || spatial.active >= 12) return;
    const stamp = generation;
    const url = new URL(event.name, root);
    if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return;
    let clip = clips.get(url.href);
    if (!clip) {
      if (!pending.has(url.href)) {
        if (pending.size >= 2) return;
        const load = (async () => {
          const response = await fetch(url, {signal:abort.signal});
          if (!response.ok) throw Error('Audio asset ' + response.status);
          const decoded = await audio.decodeAudioData(await response.arrayBuffer());
          const size = decoded.length * decoded.numberOfChannels * 4;
          if (size > budget || abort.signal.aborted) return null;
          while (resident + size > budget && clips.size) {
            const first = clips.keys().next().value;
            resident -= clips.get(first).size; clips.delete(first);
          }
          const entry = {decoded, size};
          clips.set(url.href, entry); resident += size;
          return entry;
        })().finally(()=>pending.delete(url.href));
        pending.set(url.href, load);
      }
      clip = await pending.get(url.href);
    }
    if (!clip || stamp !== generation || muted || abort.signal.aborted) return;
    if (!spatial || spatial.active >= 12) return;
    clips.delete(url.href); clips.set(url.href, clip);
    const playOptions = event.position ? {position: event.position} : {};
    spatial.play(SFX_BUS, clip.decoded, playOptions);
  }

  function stop() {
    generation++;
    spatial?.stop(0);
  }
  return {
    cue, unlock, stop,
    scene(id) {
      if (!audio) return null;
      ensureSpatial();
      return spatial.scene(id);
    },
    get muted() { return muted; },
    setMuted(value) {
      muted = !!value;
      try {
        const saved = JSON.parse(storage().getItem(key) || '{}');
        storage().setItem(key, JSON.stringify({...saved, muted}));
      } catch {}
      if (muted) {
        stop();
        spatial?.pause(MUTE_REASON);
      } else {
        spatial?.resume(MUTE_REASON);
        unlock();
      }
    },
    update(frame) {
      if (audio?.state !== 'running' || muted) return Promise.resolve();
      const wantsListener = spatial && (spatial.active || frame.game_events?.some(e => e.kind === 'play_sound'));
      if (wantsListener) {
        const {eye, target} = frame.camera;
        const forward = target.map((n,i)=>n-eye[i]);
        const norm = Math.hypot(...forward)||1;
        spatial.listener(eye, forward.map(n=>n/norm), [0, 1, 0]);
      }
      const tasks = [];
      for (const event of frame.game_events || []) {
        if (event.kind === 'play_sound') {
          tasks.push(playSound(event).catch(error => {
            if (!abort.signal.aborted) console.warn('Audio clip:', event.name, error.message);
          }));
        }
      }
      return Promise.all(tasks);
    },
    dispose() {
      abort.abort(); stop();
      spatial?.dispose();
      spatial = undefined;
      clips.clear(); pending.clear();
      if (audio) void audio.close().catch(()=>{});
    }
  };
}
