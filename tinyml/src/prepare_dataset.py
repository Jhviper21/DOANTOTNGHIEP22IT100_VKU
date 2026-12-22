#!/usr/bin/env python3
"""Split MPU6050 recordings by session, then create fixed-length activity windows."""

from __future__ import annotations

import argparse
import csv
import json
import math
from collections import Counter, defaultdict
from pathlib import Path
from statistics import median

try:
    import numpy as np
except ImportError:  # Allow cadence validation helpers to be tested without the ML environment.
    np = None
from data_provenance import SOURCE_KINDS, validate_recording_provenance


ROOT = Path(__file__).resolve().parents[1]
CHANNELS = (
    "accel_x_g", "accel_y_g", "accel_z_g",
    "gyro_x_dps", "gyro_y_dps", "gyro_z_dps",
)


def read_recordings(path: Path, classes: list[str]) -> list[dict]:
    if not path.is_file():
        raise ValueError(
            f"Chưa tìm thấy CSV dữ liệu: {path}. Hãy thu/nhập các phiên MPU6050 theo hướng dẫn "
            "tinyml/README.md trước khi chuẩn bị dataset; chỉ dùng dữ liệu FALL từ nguồn có quyền "
            "phù hợp hoặc fixture cơ học an toàn, không yêu cầu người thực hiện động tác ngã."
        )
    required = {"session_id", "label", "device_millis", *CHANNELS}
    rows: list[dict] = []
    with path.open(newline="", encoding="utf-8-sig") as source:
        reader = csv.DictReader(source)
        missing = required - set(reader.fieldnames or ())
        if missing:
            raise ValueError(f"CSV thiếu các cột bắt buộc: {', '.join(sorted(missing))}")
        for line_number, row in enumerate(reader, start=2):
            raw_label = row["label"].strip().upper()
            session = row["session_id"].strip()
            if raw_label not in classes:
                raise ValueError(f"Dòng {line_number}: nhãn {raw_label!r} không thuộc {classes}")
            if not session:
                raise ValueError(f"Dòng {line_number}: session_id rỗng")
            label, source_kind = validate_recording_provenance(
                raw_label, row.get("source_kind") or "UNKNOWN", line_number
            )
            try:
                millis = int(row["device_millis"])
                values = [float(row[channel]) for channel in CHANNELS]
            except (TypeError, ValueError) as exc:
                raise ValueError(f"Dòng {line_number}: dữ liệu thời gian hoặc IMU không hợp lệ") from exc
            if not 0 <= millis <= 0xFFFFFFFF:
                raise ValueError(f"Dòng {line_number}: device_millis phải nằm trong miền uint32")
            if not all(math.isfinite(value) for value in values):
                raise ValueError(f"Dòng {line_number}: giá trị IMU NaN/Inf")
            rows.append({**row, "session_id": session, "label": label, "source_kind": source_kind,
                         "device_millis": millis, "values": values})
    if not rows:
        raise ValueError(f"Không có bản ghi trong {path}")
    return rows


def split_groups(rows: list[dict], group_field: str, classes: list[str], fractions: dict,
                 seed: int, attempts: int) -> dict[str, set[str]]:
    group_labels: dict[str, Counter] = defaultdict(Counter)
    for row in rows:
        group = row.get(group_field, "").strip()
        if not group:
            raise ValueError(f"Cột nhóm {group_field!r} rỗng; không thể ngăn rò rỉ giữa các tập")
        group_labels[group][row["label"]] += 1
    for label in classes:
        count = sum(label in counts for counts in group_labels.values())
        if count < 3:
            raise ValueError(
                f"Nhãn {label} chỉ xuất hiện ở {count} nhóm {group_field}; cần ít nhất 3 nhóm "
                "độc lập để có mặt trong train/validation/test. Hãy thu thêm phiên thật."
            )

    names = list(group_labels)
    target = {part: float(fractions[part]) for part in ("train", "validation", "test")}
    total_by_class = Counter(row["label"] for row in rows)
    total = len(rows)
    rng = np.random.default_rng(seed)
    best: tuple[float, dict[str, set[str]]] | None = None
    for _ in range(max(1, attempts)):
        shuffled = list(np.asarray(names, dtype=object)[rng.permutation(len(names))])
        assignment: dict[str, set[str]] = {part: set() for part in target}
        counts: dict[str, Counter] = {part: Counter() for part in target}
        sizes = Counter()
        for group in shuffled:
            group_size = sum(group_labels[str(group)].values())
            group_counts = group_labels[str(group)]

            def score_change(part: str) -> float:
                before = (sizes[part] / total - target[part]) ** 2
                after = ((sizes[part] + group_size) / total - target[part]) ** 2
                for label in classes:
                    before += (counts[part][label] / total_by_class[label] - target[part]) ** 2
                    after += ((counts[part][label] + group_counts[label]) / total_by_class[label]
                              - target[part]) ** 2
                return after - before

            # Compare the change caused by assigning this group. Comparing current
            # error alone can keep choosing underfilled validation/test partitions
            # and leave the larger training partition empty.
            part = min(target, key=lambda key: (score_change(key), len(assignment[key])))
            assignment[part].add(str(group))
            sizes[part] += group_size
            counts[part].update(group_counts)
        if any(not assignment[p] or any(counts[p][label] == 0 for label in classes) for p in target):
            continue
        score = sum((sizes[p] / total - target[p]) ** 2 for p in target)
        score += sum((counts[p][label] / total_by_class[label] - target[p]) ** 2
                     for p in target for label in classes)
        if best is None or score < best[0]:
            best = score, assignment
    if best is None:
        raise ValueError("Không tìm được cách chia session có đủ mọi nhãn trong cả 3 tập. "
                         "Thu thêm session độc lập cho từng nhãn rồi chạy lại.")
    assignment = best[1]
    if any(assignment[a] & assignment[b] for a, b in (("train", "validation"), ("train", "test"), ("validation", "test"))):
        raise RuntimeError("Lỗi nội bộ: session bị trùng giữa các tập")
    return assignment


def make_windows(rows: list[dict], groups: set[str], labels: list[str], window_size: int,
                 stride: int, expected_interval_ms: float, max_gap_factor: float,
                 sampling_tolerance_fraction: float = 0.1,
                 group_field: str = "session_id") -> tuple[np.ndarray, np.ndarray, dict]:
    if np is None:
        raise RuntimeError("NumPy is required to build model windows; install tinyml/requirements.txt")
    if expected_interval_ms <= 0 or not 0 <= sampling_tolerance_fraction < 1:
        raise ValueError("Khoảng lấy mẫu phải dương và sampling_tolerance_fraction phải từ 0 đến dưới 1")
    by_session: dict[str, list[dict]] = defaultdict(list)
    for row in rows:
        if row.get(group_field, "").strip() in groups:
            by_session[row["session_id"]].append(row)
    samples: list[np.ndarray] = []
    targets: list[int] = []
    class_counts = Counter()
    max_gap_ms = expected_interval_ms * max_gap_factor
    for session_rows in by_session.values():
        for segment in uniform_segments(session_rows, window_size, expected_interval_ms,
                                        max_gap_ms, sampling_tolerance_fraction):
            _append_segment(segment, labels, window_size, stride, samples, targets, class_counts)
    if not samples:
        return np.empty((0, window_size, len(CHANNELS)), dtype=np.float32), np.empty((0,), dtype=np.int64), {}
    return np.asarray(samples, dtype=np.float32), np.asarray(targets, dtype=np.int64), dict(class_counts)


def uniform_segments(rows: list[dict], window_size: int, expected_interval_ms: float,
                     max_gap_ms: float, sampling_tolerance_fraction: float) -> list[list[dict]]:
    """Split on labels/gaps/resets, unwrap millis(), and resample each usable run."""
    segments: list[list[dict]] = []
    segment: list[dict] = []
    previous_millis: int | None = None
    timeline_ms = 0

    def flush() -> None:
        if segment:
            segments.append(_uniform_segment(segment, window_size, expected_interval_ms,
                                             sampling_tolerance_fraction))

    for row in rows:
        millis = row["device_millis"]
        interval_ms = None if previous_millis is None else (millis - previous_millis) & 0xFFFFFFFF
        split = bool(segment and (row["label"] != segment[-1]["label"] or
                                  interval_ms is None or interval_ms == 0 or
                                  interval_ms > max_gap_ms))
        if split:
            flush()
            segment = []
            previous_millis = None
            timeline_ms = 0
            interval_ms = None
        if interval_ms is not None:
            timeline_ms += interval_ms
        segment.append({**row, "_timeline_ms": timeline_ms})
        previous_millis = millis
    flush()
    return segments


def _uniform_segment(segment: list[dict], window_size: int, expected_interval_ms: float,
                     sampling_tolerance_fraction: float) -> list[dict]:
    if len(segment) < window_size:
        return [{"label": row["label"], "values": row["values"]} for row in segment]
    times = [float(row["_timeline_ms"]) for row in segment]
    median_interval_ms = float(median(right - left for left, right in zip(times, times[1:])))
    relative_error = abs(median_interval_ms - expected_interval_ms) / expected_interval_ms
    if relative_error > sampling_tolerance_fraction:
        observed_rate_hz = 1000 / median_interval_ms
        raise ValueError(
            f"Session {segment[0]['session_id']!r} có tần số lấy mẫu khoảng {observed_rate_hz:.2f} Hz "
            f"(mục tiêu {1000 / expected_interval_ms:.2f} Hz, sai lệch cho phép "
            f"±{sampling_tolerance_fraction:.0%}); không thể tạo cửa sổ đúng thời gian. "
            "Hãy kiểm tra collector/firmware và thu lại session."
        )

    duration_ms = times[-1] - times[0]
    grid_count = math.floor(duration_ms / expected_interval_ms + 1e-9) + 1
    uniform_rows: list[dict] = []
    right_index = 1
    for index in range(grid_count):
        grid_time = times[0] + index * expected_interval_ms
        while right_index < len(times) - 1 and times[right_index] < grid_time:
            right_index += 1
        left_index = max(0, right_index - 1)
        left_time, right_time = times[left_index], times[right_index]
        fraction = 0.0 if right_time == left_time else (grid_time - left_time) / (right_time - left_time)
        values = [left + (right - left) * fraction
                  for left, right in zip(segment[left_index]["values"], segment[right_index]["values"])]
        uniform_rows.append({"label": segment[0]["label"], "values": values})
    return uniform_rows


def _append_segment(segment: list[dict], labels: list[str], window_size: int, stride: int,
                    samples: list[np.ndarray], targets: list[int], class_counts: Counter) -> None:
    if len(segment) < window_size:
        return
    label_id = labels.index(segment[0]["label"])
    for start in range(0, len(segment) - window_size + 1, stride):
        samples.append(np.asarray([r["values"] for r in segment[start:start + window_size]], dtype=np.float32))
        targets.append(label_id)
        class_counts[segment[0]["label"]] += 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--csv", type=Path, default=ROOT / "data/raw/imu.csv")
    parser.add_argument("--config", type=Path, default=ROOT / "config/default.json")
    parser.add_argument("--output", type=Path, default=ROOT / "data/processed")
    args = parser.parse_args()
    if np is None:
        raise SystemExit("NumPy is required; install with: python -m pip install -r tinyml/requirements.txt")
    config = json.loads(args.config.read_text(encoding="utf-8"))
    classes = config["classes"]
    split_config = config["split"]
    fractions = {part: split_config[part] for part in ("train", "validation", "test")}
    if not math.isclose(sum(fractions.values()), 1.0, abs_tol=1e-6):
        raise ValueError("Tỷ lệ train/validation/test phải cộng bằng 1")
    rows = read_recordings(args.csv, classes)
    group_field = config["group_by"]
    groups = split_groups(rows, group_field, classes, fractions,
                          split_config["seed"], split_config["search_attempts"])
    window_size = round(config["sampling_rate_hz"] * config["window_duration_seconds"])
    stride = max(1, round(window_size * (1 - config["overlap"])))
    expected_interval = 1000 / config["sampling_rate_hz"]
    sampling_tolerance = float(config.get("sampling_tolerance_fraction", 0.1))
    arrays: dict[str, np.ndarray] = {}
    metadata = {
        "source_csv": str(args.csv), "group_by": group_field, "classes": classes,
        "channels": list(CHANNELS), "channel_units": ["g", "g", "g", "deg/s", "deg/s", "deg/s"],
        "sampling_rate_hz": config["sampling_rate_hz"], "window_size_samples": window_size,
        "sampling_tolerance_fraction": sampling_tolerance,
        "sampling_resampling_method": "linear interpolation on a uniform time grid",
        "stride_samples": stride, "window_duration_seconds": config["window_duration_seconds"],
        "split_fractions": fractions, "split_groups": {}, "window_counts": {},
        "data_provenance": {
            "source_kind_counts": dict(Counter(row["source_kind"] for row in rows)),
            "rows_total": len(rows),
            "rows_with_declared_source": sum(row["source_kind"] != "UNKNOWN" for row in rows),
            "source_kind_is_operator_declared": True,
            "source_is_independently_verified": False,
        },
        "placement_counts": dict(Counter(row.get("placement", "UNKNOWN").strip().lower() or "UNKNOWN" for row in rows)),
        "sensor_model_counts": dict(Counter(row.get("sensor_model", "UNKNOWN").strip().upper() or "UNKNOWN" for row in rows)),
        "source_reference_counts": dict(Counter(row.get("source_ref", "").strip() or "UNSPECIFIED" for row in rows)),
        "license_counts": dict(Counter(row.get("license", "").strip() or "UNSPECIFIED" for row in rows)),
    }
    for part in ("train", "validation", "test"):
        x, y, class_counts = make_windows(rows, groups[part], classes, window_size, stride,
                                         expected_interval, config["max_gap_factor"], sampling_tolerance,
                                         group_field=group_field)
        if not len(y) or any(class_counts.get(label, 0) == 0 for label in classes):
            raise ValueError(f"Tập {part} thiếu cửa sổ của một hoặc nhiều nhãn. Thu thêm dữ liệu mỗi lớp.")
        arrays[f"{part}_x"] = x
        arrays[f"{part}_y"] = y
        metadata["split_groups"][part] = sorted(groups[part])
        metadata["window_counts"][part] = class_counts
    args.output.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(args.output / "dataset.npz", **arrays)
    (args.output / "metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    print(f"Đã tạo {args.output / 'dataset.npz'}; chia theo {group_field} trước khi cắt cửa sổ.")
    for part, counts in metadata["window_counts"].items():
        print(f"{part}: {sum(counts.values())} cửa sổ — {counts}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, KeyError) as exc:
        raise SystemExit(f"Lỗi chuẩn bị dataset: {exc}") from exc
