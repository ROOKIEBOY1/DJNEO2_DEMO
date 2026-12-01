"""Opt-in one-shot capture of the original HEVC writes around a local output stall."""

import asyncio
from bisect import bisect_right
from collections import deque
from dataclasses import dataclass
import json
from pathlib import Path
import re
import time
from uuid import uuid4


SECOND = 1_000_000_000
PRE_NS = 20 * SECOND
POST_NS = 5 * SECOND
TIMEOUT_NS = 20 * SECOND
PRE_BYTES = 24 * 1024 * 1024
MAX_BYTES = 32 * 1024 * 1024
MAX_WRITES = 4096
MAX_EVENTS = 1024
START_CODE = re.compile(b"\x00\x00\x00?\x01")
EVENT_NAMES = {"stall", "resume", "recovery_sent", "reference_error", "output", "keyframe_request"}


def log(event, **diagnostics):
    try:
        print(json.dumps({"component": "stall_capture", "event": event, **diagnostics}), flush=True)
    except OSError:
        pass  # Diagnostic output can share the same full/unavailable disk as the clip.


def nal_ranges(data):
    starts = START_CODE.finditer(data)
    current = next(starts, None)
    for following in starts:
        yield current.start(), current.end(), following.start()
        current = following
    if current is not None:
        yield current.start(), current.end(), len(data)


@dataclass(frozen=True, slots=True)
class Write:
    time_ns: int
    data: bytes
    queue_ns: int | None


def select_preroll(writes, data, onset_ns):
    """Select whole original writes, including preceding parameter sets if available."""
    offsets = []
    end = 0
    for item in writes:
        offsets.append(end)
        end += len(item.data)
    sets = {}
    latest = complete = None
    for start, header, end in nal_ranges(data):
        row = bisect_right(offsets, start) - 1
        last_row = bisect_right(offsets, end - 1) - 1
        if writes[last_row].time_ns > onset_ns:
            break
        if header + 2 >= end or data[header] & 128 or not (data[header + 1] & 7):
            continue
        nal = (data[header] >> 1) & 63
        if 32 <= nal <= 34:
            sets[nal] = row
        elif 16 <= nal <= 21 and data[header + 2] & 128:
            # The first slice of an IRAP is a candidate anchor. Actual decodability
            # is verified offline; the presence of VPS/SPS/PPS alone cannot prove it.
            latest = (min(sets.values(), default=row), row, start)
            if len(sets) == 3:
                complete = latest
    anchor = complete or latest
    if anchor is None:
        return 0, 0, {"keyframe_found": False, "parameter_sets_complete": False}
    first, row, key_offset = anchor
    return first, offsets[first], {
        "keyframe_found": True,
        "parameter_sets_complete": complete is not None,
        "keyframe_t_ns": writes[row].time_ns - writes[first].time_ns,
        "keyframe_offset": key_offset - offsets[first],
    }


def save(directory, writes, events, trigger_ns, wall_ms, onset_ns, end_ns, reason, evicted, event_drops):
    data = b"".join(write.data for write in writes)
    first, start_offset, preroll = select_preroll(writes, data, onset_ns)
    preroll["buffer_evicted"] = evicted
    origin = writes[first].time_ns if writes else trigger_ns
    offset = 0
    index = []
    for item in writes[first:]:
        record = {"offset": offset, "size": len(item.data), "t_ns": item.time_ns - origin}
        if item.queue_ns is not None:
            record["queue_ns"] = item.queue_ns
        index.append(record)
        offset += len(item.data)
    timeline = []
    for when, name, fields in events:
        if when < origin and name not in {"stall", "resume", "recovery_sent"}:
            continue
        entry = {"name": name, "t_ns": when - origin, **fields}
        if "onset_ns" in entry:
            entry["onset_t_ns"] = entry.pop("onset_ns") - origin
        timeline.append(entry)
    manifest = {
        "version": 1, "writes": index, "events": timeline, "preroll": preroll,
        "trigger_unix_ms": wall_ms, "trigger_t_ns": trigger_ns - origin,
        "end_t_ns": max(0, end_ns - origin), "finish_reason": reason,
        "event_records_dropped": event_drops,
    }
    final = directory / "capture"
    # Only the completed directory is discoverable as a capture. Never touch
    # another writer's files or reuse an existing destination on retry.
    if final.exists():
        raise FileExistsError("capture already published")
    staging = directory / (".partial-" + uuid4().hex)
    staging.mkdir(mode=0o700)
    raw = staging / "input.hevc"
    metadata = staging / "manifest.json"
    try:
        with raw.open("xb") as stream:
            stream.write(memoryview(data)[start_offset:])
        with metadata.open("x", encoding="utf-8") as stream:
            json.dump(manifest, stream, separators=(",", ":"))
        staging.rename(final)
    except BaseException:
        metadata.unlink(missing_ok=True)
        raw.unlink(missing_ok=True)
        staging.rmdir()
        raise


class StallCaptureArm:
    """Share once across sessions. A fresh directory intentionally re-arms capture."""

    def __init__(self, directory):
        self.directory = Path(directory)
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.armed = not (self.directory / "capture").exists() and not any(self.directory.glob(".partial-*"))

    def new_session(self):
        return StallCapture(self) if self.armed else None


class StallCapture:
    def __init__(self, arm):
        self.arm = arm
        self.writes = deque()
        self.events = deque(maxlen=MAX_EVENTS)
        self.byte_count = 0
        self.evicted = False
        self.event_drops = 0
        self.sample_times = {}
        self.trigger_ns = self.onset_ns = self.wall_ms = self.resume_ns = None
        self.done = False
        self.saving = None

    def _trim(self, now):
        while self.writes and (self.writes[0].time_ns < now - PRE_NS or
                               self.byte_count > PRE_BYTES or len(self.writes) > MAX_WRITES):
            self.byte_count -= len(self.writes.popleft().data)
            self.evicted = True
        while self.events and self.events[0][0] < now - PRE_NS:
            self.events.popleft()

    def append(self, data, at_ns, *, received_ns=None):
        if self.done or not data:
            return
        if self.trigger_ns is not None:
            self.tick(at_ns)
            if self.done:
                return
            if self.byte_count + len(data) > MAX_BYTES or len(self.writes) >= MAX_WRITES:
                self._finish("size_limit", at_ns)
                return
        queue = max(0, at_ns - received_ns) if received_ns is not None else None
        self.writes.append(Write(at_ns, data, queue))
        self.byte_count += len(data)
        if self.trigger_ns is None:
            self._trim(at_ns)

    def event(self, name, at_ns, **fields):
        if self.done or name not in EVENT_NAMES:
            return
        if name == "stall" and self.trigger_ns is None:
            if not self.arm.armed:
                self._finish(None, at_ns)
                return
            self.arm.armed = False
            self._trim(at_ns)
            self.trigger_ns = at_ns
            self.wall_ms = time.time_ns() // 1_000_000
            onset = fields.get("onset_ns")
            self.onset_ns = min(at_ns, onset) if type(onset) is int else at_ns
            log("triggered")
        elif name == "resume" and self.trigger_ns is not None and self.resume_ns is None:
            self.resume_ns = at_ns
        if name in {"reference_error", "output"}:
            last = self.sample_times.get(name)
            if last is not None and at_ns - last < SECOND // 4:
                self.event_drops += 1
                return
            self.sample_times[name] = at_ns
        numeric = {key: fields[key] for key in ("output_frames", "frames", "output_age_ms", "stderr_lines")
                   if type(fields.get(key)) is int}
        if name == "stall" and type(fields.get("onset_ns")) is int:
            numeric["onset_ns"] = min(at_ns, fields["onset_ns"])
        if len(self.events) == self.events.maxlen:
            self.event_drops += 1
            if self.trigger_ns is not None and name not in {"stall", "resume", "recovery_sent"}:
                return
        self.events.append((at_ns, name, numeric))

    def tick(self, at_ns):
        if self.done:
            return
        if self.trigger_ns is None:
            self._trim(at_ns)
        elif self.resume_ns is not None and at_ns >= self.resume_ns + POST_NS:
            self._finish("postroll_complete", at_ns)
        elif at_ns >= self.trigger_ns + TIMEOUT_NS:
            self._finish("capture_timeout", at_ns)

    def _finish(self, reason, at_ns):
        self.done = True
        if reason is not None:
            args = (self.arm.directory, list(self.writes), list(self.events), self.trigger_ns,
                    self.wall_ms, self.onset_ns, at_ns, reason, self.evicted, self.event_drops)
            self.saving = asyncio.create_task(self._publish(args))
        self.writes.clear()
        self.events.clear()
        self.byte_count = 0

    async def _publish(self, args):
        try:
            await asyncio.to_thread(save, *args)
        except Exception as exc:
            # Diagnostics must never stop observation or print paths and payloads.
            log("write_error", error_type=type(exc).__name__)
        else:
            log("saved")

    async def close(self, at_ns):
        if not self.done:
            self.tick(at_ns)
        if not self.done:
            self._finish("session_closed" if self.trigger_ns is not None else None, at_ns)
        if self.saving is not None:
            await asyncio.shield(self.saving)
