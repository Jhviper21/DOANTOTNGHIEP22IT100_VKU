import sys
import unittest
from pathlib import Path


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from data_provenance import validate_recording_provenance


class DataProvenanceTests(unittest.TestCase):
    def test_fall_requires_declared_safe_source(self):
        for source in ("PUBLIC_DATASET", "REPLAY", "FIXTURE"):
            with self.subTest(source=source):
                self.assertEqual(validate_recording_provenance("fall", source, 8), ("FALL", source))
        for source in ("DEVICE", "UNKNOWN"):
            with self.subTest(source=source), self.assertRaisesRegex(ValueError, "FALL"):
                validate_recording_provenance("FALL", source, 8)
        with self.assertRaisesRegex(ValueError, "source_kind"):
            validate_recording_provenance("FALL", "invalid", 8)

    def test_normal_recording_can_be_live_device_data(self):
        self.assertEqual(validate_recording_provenance("normal", "device", 3), ("NORMAL", "DEVICE"))


if __name__ == "__main__":
    unittest.main()
