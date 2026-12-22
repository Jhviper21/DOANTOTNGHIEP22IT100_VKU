#!/usr/bin/env python3
"""Create a local secrets.h for a physical FallWatch ESP32-S3 device."""

from __future__ import annotations

import argparse
import getpass
import ipaddress
import os
import re
import tempfile
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
SKETCH_DIR = SCRIPT_DIR.parent / "fallwatch_mqtt"
TEMPLATE_PATH = SKETCH_DIR / "secrets.example.h"
OUTPUT_PATH = SKETCH_DIR / "secrets.h"
DEVICE_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
HOST_PATTERN = re.compile(r"^[A-Za-z0-9.-]+$")


def cpp_string(value: str) -> str:
    if any(ord(character) < 32 or ord(character) == 127 for character in value):
        raise ValueError("Giá trị không được chứa ký tự điều khiển.")
    escaped = value.replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


def validate_broker_host(host: str) -> str:
    normalized = host.strip()
    if not normalized or normalized.lower() in {"localhost", "0.0.0.0", "::", "::1"}:
        raise ValueError("MQTT_HOST phải là IP LAN hoặc hostname của broker, không phải địa chỉ loopback/wildcard.")
    try:
        address = ipaddress.ip_address(normalized)
    except ValueError:
        if re.fullmatch(r"[0-9.]+", normalized):
            raise ValueError("MQTT_HOST chứa địa chỉ IPv4 không hợp lệ.")
        if not HOST_PATTERN.fullmatch(normalized) or normalized.startswith(".") or normalized.endswith("."):
            raise ValueError("MQTT_HOST phải là IPv4 hoặc hostname hợp lệ.")
        return normalized
    if address.is_loopback or address.is_unspecified or address.version != 4:
        raise ValueError("MQTT_HOST phải là IPv4/hostname mà ESP32 truy cập được trên mạng.")
    return normalized


def validate_device_id(device_id: str) -> str:
    normalized = device_id.strip()
    if not DEVICE_ID_PATTERN.fullmatch(normalized) or normalized.lower().startswith("demo-"):
        raise ValueError("Device ID phải gồm chữ/số/_/-, tối đa 64 ký tự và không bắt đầu bằng demo-.")
    return normalized


def render_secrets(template: str, values: dict[str, str | int]) -> str:
    rendered = template
    for name in ("WIFI_SSID", "WIFI_PASSWORD", "MQTT_HOST", "MQTT_USERNAME", "MQTT_PASSWORD", "DEVICE_ID"):
        pattern = re.compile(rf'constexpr char {name}\[\] = "(?:\\.|[^"\\])*";')
        replacement = f"constexpr char {name}[] = {cpp_string(str(values[name]))};"
        rendered, count = pattern.subn(lambda _match: replacement, rendered)
        if count != 1:
            raise ValueError(f"Không tìm thấy đúng một khai báo {name} trong secrets.example.h.")
    rendered, count = re.subn(r"constexpr uint16_t MQTT_PORT = \d+;", f"constexpr uint16_t MQTT_PORT = {values['MQTT_PORT']};", rendered)
    if count != 1:
        raise ValueError("Không tìm thấy đúng một khai báo MQTT_PORT trong secrets.example.h.")
    return rendered


def ask_password(label: str) -> str:
    password = getpass.getpass(label)
    confirmation = getpass.getpass("Nhập lại để xác nhận: ")
    if password != confirmation:
        raise ValueError("Hai lần nhập mật khẩu không khớp.")
    return password


def write_private_file(path: Path, content: str, overwrite: bool) -> None:
    if path.is_symlink():
        raise ValueError(f"Từ chối ghi qua symbolic link: {path}")
    if path.exists() and not overwrite:
        raise FileExistsError(f"{path} đã tồn tại. Dùng --force nếu cần tạo lại.")
    temporary_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                         prefix=".secrets.", suffix=".tmp", delete=False) as temporary:
            temporary_path = Path(temporary.name)
            temporary.write(content)
            temporary.flush()
            os.fsync(temporary.fileno())
        temporary_path.chmod(0o600)
        os.replace(temporary_path, path)
        path.chmod(0o600)
    finally:
        if temporary_path is not None and temporary_path.exists():
            temporary_path.unlink()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--force", action="store_true", help="replace an existing secrets.h")
    args = parser.parse_args()
    if OUTPUT_PATH.exists() and not args.force:
        raise SystemExit(f"{OUTPUT_PATH} đã tồn tại. Dùng --force nếu cần tạo lại.")

    try:
        ssid = input("Wi-Fi SSID: ").strip()
        wifi_password = ask_password("Wi-Fi password (có thể để trống nếu mạng mở): ")
        host = validate_broker_host(input("MQTT broker IPv4/hostname (không nhập localhost): "))
        raw_port = input("MQTT port [1883]: ").strip() or "1883"
        port = int(raw_port)
        if not 1 <= port <= 65_535:
            raise ValueError("MQTT port phải trong khoảng 1–65535.")
        username = input("MQTT username: ").strip()
        mqtt_password = ask_password("MQTT password: ")
        device_id = validate_device_id(input("Device ID [esp32s3-01]: ").strip() or "esp32s3-01")
        if not ssid or not username or not mqtt_password:
            raise ValueError("SSID, MQTT username và MQTT password không được để trống.")

        values: dict[str, str | int] = {
            "WIFI_SSID": ssid,
            "WIFI_PASSWORD": wifi_password,
            "MQTT_HOST": host,
            "MQTT_PORT": port,
            "MQTT_USERNAME": username,
            "MQTT_PASSWORD": mqtt_password,
            "DEVICE_ID": device_id,
        }
        content = render_secrets(TEMPLATE_PATH.read_text(encoding="utf-8"), values)
        write_private_file(OUTPUT_PATH, content, overwrite=args.force)
    except (OSError, ValueError) as exc:
        raise SystemExit(str(exc)) from exc

    print(f"Đã tạo {OUTPUT_PATH} với quyền đọc/ghi riêng cho tài khoản hiện tại.")
    print("Đã dùng pin map mẫu trong secrets.example.h; đặt các output chưa đấu về -1 và giữ BATTERY_ADC_PIN=-1 cho tới khi có mạch chia áp.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
