import unittest
import contextlib
import io
from pathlib import Path
import sys
import tempfile
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import configure_secrets


class ConfigureSecretsTests(unittest.TestCase):
    def test_rejects_loopback_and_wildcard_broker_hosts(self):
        for host in ("localhost", "127.0.0.1", "0.0.0.0", "::1", ""):
            with self.subTest(host=host), self.assertRaises(ValueError):
                configure_secrets.validate_broker_host(host)

    def test_accepts_lan_ipv4_and_hostname(self):
        self.assertEqual(configure_secrets.validate_broker_host(" 192.168.1.10 "), "192.168.1.10")
        self.assertEqual(configure_secrets.validate_broker_host("broker.lan"), "broker.lan")

    def test_rejects_invalid_ip_and_hostname_characters(self):
        for host in ("999.999.999.999", "broker name", "broker/path"):
            with self.subTest(host=host), self.assertRaises(ValueError):
                configure_secrets.validate_broker_host(host)

    def test_device_id_must_be_physical_namespace_safe(self):
        self.assertEqual(configure_secrets.validate_device_id(" esp32s3-01 "), "esp32s3-01")
        for device_id in ("demo-01", "has space", "x" * 65):
            with self.subTest(device_id=device_id), self.assertRaises(ValueError):
                configure_secrets.validate_device_id(device_id)

    def test_escapes_credentials_and_preserves_optional_hardware_defaults(self):
        template = configure_secrets.TEMPLATE_PATH.read_text(encoding="utf-8")
        values = {
            "WIFI_SSID": 'Family "WiFi"',
            "WIFI_PASSWORD": "pass\\word",
            "MQTT_HOST": "192.168.1.10",
            "MQTT_PORT": 1883,
            "MQTT_USERNAME": "device_user",
            "MQTT_PASSWORD": "mqtt\\secret",
            "DEVICE_ID": "esp32s3-01",
        }
        rendered = configure_secrets.render_secrets(template, values)
        self.assertIn(r'WIFI_SSID[] = "Family \"WiFi\"";', rendered)
        self.assertIn(r'WIFI_PASSWORD[] = "pass\\word";', rendered)
        self.assertIn("MQTT_PORT = 1883;", rendered)
        self.assertIn("#define SOS_BUTTON_PIN_2 -1", rendered)
        self.assertIn("#define BATTERY_ADC_PIN -1", rendered)

    def test_rejects_newlines_in_cpp_string_values(self):
        with self.assertRaises(ValueError):
            configure_secrets.cpp_string("ssid\nconstexpr bool INJECTED = true;")

    def test_secret_file_is_written_with_owner_only_permissions(self):
        import tempfile

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "secrets.h"
            configure_secrets.write_private_file(path, "local test", overwrite=False)
            self.assertEqual(path.read_text(encoding="utf-8"), "local test")
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_existing_secret_file_is_not_replaced_without_force(self):
        import tempfile

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "secrets.h"
            path.write_text("existing", encoding="utf-8")
            with self.assertRaises(FileExistsError):
                configure_secrets.write_private_file(path, "replacement", overwrite=False)
            self.assertEqual(path.read_text(encoding="utf-8"), "existing")

    def test_interactive_flow_writes_private_config_without_printing_credentials(self):
        with tempfile.TemporaryDirectory() as directory:
            output_path = Path(directory) / "secrets.h"
            responses = iter(["My WiFi", "192.168.1.10", "", "device_user", "esp32s3-01"])
            passwords = iter(["wifi-secret", "wifi-secret", "mqtt-secret", "mqtt-secret"])
            terminal_output = io.StringIO()
            with mock.patch.object(configure_secrets, "OUTPUT_PATH", output_path), \
                 mock.patch("builtins.input", side_effect=lambda _prompt: next(responses)), \
                 mock.patch("getpass.getpass", side_effect=lambda _prompt: next(passwords)), \
                 mock.patch("sys.argv", ["configure_secrets.py"]), \
                 contextlib.redirect_stdout(terminal_output):
                self.assertEqual(configure_secrets.main(), 0)
            content = output_path.read_text(encoding="utf-8")
            self.assertIn('WIFI_PASSWORD[] = "wifi-secret";', content)
            self.assertIn('MQTT_PASSWORD[] = "mqtt-secret";', content)
            self.assertEqual(output_path.stat().st_mode & 0o777, 0o600)
            self.assertNotIn("wifi-secret", terminal_output.getvalue())
            self.assertNotIn("mqtt-secret", terminal_output.getvalue())


if __name__ == "__main__":
    unittest.main()
