#!/usr/bin/env python3
"""Import selected SisFall recordings into the FallWatch IMU CSV schema."""

from __future__ import annotations

import argparse
import csv
import json
import math
import re
from collections import Counter, defaultdict
from pathlib import Path


SAMPLE_RATE_HZ = 200
TARGET_RATE_HZ = 50
DECIMATION = SAMPLE_RATE_HZ // TARGET_RATE_HZ
FILTER_TAPS = 81
FILTER_CUTOFF_HZ = 20.0
ADXL345_COUNTS_PER_G = 256.0
ITG3200_COUNTS_PER_DPS = 14.375
DATASET_DOI = "https://doi.org/10.3390/s17010198"
DATASET_LICENSE = "CC-BY-4.0"
FILENAME = re.compile(r"^(?P<activity>[DF]\d{2})_(?P<subject>S[AE]\d{2})_(?:T|R)(?P<trial>\d+)\.txt$", re.IGNORECASE)
CHANNEL_FIELDS = (
    "accel_x_g", "accel_y_g", "accel_z_g",
    "gyro_x_dps", "gyro_y_dps", "gyro_z_dps",
)
CSV_FIELDS = (
    "session_id", "participant_id", "placement", "sensor_model", "source_kind", "source_ref", "license",
    "label", "timestamp_utc", "device_millis", *CHANNEL_FIELDS,
)


def parse_recording_name(path: Path) -> tuple[str, str] | None:
    match = FILENAME.fullmatch(path.name)
    if not match:
        return None
    subject = match.group("subject").upper()
    if path.parent.name.upper() != subject:
        raise ValueError(f"Thư mục chủ thể không khớp tên file: {path}")
    label = "FALL" if match.group("activity").upper().startswith("F") else "NORMAL"
    return subject, label


def parse_raw_row(line: str, path: Path, line_number: int) -> tuple[int, ...] | None:
    text = line.strip().rstrip(";, ")
    if not text:
        return None
    fields = [field.strip() for field in re.split(r"[;,]", text)]
    if len(fields) != 9:
        raise ValueError(f"{path}:{line_number}: SisFall cần đúng 9 giá trị, nhận {len(fields)}")
    try:
        values = tuple(int(field) for field in fields)
    except ValueError as exc:
        raise ValueError(f"{path}:{line_number}: giá trị cảm biến phải là số nguyên") from exc
    return values


def to_fallwatch_channels(raw: tuple[int, ...]) -> tuple[float, ...]:
    if len(raw) != 9:
        raise ValueError("Mỗi mẫu SisFall phải có 9 kênh")
    # SisFall order: ADXL345 acceleration, MMA8451Q acceleration, ITG3200 gyro.
    accel = tuple(value / ADXL345_COUNTS_PER_G for value in raw[:3])
    gyro = tuple(value / ITG3200_COUNTS_PER_DPS for value in raw[6:9])
    values = accel + gyro
    if not all(math.isfinite(value) for value in values):
        raise ValueError("Mẫu SisFall có giá trị không hữu hạn")
    return values


def lowpass_kernel(sample_rate_hz: int = SAMPLE_RATE_HZ, cutoff_hz: float = FILTER_CUTOFF_HZ,
                   taps: int = FILTER_TAPS) -> tuple[float, ...]:
    if taps < 3 or taps % 2 == 0 or not 0 < cutoff_hz < sample_rate_hz / 2:
        raise ValueError("Thông số FIR không hợp lệ")
    midpoint = taps // 2
    normalized_cutoff = cutoff_hz / sample_rate_hz
    coefficients = []
    for index in range(taps):
        offset = index - midpoint
        ideal = 2 * normalized_cutoff if offset == 0 else math.sin(2 * math.pi * normalized_cutoff * offset) / (math.pi * offset)
        window = 0.54 - 0.46 * math.cos(2 * math.pi * index / (taps - 1))
        coefficients.append(ideal * window)
    total = sum(coefficients)
    return tuple(value / total for value in coefficients)


def filter_and_decimate(samples: list[tuple[float, ...]]) -> list[tuple[float, ...]]:
    """Zero-phase FIR low-pass then decimate 200 Hz recordings to 50 Hz."""
    if len(samples) < FILTER_TAPS:
        raise ValueError(f"Cần ít nhất {FILTER_TAPS} mẫu cho bộ lọc chống alias")
    try:
        import numpy as np
    except ImportError as exc:
        raise RuntimeError("Thiếu NumPy. Cài môi trường TinyML bằng: python -m pip install -r tinyml/requirements.txt") from exc
    values = np.asarray(samples, dtype=np.float64)
    if values.ndim != 2 or values.shape[1] != 6 or not np.isfinite(values).all():
        raise ValueError("Dữ liệu SisFall phải có sáu kênh hữu hạn")
    kernel = np.asarray(lowpass_kernel(), dtype=np.float64)
    half = len(kernel) // 2
    filtered = np.column_stack([
        np.convolve(np.pad(values[:, channel], (half, half), mode="reflect"), kernel, mode="valid")
        for channel in range(values.shape[1])
    ])
    return [tuple(float(value) for value in row) for row in filtered[::DECIMATION]]


def import_recordings(input_root: Path, output_csv: Path, subjects: set[str]) -> dict:
    if not input_root.is_dir():
        raise ValueError(f"Không tìm thấy thư mục SisFall: {input_root}")
    selected = []
    subject_labels: dict[str, set[str]] = defaultdict(set)
    for path in sorted(input_root.rglob("*.txt")):
        info = parse_recording_name(path)
        if info is None:
            continue
        subject, label = info
        if subject not in subjects:
            continue
        selected.append((path, subject, label))
        subject_labels[subject].add(label)
    if not selected:
        raise ValueError("Không tìm thấy file SisFall thuộc danh sách --subjects")
    for label in ("NORMAL", "FALL"):
        count = sum(label in labels for labels in subject_labels.values())
        if count < 3:
            raise ValueError(f"Chỉ có {count} chủ thể chứa nhãn {label}; cần ít nhất 3 để chia train/validation/test theo chủ thể")

    output_csv.parent.mkdir(parents=True, exist_ok=True)
    rows_written = 0
    label_files: Counter[str] = Counter()
    with output_csv.open("w", newline="", encoding="utf-8") as output:
        writer = csv.DictWriter(output, fieldnames=CSV_FIELDS)
        writer.writeheader()
        for path, subject, label in selected:
            raw_samples = []
            with path.open(encoding="utf-8-sig") as source:
                for line_number, line in enumerate(source, start=1):
                    raw = parse_raw_row(line, path, line_number)
                    if raw is not None:
                        raw_samples.append(to_fallwatch_channels(raw))
            samples = filter_and_decimate(raw_samples)
            activity = path.stem.split("_")[0].upper()
            session_id = f"sisfall-{subject}-{activity}-{path.stem.split('_')[-1].upper()}"
            for index, values in enumerate(samples):
                writer.writerow({
                    "session_id": session_id,
                    "participant_id": subject,
                    "placement": "waist",
                    "sensor_model": "ADXL345+ITG3200",
                    "source_kind": "PUBLIC_DATASET",
                    "source_ref": DATASET_DOI,
                    "license": DATASET_LICENSE,
                    "label": label,
                    "timestamp_utc": "",
                    "device_millis": index * 1000 // TARGET_RATE_HZ,
                    **dict(zip(CHANNEL_FIELDS, values, strict=True)),
                })
            rows_written += len(samples)
            label_files[label] += 1

    manifest = {
        "dataset": "SisFall",
        "citation": "Sucerquia, A.; López, J.D.; Vargas-Bonilla, J.F. SisFall: A Fall and Movement Dataset. Sensors 2017, 17(1), 198.",
        "source_ref": DATASET_DOI,
        "license": DATASET_LICENSE,
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "source_kind": "PUBLIC_DATASET",
        "subjects": sorted(subject_labels),
        "recording_files": len(selected),
        "recordings_by_label": dict(label_files),
        "rows_written": rows_written,
        "source_sampling_rate_hz": SAMPLE_RATE_HZ,
        "output_sampling_rate_hz": TARGET_RATE_HZ,
        "anti_alias_filter": {"type": "Hamming-windowed FIR low-pass", "taps": FILTER_TAPS, "cutoff_hz": FILTER_CUTOFF_HZ},
        "source_channels_used": ["ADXL345 x/y/z", "ITG3200 x/y/z"],
        "source_channels_omitted": ["MMA8451Q x/y/z"],
        "placement": "waist",
        "sensor_model": "ADXL345+ITG3200",
        "known_limitations": [
            "SisFall recordings are staged activities/falls from a waist-mounted device, not spontaneous real-world falls.",
            "The waist placement matches FallWatch, but SisFall uses ADXL345+ITG3200 rather than MPU6050; this is a research baseline and must not be exported as a deployable firmware model.",
        ],
        "source_is_independently_verified": False,
    }
    manifest_path = output_csv.with_suffix(".manifest.json")
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True, help="SisFall root containing subject folders SA01/SE01, etc.")
    parser.add_argument("--subjects", required=True, help="Comma-separated subject codes; select a small subject-wise subset first.")
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "data/raw/sisfall_imu.csv")
    args = parser.parse_args()
    subjects = {item.strip().upper() for item in args.subjects.split(",") if item.strip()}
    if not subjects or any(not re.fullmatch(r"S[AE]\d{2}", item) for item in subjects):
        raise SystemExit("--subjects phải chứa mã dạng SA01,SE01; không đưa tên hoặc thông tin định danh vào đây")
    try:
        manifest = import_recordings(args.input, args.output, subjects)
    except (OSError, ValueError, RuntimeError) as exc:
        raise SystemExit(f"Lỗi nhập SisFall: {exc}") from exc
    print(f"Đã nhập {manifest['recording_files']} phiên, {manifest['rows_written']} mẫu 50 Hz vào {args.output}")
    print(f"Manifest provenance: {args.output.with_suffix('.manifest.json')}")
    print("Lưu ý: vị trí eo khớp FallWatch nhưng SisFall dùng cảm biến khác MPU6050; chỉ dùng làm baseline, không xuất model firmware.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
