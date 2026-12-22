#!/usr/bin/env python3
"""Collect labeled MPU6050 samples emitted by the FallWatch ESP32-S3 sketch."""

from __future__ import annotations

import argparse
import csv
import math
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

LABELS = ("NORMAL", "FALL")
SOURCE_KINDS = ("DEVICE", "FIXTURE")
EXPECTED_SAMPLE_RATE_HZ = 5.0
MAX_CONTIGUOUS_GAP_MS = 500  # 2.5 periods at the experimental 5 Hz firmware rate.
CSV_FIELDS = (
    "session_id",
    "participant_id",
    "placement",
    "sensor_model",
    "source_kind",
    "label",
    "timestamp_utc",
    "device_millis",
    "accel_x_g",
    "accel_y_g",
    "accel_z_g",
    "gyro_x_dps",
    "gyro_y_dps",
    "gyro_z_dps",
)


class SamplingQuality:
    """Summarize device clock cadence without changing the training CSV schema."""

    def __init__(self) -> None:
        self.sample_count = 0
        self.good_interval_count = 0
        self.good_interval_ms = 0
        self.gap_count = 0
        self.max_interval_ms = 0
        self.duplicate_timestamp_count = 0
        self._previous_millis: int | None = None

    def observe(self, device_millis: int) -> None:
        self.sample_count += 1
        if self._previous_millis is None:
            self._previous_millis = device_millis
            return

        # Arduino millis() wraps at uint32. Modular subtraction handles a normal
        # wrap, while a board reboot appears as a very large gap.
        interval_ms = (device_millis - self._previous_millis) & 0xFFFFFFFF
        self._previous_millis = device_millis
        if interval_ms == 0:
            self.duplicate_timestamp_count += 1
            return

        self.max_interval_ms = max(self.max_interval_ms, interval_ms)
        if interval_ms > MAX_CONTIGUOUS_GAP_MS:
            self.gap_count += 1
            return

        self.good_interval_count += 1
        self.good_interval_ms += interval_ms

    @property
    def continuous_rate_hz(self) -> float | None:
        if self.good_interval_ms == 0:
            return None
        # Exclude gaps so the estimate describes cadence inside contiguous runs.
        return self.good_interval_count * 1000 / self.good_interval_ms


def validate_participant_id(source_kind: str, participant_id: str | None) -> str:
    normalized = (participant_id or "").strip()
    if source_kind == "DEVICE" and not normalized:
        raise ValueError("Phiên thu trên người cần --participant-id ẩn danh; không dùng tên hoặc thông tin định danh.")
    return normalized


def validate_placement(placement: str) -> str:
    normalized = placement.strip().lower()
    if not normalized:
        raise ValueError("--placement must name the actual sensor placement")
    return normalized


def parse_imu_line(line: str) -> tuple[int, list[float]] | None:
    """Parse one firmware IMU row; ignore malformed or non-finite samples."""
    values = line.split(",")
    if len(values) != 8 or values[0] != "IMU":
        return None
    try:
        millis = int(values[1])
        sensor_values = [float(value) for value in values[2:]]
    except ValueError:
        return None
    if not 0 <= millis <= 0xFFFFFFFF or not all(math.isfinite(value) for value in sensor_values):
        return None
    return millis, sensor_values


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", required=True, help="Serial port, e.g. /dev/cu.usbmodem1101 or COM4")
    parser.add_argument("--label", required=True, choices=LABELS, help="V1 binary ground-truth label")
    parser.add_argument("--source-kind", choices=SOURCE_KINDS, default="DEVICE",
                        help="DEVICE for ordinary sensor recordings; FIXTURE for controlled mechanical fall fixtures")
    parser.add_argument("--participant-id", help="Anonymous participant code; leave empty for a mechanical fixture")
    parser.add_argument("--placement", required=True, help="Actual sensor placement, e.g. wrist, waist, or chest")
    parser.add_argument("--output", required=True, type=Path, help="CSV file to create or append to")
    parser.add_argument("--duration", type=float, default=60, help="Recording duration in seconds (default: 60)")
    parser.add_argument("--baud", type=int, default=115200, help="Serial baud rate (default: 115200)")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.duration <= 0:
        raise SystemExit("--duration must be greater than zero")
    try:
        args.placement = validate_placement(args.placement)
    except ValueError as exc:
        raise SystemExit(str(exc)) from exc
    if args.label == "FALL" and args.source_kind != "FIXTURE":
        raise SystemExit("Không thu FALL trên người. Dùng --source-kind FIXTURE với fixture cơ học đã kiểm soát.")
    try:
        participant_id = validate_participant_id(args.source_kind, args.participant_id)
    except ValueError as exc:
        raise SystemExit(str(exc)) from exc

    try:
        import serial
    except ImportError as exc:
        raise SystemExit("Missing pyserial. Install with: python -m pip install -r firmware/tools/requirements.txt") from exc

    args.output.parent.mkdir(parents=True, exist_ok=True)
    write_header = not args.output.exists() or args.output.stat().st_size == 0
    if not write_header:
        with args.output.open(newline="", encoding="utf-8-sig") as existing:
            current_fields = next(csv.reader(existing), [])
        if tuple(current_fields) != CSV_FIELDS:
            raise SystemExit(
                "CSV hiện có dùng schema khác. Hãy lưu phiên V1 vào file mới; không nối dữ liệu để tránh lệch cột."
            )
    session_id = str(uuid.uuid4())
    deadline = time.monotonic() + args.duration
    saved = 0
    invalid_rows = 0
    sampling_quality = SamplingQuality()

    try:
        with serial.Serial(args.port, args.baud, timeout=1) as device, args.output.open("a", newline="", encoding="utf-8") as output:
            # Opening a USB serial connection commonly resets the ESP32; discard boot logs.
            time.sleep(2)
            device.reset_input_buffer()
            writer = csv.DictWriter(output, fieldnames=CSV_FIELDS)
            if write_header:
                writer.writeheader()
            print(f"Collecting {args.label} for {args.duration:g}s -> {args.output}")

            next_report = time.monotonic() + 5
            while time.monotonic() < deadline:
                line = device.readline().decode("utf-8", errors="replace").strip()
                if not line.startswith("IMU,"):
                    continue
                sample = parse_imu_line(line)
                if sample is None:
                    invalid_rows += 1
                    continue
                millis, sensor_values = sample
                sampling_quality.observe(millis)
                writer.writerow({
                    "session_id": session_id,
                    "participant_id": participant_id,
                    "placement": args.placement,
                    "sensor_model": "MPU6050",
                    "source_kind": args.source_kind,
                    "label": args.label,
                    "timestamp_utc": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                    "device_millis": millis,
                    "accel_x_g": sensor_values[0],
                    "accel_y_g": sensor_values[1],
                    "accel_z_g": sensor_values[2],
                    "gyro_x_dps": sensor_values[3],
                    "gyro_y_dps": sensor_values[4],
                    "gyro_z_dps": sensor_values[5],
                })
                saved += 1
                if saved % 100 == 0:
                    output.flush()
                if time.monotonic() >= next_report:
                    print(f"Saved {saved} samples", flush=True)
                    next_report = time.monotonic() + 5
    except serial.SerialException as exc:
        print(f"Serial error: {exc}", file=sys.stderr)
        return 1

    print(f"Finished session {session_id}: {saved} samples saved ({args.label}); {invalid_rows} invalid IMU rows skipped.")
    if saved:
        rate = sampling_quality.continuous_rate_hz
        rate_text = "not enough contiguous samples" if rate is None else f"{rate:.2f} Hz"
        print(
            f"Sampling quality: {rate_text} during contiguous runs "
            f"(target {EXPECTED_SAMPLE_RATE_HZ:g} Hz); "
            f"{sampling_quality.gap_count} gaps > {MAX_CONTIGUOUS_GAP_MS} ms, "
            f"max interval {sampling_quality.max_interval_ms} ms, "
            f"{sampling_quality.duplicate_timestamp_count} duplicate timestamps."
        )
    if saved == 0:
        print("No IMU rows received. Check the firmware, I2C wiring, and serial port.", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
