/*
 * Public C11 / C++ ABI for crates/two native plugins (v1).
 * Layout matches crates/two/src/plugin.rs PluginDescriptor #[repr(C)].
 *
 * Ownership: the plugin owns the instance pointer returned by create.
 * The host only shuttles that pointer into the same plugin's tick/destroy.
 *
 * Lifecycle: load descriptor -> create -> tick* -> destroy, then optional
 * permanent unload. create null means failure. tick returns 0 on success.
 * reserved must be 0 for v1. Host rejects non-finite dt before calling tick.
 *
 * Threads: the host does not synchronize. Serialize all create/tick/destroy
 * for one loaded descriptor / instance on a single thread of control.
 *
 * Unload: call destroy (or host unload while active) before dropping the
 * code that backs the function pointers. Do not call into the plugin after
 * unload. A static descriptor export (e.g. mauri_2d_plugin_v1) does not
 * imply the hosting image can be unloaded under live pointers.
 */

#ifndef MAURI_PLUGIN_H
#define MAURI_PLUGIN_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define MAURI_2D_PLUGIN_ABI_V1 1u

typedef void *Mauri2dPluginInstance;

typedef Mauri2dPluginInstance (*Mauri2dPluginCreateFn)(void);
typedef int32_t (*Mauri2dPluginTickFn)(Mauri2dPluginInstance instance, float dt);
typedef void (*Mauri2dPluginDestroyFn)(Mauri2dPluginInstance instance);

typedef struct Mauri2dPluginDescriptor {
    uint32_t abi_version;
    uint32_t reserved;
    Mauri2dPluginCreateFn create;
    Mauri2dPluginTickFn tick;
    Mauri2dPluginDestroyFn destroy;
} Mauri2dPluginDescriptor;

#ifdef __cplusplus
}
#endif

#endif /* MAURI_PLUGIN_H */
