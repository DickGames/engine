//! Game-local typed messages become visible together at the next fixed update.
use crate::World;
use std::any::{Any, TypeId};
use std::collections::HashMap;
use std::marker::PhantomData;

trait Channel: Any + Send + Sync {
    fn advance(&mut self);
}

struct Messages<T> {
    ready_start: u64,
    ready: Vec<T>,
    pending: Vec<T>,
}

impl<T: Send + Sync + 'static> Channel for Messages<T> {
    fn advance(&mut self) {
        self.ready_start += self.ready.len() as u64;
        self.ready.clear();
        std::mem::swap(&mut self.ready, &mut self.pending);
    }
}

#[derive(Default)]
pub(crate) struct Signals(HashMap<TypeId, Box<dyn Channel>>);

impl Signals {
    pub(crate) fn advance(&mut self) {
        for messages in self.0.values_mut() {
            messages.advance();
        }
    }

    fn get<T: 'static>(&self) -> Option<&Messages<T>> {
        let channel = self.0.get(&TypeId::of::<T>())?;
        (channel.as_ref() as &dyn Any).downcast_ref()
    }
}

/// Independent cursor for one signal type and one world. Drop it to unsubscribe.
pub struct SignalReader<T> {
    scene: u64,
    next: u64,
    signal: PhantomData<fn() -> T>,
}

impl World {
    /// Subscribe to future emissions. Subscribers never consume another reader's messages.
    pub fn subscribe<T: Send + Sync + 'static>(&self) -> SignalReader<T> {
        let next = self.signals.get::<T>().map_or(0, |channel| {
            channel.ready_start + channel.ready.len() as u64 + channel.pending.len() as u64
        });
        SignalReader {
            scene: self.scene_id,
            next,
            signal: PhantomData,
        }
    }

    /// Queue a signal for delivery in FIFO order during the next fixed update.
    pub fn emit_signal<T: Send + Sync + 'static>(&mut self, signal: T) {
        let channel = self.signals.0.entry(TypeId::of::<T>()).or_insert_with(|| {
            Box::new(Messages::<T> {
                ready_start: 0,
                ready: Vec::new(),
                pending: Vec::new(),
            })
        });
        (channel.as_mut() as &mut dyn Any)
            .downcast_mut::<Messages<T>>()
            .expect("channel matches its type ID")
            .pending
            .push(signal);
    }

    /// Each signal is readable once per reader during its delivery tick.
    pub fn read_signals<T: Send + Sync + 'static>(&self, reader: &mut SignalReader<T>) -> &[T] {
        if reader.scene != self.scene_id {
            return &[];
        }
        let Some(channel) = self.signals.get::<T>() else {
            return &[];
        };
        let end = channel.ready_start + channel.ready.len() as u64;
        let start = reader.next.clamp(channel.ready_start, end) - channel.ready_start;
        reader.next = reader.next.max(end);
        &channel.ready[start as usize..]
    }
}
