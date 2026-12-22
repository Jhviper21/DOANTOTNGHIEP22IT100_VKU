#!/usr/bin/env python3
"""Import only MPU6050 axes and activity labels from PIF v2 CSV recordings."""

from __future__ import annotations

import argparse
import csv
import json
import math
import re
from collections import Counter
from pathlib import Path


PAPER_NOMINAL_SAMPLE_RATE_HZ = 10
OBSERVED_TARGET_SAMPLE_RATE_HZ = 5
DATASET_DOI = "https://doi.org/10.17632/phb9y6cp5c.2"
ARTICLE_DOI = "https://doi.org/10.1016/j.procs.2024.04.120"
LICENSE = "CC-BY-4.0"
CHANNEL_FIELDS = (
    "accel_x_g", "accel_y_g", "accel_z_g",
    "gyro_x_dps", "gyro_y_dps", "gyro_z_dps",
)
CSV_FIELDS = (
    "session_id", "participant_id", "placement", "sensor_model", "source_kind",
    "source_ref", "license", "label", "timestamp_utc", "device_millis", *CHANNEL_FIELDS,
)

AXIS_ALIASES = {
    "accel_x_g": ("rawaccx", "accxraw", "accelx", "accx", "accelerationx"),
    "accel_y_g": ("rawaccy", "accyraw", "accely", "accy", "accelerationy"),
    "accel_z_g": ("rawaccz", "acczraw", "accelz", "accz", "accelerationz"),
    "gyro_x_dps": ("rawgyrox", "gyroxraw", "gyrox", "gyroscopex"),
    "gyro_y_dps": ("rawgyroy", "gyroyraw", "gyroy", "gyroscopey"),
    "gyro_z_dps": ("rawgyroz", "gyrozraw", "gyroz", "gyroscopez"),
}


def normalize_header(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", value.casefold())


def sniff_reader(source) -> csv.DictReader:
    sample = source.read(8192)
    source.seek(0)
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t")
    except csv.Error:
        dialect = csv.excel
    return csv.DictReader(source, dialect=dialect)


def find_column(fieldnames: list[str], aliases: tuple[str, ...], *, required: bool = True) -> str | None:
    normalized = {normalize_header(name): name for name in fieldnames}
    for alias in aliases:
        if alias in normalized:
            return normalized[alias]
    if required:
        raise ValueError(f"Thiếu cột CSV tương ứng một trong: {', '.join(aliases)}")
    return None


def parse_number(value: str | None) -> float | None:
    if value is None or not value.strip():
        return None
    try:
        number = float(value.strip())
    except ValueError:
        return None
    return number if math.isfinite(number) else None


def parse_elapsed_seconds(value: str | None) -> float | None:
    """Parse PIF elapsed time such as MM:SS.s or HH:MM:SS.s without calling it UTC."""
    if value is None:
        return None
    text = value.strip()
    match = re.fullmatch(r"(\d+):(\d{2})(?:\.(\d+))?", text)
    if match:
        fraction = float("0." + match.group(3)) if match.group(3) else 0.0
        return int(match.group(1)) * 60 + int(match.group(2)) + fraction
    match = re.fullmatch(r"(\d+):(\d{2}):(\d{2})(?:\.(\d+))?", text)
    if match:
        fraction = float("0." + match.group(4)) if match.group(4) else 0.0
        return int(match.group(1)) * 3600 + int(match.group(2)) * 60 + int(match.group(3)) + fraction
    return None


def normalize_participant(value: str | None, path: Path) -> str:
    if value and value.strip():
        cleaned = value.strip()
        cleaned = re.sub(r"\.0+$", "", cleaned)
        # PIF uses pseudonymous PID codes; keep only the code, never participant metadata.
        match = re.search(r"(?:pid[_\s-]*)?([a-z]*\d+)", cleaned, re.IGNORECASE)
        if match:
            return f"pif-{match.group(1).lower()}"
    match = re.search(r"pid[_\s-]*([a-z]*\d+)", str(path), re.IGNORECASE)
    if match:
        return f"pif-{match.group(1).lower()}"
    raise ValueError(f"Không xác định được mã PID ẩn danh trong CSV hoặc đường dẫn: {path.name}")


def trial_code(value: str | None, path: Path) -> str:
    if value and value.strip():
        cleaned = re.sub(r"[^a-zA-Z0-9]+", "", value.strip()).lower()
        if cleaned:
            return cleaned
    match = re.search(r"(?:tr|trial)[_\s-]*(\d+)", path.stem, re.IGNORECASE)
    return f"trial{match.group(1)}" if match else "trial1"


def label_from_activity(value: str) -> str:
    normalized = value.strip().casefold()
    if not normalized:
        raise ValueError("Nhãn hoạt động rỗng")
    return "FALL" if re.search(r"\bfall\b", normalized) else "NORMAL"


def convert_axis_values(values: tuple[float, ...], accel_unit: str, gyro_unit: str,
                        accel_lsb_per_g: float | None, gyro_lsb_per_dps: float | None) -> tuple[float, ...]:
    accel = values[:3]
    gyro = values[3:]
    if accel_unit == "mg":
        accel = tuple(value / 1000.0 for value in accel)
    elif accel_unit == "counts":
        if accel_lsb_per_g is None or accel_lsb_per_g <= 0:
            raise ValueError("Dữ liệu gia tốc dạng counts cần --accel-lsb-per-g theo đúng cấu hình nguồn")
        accel = tuple(value / accel_lsb_per_g for value in accel)
    if gyro_unit == "rad/s":
        gyro = tuple(value * 180.0 / math.pi for value in gyro)
    elif gyro_unit == "counts":
        if gyro_lsb_per_dps is None or gyro_lsb_per_dps <= 0:
            raise ValueError("Dữ liệu gyro dạng counts cần --gyro-lsb-per-dps theo đúng cấu hình nguồn")
        gyro = tuple(value / gyro_lsb_per_dps for value in gyro)
    return (*accel, *gyro)


def import_recordings(input_root: Path, output_csv: Path, accel_unit: str, gyro_unit: str,
                      accel_lsb_per_g: float | None, gyro_lsb_per_dps: float | None) -> dict:
    if not input_root.is_dir():
        raise ValueError(f"Không tìm thấy thư mục PIF v2 đã giải nén: {input_root}")
    candidates = sorted(input_root.rglob("*.csv"))
    if not candidates:
        raise ValueError("Không tìm thấy CSV trong thư mục PIF v2")

    output_csv.parent.mkdir(parents=True, exist_ok=True)
    rows_written = 0
    files_processed = 0
    files_ignored = 0
    rows_skipped = 0
    rows_skipped_out_of_range = 0
    elapsed_wraps_total = 0
    labels: Counter[str] = Counter()
    participants: set[str] = set()

    with output_csv.open("w", newline="", encoding="utf-8") as output:
        writer = csv.DictWriter(output, fieldnames=CSV_FIELDS)
        writer.writeheader()
        for path in candidates:
            with path.open(newline="", encoding="utf-8-sig") as source:
                reader = sniff_reader(source)
                fields = reader.fieldnames or []
                try:
                    columns = {channel: find_column(fields, aliases) for channel, aliases in AXIS_ALIASES.items()}
                    label_column = find_column(fields, ("label", "activity", "activities"))
                except ValueError:
                    # PIF v2 contains only a few relevant IMU CSV files among other possible exports.
                    files_ignored += 1
                    continue
                pid_column = find_column(fields, ("pid", "participantid", "participant"), required=False)
                trial_column = find_column(fields, ("trial", "trialnumber", "trialno"), required=False)
                time_column = find_column(fields, ("datetime", "timestamp", "time"))

                file_participant: str | None = None
                file_trial: str | None = None
                session_rows: list[dict] = []
                first_elapsed_seconds: float | None = None
                previous_elapsed_seconds: float | None = None
                elapsed_wrap_offset = 0.0
                elapsed_wraps = 0
                for line_number, row in enumerate(reader, start=2):
                    if not any(value and value.strip() for value in row.values() if value is not None):
                        rows_skipped += 1
                        continue
                    this_participant = normalize_participant(row.get(pid_column) if pid_column else None, path)
                    this_trial = trial_code(row.get(trial_column) if trial_column else None, path)
                    if file_participant is not None and (this_participant != file_participant or this_trial != file_trial):
                        raise ValueError(f"{path}:{line_number}: PID/trial thay đổi bên trong một file; hãy tách file trước khi nhập")
                    file_participant, file_trial = this_participant, this_trial
                    source_elapsed_seconds = parse_elapsed_seconds(row.get(time_column))
                    if source_elapsed_seconds is None:
                        rows_skipped += 1
                        continue
                    elapsed_seconds = source_elapsed_seconds + elapsed_wrap_offset
                    if previous_elapsed_seconds is not None and elapsed_seconds < previous_elapsed_seconds:
                        if previous_elapsed_seconds - elapsed_seconds > 1800:
                            elapsed_wrap_offset += 3600
                            elapsed_seconds += 3600
                            elapsed_wraps += 1
                        else:
                            raise ValueError(f"{path}:{line_number}: cột Datetime bị đảo thứ tự")
                    previous_elapsed_seconds = elapsed_seconds
                    if first_elapsed_seconds is None:
                        first_elapsed_seconds = elapsed_seconds
                    elapsed_millis = round((elapsed_seconds - first_elapsed_seconds) * 1000)
                    try:
                        label = label_from_activity(row.get(label_column) or "")
                    except ValueError:
                        rows_skipped += 1
                        continue
                    raw_values = tuple(parse_number(row.get(columns[channel])) for channel in CHANNEL_FIELDS)
                    if any(value is None for value in raw_values):
                        rows_skipped += 1
                        continue
                    values = convert_axis_values(raw_values, accel_unit, gyro_unit,
                                                 accel_lsb_per_g, gyro_lsb_per_dps)  # type: ignore[arg-type]
                    if not all(math.isfinite(value) for value in values):
                        rows_skipped += 1
                        continue
                    # The MPU6050 full-scale ranges top out at ±16 g and ±2000 dps.
                    if any(abs(value) > 16 for value in values[:3]) or any(abs(value) > 2000 for value in values[3:]):
                        rows_skipped_out_of_range += 1
                        continue
                    session_rows.append({
                        "session_id": f"pif-v2-{file_participant}-{file_trial}",
                        "participant_id": file_participant,
                        "placement": "waist",
                        "sensor_model": "MPU6050",
                        "source_kind": "PUBLIC_DATASET",
                        "source_ref": DATASET_DOI,
                        "license": LICENSE,
                        "label": label,
                        "timestamp_utc": "",
                        "device_millis": elapsed_millis,
                        **dict(zip(CHANNEL_FIELDS, values, strict=True)),
                    })
                elapsed_wraps_total += elapsed_wraps
                if session_rows:
                    files_processed += 1
                    participants.add(file_participant or "")
                    for normalized_row in session_rows:
                        writer.writerow(normalized_row)
                        labels[normalized_row["label"]] += 1
                        rows_written += 1

    if rows_written == 0:
        output_csv.unlink(missing_ok=True)
        raise ValueError("Không tìm thấy bản ghi PIF v2 hợp lệ có đủ sáu trục IMU và nhãn")

    manifest = {
        "dataset": "Physiological and Inertial Features based Dataset for Falls and Activities: PIF v2",
        "citation": "Kaur, R., Sharma, R., & Dhaliwal, M. K. (2024). Physiological and Inertial Features based Dataset for Falls and Activities: PIF v2. Procedia Computer Science, 235, 1268-1277.",
        "source_ref": DATASET_DOI,
        "article_ref": ARTICLE_DOI,
        "license": LICENSE,
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "source_kind": "PUBLIC_DATASET",
        "paper_nominal_sampling_rate_hz": PAPER_NOMINAL_SAMPLE_RATE_HZ,
        "observed_median_sampling_rate_hz": OBSERVED_TARGET_SAMPLE_RATE_HZ,
        "output_sampling_rate_hz": OBSERVED_TARGET_SAMPLE_RATE_HZ,
        "placement": "waist",
        "sensor_model": "MPU6050",
        "participants_included": sorted(participants),
        "recording_files_processed": files_processed,
        "elapsed_hour_rollovers_unwrapped": elapsed_wraps_total,
        "csv_files_ignored": files_ignored,
        "rows_written": rows_written,
        "rows_skipped_missing_or_invalid": rows_skipped,
        "rows_skipped_out_of_sensor_range": rows_skipped_out_of_range,
        "rows_by_binary_label": dict(labels),
        "binary_label_mapping": "activity label containing 'fall' -> FALL; all other non-empty labels -> NORMAL",
        "channel_source_units": {"accelerometer": accel_unit, "gyroscope": gyro_unit},
        "unit_interpretation_note": "g and dps were selected from observed value magnitudes (stationary Acc norm near 1; gyro values in a plausible dps range); the original sensor full-scale setup is not stated in the paper.",
        "scale_used": {"accel_lsb_per_g": accel_lsb_per_g, "gyro_lsb_per_dps": gyro_lsb_per_dps},
        "source_channels_used": list(CHANNEL_FIELDS),
        "source_channels_omitted": ["ECG, EMG, GSR, temperature, angles, participant demographics and medical metadata"],
        "known_limitations": [
            "The paper reports 10 Hz, but all 54 CSV Datetime columns inspected here have a median interval of 0.2 seconds (5 Hz). The importer preserves those elapsed timestamps; preprocessing targets 5 Hz rather than inventing missing 10 Hz samples.",
            "FallWatch firmware has an experimental 5 Hz profile aligned to these observed timestamps. This makes the data rate compatible for a prototype export, but does not validate real-world fall-detection safety.",
            "The source paper does not state the MPU6050 full-scale ranges used for all recordings. Raw-count imports require scale values verified from the source data/configuration.",
            "Falls are performed activities in the dataset and do not represent spontaneous real-world falls.",
            "This importer does not open or copy Participants.xlsx or other demographic/medical fields.",
        ],
        "source_is_independently_verified": False,
    }
    output_csv.with_suffix(".manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True, help="PIF v2 root after extracting Download All")
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "data/raw/pif_v2_mpu6050.csv")
    parser.add_argument("--accel-unit", choices=("g", "mg", "counts"), required=True)
    parser.add_argument("--gyro-unit", choices=("dps", "rad/s", "counts"), required=True)
    parser.add_argument("--accel-lsb-per-g", type=float, help="Required for raw counts; use only the verified MPU6050 range")
    parser.add_argument("--gyro-lsb-per-dps", type=float, help="Required for raw counts; use only the verified MPU6050 range")
    args = parser.parse_args()
    if args.accel_unit == "counts" and args.accel_lsb_per_g is None:
        parser.error("--accel-unit counts cần --accel-lsb-per-g đã xác minh")
    if args.gyro_unit == "counts" and args.gyro_lsb_per_dps is None:
        parser.error("--gyro-unit counts cần --gyro-lsb-per-dps đã xác minh")
    try:
        manifest = import_recordings(args.input, args.output, args.accel_unit, args.gyro_unit,
                                     args.accel_lsb_per_g, args.gyro_lsb_per_dps)
    except (OSError, ValueError) as exc:
        raise SystemExit(f"Lỗi nhập PIF v2: {exc}") from exc
    print(f"Đã nhập {manifest['recording_files_processed']} file, {manifest['rows_written']} mẫu; giữ timestamp nguồn, baseline mục tiêu 5 Hz vào {args.output}")
    print(f"Manifest: {args.output.with_suffix('.manifest.json')}")
    print("Giữ baseline 5 Hz theo timestamp CSV; tương thích tần số với profile firmware thử nghiệm 5 Hz, chưa xác nhận an toàn.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
