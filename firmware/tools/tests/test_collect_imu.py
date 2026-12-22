import importlib.util
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "collect_imu.py"
SPEC = importlib.util.spec_from_file_location("collect_imu", SCRIPT)
assert SPEC and SPEC.loader
collect_imu = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(collect_imu)


class ParticipantIdTests(unittest.TestCase):
    def test_device_recording_requires_an_anonymous_participant_code(self):
        with self.assertRaisesRegex(ValueError, "--participant-id"):
            collect_imu.validate_participant_id("DEVICE", None)
        with self.assertRaises(ValueError):
            collect_imu.validate_participant_id("DEVICE", "   ")

    def test_explicit_participant_code_is_trimmed(self):
        self.assertEqual(collect_imu.validate_participant_id("DEVICE", "  p01  "), "p01")

    def test_mechanical_fixture_can_have_no_participant(self):
        self.assertEqual(collect_imu.validate_participant_id("FIXTURE", None), "")

    def test_placement_is_required_and_normalized_before_recording(self):
        import sys

        original_argv = sys.argv
        try:
            sys.argv = ["collect_imu.py", "--port", "fixture", "--label", "NORMAL",
                        "--participant-id", "p01", "--output", "samples.csv"]
            with self.assertRaises(SystemExit):
                collect_imu.parse_args()
        finally:
            sys.argv = original_argv
        self.assertEqual(collect_imu.validate_placement(" Wrist "), "wrist")
        with self.assertRaisesRegex(ValueError, "--placement"):
            collect_imu.validate_placement("  ")


class ImuLineParsingTests(unittest.TestCase):
    def test_parses_firmware_sample_and_preserves_channel_order(self):
        self.assertEqual(
            collect_imu.parse_imu_line("IMU,123,0.1,-0.2,1.0,2,3,-4"),
            (123, [0.1, -0.2, 1.0, 2.0, 3.0, -4.0]),
        )

    def test_rejects_malformed_rows_and_non_finite_channels(self):
        for line in (
            "IMU,123,0,0,1,0,0",
            "IMU,not-a-timestamp,0,0,1,0,0,0",
            "IMU,123,0,0,1,0,0,nan",
            "IMU,123,0,0,1,0,0,inf",
            "IMU,4294967296,0,0,1,0,0,0",
        ):
            with self.subTest(line=line):
                self.assertIsNone(collect_imu.parse_imu_line(line))


class SamplingQualityTests(unittest.TestCase):
    def test_estimates_cadence_from_contiguous_intervals_only(self):
        quality = collect_imu.SamplingQuality()
        for timestamp in (100, 120, 140, 220):
            quality.observe(timestamp)
        self.assertEqual(quality.sample_count, 4)
        self.assertEqual(quality.gap_count, 1)
        self.assertEqual(quality.max_interval_ms, 80)
        self.assertAlmostEqual(quality.continuous_rate_hz or 0, 50.0)

    def test_uint32_millis_wrap_is_a_normal_interval(self):
        quality = collect_imu.SamplingQuality()
        quality.observe(0xFFFFFFF0)
        quality.observe(4)
        self.assertEqual(quality.gap_count, 0)
        self.assertEqual(quality.max_interval_ms, 20)
        self.assertAlmostEqual(quality.continuous_rate_hz or 0, 50.0)

    def test_duplicate_timestamps_are_reported_and_rate_can_be_unavailable(self):
        quality = collect_imu.SamplingQuality()
        quality.observe(42)
        quality.observe(42)
        self.assertEqual(quality.duplicate_timestamp_count, 1)
        self.assertIsNone(quality.continuous_rate_hz)


if __name__ == "__main__":
    unittest.main()
