#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
SKETCH_DIR="$REPO_ROOT/firmware/fallwatch_mqtt"
LOCAL_LIBRARIES="$REPO_ROOT/firmware/.arduino/libraries"
CLI=${ARDUINO_CLI:-arduino-cli}
PORT=${1:-}

if [ -z "$PORT" ]; then
  echo "Usage: $0 <serial-port>" >&2
  echo "Example: $0 /dev/cu.usbmodem11401" >&2
  exit 2
fi
if [ ! -e "$PORT" ]; then
  echo "Serial port does not exist: $PORT" >&2
  exit 2
fi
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

if [ ! -f "$SKETCH_DIR/secrets.h" ]; then
  echo "Missing $SKETCH_DIR/secrets.h; create it from secrets.example.h and set real Wi-Fi/MQTT values first." >&2
  exit 2
fi
if grep -Eq 'YOUR_WIFI_SSID|YOUR_WIFI_PASSWORD|YOUR_COMPUTER_LAN_IP|CHANGE_ME' "$SKETCH_DIR/secrets.h"; then
  echo "secrets.h still contains example placeholders; refusing to upload." >&2
  exit 2
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is required to verify that Arduino CLI recognizes the selected ESP32 serial port." >&2
  exit 127
fi
if ! "$CLI" board list --format json | python3 -c '
import json, sys
port = sys.argv[1]
try:
    detected = json.load(sys.stdin)["detected_ports"]
except (KeyError, json.JSONDecodeError):
    raise SystemExit("Could not read Arduino CLI board detection output")
for item in detected:
    if item.get("port", {}).get("address") != port:
        continue
    if any(board.get("fqbn", "").startswith("esp32:esp32:") for board in item.get("matching_boards", [])):
        raise SystemExit(0)
raise SystemExit(f"Arduino CLI does not recognize {port} as an ESP32 board")
' "$PORT"; then
  echo "Refusing to upload: $PORT was not identified as an ESP32 board. Close Serial Monitor and check the selected port." >&2
  exit 2
fi

FQBN=${FALLWATCH_FQBN:-esp32:esp32:esp32s3:USBMode=hwcdc,CDCOnBoot=cdc,FlashSize=16M,PartitionScheme=app3M_fat9M_16MB,PSRAM=opi}
BUILD_DIR=$(mktemp -d "${TMPDIR:-/tmp}/fallwatch-arduino-upload.XXXXXX")
cleanup() { rm -rf "$BUILD_DIR"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

if [ -n "$LIBRARIES_DIR" ]; then
  "$CLI" compile --upload --verify --port "$PORT" --libraries "$LIBRARIES_DIR" --build-path "$BUILD_DIR" --fqbn "$FQBN" "$SKETCH_DIR"
else
  "$CLI" compile --upload --verify --port "$PORT" --build-path "$BUILD_DIR" --fqbn "$FQBN" "$SKETCH_DIR"
fi
