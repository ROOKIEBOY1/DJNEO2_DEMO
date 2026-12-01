"""Replay one PC stall capture offline at its recorded pace. No network or aircraft."""

import argparse
import asyncio
import bisect
from contextlib import suppress
from dataclasses import dataclass
import json
from pathlib import Path
import re
import shutil
import subprocess
import time


def find_ffmpeg():
    bundled = Path(__file__).resolve().parents[1] / "diagnostics/vlx-flow-runtime/bin/ffmpeg.exe"
    binary = str(bundled) if bundled.is_file() else shutil.which("ffmpeg")
    if not binary:
        raise ValueError("FFmpeg not found. Supply --ffmpeg.")
    return binary


@dataclass
class Capture:
    path: Path
    data: bytes
    ends: list
    times: list
    end_ns: int
    manifest: dict

    def blocks(self):
        return [self.data[start:end] for start, end in zip([0] + self.ends, self.ends)]


def load_capture(directory):
    meta = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    path = directory / "input.hevc"
    if meta.get("version") != 1 or path.stat().st_size > 64 * 1024 * 1024:
        raise ValueError("Unsupported manifest version or input size.")
    data = path.read_bytes()
    offset, ends, times = 0, [], []
    for row in meta["writes"]:
        size, stamp = row["size"], row["t_ns"]
        if (type(size) is not int or size <= 0 or row["offset"] != offset or type(stamp) is not int
                or stamp < (times[-1] if times else 0)):
            raise ValueError("Invalid write boundary or timestamp.")
        offset += size
        ends.append(offset)
        times.append(stamp)
    if offset != len(data) or not times or times[0] != 0:
        raise ValueError("Empty, incomplete, or misaligned capture.")
    end_ns = meta.get("end_t_ns", times[-1])
    if type(end_ns) is not int or not times[-1] <= end_ns <= 600_000_000_000:
        raise ValueError("Invalid capture duration.")
    return Capture(path, data, ends, times, end_ns, meta)


FIELD = re.compile(r"\]\s*\d+\s+(\S+)\s+[01]+\s+=\s+(\d+)\s*$")
FIELDS = {
    "nal_unit_type", "nuh_layer_id", "nuh_temporal_id_plus1", "sps_seq_parameter_set_id",
    "sps_max_sub_layers_minus1", "sps_max_num_reorder_pics[0]", "log2_max_pic_order_cnt_lsb_minus4",
    "pps_pic_parameter_set_id", "pps_seq_parameter_set_id", "first_slice_segment_in_pic_flag",
    "slice_pic_parameter_set_id", "slice_type", "slice_pic_order_cnt_lsb",
}
START_CODE = re.compile(b"\x00\x00(?:\x00)?\x01")
MAX_LOOKAHEAD_NS = 120_000_000


def irap_timeline(capture):
    """Locate IRAP bytes in original PC input, independently of decoder/header tracing."""
    markers = list(START_CODE.finditer(capture.data))
    candidates = []
    active = None
    for i, marker in enumerate(markers):
        header = marker.end()
        end = markers[i+1].start() if i+1 < len(markers) else len(capture.data)
        if header+3 > end:
            active = None
            continue
        b0, b1, slice_byte = capture.data[header:header+3]
        kind, layer = (b0 >> 1) & 63, ((b0 & 1) << 5) | (b1 >> 3)
        if b0 & 128 or not b1 & 7:
            active = None
            continue
        if not 16 <= kind <= 21:
            active = None
            continue
        if slice_byte & 128:
            active = {"nal_type": kind, "layer": layer}
            candidates.append(active)
        if active is None or (active["nal_type"], active["layer"]) != (kind, layer):
            continue
        # An IRAP may span writes/slices, or several may share one WS write.
        # Timestamp the last retained VCL byte, not the start-code's first byte.
        slot = bisect.bisect_right(capture.ends, end-1)
        stamp = capture.times[slot]
        queue = capture.manifest["writes"][slot].get("queue_ns")
        active["last_vcl_write_t_ns"] = stamp
        active["last_vcl_received_t_ns"] = stamp-queue if type(queue) is int and queue >= 0 else None
        active["last_vcl_at_capture_end"] = end == len(capture.data)
    arrivals = [x["last_vcl_write_t_ns"] for x in candidates]
    marks = []
    for e in capture.manifest.get("events", []):
        if e.get("name") in ("stall", "resume", "recovery_sent", "keyframe_request"):
            if e["name"] == "stall" and type(e.get("onset_t_ns")) is int:
                marks.append((e["onset_t_ns"], "stall_onset"))
            marks.append((e["t_ns"], e["name"]))
    marks.sort()
    count = len(marks)
    if count > 24:
        marks = marks[:12] + marks[-12:]
    around = []
    for stamp, name in marks:
        i = bisect.bisect_right(arrivals, stamp)
        around.append({"name": name, "t_ns": stamp, "at_or_before": candidates[i-1] if i else None,
                       "first_after": candidates[i] if i < len(candidates) else None})
    return {"irap_count": len(candidates), "first_irap": candidates[0] if candidates else None,
            "last_irap": candidates[-1] if candidates else None,
            "around_events": around, "omitted_marks": count-len(marks)}


def trace_nals(path, ffmpeg):
    # FFmpeg supplies the SPS/PPS-aware bit parser. This filter is metadata-only;
    # both actual decoder runs consume the original unfiltered Annex B bytes.
    cmd = [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "info", "-f", "hevc", "-i", str(path),
           "-map", "0:v:0", "-c:v", "copy", "-bsf:v", "filter_units=pass_types=0-34,trace_headers",
           "-f", "null", "-"]
    results, packets = [], False
    with subprocess.Popen(cmd, stderr=subprocess.PIPE, stdout=subprocess.DEVNULL,
                          text=True, encoding="utf-8", errors="replace") as proc:
        for line in proc.stderr:
            if not line.startswith("[trace_headers "):
                continue
            if "] Packet:" in line:
                packets = True
            if not packets:
                continue
            match = FIELD.search(line)
            if match and match[1] in FIELDS:
                if match[1] == "nal_unit_type":
                    results.append({})
                if results:
                    results[-1][match[1]] = int(match[2])
        if proc.wait() != 0:
            raise ValueError("FFmpeg trace_headers could not inspect this stream.")
    return results


@dataclass
class Picture:
    start: int
    end: int
    kind: int
    poc: int
    modulus: int
    segment: tuple


def pictures(capture, ffmpeg):
    markers = list(START_CODE.finditer(capture.data))
    if not any(m.end() < len(capture.data) and (capture.data[m.end()] >> 1) & 63 in (19, 20)
               for m in markers):
        return []  # No IDR from which this tool can anchor a continuous decoding order.
    headers = trace_nals(capture.path, ffmpeg)
    sps, pps, result = {}, {}, []
    count = segment = 0
    for i, marker in enumerate(markers):
        start = marker.start()
        end = markers[i+1].start() if i+1 < len(markers) else len(capture.data)
        if end < marker.end()+2:
            raise ValueError("Truncated Annex B header.")
        kind = (capture.data[marker.end()] >> 1) & 63
        if kind == 40 and result and result[-1].end == start:
            # The suffix SEI belongs to its picture, including on the real Neo2 fixture.
            result[-1].end = end
        if kind > 34:
            if kind not in (35, 38, 40):  # AUD/filler stay in their slots; prefix metadata is a barrier.
                segment += 1
            continue
        if count >= len(headers) or headers[count]["nal_unit_type"] != kind:
            raise ValueError("Cannot align trace_headers with input NAL units; refusing to reorder.")
        h = headers[count]
        count += 1
        if kind in (32, 33, 34):
            segment += 1
            if kind == 33:
                bits = h.get("log2_max_pic_order_cnt_lsb_minus4", -1)
                low_delay = (h.get("sps_max_sub_layers_minus1") == 0 and h.get("sps_max_num_reorder_pics[0]") == 0
                             and h.get("nuh_layer_id") == 0 and 0 <= bits <= 12)
                if "sps_seq_parameter_set_id" in h:
                    sps[h["sps_seq_parameter_set_id"]] = (1 << (bits + 4)) if low_delay else 0
            if kind == 34 and "pps_pic_parameter_set_id" in h:
                pps[h["pps_pic_parameter_set_id"]] = h.get("pps_seq_parameter_set_id")
            continue
        # Only complete, single-slice pictures are candidates. A second slice invalidates
        # the preceding picture as well. No POC inference across missing headers or B pictures.
        if h.get("first_slice_segment_in_pic_flag") != 1 and result:
            result[-1].modulus = 0
        modulus = sps.get(pps.get(h.get("slice_pic_parameter_set_id")), 0)
        if (h.get("nuh_layer_id") != 0 or h.get("nuh_temporal_id_plus1") != 1
                or h.get("first_slice_segment_in_pic_flag") != 1
                or h.get("slice_type") != (2 if kind in (19, 20) else 1)):
            modulus = 0
        poc = 0 if kind in (19, 20) else h.get("slice_pic_order_cnt_lsb", -1)
        result.append(Picture(start, end, kind, poc, modulus,
                              (segment, h.get("slice_pic_parameter_set_id"))))
    if count != len(headers):
        raise ValueError("Input NAL count differs from trace_headers; refusing to reorder.")
    return result


def corrected_writes(capture, ffmpeg):
    frames = pictures(capture, ffmpeg)
    parts, swaps = [], []
    cursor = index = 0
    expected = anchor = None
    while index < len(frames):
        f = frames[index]
        index += 1
        if f.kind in (19, 20) and f.modulus:
            anchor, expected = f.segment, 1
            continue
        if f.kind != 1 or not f.modulus or f.segment != anchor:
            anchor = None
            continue
        if f.poc == expected:
            expected = (expected+1) % f.modulus
            continue
        other = frames[index] if index < len(frames) else None
        if (not other or f.poc != (expected+1) % f.modulus or other.poc != expected
                or other.kind != 1 or other.modulus != f.modulus or other.segment != anchor):
            anchor = None
            continue
        slot = bisect.bisect_right(capture.ends, f.start)
        other_slot = bisect.bisect_right(capture.ends, other.end-1)
        if capture.times[other_slot] - capture.times[slot] > MAX_LOOKAHEAD_NS:
            anchor = None
            continue
        parts.extend([(cursor,f.start), (other.start,other.end), (f.end,other.start), (f.start,f.end)])
        swaps.append({"first_poc": f.poc, "second_poc": other.poc, "t_ns": capture.times[slot],
                      "released_t_ns": capture.times[other_slot]})
        cursor = other.end
        expected = (expected+2) % f.modulus
        index += 1
    parts.append((cursor,len(capture.data)))
    # Keep every source byte. If two writes swap, the repaired bytes become
    # available only when the later arrival occurs; never feed frames from the future.
    target = 0
    output = [bytearray() for _ in capture.ends]
    for start, end in parts:
        while start < end:
            slot = bisect.bisect_right(capture.ends, start)
            target = max(target, slot)
            stop = min(end, capture.ends[slot])
            output[target].extend(capture.data[start:stop])
            start = stop
    return output, swaps


async def timed_transcode(ffmpeg, capture, blocks, hold_s):
    cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin", "-nostats", "-stats_period", "0.25",
           "-progress", "pipe:1", "-f", "hevc", "-framerate", "30", "-analyzeduration", "1000000",
           "-probesize", "262144", "-i", "pipe:0", "-an", "-c:v", "libx264", "-preset", "ultrafast",
           "-tune", "zerolatency", "-pix_fmt", "yuv420p", "-g", "30", "-f", "null", "-"]
    process = await asyncio.create_subprocess_exec(*cmd, stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    progress = []
    err_lines = ref_errors = 0
    start = time.monotonic()

    async def read_progress():
        async for line in process.stdout:
            if line.startswith(b"frame="):
                n = int(line[6:].strip())
                if n > (progress[-1][1] if progress else 0):
                    progress.append((time.monotonic()-start, n))

    async def read_errors():
        nonlocal err_lines, ref_errors
        async for line in process.stderr:
            err_lines += 1
            if any(s in line.lower() for s in (b"could not find ref", b"missing reference", b"reference picture")):
                ref_errors += 1

    tasks = [asyncio.create_task(reader()) for reader in (read_progress, read_errors)]
    max_late = 0.0
    try:
        async with asyncio.timeout(capture.end_ns/1e9 + hold_s + 30):
            for stamp, block in zip(capture.times, blocks):
                target = start + stamp/1e9
                await asyncio.sleep(max(0, target-time.monotonic()))
                if block:
                    try:
                        process.stdin.write(block)
                        await process.stdin.drain()
                    except (BrokenPipeError, ConnectionResetError):
                        break
                    max_late = max(max_late, time.monotonic()-target)
            await asyncio.sleep(max(0, start+capture.end_ns/1e9+hold_s-time.monotonic()))
            eof = time.monotonic()-start
            process.stdin.close()
            await process.wait()
            await asyncio.gather(*tasks)
    finally:
        if process.returncode is None:
            with suppress(ProcessLookupError):
                process.kill()
            await process.wait()
        await asyncio.gather(*tasks, return_exceptions=True)
    before = [(t,n) for t,n in progress if t < eof]
    # Exclude startup, trailing silence, and the optional artificial hold from gaps.
    clock_end = capture.end_ns/1e9
    during = [t for t,n in before if t <= clock_end]
    gaps = list(zip(during, during[1:]))
    return {"exit_code": process.returncode, "final_frames": progress[-1][1] if progress else 0,
            "frames_before_eof": before[-1][1] if before else 0,
            "first_output_s": round(before[0][0],3) if before else None,
            "longest_progress_gap_s": round(max((b-a for a,b in gaps),default=0),3) if gaps else None,
            "gaps_over_1s": [[round(a,3),round(b,3)] for a,b in gaps if b-a>=1],
            "capture_tail_without_progress_s": round(clock_end-(during[-1] if during else 0),3),
            "eof_s": round(eof,3), "max_write_lateness_s": round(max_late,3),
            "stderr_lines": err_lines, "reference_errors": ref_errors}


async def compare(directory, ffmpeg, hold_s):
    capture = load_capture(directory)
    baseline = await timed_transcode(ffmpeg, capture, capture.blocks(), hold_s)
    report = {
        "capture_seconds": capture.end_ns / 1e9, "post_capture_open_hold_s": hold_s,
        "progress_period_s": 0.25, "swap_lookahead_limit_ms": MAX_LOOKAHEAD_NS // 1_000_000,
        "finish_reason": capture.manifest.get("finish_reason"), "preroll": capture.manifest.get("preroll"),
        "events": capture.manifest.get("events", []), "irap_timeline": irap_timeline(capture), "swaps": [],
        "original": baseline, "corrected": None,
    }
    try:
        corrected, swaps = corrected_writes(capture, ffmpeg)
    except ValueError as exc:
        report.update(correction_status="trace_failed", correction_detail=str(exc))
        return report
    if not swaps:
        report["correction_status"] = "no_eligible_swaps"
        return report
    report.update(correction_status="compared", swaps=swaps,
                  corrected=await timed_transcode(ffmpeg, capture, corrected, hold_s))
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("capture", type=Path, help="directory containing input.hevc and manifest.json")
    parser.add_argument("--ffmpeg", help="same FFmpeg build as the PC relay")
    parser.add_argument("--hold-seconds", type=float, default=1, help="additional time before stdin EOF (0..10)")
    args = parser.parse_args()
    if not 0 <= args.hold_seconds <= 10:
        parser.error("--hold-seconds must be in 0..10")
    try:
        print(json.dumps(asyncio.run(compare(args.capture, args.ffmpeg or find_ffmpeg(), args.hold_seconds)),
                         ensure_ascii=True, indent=2))
    except (ValueError, OSError, KeyError, TimeoutError) as error:
        parser.exit(1, f"Replay failed: {error}\n")
