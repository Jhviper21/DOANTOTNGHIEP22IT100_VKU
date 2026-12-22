#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
SKETCH_DIR="$REPO_ROOT/firmware/fallwatch_mqtt"
LOCAL_LIBRARIES="$REPO_ROOT/firmware/.arduino/libraries"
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

LIBRARIES_DIR=${ARDUINO_LIBRARIES:-}
if [ -z "$LIBRARIES_DIR" ] && [ -d "$LOCAL_LIBRARIES" ]; then
  LIBRARIES_DIR=$LOCAL_LIBRARIES
fi

missing_libraries=""
if [ -n "$LIBRARIES_DIR" ]; then
  for header in ArduinoJson.h ArduinoMqttClient.h Adafruit_MPU6050.h Adafruit_Sensor.h Adafruit_BusIO_Register.h MAX30105.h spo2_algorithm.h; do
    if ! find "$LIBRARIES_DIR" -type f -name "$header" -print -quit 2>/dev/null | grep -q .; then
      missing_libraries="$missing_libraries $header"
    fi
  done
else
  for library in "ArduinoJson" "ArduinoMqttClient" "Adafruit MPU6050" "Adafruit Unified Sensor" "Adafruit BusIO" "SparkFun MAX3010x Pulse and Proximity Sensor Library"; do
    if ! "$CLI" lib list "$library" 2>/dev/null | grep -Fq "$library"; then
      missing_libraries="$missing_libraries $library"
    fi
  done
fi

if [ -n "$missing_libraries" ]; then
  echo "Missing Arduino libraries or headers:$missing_libraries" >&2
  echo "Install the Arduino IDE library set with: $REPO_ROOT/firmware/tools/install_arduino_libraries.sh" >&2
  echo 'Or install manually with: ./firmware/tools/install_arduino_libraries.sh' >&2
  echo "Or set ARDUINO_LIBRARIES to a folder containing the required library directories." >&2
  exit 2
fi

BUILD_DIR=$(mktemp -d "${TMPDIR:-/tmp}/fallwatch-arduino-build.XXXXXX")
cleanup() { rm -rf "$BUILD_DIR"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

FQBN=${FALLWATCH_FQBN:-esp32:esp32:esp32s3:USBMode=hwcdc,CDCOnBoot=cdc,FlashSize=16M,PartitionScheme=app3M_fat9M_16MB,PSRAM=opi}
if [ -n "$LIBRARIES_DIR" ]; then
  "$CLI" compile --libraries "$LIBRARIES_DIR" --build-path "$BUILD_DIR" --fqbn "$FQBN" "$SKETCH_DIR"
else
  "$CLI" compile --build-path "$BUILD_DIR" --fqbn "$FQBN" "$SKETCH_DIR"
fi
