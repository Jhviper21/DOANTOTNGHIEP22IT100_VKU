import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
import prepare_dataset
from prepare_dataset import CHANNELS, uniform_segments


def samples_at(timestamps, session="s1", label="NORMAL"):
    return [
        {"session_id": session, "label": label, "device_millis": timestamp,
         "values": [timestamp / 1000.0 + channel for channel in range(len(CHANNELS))]}
        for timestamp in timestamps
    ]


class SamplingRateTests(unittest.TestCase):
    def make(self, rows, tolerance=0.1, window_size=100):
        return uniform_segments(rows, window_size, 20, 50, tolerance)

    def test_regular_50_hz_samples_keep_expected_windows(self):
        segment, = self.make(samples_at(range(0, 3000, 20)))
        self.assertEqual(len(segment), 150)
        self.assertAlmostEqual(segment[99]["values"][0], 1.98)

    def test_jittered_samples_are_interpolated_to_uniform_50_hz(self):
        timestamps = [0]
        for index in range(149):
            timestamps.append(timestamps[-1] + (40 if index % 10 == 9 else 20))
        segment, = self.make(samples_at(timestamps))
        self.assertEqual(len(segment), 164)
        for index in range(100):
            self.assertAlmostEqual(segment[index]["values"][0], index * 0.02, places=6)

    def test_rate_outside_tolerance_is_rejected_instead_of_mistimed_windows(self):
        with self.assertRaisesRegex(ValueError, "40.00 Hz.*thu lại session"):
            self.make(samples_at(range(0, 3750, 25)))

    def test_uint32_clock_wrap_preserves_chronological_sample_order(self):
        timestamps = [(0xFFFFFF00 + index * 20) & 0xFFFFFFFF for index in range(110)]
        segment, = self.make(samples_at(timestamps))
        self.assertEqual(len(segment), 110)
        self.assertEqual(segment[-1]["values"][0], timestamps[-1] / 1000.0)

    def test_board_clock_reset_starts_a_new_segment(self):
        first = samples_at(range(0, 2200, 20))
        restarted = samples_at(range(0, 2200, 20))
        segments = self.make(first + restarted)
        self.assertEqual([len(segment) for segment in segments], [110, 110])


class RecordingInputTests(unittest.TestCase):
    def test_missing_csv_explains_how_to_prepare_real_safe_data(self):
        with tempfile.TemporaryDirectory() as directory:
            missing = Path(directory) / "imu.csv"
            with self.assertRaisesRegex(ValueError, "Chưa tìm thấy CSV dữ liệu") as error:
                prepare_dataset.read_recordings(missing, ["NORMAL", "FALL"])
        self.assertIn("tinyml/README.md", str(error.exception))
        self.assertIn("không yêu cầu người thực hiện động tác ngã", str(error.exception))


@unittest.skipIf(prepare_dataset.np is None, "NumPy is required for the tensor assembly integration check")
class WindowTensorTests(unittest.TestCase):
    def test_make_windows_builds_uniform_float32_model_tensor(self):
        x, y, counts = prepare_dataset.make_windows(
            samples_at(range(0, 3000, 20)), {"s1"}, ["NORMAL", "FALL"],
            window_size=100, stride=50, expected_interval_ms=20, max_gap_factor=2.5,
            sampling_tolerance_fraction=0.1,
        )
        self.assertEqual(x.shape, (2, 100, len(CHANNELS)))
        self.assertEqual(str(x.dtype), "float32")
        self.assertEqual(y.tolist(), [0, 0])
        self.assertEqual(counts, {"NORMAL": 2})


if __name__ == "__main__":
    unittest.main()
