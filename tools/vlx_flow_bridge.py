"""Read-only bridge from the Neo 2 app to the Om AI Realtime API."""

import asyncio
from collections import deque
from contextlib import AsyncExitStack, suppress
from dataclasses import dataclass, field, replace
import hmac
from http import HTTPStatus
from inspect import signature
import ipaddress
import json
import os
from pathlib import Path
import shutil
import time
from urllib.parse import urlsplit
from uuid import uuid4

from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed, InvalidHandshake, InvalidStatus


MODEL = "VLX-Flow-1.5-10B"
CONNECT_SUPPORTS_PROXY = "proxy" in signature(connect).parameters
MAX_FRAME_BYTES = 2 * 1024 * 1024
FIRST_FRAME_TIMEOUT = 30
FLOW_READY_TIMEOUT = 45
VIDEO_STALL_SECONDS = 4.0
VIDEO_END_SECONDS = 9.0
VIDEO_WATCH_INTERVAL = 0.25
VIDEO_LIVE_INTERVAL = 1.0
MAX_STDERR_LOGS = 8


class BridgeError(Exception):
    """A user-visible error message that does not include URLs or credentials."""

    reported = False


@dataclass
class SessionTrace:
    session: str = field(default_factory=lambda: uuid4().hex[:12])
    cause: str | None = None
    close_notice: str | None = None

    def log(self, event, **fields):
        entry = {"session": self.session, "at_ms": time.time_ns() // 1_000_000, "event": event, **fields}
        print("VLX-CTRL " + json.dumps(entry, separators=(",", ":")), flush=True)

    def end(self, cause, *, close_notice=None, **fields):
        # The initiating task records this synchronously, before any awaited cleanup.
        if self.cause is None:
            self.cause = cause
            self.close_notice = close_notice
            self.log("session_ending", cause=cause, **fields)


def received_close_code(error):
    code = error.rcvd.code if error.rcvd is not None else None
    return {"ws_code": int(code)} if isinstance(code, int) and 1000 <= code <= 4999 else {}


def platform_code(data):
    # A raw platform reason or text code may contain private paths or tokens.
    code = data.get("code")
    return {"platform_code": code} if type(code) is int and 0 <= code <= 999999 else {}


@dataclass
class VideoHealth:
    """Relay progress counters and optional one-shot input diagnostics."""

    session: str = field(default_factory=lambda: uuid4().hex[:12])
    trace: SessionTrace | None = field(default=None, repr=False, compare=False)
    phone_messages: int = 0
    phone_bytes: int = 0
    input_messages: int = 0
    input_bytes: int = 0
    queued_bytes: int = 0
    queue_peak_messages: int = 0
    queue_peak_bytes: int = 0
    drain_calls: int = 0
    drain_completed: int = 0
    drain_started_at: float | None = None
    last_drain_ms: int = 0
    max_drain_ms: int = 0
    total_drain_ms: int = 0
    last_phone_at_ms: int = 0
    last_input_at_ms: int = 0
    last_output_at_ms: int = 0
    last_output_at: float | None = None
    last_live_sent_at: float | None = None
    source_lost_at: float | None = None
    source_lost_at_ms: int = 0
    output_frames: int = 0
    recovering: bool = False
    closed: bool = False
    epoch: int = 0
    stderr_lines: int = 0
    suppressed_reports: int = 0
    suppression_logged_epoch: int = -1
    capture: object | None = field(default=None, repr=False, compare=False)
    capture_stalled: bool = False
    queued_arrivals_ns: deque = field(default_factory=deque, repr=False)

    def record_phone(self, data):
        self.phone_messages += 1
        self.phone_bytes += len(data)
        self.last_phone_at_ms = time.time_ns() // 1_000_000

    def record_input(self, data):
        self.input_messages += 1
        self.input_bytes += len(data)
        self.last_input_at_ms = time.time_ns() // 1_000_000

    def record_queued(self, data, messages):
        if self.capture is not None:
            self.queued_arrivals_ns.append(time.monotonic_ns())
        self.queued_bytes += len(data)
        self.queue_peak_messages = max(self.queue_peak_messages, messages)
        self.queue_peak_bytes = max(self.queue_peak_bytes, self.queued_bytes)

    def record_dequeued(self, data):
        self.queued_bytes = max(0, self.queued_bytes - len(data))

    def begin_drain(self):
        self.drain_calls += 1
        self.drain_started_at = time.monotonic()

    def finish_drain(self, completed):
        self.last_drain_ms = max(0, round((time.monotonic() - self.drain_started_at) * 1000))
        self.max_drain_ms = max(self.max_drain_ms, self.last_drain_ms)
        self.total_drain_ms += self.last_drain_ms
        self.drain_completed += int(completed)
        self.drain_started_at = None

    def record_output(self, frames):
        if self.closed or frames <= self.output_frames:
            return False
        transition = self.last_output_at is None or self.recovering
        self.output_frames = frames
        self.last_output_at = time.monotonic()
        self.last_output_at_ms = time.time_ns() // 1_000_000
        if self.capture_stalled:
            self.capture_stalled = False
            self.capture.event("resume", round(self.last_output_at * 1e9), output_frames=frames)
        if self.source_lost_at is not None:
            return False  # Local encoding cannot prove that the platform can read this source.
        if self.recovering:
            self.epoch += 1
        self.recovering = False
        return transition

    def start_recovering(self):
        if self.closed or self.recovering or self.last_output_at is None:
            return False
        self.recovering = True
        self.epoch += 1
        return True

    def record_source_lost(self):
        if self.closed:
            return False
        announce = not self.recovering
        if self.source_lost_at is None:
            self.source_lost_at = time.monotonic()
            self.source_lost_at_ms = time.time_ns() // 1_000_000
            self.epoch += 1
        self.recovering = True
        return announce

    def record_source_connected(self):
        if self.closed or self.source_lost_at is None:
            return False
        self.source_lost_at = None
        self.source_lost_at_ms = 0
        self.epoch += 1
        self.recovering = True  # Only the next advancing output frame may announce live again.
        return True

    def log(self, event, **fields):
        snapshot = {"at_ms": time.time_ns() // 1_000_000, "session": self.session, "event": event,
                    "phone_messages": self.phone_messages, "phone_bytes": self.phone_bytes,
                    "input_messages": self.input_messages, "input_bytes": self.input_bytes,
                    # One WS binary message may contain multiple ordered Annex-B chunks.
                    "phone_ws_messages": self.phone_messages, "stdin_writes": self.input_messages,
                    "ffmpeg_output_frames": self.output_frames,
                    "queued_bytes": self.queued_bytes, "queue_peak_messages": self.queue_peak_messages,
                    "queue_peak_bytes": self.queue_peak_bytes, "drain_calls": self.drain_calls,
                    "drain_completed": self.drain_completed, "last_drain_ms": self.last_drain_ms,
                    "max_drain_ms": self.max_drain_ms, "total_drain_ms": self.total_drain_ms,
                    "drain_pending_ms": None if self.drain_started_at is None else
                    max(0, round((time.monotonic() - self.drain_started_at) * 1000)),
                    "last_phone_at_ms": self.last_phone_at_ms, "last_input_at_ms": self.last_input_at_ms,
                    "last_output_at_ms": self.last_output_at_ms, "output_frames": self.output_frames,
                    "output_age_ms": None if self.last_output_at is None else
                    max(0, round((time.monotonic() - self.last_output_at) * 1000)),
                    "source_lost_at_ms": self.source_lost_at_ms,
                    "source_lost_age_ms": None if self.source_lost_at is None else
                    max(0, round((time.monotonic() - self.source_lost_at) * 1000)),
                    "epoch": self.epoch, "stderr_lines": self.stderr_lines,
                    "suppressed_reports": self.suppressed_reports}
        snapshot.update(fields)
        print("VLX-DFX " + json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")), flush=True)


def ffmpeg_error_kind(line):
    # Emit a bounded whitelist category, never arbitrary stderr containing URLs or stream paths.
    text = line.decode("utf-8", errors="replace").lower()
    for kind, markers in (
        ("hevc_reference", ("could not find ref", "missing reference", "reference picture")),
        ("hevc_parameter", ("pps", "sps", "vps")),
        ("decode_invalid_data", ("invalid data", "error splitting", "invalid nal")),
        ("decode_error", ("error while decoding", "decoding error", "decode_slice")),
        ("publish_io", ("connection refused", "connection reset", "broken pipe", "i/o error", "error muxing", "error writing")),
        ("encoder_init", ("unknown encoder", "encoder not found", "error initializing output")),
        ("input_eof", ("end of file",)),
    ):
        if any(marker in text for marker in markers):
            return kind
    return "ffmpeg_error_redacted"


def record_stderr_line(line, health):
    if not line.strip():
        return
    health.stderr_lines += 1
    if health.capture is not None or health.stderr_lines <= MAX_STDERR_LOGS:
        category = ffmpeg_error_kind(line[:1024])
        if health.capture is not None and category == "hevc_reference":
            health.capture.event("reference_error", time.monotonic_ns(), stderr_lines=health.stderr_lines)
        if health.stderr_lines <= MAX_STDERR_LOGS:
            health.log("ffmpeg_stderr", category=category)


async def monitor_stderr(pipe, health):
    pending = b""
    while chunk := await pipe.read(1024):
        lines = (pending + chunk).split(b"\n")
        pending = lines.pop()[:1024]
        for line in lines:
            record_stderr_line(line, health)
    record_stderr_line(pending, health)


async def watch_video_health(client, health):
    while not health.closed:
        await asyncio.sleep(VIDEO_WATCH_INTERVAL)
        if health.last_output_at is None and health.source_lost_at is None:
            continue  # Startup retains the separate FIRST_FRAME_TIMEOUT.
        now = time.monotonic()
        age = None if health.last_output_at is None else now - health.last_output_at
        source_age = None if health.source_lost_at is None else now - health.source_lost_at
        if health.capture is not None:
            now_ns = round(now * 1e9)
            if age is not None and age >= VIDEO_STALL_SECONDS and not health.capture_stalled:
                health.capture_stalled = True
                health.capture.event("stall", now_ns, onset_ns=round(health.last_output_at * 1e9),
                                     output_frames=health.output_frames, output_age_ms=round(age * 1000))
            health.capture.tick(now_ns)
        if (age is not None and age >= VIDEO_END_SECONDS) or (source_age is not None and source_age >= VIDEO_END_SECONDS):
            if health.trace is not None:
                health.trace.end("source_timeout" if source_age is not None and source_age >= VIDEO_END_SECONDS
                                 else "media_output_timeout")
            health.closed = True
            health.epoch += 1
            health.log("video_ended")
            failure = BridgeError("中转断流，本轮已结束")
            if client is not None:
                try:
                    await send_event(client, "error", str(failure))
                except (ConnectionClosed, BridgeError):
                    pass
                else:
                    failure.reported = True
            raise failure
        if age is not None and age >= VIDEO_STALL_SECONDS and health.start_recovering():
            health.log("video_recovering")
            if client is not None:
                await send_event(client, "status", "中转画面停滞，正在恢复", videoState="recovering")
                if health.capture is not None:
                    health.capture.event("recovery_sent", time.monotonic_ns())


def loopback(host):
    if host.lower() == "localhost":
        return True
    with suppress(ValueError):
        return ipaddress.ip_address(host).is_loopback
    return False


def checked_url(value, schemes, variable):
    try:
        url = urlsplit(value)
        if url.scheme in schemes and url.hostname and not url.fragment:
            return url
    except ValueError:
        pass
    raise BridgeError(f"请为 {variable} 配置有效的 URL")


@dataclass(frozen=True)
class Config:
    host: str
    port: int
    bridge_token: str
    om_token: str
    om_ws_url: str
    source_url: str
    source_type: str
    publish_url: str
    ffmpeg: str
    stall_capture_arm: object | None = field(default=None, repr=False, compare=False)
    om_direct: bool = False

    @classmethod
    def from_env(cls):
        host = os.getenv("VLX_BRIDGE_HOST", "127.0.0.1").strip()
        bridge_token = os.getenv("VLX_BRIDGE_TOKEN", "").strip()
        om_token = os.getenv("OM_API_KEY", "").strip()
        om_ws_url = os.getenv("OM_REALTIME_WS_URL", "").strip()
        source_url = os.getenv("VLX_SOURCE_URL", "").strip()
        source_type = os.getenv("VLX_SOURCE_TYPE", "1").strip()
        publish_url = os.getenv("VLX_RTSP_PUBLISH_URL", "").strip()
        if not host:
            raise BridgeError("请配置有效的 VLX_BRIDGE_HOST")
        if not loopback(host) and not bridge_token:
            raise BridgeError("监听非回环地址时需要配置 VLX_BRIDGE_TOKEN")
        try:
            port = int(os.getenv("VLX_BRIDGE_PORT", "8765"))
            if not 1 <= port <= 65535:
                raise ValueError
        except ValueError:
            raise BridgeError("VLX_BRIDGE_PORT 必须是 1–65535 之间的端口") from None
        if not om_token:
            raise BridgeError("请设置 OM_API_KEY")
        upstream = checked_url(om_ws_url, {"ws", "wss"}, "OM_REALTIME_WS_URL")
        if upstream.scheme == "ws" and not loopback(upstream.hostname):
            raise BridgeError("连接平台时 OM_REALTIME_WS_URL 必须使用 wss")
        if source_type not in {"1", "2"}:
            raise BridgeError("VLX_SOURCE_TYPE 必须是 1（直播）或 2（录像）")
        checked_url(source_url, {"rtsp", "rtsps", "http", "https"}, "VLX_SOURCE_URL")
        ffmpeg = ""
        if publish_url:
            checked_url(publish_url, {"rtsp", "rtsps"}, "VLX_RTSP_PUBLISH_URL")
            if source_type != "1":
                raise BridgeError("只有直播源可以启用 RTSP 推流")
            ffmpeg = shutil.which("ffmpeg")
            if not ffmpeg:
                raise BridgeError("请先安装支持 libx264 的 ffmpeg")
        return cls(host, port, bridge_token, om_token, om_ws_url, source_url,
                   source_type, publish_url, ffmpeg, om_direct=os.getenv("VLX_OM_DIRECT", "").strip() == "1")


def command(kind, data):
    message = json.dumps(
        {"type": kind, "request_id": uuid4().hex, "data": data},
        ensure_ascii=False,
    )
    if len(message.encode("utf-8")) > 64 * 1024:
        raise BridgeError("VLX-Flow 请求过长，请缩短观察提示词")
    return message


def object_message(raw):
    if not isinstance(raw, str):
        return {}
    try:
        value = json.loads(raw)
    except json.JSONDecodeError:
        return {}
    return value if isinstance(value, dict) else {}


async def send_event(client, kind, text, **fields):
    event = {"type": kind, "text": text, "receivedAtMs": time.time_ns() // 1_000_000}
    event.update(fields)
    try:
        await asyncio.wait_for(client.send(json.dumps(event, ensure_ascii=False)), 5)
    except TimeoutError:
        raise BridgeError("观察面板接收超时") from None


async def read_client(client, frames, health=None, trace=None):
    try:
        async for message in client:
            if isinstance(message, bytes):
                if frames is not None and message:
                    if health is not None:
                        health.record_phone(message)
                    try:
                        frames.put_nowait(message)
                        if health is not None:
                            health.record_queued(message, frames.qsize())
                    except asyncio.QueueFull:
                        raise BridgeError("推流跟不上图传，已停止分析，请重新开始") from None
                continue
            if object_message(message).get("type") == "stop":
                if trace is not None:
                    trace.end("app_stop", close_notice="观察已停止")
                return True
            raise BridgeError("观察会话仅接受视频帧或停止命令")
    except ConnectionClosed as exc:
        if trace is not None:
            trace.end("app_disconnect", **received_close_code(exc))
        raise
    except BridgeError:
        if trace is not None:
            trace.end("phone_error")
        raise
    if trace is not None:
        trace.end("app_disconnect")
    return False


async def feed_frames(pipe, frames, health=None):
    while True:
        data = await frames.get()
        if health is not None:
            health.record_dequeued(data)
        capture = health.capture if health is not None else None
        write_ns = time.monotonic_ns() if capture is not None else None
        pipe.write(data)
        if capture is not None:
            received_ns = health.queued_arrivals_ns.popleft() if health.queued_arrivals_ns else None
            capture.append(data, write_ns, received_ns=received_ns)
        if health is not None:
            health.record_input(data)
            health.begin_drain()
            completed = False
            try:
                await pipe.drain()
                completed = True
            finally:
                health.finish_drain(completed)
        else:
            await pipe.drain()


async def monitor_progress(pipe, ready, health=None, client=None):
    while line := await pipe.readline():
        if line.startswith(b"frame=") and line[6:].strip().isdigit():
            frames = int(line[6:])
            if frames > 0 and health is None:
                ready.set()
            elif health is not None and not health.closed and frames > health.output_frames:
                transition = health.record_output(frames)
                ready.set()
                if transition:
                    health.log("video_live")
                now = time.monotonic()
                if client is not None and not health.recovering and health.source_lost_at is None and (
                                           transition or health.last_live_sent_at is None or
                                           now - health.last_live_sent_at >= VIDEO_LIVE_INTERVAL):
                    health.last_live_sent_at = now
                    await send_event(client, "status", "中转画面已恢复" if health.epoch else "中转画面已就绪",
                                     videoState="live")


async def publish_frames(config, frames, ready, health=None, client=None):
    health = health if health is not None else VideoHealth()
    try:
        process = await asyncio.create_subprocess_exec(
            config.ffmpeg,
            "-hide_banner", "-loglevel", "error", "-nostdin", "-nostats",
            "-stats_period", "0.25", "-progress", "pipe:1",
            "-f", "hevc", "-framerate", "30", "-analyzeduration", "1000000",
            "-probesize", "262144", "-i", "pipe:0",
            "-an", "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency",
            "-pix_fmt", "yuv420p", "-g", "30", "-f", "rtsp", "-rtsp_transport", "tcp",
            config.publish_url,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except OSError:
        raise BridgeError("无法启动 ffmpeg 推流") from None

    writer = asyncio.create_task(feed_frames(process.stdin, frames, health))
    progress = asyncio.create_task(monitor_progress(process.stdout, ready, health, client))
    watchdog = asyncio.create_task(watch_video_health(client, health))
    stderr = asyncio.create_task(monitor_stderr(process.stderr, health))
    tasks = (writer, progress, watchdog)
    forced = False
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in tasks:
            if task not in done:
                continue
            try:
                task.result()
            except BridgeError:
                raise
            except Exception as exc:
                health.log("publisher_task_error", stage="input" if task is writer else "progress",
                           error_type=type(exc).__name__[:48])
        raise BridgeError("ffmpeg 推流已中断，请检查码流与 RTSP 服务")
    except Exception:
        if health.trace is not None:
            health.trace.end("media_error")
        raise
    finally:
        for task in tasks:
            task.cancel()
        with suppress(BrokenPipeError, OSError):
            process.stdin.close()
        if process.returncode is None:
            forced = True
            with suppress(ProcessLookupError):
                process.terminate()
            try:
                await asyncio.wait_for(process.wait(), 3)
            except TimeoutError:
                with suppress(ProcessLookupError):
                    process.kill()
                await process.wait()
        with suppress(TimeoutError, OSError, ValueError):
            await asyncio.wait_for(asyncio.shield(stderr), 1)
        stderr.cancel()
        await asyncio.gather(*tasks, stderr, return_exceptions=True)
        health.log("publisher_exit", returncode=process.returncode, forced=forced)


async def close_flow(upstream, trace=None):
    try:
        async with asyncio.timeout(4):
            await upstream.send(command("session.close", {}))
            if trace is not None:
                trace.log("upstream_close_requested")
            while True:
                message = object_message(await upstream.recv())
                event = message.get("event")
                if event in ("session.closed", "session.cleanup_pending"):
                    if trace is not None:
                        trace.log("upstream_close_ack", state=event)
                    return
    except (TimeoutError, ConnectionClosed, OSError) as exc:
        if trace is not None:
            fields = received_close_code(exc) if isinstance(exc, ConnectionClosed) else {}
            outcome = "timeout" if isinstance(exc, TimeoutError) else "disconnected"
            trace.log("upstream_close_unconfirmed", outcome=outcome, **fields)


SOURCE_STATUS = {
    "connecting": "平台正在连接视频源",
    "connected": "平台已连接视频源",
    "lost": "平台已断开视频源",
    "reconnecting": "平台正在尝试重连视频源",
    "completed": "视频源已结束，等待剩余分析结果",
}


class CloudReadState:
    def __init__(self, local_flv=False):
        self.local_flv = local_flv
        self.reading = False
        self.notified = False
        self.closed = False
        self.source_unavailable = False
        self.evidence = "session_start"
        self.changed = asyncio.Event()
        self.sending = asyncio.Lock()

    def update(self, reading, evidence):
        if not self.closed and reading != self.reading:
            self.reading = reading
            self.evidence = evidence
            self.changed.set()

    def reader_state(self, reading):
        self.update(reading, "flv_media_delivered" if reading else "flv_media_ended")

    async def platform_status(self, client, trace, state):
        if self.local_flv:
            return
        self.source_unavailable = state != "connected"
        self.update(not self.source_unavailable, "source_" + state)
        await self.flush(client, trace)

    async def report(self, client, trace):
        if not self.local_flv and not self.source_unavailable:
            self.update(True, "analysis_report")
        await self.flush(client, trace)

    async def flush(self, client, trace):
        async with self.sending:
            while not self.closed and self.reading != self.notified:
                reading, evidence = self.reading, self.evidence
                state = "reading" if reading else "waiting"
                await send_event(client, "status", "云端正在读取画面" if reading else "等待云端读取画面",
                                 cloudReadState=state)
                self.notified = reading
                trace.log("cloud_read_state", state=state, evidence=evidence)
            self.changed.clear()

    async def forward(self, client, trace):
        while not self.closed:
            await self.changed.wait()
            await self.flush(client, trace)

    def close(self):
        self.closed = True
        self.changed.set()


async def read_flow(client, upstream, health=None, trace=None, cloud_read=None):
    trace = trace or SessionTrace()
    ready = False
    closed = False
    deadline = asyncio.get_running_loop().time() + FLOW_READY_TIMEOUT
    sent = deque(maxlen=128)
    response_epochs = {}
    try:
        while True:
            received_epoch = health.epoch if health is not None else 0
            try:
                if ready:
                    raw = await upstream.recv()
                else:
                    async with asyncio.timeout_at(deadline):
                        raw = await upstream.recv()
            except TimeoutError:
                trace.end("upstream_ready_timeout")
                raise BridgeError("等待 VLX-Flow 会话就绪超时") from None
            except ConnectionClosed as exc:
                closed = True
                code = received_close_code(exc)
                trace.end("upstream_ws_closed", **code)
                detail = f"关闭码 {code['ws_code']}" if code else "未收到关闭码"
                raise BridgeError(f"VLX-Flow 平台连接已断开（{detail}）") from None
            message = object_message(raw)
            event = message.get("event")
            if not isinstance(event, str):
                continue
            data = message.get("data")
            if not isinstance(data, dict):
                data = {}
            key = data.get("response_id") or message.get("event_id")
            if health is not None and event.startswith("response.") and isinstance(key, str) and len(key) <= 256:
                if key not in response_epochs:
                    if len(response_epochs) >= 128:
                        del response_epochs[next(iter(response_epochs))]
                    response_epochs[key] = received_epoch
            if event == "session.ready" and not ready:
                ready = True
                trace.log("upstream_ready")
                await send_event(client, "status", "VLX-Flow 已就绪，等待分析结果")
            elif event in {"session.closed", "session.cleanup_pending"}:
                closed = True
                cleanup = event == "session.cleanup_pending"
                code = platform_code(data)
                detail = f"原因码 {code['platform_code']}" if code else "未提供可确认的原因码"
                state = "平台正在清理本次观察会话" if cleanup else "平台已结束本次观察"
                notice = f"{state}（{detail}）"
                trace.end("upstream_cleanup_pending" if cleanup else "upstream_closed", close_notice=notice, **code)
                return notice
            elif event == "system.error":
                if not ready or data.get("fatal"):
                    trace.end("upstream_system_error", **platform_code(data))
                    raise BridgeError("平台拒绝或中止了分析，请检查模型权限、配额和视频源")
                trace.log("upstream_nonfatal_error", **platform_code(data))
                await send_event(client, "status", "平台本轮分析失败，会话仍在运行")
            elif event == "source.status":
                state = data.get("status")
                status = SOURCE_STATUS.get(state) if isinstance(state, str) else None
                trace.log("upstream_source_status", state=state if status else "unknown")
                if status:
                    if cloud_read is not None:
                        await cloud_read.platform_status(client, trace, state)
                    announce_recovery = False
                    if health is not None and state in {"lost", "reconnecting"}:
                        first_loss = health.source_lost_at is None
                        announce_recovery = health.record_source_lost()
                        if first_loss:
                            health.log("source_recovering")
                    elif health is not None and state == "connected" and health.record_source_connected():
                        health.log("source_connected_waiting_output")
                    if announce_recovery:
                        await send_event(client, "status", status, videoState="recovering")
                    else:
                        await send_event(client, "status", status)
            elif event in {"response.text.done", "response.alert"}:
                text = data.get("text")
                stale = health is not None and (health.closed or health.recovering or health.source_lost_at is not None or
                    health.last_output_at is None or
                    time.monotonic() - health.last_output_at >= VIDEO_STALL_SECONDS or received_epoch != health.epoch or
                    (isinstance(key, str) and response_epochs.get(key, received_epoch) != health.epoch))
                if stale:
                    health.suppressed_reports += 1
                    if health.suppression_logged_epoch != health.epoch:
                        health.suppression_logged_epoch = health.epoch
                        health.log("report_suppressed")
                    continue
                if isinstance(text, str) and text.strip() and (not key or (event, key) not in sent):
                    if key:
                        sent.append((event, key))
                    if cloud_read is not None and ready:
                        await cloud_read.report(client, trace)
                    await send_event(client, "alert" if event == "response.alert" else "text", text)
    except ConnectionClosed as exc:
        # Upstream recv is handled above. A closed socket here is the phone
        # connection while forwarding a status or model result.
        trace.end("app_disconnect", **received_close_code(exc))
        raise
    except Exception:
        trace.end("control_error")
        raise
    finally:
        # Before session.ready the protocol disallows session.close. Closing the
        # WebSocket instead tells the platform to clean up a pending creation.
        if ready and not closed:
            await close_flow(upstream, trace)


async def observe_flow(client, instruction, config, relay_ready, health=None, trace=None, cloud_read=None):
    trace = trace or SessionTrace()
    if relay_ready is not None:
        try:
            await asyncio.wait_for(relay_ready.wait(), FIRST_FRAME_TIMEOUT)
        except TimeoutError:
            trace.end("media_start_timeout")
            raise BridgeError("等待可解码图传超时，请检查无人机画面和 RTSP 服务") from None
    await send_event(client, "status", "正在启动 VLX-Flow 分析")
    trace.log("upstream_connect_start")
    connected = False
    proxy_options = {"proxy": None} if config.om_direct and CONNECT_SUPPORTS_PROXY else {}
    try:
        async with connect(
            config.om_ws_url,
            additional_headers={"Authorization": f"Bearer {config.om_token}"},
            open_timeout=12,
            close_timeout=3,
            max_size=256 * 1024,
            **proxy_options,
        ) as upstream:
            connected = True
            trace.log("upstream_ws_connected")
            create_request = command("session.create", {
                "model": MODEL,
                "source": {"type": config.source_type, "path": config.source_url},
                "instruction": instruction,
                "interval_seconds": 1000,
                "batch_size": 1,
                "window_size": 4,
                "temperature": 0.2,
                "max_tokens": 32,
            })
            try:
                await upstream.send(create_request)
            except ConnectionClosed as exc:
                trace.end("upstream_ws_closed", **received_close_code(exc))
                raise
            except (TimeoutError, OSError):
                trace.end("upstream_create_send_error")
                raise
            trace.log("upstream_create_sent")
            return await read_flow(client, upstream, health, trace, cloud_read)
    except InvalidStatus as exc:
        trace.end("upstream_handshake_rejected", http_status=exc.response.status_code)
        raise BridgeError(f"VLX-Flow 握手失败（HTTP {exc.response.status_code}），请检查地址与鉴权") from None
    except TimeoutError:
        trace.end("upstream_io_timeout" if connected else "upstream_open_timeout")
        raise BridgeError("VLX-Flow 平台通信超时" if connected else "连接 VLX-Flow 平台超时") from None
    except ConnectionClosed as exc:
        if trace.cause == "app_disconnect":
            raise
        trace.end("upstream_ws_closed", **received_close_code(exc))
        raise BridgeError("VLX-Flow 平台连接已断开") from None
    except (InvalidHandshake, OSError):
        trace.end("upstream_connection_error")
        raise BridgeError("VLX-Flow 连接失败或已断开，请检查平台地址与网络") from None


async def run_session(client, instruction, config, cloud_read=None):
    frames = asyncio.Queue(maxsize=12) if config.publish_url else None
    relay_ready = asyncio.Event() if frames is not None else None
    trace = SessionTrace()
    health = VideoHealth(session=trace.session, trace=trace) if frames is not None else None
    trace.log("session_created", source="phone" if frames is not None else "configured")
    starting = "等待无人机图传" if frames is not None else "正在接入配置的视频源"
    cloud_read = cloud_read or CloudReadState()
    try:
        await send_event(client, "status", starting, acceptFrames=frames is not None, cloudReadState="waiting")
    except ConnectionClosed as exc:
        trace.end("app_disconnect", **received_close_code(exc))
        raise
    except BridgeError:
        trace.end("phone_status_error")
        raise
    trace.log("cloud_read_state", state="waiting", evidence="session_start")
    capture_arm = getattr(config, "stall_capture_arm", None)
    if health is not None and capture_arm is not None:
        health.capture = capture_arm.new_session()

    reader = asyncio.create_task(read_client(client, frames, health, trace))
    flow = asyncio.create_task(observe_flow(client, instruction, config, relay_ready, health, trace, cloud_read))
    tasks = {reader: "phone_error", flow: "control_error"}
    if cloud_read.local_flv:
        tasks[asyncio.create_task(cloud_read.forward(client, trace))] = "phone_status_error"
    if frames is not None:
        tasks[asyncio.create_task(publish_frames(config, frames, relay_ready, health, client))] = "media_error"
    stop_message = None
    finishing = None
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in tasks:
            if task in done:
                finishing = task
                task.result()
        if trace.close_notice is not None:
            stop_message = trace.close_notice
        elif reader in done and reader.result():
            stop_message = "观察已停止"
        elif flow in done:
            stop_message = flow.result() or "观察已停止"
        trace.end("upstream_finished" if flow in done else "app_disconnect")
    except BridgeError as exc:
        trace.end(tasks.get(finishing, "task_error"))
        # Notify the phone before potentially slow upstream session.close / process cleanup.
        if health is not None:
            health.closed = True
            health.epoch += 1
        if not exc.reported:
            await send_event(client, "error", str(exc))
            exc.reported = True
        raise
    except ConnectionClosed as exc:
        trace.end("app_disconnect", **received_close_code(exc))
        raise
    except asyncio.CancelledError:
        trace.end("relay_cancel")
        raise
    except Exception:
        trace.end("task_error")
        raise
    finally:
        if health is not None:
            health.closed = True
            health.epoch += 1
        cloud_read.close()
        # Let the platform close the session before stopping its video source.
        flow.cancel()
        await asyncio.gather(flow, return_exceptions=True)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if health is not None and health.capture is not None:
            await health.capture.close(time.monotonic_ns())
    if stop_message is not None:
        await send_event(client, "status", stop_message, stopped=True)


async def handle_client(client, config, session_lock, flv_server=None):
    try:
        try:
            start = object_message(await asyncio.wait_for(client.recv(), 10))
        except TimeoutError:
            raise BridgeError("等待开始指令超时") from None
        instruction = start.get("instruction")
        if start.get("type") != "start" or not isinstance(instruction, str):
            raise BridgeError("请先发送开始指令和观察提示词")
        instruction = instruction.strip()
        if not 1 <= len(instruction) <= 16384:
            raise BridgeError("观察提示词须为 1–16384 个字符")
        if session_lock.locked():
            raise BridgeError("已有一个观察会话在运行，请先停止它")
        async with session_lock, AsyncExitStack() as session:
            cloud_read = CloudReadState(local_flv=flv_server is not None)
            if flv_server is not None:
                source_url = await session.enter_async_context(flv_server.session_url(config.source_url, cloud_read.reader_state))
                config = replace(config, source_url=source_url)
            await run_session(client, instruction, config, cloud_read)
    except ConnectionClosed:
        pass
    except BridgeError as exc:
        if not exc.reported:
            with suppress(ConnectionClosed, BridgeError):
                await send_event(client, "error", str(exc))


async def run_bridge(config):
    session_lock = asyncio.Lock()
    if config.om_direct:
        print("OmAI WebSocket proxy disabled", flush=True)
    capture_dir = os.getenv("VLX_STALL_CAPTURE_DIR", "").strip()
    if capture_dir:
        if not Path(capture_dir).is_absolute() or not config.publish_url:
            raise BridgeError("停帧采集需要本机绝对目录以及启用手机图传的中转")
        if __package__:
            from .vlx_stall_capture import StallCaptureArm
        else:
            from vlx_stall_capture import StallCaptureArm
        arm = StallCaptureArm(Path(capture_dir))
        config = replace(config, stall_capture_arm=arm)
        print("Stall capture armed" if arm.armed else "Stall capture already consumed", flush=True)
    expected = f"Bearer {config.bridge_token}".encode()

    def authenticate(connection, request):
        if config.bridge_token:
            values = request.headers.get_all("Authorization")
            if len(values) != 1 or not hmac.compare_digest(values[0].encode(), expected):
                return connection.respond(HTTPStatus.UNAUTHORIZED, "Bridge token required\n")
        return None

    async def handler(client):
        await handle_client(client, config, session_lock, flv_server)

    async with AsyncExitStack() as services:
        flv_server = None
        if os.getenv("VLX_FLV_INPUT_URL", "").strip():
            if config.source_type != "1":
                raise BridgeError("HTTP-FLV 中转需要直播源，请检查 VLX_SOURCE_TYPE")
            if __package__:
                from .vlx_flow_http_flv import start_server_from_env
            else:
                from vlx_flow_http_flv import start_server_from_env
            try:
                flv_server = await services.enter_async_context(await start_server_from_env(session_scoped=True))
            except (OSError, ValueError):
                raise BridgeError("HTTP-FLV 监听启动失败，请检查视频源地址、读流地址和监听端口") from None
            print("HTTP-FLV listener ready (per-observation URL)", flush=True)
        server = await services.enter_async_context(serve(
            handler, config.host, config.port, process_request=authenticate,
            max_size=MAX_FRAME_BYTES, max_queue=4, compression=None, close_timeout=2,
        ))
        print(f"VLX-Flow bridge listening on {config.host}:{config.port}", flush=True)
        await server.serve_forever()


if __name__ == "__main__":
    try:
        asyncio.run(run_bridge(Config.from_env()))
    except BridgeError as exc:
        raise SystemExit(str(exc)) from None
    except OSError:
        raise SystemExit("无法启动 VLX-Flow 桥接，请检查监听地址和端口") from None
    except KeyboardInterrupt:
        pass
