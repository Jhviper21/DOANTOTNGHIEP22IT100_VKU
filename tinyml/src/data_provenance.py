SOURCE_KINDS = {"DEVICE", "PUBLIC_DATASET", "REPLAY", "FIXTURE", "UNKNOWN"}
FALL_SOURCE_KINDS = {"PUBLIC_DATASET", "REPLAY", "FIXTURE"}


def validate_recording_provenance(label: str, source_kind: str, line_number: int) -> tuple[str, str]:
    normalized_label = label.strip().upper()
    normalized_source = source_kind.strip().upper()
    if normalized_source not in SOURCE_KINDS:
        raise ValueError(f"Dòng {line_number}: source_kind {normalized_source!r} không hợp lệ")
    if normalized_label == "FALL" and normalized_source not in FALL_SOURCE_KINDS:
        raise ValueError(
            f"Dòng {line_number}: FALL cần source_kind PUBLIC_DATASET, REPLAY hoặc FIXTURE; "
            "không dùng dữ liệu ngã thu trên người hoặc không rõ nguồn."
        )
    return normalized_label, normalized_source
