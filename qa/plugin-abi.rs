// Compile with the C fixture, independently of Cargo's default library build.
#[path = "../crates/two/src/plugin.rs"]
mod plugin;
use plugin::{PluginDescriptor, PluginHost};
unsafe extern "C" {
    static mauri_2d_plugin_v1: PluginDescriptor;
}
fn main() {
    // Fixture has a static descriptor; no shared library can be unloaded under it.
    unsafe {
        let mut host = PluginHost::load(&mauri_2d_plugin_v1).unwrap();
        host.create().unwrap();
        assert!(host.is_active());
        assert_eq!(host.tick(1. / 60.).unwrap(), 0);
        assert!(host.tick(f32::NAN).is_err());
        host.destroy().unwrap();
        host.unload().unwrap();
        assert!(host.is_unloaded());
        assert!(host.tick(1. / 60.).is_err());
    }
    println!("C ABI fixture roundtrip OK")
}
