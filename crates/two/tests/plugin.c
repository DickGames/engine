/*
 * C fixture matching crates/two/src/plugin.rs PluginDescriptor (ABI v1).
 *
 * Layout must stay identical to the Rust #[repr(C)] struct:
 *   uint32_t abi_version; uint32_t reserved; create; tick; destroy.
 *
 * Link with the Rust host (you compile/link integration yourself), e.g.:
 *   cc -c -fPIC crates/two/tests/plugin.c -o plugin_fixture.o
 *   cc -shared -o libplugin_fixture.so plugin_fixture.o
 *   # then dlopen and resolve mauri_2d_plugin_v1, or link the .o into a
 *   # Rust cdylib/bin that calls mauri_2d::plugin::PluginHost::load on it.
 *   # Static: rustc / cargo rustc with -C link-arg=plugin_fixture.o and
 *   #   extern "C" { static mauri_2d_plugin_v1: PluginDescriptor; }
 */

#include "../include/mauri_plugin.h"

#include <stdlib.h>

typedef struct FixtureState {
    int ticks;
} FixtureState;

static Mauri2dPluginInstance fixture_create(void) {
    FixtureState *state = (FixtureState *)calloc(1, sizeof(FixtureState));
    return (Mauri2dPluginInstance)state;
}

static int32_t fixture_tick(Mauri2dPluginInstance instance, float dt) {
    FixtureState *state = (FixtureState *)instance;
    if (state == NULL) {
        return -1;
    }
    if (dt != dt) { /* NaN */
        return -2;
    }
    state->ticks += 1;
    return 0;
}

static void fixture_destroy(Mauri2dPluginInstance instance) {
    free(instance);
}

#ifdef _WIN32
__declspec(dllexport)
#endif
const Mauri2dPluginDescriptor mauri_2d_plugin_v1 = {
    MAURI_2D_PLUGIN_ABI_V1,
    0u,
    fixture_create,
    fixture_tick,
    fixture_destroy,
};
