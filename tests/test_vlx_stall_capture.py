"""One-shot local capture tests using synthetic Annex B messages and a fake clock."""

import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import vlx_stall_capture as capture


SECOND = 1_000_000_000


def nal(kind, payload=b"A"):
    return b"\x00\x00\x01" + bytes([kind << 1, 1, 0x80]) + payload


class StallCaptureTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.arm = capture.StallCaptureArm(self.folder)
        self.rec = self.arm.new_session()

    def result(self):
        manifest = (self.folder / "capture" / "manifest.json").read_text(encoding="utf-8")
        return json.loads(manifest), (self.folder / "capture" / "input.hevc").read_bytes()

    async def test_no_stall_creates_no_files_and_next_observation_starts_clean(self):
        self.rec.append(nal(20), SECOND)
        self.rec.event("reference_error", 2 * SECOND)
        self.rec.event("source_lost", 3 * SECOND)
        await self.rec.close(4 * SECOND)
        self.assertEqual(list(self.folder.iterdir()), [])
        next_rec = self.arm.new_session()
        next_rec.append(nal(1), 8 * SECOND)
        next_rec.event("stall", 12 * SECOND, onset_ns=8 * SECOND)
        await next_rec.close(13 * SECOND)
        m, body = self.result()
        self.assertEqual(body, nal(1))
        self.assertFalse(m["preroll"]["keyframe_found"])
        self.assertEqual(m["finish_reason"], "session_closed")
        self.assertFalse(self.arm.armed)
        self.assertIsNone(capture.StallCaptureArm(self.folder).new_session())

    async def test_preserves_original_writes_and_latest_pre_stall_decodable_anchor(self):
        self.rec.append(nal(19), SECOND)
        sets = b"".join(nal(i) for i in (32, 33, 34))
        writes = [sets + b"\0", b"\0\1" + bytes([40, 1, 128]) + nal(1), nal(19)]
        for i, data in enumerate(writes, 2):
            self.rec.append(data, i * SECOND, received_ns=i * SECOND - 42)
        self.rec.append(nal(20), 5 * SECOND)
        self.rec.event("stall", 9 * SECOND, onset_ns=4 * SECOND, url="PRIVATE")
        self.rec.event("recovery_sent", 9 * SECOND)
        self.rec.event("resume", 10 * SECOND, frames=36)
        self.rec.tick(14 * SECOND)
        self.assertFalse((self.folder / "capture").exists())
        self.rec.append(nal(1), 14 * SECOND)
        self.rec.tick(15 * SECOND)
        self.rec.append(b"DO_NOT_SAVE", 16 * SECOND)
        await self.rec.close(17 * SECOND)
        m, body = self.result()
        expected = writes + [nal(20), nal(1)]
        self.assertEqual(body, b"".join(expected))
        self.assertEqual([x["size"] for x in m["writes"]], list(map(len, expected)))
        self.assertEqual([body[x["offset"]:x["offset"] + x["size"]] for x in m["writes"]], expected)
        self.assertEqual(m["writes"][0]["queue_ns"], 42)
        self.assertEqual(m["writes"][1]["t_ns"], SECOND)
        self.assertTrue(m["preroll"]["parameter_sets_complete"])
        self.assertTrue(m["preroll"]["keyframe_found"])
        self.assertEqual(m["preroll"]["keyframe_t_ns"], 2 * SECOND)
        self.assertEqual(m["events"][0]["onset_t_ns"], 2 * SECOND)
        self.assertEqual(m["finish_reason"], "postroll_complete")
        self.assertNotIn("PRIVATE", json.dumps(m))

    async def test_bounded_history_and_size_limit_do_not_create_partial_writes(self):
        with mock.patch.object(capture, "PRE_BYTES", 16), mock.patch.object(capture, "MAX_BYTES", 22):
            self.rec.append(nal(19), SECOND)
            self.rec.append(nal(1, b"xx"), 2 * SECOND)
            self.rec.append(nal(1, b"yy"), 3 * SECOND)
            self.rec.event("stall", 6 * SECOND, onset_ns=2 * SECOND)
            self.rec.append(nal(1, b"too-long-to-fit"), 7 * SECOND)
            await self.rec.close(8 * SECOND)
        m, body = self.result()
        self.assertTrue(m["preroll"]["buffer_evicted"])
        self.assertFalse(m["preroll"]["keyframe_found"])
        self.assertEqual(m["finish_reason"], "size_limit")
        self.assertEqual(body, nal(1, b"xx") + nal(1, b"yy"))

    async def test_no_resume_finishes_even_without_another_write(self):
        self.rec.append(nal(1), SECOND)
        self.rec.event("stall", 5 * SECOND, onset_ns=SECOND)
        self.rec.tick((5 + 60) * SECOND)
        await self.rec.close(66 * SECOND)
        m, _ = self.result()
        self.assertEqual(m["finish_reason"], "capture_timeout")

    async def test_extremely_old_record_is_evicted_and_ref_error_never_triggers(self):
        self.rec.append(nal(20), SECOND)
        self.rec.event("reference_error", SECOND)
        self.rec.event("stall", 40 * SECOND, onset_ns=36 * SECOND)
        await self.rec.close(41 * SECOND)
        m, body = self.result()
        self.assertEqual(body, b"")
        self.assertTrue(m["preroll"]["buffer_evicted"])

    async def test_only_first_session_claims_shared_arm(self):
        losing = self.arm.new_session()
        self.rec.append(nal(1), SECOND)
        self.rec.event("stall", 2 * SECOND)
        losing.append(nal(3), SECOND)
        losing.event("stall", 2 * SECOND)
        await losing.close(3 * SECOND)
        await self.rec.close(3 * SECOND)
        self.assertEqual(self.result()[1], nal(1))

    async def test_unavailable_diagnostic_output_never_breaks_the_observation(self):
        with mock.patch("builtins.print", side_effect=OSError("log unavailable")), \
                mock.patch.object(capture, "save", side_effect=OSError("storage unavailable")):
            self.rec.event("stall", SECOND)
            await self.rec.close(2 * SECOND)
        self.assertFalse(self.arm.armed)
        self.assertFalse((self.folder / "capture").exists())

    async def test_keyframe_split_across_stall_onset_is_not_a_complete_anchor(self):
        data = nal(19, b"split-frame")
        self.rec.append(data[:6], SECOND)
        self.rec.append(data[6:], 3 * SECOND)
        self.rec.event("stall", 6 * SECOND, onset_ns=2 * SECOND)
        await self.rec.close(7 * SECOND)
        self.assertFalse(self.result()[0]["preroll"]["keyframe_found"])


if __name__ == "__main__":
    unittest.main()
