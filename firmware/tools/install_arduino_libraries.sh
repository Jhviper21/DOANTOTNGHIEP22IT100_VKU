#!/bin/sh
set -eu

CLI=${ARDUINO_CLI:-arduino-cli}
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
LOCAL_ARDUINO_USER="$REPO_ROOT/firmware/.arduino"
if ! command -v "$CLI" >/dev/null 2>&1; then
  bundled_cli="/Applications/Arduino IDE.app/Contents/Resources/app/lib/backend/resources/arduino-cli"
  if [ -x "$bundled_cli" ]; then
    CLI=$bundled_cli
  else
    echo "arduino-cli not found; install Arduino IDE or set ARDUINO_CLI to its executable path." >&2
    exit 127
  fi
fi

ARDUINO_DIRECTORIES_USER="$LOCAL_ARDUINO_USER" "$CLI" lib install \
  "ArduinoJson@7.0.0" \
  "ArduinoMqttClient@0.1.8" \
  "Adafruit MPU6050@2.2.9" \
  "Adafruit Unified Sensor@1.1.15" \
  "Adafruit BusIO@1.17.4" \
  "SparkFun MAX3010x Pulse and Proximity Sensor Library@1.1.2"

ARDUINO_DIRECTORIES_USER="$LOCAL_ARDUINO_USER" "$CLI" lib list
