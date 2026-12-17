# Resolve absolute MAURI_BIN for QA shells. Source after cd to Engine root.
# Call before any CARGO_TARGET_DIR override so tools/mauri keeps its own target dir.
if [[ -n "${MAURI_BIN:-}" ]]; then
  if [[ ! -f "$MAURI_BIN" ]]; then
    echo "MAURI_BIN points to a missing file: $MAURI_BIN" >&2
    return 1 2>/dev/null || exit 1
  fi
  case "$MAURI_BIN" in
    /*) ;;
    *) MAURI_BIN="$(cd "$(dirname "$MAURI_BIN")" && pwd)/$(basename "$MAURI_BIN")" ;;
  esac
else
  exe=mauri
  if [[ "${OS:-}" == Windows_NT || "$(uname -s 2>/dev/null)" == MINGW* ]]; then
    exe=mauri.exe
  fi
  for profile in release debug; do
    candidate="$PWD/tools/mauri/target/$profile/$exe"
    if [[ -f "$candidate" ]]; then
      MAURI_BIN=$candidate
      break
    fi
  done
  if [[ -z "${MAURI_BIN:-}" ]]; then
    cargo build --locked --manifest-path tools/mauri/Cargo.toml
    for profile in release debug; do
      candidate="$PWD/tools/mauri/target/$profile/$exe"
      if [[ -f "$candidate" ]]; then
        MAURI_BIN=$candidate
        break
      fi
    done
  fi
  if [[ -z "${MAURI_BIN:-}" || ! -f "$MAURI_BIN" ]]; then
    echo "mauri CLI not found. Build with cargo build --locked --manifest-path tools/mauri/Cargo.toml or set MAURI_BIN." >&2
    return 1 2>/dev/null || exit 1
  fi
fi
export MAURI_BIN
