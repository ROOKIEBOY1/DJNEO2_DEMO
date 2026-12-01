import asyncio
import json
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import vlx_stall_replay as replay


class ReplayTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        fixture = (ROOT / "tests/fixtures/video/follow-reordered-pair.assembled.bin").read_bytes()
        self.records = []
        i = 0
        while i < len(fixture):
            _, length = struct.unpack_from("<dI", fixture, i)
            self.records.append(fixture[i+12:i+12+length])
            i += 12 + length

    def save(self, records):
        payload = b"".join(records)
        (self.dir / "input.hevc").write_bytes(payload)
        sizes = []
        offset = 0
        for i, block in enumerate(records):
            sizes.append({"offset": offset, "size": len(block), "t_ns": i * 10_000_000})
            offset += len(block)
        manifest = {"version": 1, "writes": sizes, "events": [], "end_t_ns": len(sizes)*10_000_000}
        (self.dir / "manifest.json").write_text(json.dumps(manifest))
        return manifest

    def test_batch_with_adjacent_inversion_preserves_slots_and_complete_pictures(self):
        for batches in [self.records, [self.records[0] + self.records[1], self.records[2] + self.records[3], b"".join(self.records[4:])]]:
            with self.subTest(count=len(batches)):
                self.save(batches)
                capture = replay.load_capture(self.dir)
                corrected, swaps = replay.corrected_writes(capture, replay.find_ffmpeg())
                self.assertEqual(len(swaps), 1)
                self.assertEqual(len(corrected), len(batches))
                self.assertEqual(b"".join(corrected), b"".join(self.records[i] for i in [0,1,3,2,4,5,6]))

    def test_no_heuristic_sort_when_predecessor_is_missing(self):
        subset = self.records[:3] + self.records[4:]
        self.save(subset)
        result, swaps = replay.corrected_writes(replay.load_capture(self.dir), replay.find_ffmpeg())
        self.assertFalse(swaps)
        self.assertEqual(b"".join(result), b"".join(subset))

    def test_trace_failure_retains_original_only_metrics(self):
        self.save(self.records)
        with mock.patch.object(replay, "trace_nals", return_value=[]):
            result = asyncio.run(replay.compare(self.dir, replay.find_ffmpeg(), 0))
        self.assertEqual(result["correction_status"], "trace_failed")
        self.assertIn("reference_errors", result["original"])
        self.assertIsNone(result["corrected"])

    def test_forward_gap_and_nonrandom_access_start_do_not_speculate(self):
        self.save([self.records[0]] + self.records[2:])
        result = asyncio.run(replay.compare(self.dir, replay.find_ffmpeg(), 0))
        self.assertEqual(result["correction_status"], "no_eligible_swaps")
        self.assertIsNone(result["corrected"])

    def test_reorder_waits_for_later_arrival(self):
        self.save(self.records)
        blocks, _ = replay.corrected_writes(replay.load_capture(self.dir), replay.find_ffmpeg())
        self.assertEqual(bytes(blocks[2]), b"")
        self.assertEqual(bytes(blocks[3]), self.records[3] + self.records[2])

    def test_too_late_arrival_and_prefix_sei_are_barriers(self):
        manifest = self.save(self.records)
        for row in manifest["writes"][3:]:
            row["t_ns"] += 200_000_000
        manifest["end_t_ns"] += 200_000_000
        (self.dir / "manifest.json").write_text(json.dumps(manifest))
        _, swaps = replay.corrected_writes(replay.load_capture(self.dir), replay.find_ffmpeg())
        self.assertFalse(swaps)

        prefix = b"\x00\x00\x01\x4e\x01\x80"
        self.save(self.records[:3] + [prefix + self.records[3]] + self.records[4:])
        blocks, swaps = replay.corrected_writes(replay.load_capture(self.dir), replay.find_ffmpeg())
        self.assertFalse(swaps)
        self.assertEqual(b"".join(blocks), (self.dir / "input.hevc").read_bytes())

    def test_rejects_discontinuous_or_reversed_manifest(self):
        for field, value in [("offset", 0), ("t_ns", -1), ("size", 1)]:
            manifest = self.save(self.records)
            manifest["writes"][1][field] = value
            (self.dir / "manifest.json").write_text(json.dumps(manifest))
            with self.assertRaises(ValueError):
                replay.load_capture(self.dir)

    def test_real_ffmpeg_differentiates_output_before_and_after_eof(self):
        self.save(self.records)
        result = asyncio.run(replay.compare(self.dir, replay.find_ffmpeg(), 0.1))
        self.assertEqual(len(result["swaps"]), 1)
        self.assertGreater(result["original"]["reference_errors"], result["corrected"]["reference_errors"])
        self.assertEqual(result["corrected"]["final_frames"], 6)
        self.assertGreaterEqual(result["corrected"]["final_frames"], result["corrected"]["frames_before_eof"])
        self.assertIn("first_output_s", result["original"])
        self.assertIn("longest_progress_gap_s", result["original"])

    def test_keyframe_times_include_batched_and_split_multislice_picture(self):
        first = b"\x00\x00\x01\x28\x01\x80\x11"
        tail = b"\x00\x00\x01\x28\x01\x00\x22"
        pframe = b"\x00\x00\x01\x02\x01\x80\x33"
        manifest = self.save([pframe + first, tail[:-1], tail[-1:] + pframe + first + pframe])
        manifest["events"] = [{"name":"stall", "t_ns":15_000_000, "onset_t_ns":9_000_000},
                              {"name":"recovery_sent","t_ns":16_000_000}]
        manifest["writes"][-1]["queue_ns"] = 300
        (self.dir / "manifest.json").write_text(json.dumps(manifest))
        timeline = replay.irap_timeline(replay.load_capture(self.dir))
        self.assertEqual(timeline["irap_count"], 2)
        self.assertEqual(timeline["first_irap"]["last_vcl_write_t_ns"], 20_000_000)
        self.assertEqual(timeline["first_irap"]["last_vcl_received_t_ns"], 19_999_700)
        marks = timeline["around_events"]
        self.assertEqual([x["name"] for x in marks], ["stall_onset", "stall", "recovery_sent"])
        self.assertIsNone(marks[0]["at_or_before"])
        self.assertEqual(marks[1]["first_after"]["nal_type"], 20)


if __name__ == "__main__":
    unittest.main()
