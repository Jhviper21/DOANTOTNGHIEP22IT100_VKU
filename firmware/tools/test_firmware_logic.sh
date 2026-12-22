#!/bin/sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
repo_root=$(CDPATH= cd -- "$script_dir/../.." && pwd)
temporary_dir=$(mktemp -d "${TMPDIR:-/tmp}/fallwatch-firmware-tests.XXXXXX")
trap 'rm -rf "$temporary_dir"' EXIT HUP INT TERM

compiler=${CXX:-c++}
"$compiler" -std=c++17 -Wall -Wextra -Werror \
  -I "$repo_root/firmware/fallwatch_mqtt" \
  "$repo_root/firmware/tools/tests/test_sample_timing.cpp" \
  -o "$temporary_dir/test_sample_timing"
"$temporary_dir/test_sample_timing"
printf '%s\n' 'Firmware host logic tests passed (sample gap threshold and millis() rollover).'
