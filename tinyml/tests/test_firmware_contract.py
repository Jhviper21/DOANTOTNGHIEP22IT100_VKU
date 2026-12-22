import sys
import tempfile
import unittest
from pathlib import Path


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from firmware_contract import (FIRMWARE_CHANNELS, FIRMWARE_CLASSES, GENERATED_HEADER_MARKER,
                               firmware_deployment_status, invalidate_generated_firmware_export,
                               validate_firmware_contract)


def valid_contract():
    return dict(
        input_shape=(1, 100, 6), output_shape=(1, 2), input_dtype="float32", output_dtype="float32",
        channels=FIRMWARE_CHANNELS, classes=FIRMWARE_CLASSES, window_samples=100,
        channel_mean=[0.0] * 6, channel_std=[1.0] * 6,
    )


class FirmwareContractTests(unittest.TestCase):
    def test_firmware_export_requires_every_recording_at_target_placement(self):
        sensor = {"MPU6050": 100}
        self.assertTrue(firmware_deployment_status({"wrist": 100}, "wrist", sensor, "MPU6050")[0])
        self.assertFalse(firmware_deployment_status({"waist": 100}, "wrist", sensor, "MPU6050")[0])
        self.assertFalse(firmware_deployment_status({"wrist": 100, "waist": 1}, "wrist", sensor, "MPU6050")[0])
        self.assertFalse(firmware_deployment_status({}, "wrist", sensor, "MPU6050")[0])

    def test_firmware_export_requires_known_matching_sensor_metadata(self):
        wrist = {"wrist": 100}
        self.assertFalse(firmware_deployment_status(wrist, "wrist", {"ADXL345+ITG3200": 100}, "MPU6050")[0])
        self.assertFalse(firmware_deployment_status(wrist, "wrist", {}, "MPU6050")[0])

    def test_accepts_expected_float_model_contract(self):
        validate_firmware_contract(**valid_contract())

    def test_rejects_mismatched_shape_or_tensor_type(self):
        for field, value in (("input_shape", (1, 99, 6)), ("output_shape", (1, 3)),
                             ("input_dtype", "int8"), ("output_dtype", "int8")):
            with self.subTest(field=field):
                contract = valid_contract()
                contract[field] = value
                with self.assertRaises(ValueError):
                    validate_firmware_contract(**contract)

    def test_rejects_reordered_channels_or_classes(self):
        for field, value in (("channels", tuple(reversed(FIRMWARE_CHANNELS))),
                             ("classes", ("FALL", "NORMAL"))):
            with self.subTest(field=field):
                contract = valid_contract()
                contract[field] = value
                with self.assertRaises(ValueError):
                    validate_firmware_contract(**contract)

    def test_rejects_invalid_normalization(self):
        for field, value in (("channel_mean", [0, 0, 0, 0, 0, float("nan")]),
                             ("channel_std", [1, 1, 1, 1, 1, 0])):
            with self.subTest(field=field):
                contract = valid_contract()
                contract[field] = value
                with self.assertRaises(ValueError):
                    validate_firmware_contract(**contract)

    def test_incompatible_export_removes_only_pipeline_generated_pair(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            header = root / "model_data.h"
            model = root / "fallwatch_v1.tflite"
            header.write_text(f"{GENERATED_HEADER_MARKER}\n", encoding="utf-8")
            model.write_bytes(b"old deployed model")
            invalidate_generated_firmware_export(header, model)
            self.assertFalse(header.exists())
            self.assertFalse(model.exists())

    def test_incompatible_export_refuses_to_delete_unrecognized_header(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            header = root / "model_data.h"
            model = root / "fallwatch_v1.tflite"
            header.write_text("// manually maintained\n", encoding="utf-8")
            model.write_bytes(b"old model")
            with self.assertRaisesRegex(ValueError, "không được pipeline nhận diện"):
                invalidate_generated_firmware_export(header, model)
            self.assertTrue(header.exists())
            self.assertTrue(model.exists())


if __name__ == "__main__":
    unittest.main()
