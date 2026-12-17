//! Native short tone for the desktop demo. No processes, files, or extra crates.

/// Play a quiet tone at `hz`, or no-op when `hz == 0`.
pub fn play(hz: u32) {
    if hz == 0 {
        return;
    }
    #[cfg(target_os = "macos")]
    macos::play(hz);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = hz;
        print!("\x07");
        let _ = std::io::Write::flush(&mut std::io::stdout());
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::os::raw::c_void;
    use std::ptr;
    use std::thread;
    use std::time::Duration;

    type OSStatus = i32;
    type AudioQueueRef = *mut c_void;
    type AudioQueueBufferRef = *mut AudioQueueBuffer;

    #[repr(C)]
    struct AudioStreamBasicDescription {
        sample_rate: f64,
        format_id: u32,
        format_flags: u32,
        bytes_per_packet: u32,
        frames_per_packet: u32,
        bytes_per_frame: u32,
        channels_per_frame: u32,
        bits_per_channel: u32,
        reserved: u32,
    }

    #[repr(C)]
    struct AudioQueueBuffer {
        audio_data_bytes_capacity: u32,
        audio_data: *mut c_void,
        audio_data_byte_size: u32,
        user_data: *mut c_void,
        packet_description_capacity: u32,
        packet_descriptions: *mut c_void,
        packet_description_count: u32,
    }

    const K_AUDIO_FORMAT_LINEAR_PCM: u32 = u32::from_be_bytes(*b"lpcm");
    const K_AUDIO_FORMAT_FLAG_IS_FLOAT: u32 = 1;
    const K_AUDIO_FORMAT_FLAG_IS_PACKED: u32 = 8;
    const SAMPLE_RATE: f64 = 44_100.0;
    const DURATION_MS: f64 = 75.0;
    const AMPLITUDE: f32 = 0.1;
    const FADE_MS: f64 = 8.0;

    #[link(name = "AudioToolbox", kind = "framework")]
    extern "C" {
        fn AudioQueueNewOutput(
            in_format: *const AudioStreamBasicDescription,
            in_callback: extern "C" fn(*mut c_void, AudioQueueRef, AudioQueueBufferRef),
            in_user_data: *mut c_void,
            in_callback_run_loop: *mut c_void,
            in_callback_run_loop_mode: *const c_void,
            in_flags: u32,
            out_aq: *mut AudioQueueRef,
        ) -> OSStatus;
        fn AudioQueueAllocateBuffer(
            in_aq: AudioQueueRef,
            in_buffer_byte_size: u32,
            out_buffer: *mut AudioQueueBufferRef,
        ) -> OSStatus;
        fn AudioQueueEnqueueBuffer(
            in_aq: AudioQueueRef,
            in_buffer: AudioQueueBufferRef,
            in_num_packet_descs: u32,
            in_packet_descs: *const c_void,
        ) -> OSStatus;
        fn AudioQueueStart(in_aq: AudioQueueRef, in_start_time: *const c_void) -> OSStatus;
        fn AudioQueueStop(in_aq: AudioQueueRef, in_immediate: u8) -> OSStatus;
        fn AudioQueueDispose(in_aq: AudioQueueRef, in_immediate: u8) -> OSStatus;
    }

    extern "C" fn noop_cb(_: *mut c_void, _: AudioQueueRef, _: AudioQueueBufferRef) {}

    pub fn play(hz: u32) {
        thread::spawn(move || play_sync(hz));
    }

    fn play_sync(hz: u32) {
        let frames = ((SAMPLE_RATE * DURATION_MS) / 1000.0).round() as usize;
        let frames = frames.max(1);
        let fade = ((SAMPLE_RATE * FADE_MS) / 1000.0).round() as usize;
        let fade = fade.max(1).min(frames / 2);
        let bytes = (frames * std::mem::size_of::<f32>()) as u32;

        let format = AudioStreamBasicDescription {
            sample_rate: SAMPLE_RATE,
            format_id: K_AUDIO_FORMAT_LINEAR_PCM,
            format_flags: K_AUDIO_FORMAT_FLAG_IS_FLOAT | K_AUDIO_FORMAT_FLAG_IS_PACKED,
            bytes_per_packet: 4,
            frames_per_packet: 1,
            bytes_per_frame: 4,
            channels_per_frame: 1,
            bits_per_channel: 32,
            reserved: 0,
        };

        let mut queue: AudioQueueRef = ptr::null_mut();
        let status = unsafe {
            AudioQueueNewOutput(
                &format,
                noop_cb,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null(),
                0,
                &mut queue,
            )
        };
        if status != 0 || queue.is_null() {
            return;
        }

        let mut buffer: AudioQueueBufferRef = ptr::null_mut();
        let status = unsafe { AudioQueueAllocateBuffer(queue, bytes, &mut buffer) };
        if status != 0 || buffer.is_null() {
            unsafe {
                AudioQueueDispose(queue, 1);
            }
            return;
        }

        unsafe {
            let buf = &mut *buffer;
            let samples = std::slice::from_raw_parts_mut(buf.audio_data as *mut f32, frames);
            let freq = hz as f64;
            for (i, sample) in samples.iter_mut().enumerate() {
                let t = i as f64 / SAMPLE_RATE;
                let env = if i < fade {
                    i as f32 / fade as f32
                } else if i + fade >= frames {
                    (frames - i) as f32 / fade as f32
                } else {
                    1.0
                };
                *sample = AMPLITUDE * env * (std::f64::consts::TAU * freq * t).sin() as f32;
            }
            buf.audio_data_byte_size = bytes;
            if AudioQueueEnqueueBuffer(queue, buffer, 0, ptr::null()) != 0 {
                AudioQueueDispose(queue, 1);
                return;
            }
            if AudioQueueStart(queue, ptr::null()) != 0 {
                AudioQueueDispose(queue, 1);
                return;
            }
        }

        thread::sleep(Duration::from_millis((DURATION_MS as u64) + 25));
        unsafe {
            AudioQueueStop(queue, 1);
            AudioQueueDispose(queue, 1);
        }
    }
}
