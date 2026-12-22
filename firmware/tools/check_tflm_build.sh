#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
SOURCE_SKETCH="$REPO_ROOT/firmware/fallwatch_mqtt"
CLI=${ARDUINO_CLI:-arduino-cli}

if ! command -v "$CLI" >/dev/null 2>&1; then
  bundled_cli="/Applications/Arduino IDE.app/Contents/Resources/app/lib/backend/resources/arduino-cli"
  if [ -x "$bundled_cli" ]; then
    CLI=$bundled_cli
  else
    echo "arduino-cli not found; set ARDUINO_CLI to its executable path." >&2
    exit 127
  fi
fi

BUILD_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/fallwatch-tflm-build-check.XXXXXX")
cleanup() { rm -rf "$BUILD_ROOT"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

CHECK_SKETCH="$BUILD_ROOT/fallwatch_mqtt"
mkdir -p "$CHECK_SKETCH"
cp "$SOURCE_SKETCH/fallwatch_mqtt.ino" \
  "$SOURCE_SKETCH/fallwatch_inference.h" \
  "$SOURCE_SKETCH/fallwatch_peripherals.h" \
  "$SOURCE_SKETCH/sample_timing.h" \
  "$SOURCE_SKETCH/secrets.example.h" "$CHECK_SKETCH/"
sed -i.bak 's/#define FALLWATCH_ENABLE_TINYML 0/#define FALLWATCH_ENABLE_TINYML 1/' \
  "$CHECK_SKETCH/fallwatch_mqtt.ino"
rm -f "$CHECK_SKETCH/fallwatch_mqtt.ino.bak"

# This is deliberately a compile/link fixture, never a valid model and never uploaded.
cat > "$CHECK_SKETCH/model_data.h" <<'EOF'
#pragma once
#include <cstddef>
#include <cstdint>
#include "tensorflow/lite/micro/micro_mutable_op_resolver.h"
#define FALLWATCH_MODEL_VERSION "compile-check-only"
#define FALLWATCH_WINDOW_SAMPLES 10
#define FALLWATCH_MODEL_SAMPLE_RATE_HZ 5
#define FALLWATCH_CHANNEL_COUNT 6
#define FALLWATCH_CLASS_COUNT 2
static const unsigned char g_fallwatch_model[] __attribute__((aligned(16))) = {0};
static constexpr std::size_t g_fallwatch_model_len = sizeof(g_fallwatch_model);
static constexpr float g_fallwatch_channel_mean[6] = {};
static constexpr float g_fallwatch_channel_std[6] = {1, 1, 1, 1, 1, 1};
using FallwatchOpResolver = tflite::MicroMutableOpResolver<0>;
inline TfLiteStatus RegisterFallwatchOps(FallwatchOpResolver&) { return kTfLiteOk; }
EOF

FQBN=${FALLWATCH_FQBN:-esp32:esp32:esp32s3:USBMode=hwcdc,CDCOnBoot=cdc,FlashSize=16M,PartitionScheme=app3M_fat9M_16MB,PSRAM=opi}
LIBRARIES_DIR=${ARDUINO_LIBRARIES:-$REPO_ROOT/firmware/.arduino/libraries}
if [ -d "$LIBRARIES_DIR" ]; then
  "$CLI" compile --libraries "$LIBRARIES_DIR" --build-path "$BUILD_ROOT/build" --fqbn "$FQBN" "$CHECK_SKETCH"
else
  "$CLI" compile --build-path "$BUILD_ROOT/build" --fqbn "$FQBN" "$CHECK_SKETCH"
fi

echo "TFLite Micro compile/link check passed. The temporary model header is invalid and was not uploaded."
