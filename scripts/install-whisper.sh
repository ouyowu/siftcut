#!/usr/bin/env bash
# Install whisper.cpp's CLI for SiftCut.
#   macOS with Homebrew: brew install whisper-cpp   (Metal acceleration included)
#   otherwise:           build a static whisper-cli from source into $SIFTCUT_HOME/bin
# Then download a model:  pnpm siftcut transcribe ... --model base.en  (auto-downloads)
set -euo pipefail

VERSION="${WHISPER_CPP_VERSION:-v1.8.2}"
SIFTCUT_HOME="${SIFTCUT_HOME:-$HOME/.local/share/siftcut}"

if [[ "$(uname -s)" == "Darwin" ]] && command -v brew >/dev/null 2>&1 && [[ "${FROM_SOURCE:-0}" != "1" ]]; then
  brew install whisper-cpp
  echo "Installed: $(command -v whisper-cli)"
  exit 0
fi

for tool in cmake c++ curl tar; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Missing required tool: $tool" >&2; exit 1; }
done

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
echo "Downloading whisper.cpp ${VERSION} ..."
curl -fsSL "https://github.com/ggml-org/whisper.cpp/archive/refs/tags/${VERSION}.tar.gz" | tar -xz -C "$work" --strip-components=1

echo "Building whisper-cli (static) ..."
cmake -S "$work" -B "$work/build" -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
  -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF -DWHISPER_SDL2=OFF >/dev/null
cmake --build "$work/build" --config Release -j "$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)" --target whisper-cli >/dev/null

mkdir -p "$SIFTCUT_HOME/bin"
cp "$work/build/bin/whisper-cli" "$SIFTCUT_HOME/bin/whisper-cli"
echo "Installed: $SIFTCUT_HOME/bin/whisper-cli"
echo "Add it to PATH, or: export SIFTCUT_WHISPER=$SIFTCUT_HOME/bin/whisper-cli"
