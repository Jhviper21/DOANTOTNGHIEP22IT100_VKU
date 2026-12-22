import math
import csv
import sys
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from import_sisfall import import_recordings, lowpass_kernel, parse_raw_row, parse_recording_name, to_fallwatch_channels


class SisFallImportTests(unittest.TestCase):
    def test_parses_subject_activity_and_trial_filename(self):
        self.assertEqual(parse_recording_name(Path("SA01/D01_SA01_T1.txt")), ("SA01", "NORMAL"))
        self.assertEqual(parse_recording_name(Path("SE06/F05_SE06_R02.txt")), ("SE06", "FALL"))
        self.assertIsNone(parse_recording_name(Path("SA01/Readme.txt")))

    def test_rejects_subject_folder_mismatch(self):
        with self.assertRaisesRegex(ValueError, "không khớp"):
            parse_recording_name(Path("SA02/D01_SA01_T1.txt"))

    def test_parses_nine_sensor_channels_with_optional_trailing_separator(self):
        row = parse_raw_row("-9, -257, -25, 84, 247, 27, -120, -987, 63;", Path("sample.txt"), 1)
        self.assertEqual(row, (-9, -257, -25, 84, 247, 27, -120, -987, 63))
        self.assertIsNone(parse_raw_row("  ;", Path("sample.txt"), 2))
        with self.assertRaisesRegex(ValueError, "đúng 9"):
            parse_raw_row("1;2;3", Path("sample.txt"), 3)

    def test_converts_adxl_and_itg_channels_to_firmware_units(self):
        converted = to_fallwatch_channels((0, 256, -256, 500, 500, 500, 14375, -14375, 0))
        self.assertEqual(converted, (0.0, 1.0, -1.0, 1000.0, -1000.0, 0.0))

    def test_antialias_filter_kernel_is_normalized_and_symmetric(self):
        kernel = lowpass_kernel()
        self.assertEqual(len(kernel), 81)
        self.assertAlmostEqual(sum(kernel), 1.0, places=12)
        for left, right in zip(kernel, reversed(kernel), strict=True):
            self.assertTrue(math.isclose(left, right, rel_tol=0, abs_tol=1e-12))

    def test_antialias_filter_rejects_frequency_that_would_fold_into_50hz_stream(self):
        kernel = lowpass_kernel()
        frequency_hz = 40
        real = sum(value * math.cos(2 * math.pi * frequency_hz * index / 200)
                   for index, value in enumerate(kernel))
        imaginary = sum(-value * math.sin(2 * math.pi * frequency_hz * index / 200)
                        for index, value in enumerate(kernel))
        self.assertLess(math.hypot(real, imaginary), 0.005)

    def test_import_writes_schema_and_provenance_manifest_for_selected_subjects(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "SisFall"
            output = Path(temp) / "raw" / "sisfall.csv"
            for subject in ("SA01", "SA02", "SA03"):
                folder = root / subject
                folder.mkdir(parents=True)
                for activity in ("D01", "F01"):
                    (folder / f"{activity}_{subject}_T1.txt").write_text(
                        "0;256;-256;11;22;33;14375;-14375;0;\n", encoding="utf-8"
                    )
            with patch("import_sisfall.filter_and_decimate", return_value=[(0.0, 1.0, -1.0, 1000.0, -1000.0, 0.0)]):
                manifest = import_recordings(root, output, {"SA01", "SA02", "SA03"})
            with output.open(newline="", encoding="utf-8") as source:
                rows = list(csv.DictReader(source))
            self.assertEqual(len(rows), 6)
            self.assertEqual({row["source_kind"] for row in rows}, {"PUBLIC_DATASET"})
            self.assertEqual({row["placement"] for row in rows}, {"waist"})
            self.assertEqual({row["sensor_model"] for row in rows}, {"ADXL345+ITG3200"})
            self.assertEqual({row["label"] for row in rows}, {"NORMAL", "FALL"})
            self.assertEqual(rows[0]["gyro_x_dps"], "1000.0")
            self.assertEqual(manifest["recordings_by_label"], {"NORMAL": 3, "FALL": 3})
            self.assertTrue(output.with_suffix(".manifest.json").is_file())


if __name__ == "__main__":
    unittest.main()
