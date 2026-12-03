//! Short macOS game sounds. File access and AVAudioPlayer startup stay off the render thread.
use engine_core::{Camera, GameEvent};
use objc2::{
    class, msg_send, msg_send_id,
    rc::{autoreleasepool, Allocated, Retained},
    runtime::AnyObject,
};
use objc2_foundation::{NSError, NSString, NSURL};
use std::{
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc::{sync_channel, SyncSender},
        Arc,
    },
    thread::{self, JoinHandle},
};

#[link(name = "AVFoundation", kind = "framework")]
extern "C" {}

const MAX_VOICES: usize = 12;
const BUDGET: u64 = 8 * 1024 * 1024;

struct Voice {
    player: Retained<AnyObject>,
    path: PathBuf,
    bytes: u64,
}
impl Voice {
    fn open(path: PathBuf, bytes: u64) -> Result<Self, String> {
        let name = NSString::from_str(path.to_str().ok_or("Invalid audio filename")?);
        // https://developer.apple.com/documentation/avfaudio/avaudioplayer
        // The object returned by this initializer is retained on the audio worker.
        unsafe {
            let url = NSURL::fileURLWithPath(&name);
            let alloc: Allocated<AnyObject> = msg_send_id![class!(AVAudioPlayer), alloc];
            let player: Result<Retained<AnyObject>, Retained<NSError>> =
                msg_send_id![alloc, initWithContentsOfURL: &*url, error: _];
            Ok(Self {
                player: player.map_err(|e| e.to_string())?,
                path,
                bytes,
            })
        }
    }
    fn playing(&self) -> bool {
        unsafe { msg_send![&*self.player, isPlaying] }
    }
    fn start(&self, volume: f32, pan: f32) -> Result<(), String> {
        unsafe {
            let _: () = msg_send![&*self.player, setCurrentTime: 0.0f64];
            let _: () = msg_send![&*self.player, setVolume: volume];
            let _: () = msg_send![&*self.player, setPan: pan];
            let ok: bool = msg_send![&*self.player, play];
            ok.then_some(())
                .ok_or_else(|| "Audio output unavailable".into())
        }
    }
}
impl Drop for Voice {
    fn drop(&mut self) {
        unsafe {
            let _: () = msg_send![&*self.player, stop];
        }
    }
}

#[derive(Default)]
struct Voices(Vec<Voice>);
impl Voices {
    fn play(&mut self, root: &Path, name: &str, volume: f32, pan: f32) -> Result<bool, String> {
        let asset = Path::new(name);
        if asset.as_os_str().is_empty()
            || asset
                .components()
                .any(|c| !matches!(c, Component::Normal(_)))
        {
            return Err("Expected a project-relative sound path".into());
        }
        let path = root.join(asset).canonicalize().map_err(|e| e.to_string())?;
        if !path.starts_with(root) {
            return Err("Sound outside project".into());
        }
        if let Some(index) = self.0.iter().position(|v| v.path == path && !v.playing()) {
            let voice = self.0.remove(index);
            voice.start(volume, pan)?;
            self.0.push(voice);
            return Ok(true);
        }
        let metadata = path.metadata().map_err(|e| e.to_string())?;
        let bytes = metadata.len();
        if !metadata.is_file() || bytes > BUDGET {
            return Err("Invalid or oversized audio clip".into());
        }
        while self.0.len() >= MAX_VOICES
            || bytes + self.0.iter().map(|v| v.bytes).sum::<u64>() > BUDGET
        {
            let Some(index) = self.0.iter().position(|v| !v.playing()) else {
                return Ok(false);
            };
            self.0.remove(index);
        }
        let voice = Voice::open(path, bytes)?;
        voice.start(volume, pan)?;
        self.0.push(voice);
        Ok(true)
    }
}

fn spatial(camera: &Camera, position: Option<[f32; 3]>) -> (f32, f32) {
    let Some(position) = position else {
        return (1., 0.);
    };
    let [x, y, z] = std::array::from_fn(|i| position[i] - camera.eye[i]);
    let distance = x.hypot(y).hypot(z);
    let right_x = camera.eye[2] - camera.target[2];
    let right_z = camera.target[0] - camera.eye[0];
    let norm = right_x.hypot(right_z) * distance;
    let pan = if norm > 0. {
        (x * right_x + z * right_z) / norm
    } else {
        0.
    };
    (1. / distance.max(1.), pan.clamp(-1., 1.))
}

enum Command {
    Play {
        epoch: u64,
        name: String,
        volume: f32,
        pan: f32,
    },
    Clear,
}

pub(crate) struct NativeAudio {
    epoch: Arc<AtomicU64>,
    tx: Option<SyncSender<Command>>,
    worker: Option<JoinHandle<()>>,
    pub muted: bool,
}

impl NativeAudio {
    pub fn new(root: PathBuf) -> Self {
        let (tx, rx) = sync_channel(24);
        let epoch = Arc::new(AtomicU64::default());
        let current = epoch.clone();
        let worker = thread::spawn(move || {
            let mut voices = Voices::default();
            let profile = std::env::var("ENGINE_PROFILE_AUDIO").as_deref() == Ok("1");
            while let Ok(command) = rx.recv() {
                autoreleasepool(|_| match command {
                    Command::Clear => voices.0.clear(),
                    Command::Play {
                        epoch,
                        name,
                        volume,
                        pan,
                    } => {
                        if epoch != current.load(Ordering::Acquire) {
                            return;
                        }
                        match voices.play(&root, &name, volume, pan) {
                            Ok(true) if profile => eprintln!(
                                "{}",
                                serde_json::json!({"type":"sdkAudio","asset":name,"voices":voices.0.len(),"volume":volume,"pan":pan})
                            ),
                            Err(error) => eprintln!("Game sound {name}: {error}"),
                            _ => {}
                        }
                    }
                });
            }
            autoreleasepool(|_| voices.0.clear());
        });
        Self {
            epoch,
            tx: Some(tx),
            worker: Some(worker),
            muted: false,
        }
    }
    pub fn event(&self, event: &GameEvent, camera: &Camera) {
        if self.muted || event.kind != "play_sound" {
            return;
        }
        let (volume, pan) = spatial(camera, event.position);
        if let Some(tx) = &self.tx {
            let _ = tx.try_send(Command::Play {
                epoch: self.epoch.load(Ordering::Acquire),
                name: event.name.clone(),
                volume,
                pan,
            });
        }
    }
    pub fn clear(&self) {
        self.epoch.fetch_add(1, Ordering::AcqRel);
        if let Some(tx) = &self.tx {
            let _ = tx.send(Command::Clear);
        }
    }
    pub fn toggle(&mut self) {
        self.muted = !self.muted;
        if self.muted {
            self.clear();
        }
    }
}
impl Drop for NativeAudio {
    fn drop(&mut self) {
        self.epoch.fetch_add(1, Ordering::AcqRel);
        self.tx.take();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn positioned_audio_tracks_camera_orientation_and_distance() {
        let mut camera = Camera {
            eye: [0.; 3],
            target: [0., 0., -1.],
            ..Default::default()
        };
        assert_eq!(spatial(&camera, None), (1., 0.));
        assert_eq!(spatial(&camera, Some([4., 0., 0.])), (0.25, 1.));
        camera.target = [0., 0., 1.];
        assert_eq!(spatial(&camera, Some([4., 0., 0.])), (0.25, -1.));
    }

    #[test]
    fn sound_paths_stay_inside_the_export_root() {
        let mut voices = Voices::default();
        for name in ["/some.wav", "../assets/sound.wav", ""] {
            assert!(voices.play(Path::new("/"), name, 0., 0.).is_err());
        }
    }

    #[test]
    fn mute_discards_pending_sounds_and_resumes_new_events() {
        let (tx, rx) = sync_channel(24);
        let mut audio = NativeAudio {
            epoch: Arc::default(),
            tx: Some(tx),
            worker: None,
            muted: false,
        };
        let event = GameEvent {
            kind: "play_sound".into(),
            name: "assets/step.wav".into(),
            position: None,
        };
        let camera = Camera::default();
        audio.event(&event, &camera);
        audio.toggle();
        audio.event(&event, &camera);
        let Command::Play { epoch, .. } = rx.try_recv().unwrap() else {
            panic!("missing original play");
        };
        assert_ne!(epoch, audio.epoch.load(Ordering::Acquire));
        assert!(matches!(rx.try_recv(), Ok(Command::Clear)));
        assert!(rx.try_recv().is_err());
        audio.toggle();
        audio.event(&event, &camera);
        assert!(matches!(rx.try_recv(), Ok(Command::Play { epoch: 1, .. })));
    }

    #[test]
    #[ignore = "requires a macOS audio output device"]
    fn audio_device_starts_wav_and_reuses_finished_voice() {
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("sdk-playback-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("silence.wav");
        let samples = 2400u32;
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + samples * 2).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&48000u32.to_le_bytes());
        wav.extend_from_slice(&96000u32.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&(samples * 2).to_le_bytes());
        wav.resize(wav.len() + samples as usize * 2, 0);
        std::fs::write(&path, wav).unwrap();
        autoreleasepool(|_| {
            let mut voices = Voices::default();
            assert!(voices.play(&root, "silence.wav", 0.5, 0.).unwrap());
            assert!(voices.0[0].playing());
            let timeout = std::time::Instant::now() + std::time::Duration::from_secs(3);
            while voices.0[0].playing() && std::time::Instant::now() < timeout {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            assert!(!voices.0[0].playing());
            assert!(voices.play(&root, "silence.wav", 0.3, -1.).unwrap());
            assert_eq!(voices.0.len(), 1);
        });
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
}
