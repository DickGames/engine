//! Versioned native C ABI v1 host for 2D plugins.
//!
//! Self-contained: no crate dependencies. The host copies validated function
//! pointers from a [`PluginDescriptor`], checks ABI compatibility before any
//! call, and only ever passes the instance pointer returned by that plugin's
//! `create` into its own `tick` / `destroy`.

use std::ffi::c_void;
use std::ptr;

/// Native plugin ABI version accepted by this host.
pub const PLUGIN_ABI_V1: u32 = 1;

/// Opaque plugin instance. Owned by the plugin; host only shuttles it.
pub type PluginInstance = *mut c_void;

/// Allocate plugin state. Return null on failure.
pub type PluginCreateFn = unsafe extern "C" fn() -> PluginInstance;

/// Advance simulation by `dt` seconds. Return `0` on success.
pub type PluginTickFn = unsafe extern "C" fn(PluginInstance, f32) -> i32;

/// Release plugin state. `instance` must be the value from `create` (or null).
pub type PluginDestroyFn = unsafe extern "C" fn(PluginInstance);

/// Public `repr(C)` descriptor shared with C plugins (see `tests/plugin.c`).
///
/// Layout on 64-bit: `abi_version` + `reserved` (8 bytes), then three nullable
/// function pointers. `reserved` must be zero for v1.
#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct PluginDescriptor {
    pub abi_version: u32,
    pub reserved: u32,
    pub create: Option<PluginCreateFn>,
    pub tick: Option<PluginTickFn>,
    pub destroy: Option<PluginDestroyFn>,
}

/// Host-side failure modes. No callback is invoked on these errors.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PluginError {
    /// `abi_version` is not [`PLUGIN_ABI_V1`], or `reserved != 0`.
    IncompatibleVersion,
    /// One or more required callbacks are null.
    MissingCallback,
    /// `create` / `tick` / `destroy` used in the wrong lifecycle phase.
    BadLifecycle,
    /// Plugin `create` returned null.
    CreateFailed,
    /// `unload` called more than once.
    AlreadyUnloaded,
    /// Non-finite `dt` rejected before calling `tick`.
    InvalidArg,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Loaded,
    Active,
    Unloaded,
}

/// Owns validated v1 callbacks and at most one live instance.
pub struct PluginHost {
    create: PluginCreateFn,
    tick: PluginTickFn,
    destroy: PluginDestroyFn,
    instance: PluginInstance,
    phase: Phase,
}

impl PluginHost {
    /// Validate compatibility and required callbacks; copy them into the host.
    ///
    /// Does not call into the plugin. Rejects unknown ABI versions, non-zero
    /// `reserved`, and any null create/tick/destroy pointer.
    pub fn load(descriptor: &PluginDescriptor) -> Result<Self, PluginError> {
        if descriptor.abi_version != PLUGIN_ABI_V1 || descriptor.reserved != 0 {
            return Err(PluginError::IncompatibleVersion);
        }
        let create = descriptor.create.ok_or(PluginError::MissingCallback)?;
        let tick = descriptor.tick.ok_or(PluginError::MissingCallback)?;
        let destroy = descriptor.destroy.ok_or(PluginError::MissingCallback)?;
        Ok(Self {
            create,
            tick,
            destroy,
            instance: ptr::null_mut(),
            phase: Phase::Loaded,
        })
    }

    /// Call `create`. Succeeds only from the loaded (inactive) phase.
    ///
    /// # Safety
    /// `create` must be a valid `extern "C"` function matching [`PluginCreateFn`]
    /// for the lifetime of this host. The returned pointer, if non-null, must be
    /// safe to pass to this descriptor's `tick` and `destroy` only.
    pub unsafe fn create(&mut self) -> Result<(), PluginError> {
        if self.phase != Phase::Loaded {
            return Err(PluginError::BadLifecycle);
        }
        let instance = unsafe { (self.create)() };
        if instance.is_null() {
            return Err(PluginError::CreateFailed);
        }
        self.instance = instance;
        self.phase = Phase::Active;
        Ok(())
    }

    /// Call `tick` with the instance from this host's `create`.
    ///
    /// # Safety
    /// Same requirements as [`Self::create`]. `dt` must be meaningful to the
    /// plugin; non-finite values are rejected here without a callback.
    pub unsafe fn tick(&mut self, dt: f32) -> Result<i32, PluginError> {
        if self.phase != Phase::Active {
            return Err(PluginError::BadLifecycle);
        }
        if !dt.is_finite() {
            return Err(PluginError::InvalidArg);
        }
        Ok(unsafe { (self.tick)(self.instance, dt) })
    }

    /// Call `destroy` and return to the loaded phase.
    ///
    /// # Safety
    /// Same requirements as [`Self::create`].
    pub unsafe fn destroy(&mut self) -> Result<(), PluginError> {
        if self.phase != Phase::Active {
            return Err(PluginError::BadLifecycle);
        }
        unsafe { (self.destroy)(self.instance) };
        self.instance = ptr::null_mut();
        self.phase = Phase::Loaded;
        Ok(())
    }

    /// Destroy if active, then permanently unload. A second unload fails.
    ///
    /// # Safety
    /// If the host is active, `destroy` must meet the same requirements as
    /// [`Self::destroy`].
    pub unsafe fn unload(&mut self) -> Result<(), PluginError> {
        match self.phase {
            Phase::Unloaded => Err(PluginError::AlreadyUnloaded),
            Phase::Active => {
                unsafe { (self.destroy)(self.instance) };
                self.instance = ptr::null_mut();
                self.phase = Phase::Unloaded;
                Ok(())
            }
            Phase::Loaded => {
                self.phase = Phase::Unloaded;
                Ok(())
            }
        }
    }

    pub fn is_active(&self) -> bool {
        self.phase == Phase::Active
    }

    pub fn is_unloaded(&self) -> bool {
        self.phase == Phase::Unloaded
    }
}

impl Drop for PluginHost {
    fn drop(&mut self) {
        if self.phase == Phase::Active {
            // SAFETY: instance came from this host's create; destroy validated at load.
            unsafe { (self.destroy)(self.instance) };
            self.instance = ptr::null_mut();
            self.phase = Phase::Unloaded;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static CREATES: AtomicUsize = AtomicUsize::new(0);
    static TICKS: AtomicUsize = AtomicUsize::new(0);
    static DESTROYS: AtomicUsize = AtomicUsize::new(0);

    unsafe extern "C" fn stub_create() -> PluginInstance {
        CREATES.fetch_add(1, Ordering::SeqCst);
        1 as PluginInstance
    }

    unsafe extern "C" fn stub_create_fail() -> PluginInstance {
        ptr::null_mut()
    }

    unsafe extern "C" fn stub_tick(instance: PluginInstance, dt: f32) -> i32 {
        assert!(!instance.is_null());
        assert!(dt.is_finite());
        TICKS.fetch_add(1, Ordering::SeqCst);
        0
    }

    unsafe extern "C" fn stub_destroy(instance: PluginInstance) {
        assert!(!instance.is_null());
        DESTROYS.fetch_add(1, Ordering::SeqCst);
    }

    fn reset_counters() {
        CREATES.store(0, Ordering::SeqCst);
        TICKS.store(0, Ordering::SeqCst);
        DESTROYS.store(0, Ordering::SeqCst);
    }

    fn valid_desc() -> PluginDescriptor {
        PluginDescriptor {
            abi_version: PLUGIN_ABI_V1,
            reserved: 0,
            create: Some(stub_create),
            tick: Some(stub_tick),
            destroy: Some(stub_destroy),
        }
    }

    #[test]
    fn rejects_invalid_version() {
        let mut d = valid_desc();
        d.abi_version = 0;
        assert_eq!(
            PluginHost::load(&d).err(),
            Some(PluginError::IncompatibleVersion)
        );
        d.abi_version = PLUGIN_ABI_V1;
        d.reserved = 1;
        assert_eq!(
            PluginHost::load(&d).err(),
            Some(PluginError::IncompatibleVersion)
        );
    }

    #[test]
    fn rejects_missing_callbacks() {
        let mut d = valid_desc();
        d.create = None;
        assert_eq!(
            PluginHost::load(&d).err(),
            Some(PluginError::MissingCallback)
        );
        d = valid_desc();
        d.tick = None;
        assert_eq!(
            PluginHost::load(&d).err(),
            Some(PluginError::MissingCallback)
        );
        d = valid_desc();
        d.destroy = None;
        assert_eq!(
            PluginHost::load(&d).err(),
            Some(PluginError::MissingCallback)
        );
    }

    #[test]
    fn lifecycle_create_tick_destroy() {
        reset_counters();
        let mut host = PluginHost::load(&valid_desc()).unwrap();
        unsafe {
            assert_eq!(host.tick(0.), Err(PluginError::BadLifecycle));
            host.create().unwrap();
            assert!(host.is_active());
            assert_eq!(host.create(), Err(PluginError::BadLifecycle));
            assert_eq!(host.tick(1. / 60.), Ok(0));
            assert_eq!(host.tick(f32::NAN), Err(PluginError::InvalidArg));
            host.destroy().unwrap();
            assert!(!host.is_active());
            assert_eq!(host.destroy(), Err(PluginError::BadLifecycle));
        }
        assert_eq!(CREATES.load(Ordering::SeqCst), 1);
        assert_eq!(TICKS.load(Ordering::SeqCst), 1);
        assert_eq!(DESTROYS.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn create_null_fails() {
        let d = PluginDescriptor {
            abi_version: PLUGIN_ABI_V1,
            reserved: 0,
            create: Some(stub_create_fail),
            tick: Some(stub_tick),
            destroy: Some(stub_destroy),
        };
        let mut host = PluginHost::load(&d).unwrap();
        unsafe {
            assert_eq!(host.create(), Err(PluginError::CreateFailed));
        }
        assert!(!host.is_active());
    }

    #[test]
    fn unload_once() {
        reset_counters();
        let mut host = PluginHost::load(&valid_desc()).unwrap();
        unsafe {
            host.create().unwrap();
            host.unload().unwrap();
            assert!(host.is_unloaded());
            assert_eq!(host.unload(), Err(PluginError::AlreadyUnloaded));
            assert_eq!(host.create(), Err(PluginError::BadLifecycle));
            assert_eq!(host.tick(0.), Err(PluginError::BadLifecycle));
        }
        assert_eq!(DESTROYS.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn unload_without_create() {
        let mut host = PluginHost::load(&valid_desc()).unwrap();
        unsafe {
            host.unload().unwrap();
            assert_eq!(host.unload(), Err(PluginError::AlreadyUnloaded));
        }
    }
}
