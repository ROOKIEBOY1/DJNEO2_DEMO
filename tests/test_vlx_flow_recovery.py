"""Offline relay health tests: no sockets, subprocesses, phone or private video."""

import asyncio
from contextlib import ExitStack, asynccontextmanager, redirect_stdout
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "diagnostics/vlx-flow-runtime/packages"))
SPEC = importlib.util.spec_from_file_location("vlx_recovery_under_test", ROOT / "tools/vlx_flow_bridge.py")
bridge = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = bridge
SPEC.loader.exec_module(bridge)


class Client:
    def __init__(self):
        self.events = []
        self.messages = asyncio.Queue()

    async def recv(self):
        return json.dumps({"type": "start", "instruction": "观察合成测试画面的颜色"})

    async def send(self, raw):
        self.events.append(json.loads(raw))

    def __aiter__(self):
        return self

    async def __anext__(self):
        return await self.messages.get()


class Pipe:
    def __init__(self):
        self.writes = []
        self.closed = False

    def write(self, data):
        self.writes.append(data)

    async def drain(self):
        await asyncio.sleep(0)

    def close(self):
        self.closed = True


class Process:
    def __init__(self):
        self.stdin = Pipe()
        self.stdout = asyncio.StreamReader()
        self.stderr = asyncio.StreamReader()
        self.returncode = None
        self.terminated = False

    def terminate(self):
        self.terminated = True
        self.returncode = -15
        self.stdout.feed_eof()
        self.stderr.feed_eof()

    def kill(self):
        self.terminate()

    async def wait(self):
        return self.returncode


def config(publish=True):
    return SimpleNamespace(ffmpeg="offline-test-ffmpeg", publish_url="rtsp://private.invalid/hidden" if publish else "",
                           source_type="1" if publish else "2", om_direct=False)


async def until(predicate):
    async def poll():
        while not predicate():
            await asyncio.sleep(0.001)
    await asyncio.wait_for(poll(), 1)


class ControlLifecycleTests(unittest.IsolatedAsyncioTestCase):
    async def test_omai_websocket_proxy_bypass_is_opt_in(self):
        env = {
            "OM_API_KEY": "offline-test-token",
            "OM_REALTIME_WS_URL": "wss://platform.invalid/live",
            "VLX_SOURCE_URL": "https://video.invalid/recording",
        }
        calls = []

        @asynccontextmanager
        async def connect(url, **kwargs):
            calls.append((url, kwargs))
            yield mock.AsyncMock()

        with mock.patch.object(bridge, "connect", connect), \
             mock.patch.object(bridge, "read_flow", mock.AsyncMock()), redirect_stdout(io.StringIO()):
            with mock.patch.dict(os.environ, env, clear=True), \
                 mock.patch.object(bridge, "CONNECT_SUPPORTS_PROXY", True):
                await bridge.observe_flow(Client(), "watch", bridge.Config.from_env(), None)
            with mock.patch.dict(os.environ, {**env, "VLX_OM_DIRECT": "1"}, clear=True):
                settings = bridge.Config.from_env()
                with mock.patch.object(bridge, "CONNECT_SUPPORTS_PROXY", True):
                    await bridge.observe_flow(Client(), "watch", settings, None)
                with mock.patch.object(bridge, "CONNECT_SUPPORTS_PROXY", False):
                    await bridge.observe_flow(Client(), "watch", settings, None)

        self.assertEqual([url for url, _ in calls], [env["OM_REALTIME_WS_URL"]] * 3)
        self.assertNotIn("proxy", calls[0][1])
        self.assertIn("proxy", calls[1][1])
        self.assertIsNone(calls[1][1]["proxy"])
        self.assertNotIn("proxy", calls[2][1])

    async def exercise(self, upstream_events, *, app_stop=False, open_failure=None,
                       ready_timeout=0.5, app_stop_on_cloud_exit=False):
        client = Client()
        incoming = asyncio.Queue()
        for item in upstream_events:
            incoming.put_nowait(item)
        output = io.StringIO()
        cleanup_logs = []

        class Upstream:
            async def recv(self):
                item = await incoming.get()
                if isinstance(item, BaseException):
                    raise item
                return json.dumps(item)

            async def send(self, raw):
                cmd = json.loads(raw)
                if cmd["type"] == "session.close":
                    cleanup_logs.append(output.getvalue())
                    incoming.put_nowait({"event": "session.closed"})

        @asynccontextmanager
        async def connect(*_args, **_kwargs):
            if open_failure is not None:
                raise open_failure
            yield Upstream()
            cleanup_logs.append(output.getvalue())
            if app_stop_on_cloud_exit:
                client.messages.put_nowait(json.dumps({"type": "stop"}))
                await asyncio.sleep(0.03)

        settings = config(publish=False)
        settings.om_ws_url = "wss://private.invalid/private-credential"
        settings.om_token = "private-credential"
        settings.source_url = "rtsp://private.invalid/private-credential"
        with mock.patch.object(bridge, "connect", connect), redirect_stdout(output), \
             mock.patch.object(bridge, "FLOW_READY_TIMEOUT", ready_timeout):
            task = asyncio.create_task(bridge.handle_client(client, settings, asyncio.Lock()))
            if app_stop:
                await until(lambda: any("已就绪" in e["text"] for e in client.events))
                client.messages.put_nowait(json.dumps({"type": "stop"}))
            await asyncio.wait_for(task, 1)
        self.assertNotIn("private-credential", output.getvalue())
        events = [json.loads(line.removeprefix("VLX-CTRL ")) for line in output.getvalue().splitlines()
                  if line.startswith("VLX-CTRL ")]
        self.assertTrue(events)
        self.assertEqual(len({e["session"] for e in events}), 1)
        self.assertTrue(all(isinstance(e["at_ms"], int) for e in events))
        endings = [e for e in events if e["event"] == "session_ending"]
        self.assertEqual(len(endings), 1)
        self.assertTrue(all("session_ending" in log for log in cleanup_logs))
        return client.events, events, endings[0]

    async def test_platform_close_and_cleanup_are_distinct_from_phone_stop(self):
        for terminal in ("session.closed", "session.cleanup_pending"):
            with self.subTest(terminal=terminal):
                phone, events, ending = await self.exercise([
                    {"event": "session.ready"},
                    {"event": "source.status", "data": {"status": "connected"}},
                    {"event": terminal, "data": {"reason": "private-credential", "code": "private-credential"}}])
                stages = ["session_created", "upstream_connect_start", "upstream_ws_connected",
                          "upstream_create_sent", "upstream_ready", "upstream_source_status", "session_ending"]
                self.assertEqual([e["event"] for e in events if e["event"] in stages], stages)
                self.assertEqual(ending["cause"], "upstream_" + terminal.split(".")[1])
                self.assertTrue(phone[-1]["stopped"])
                self.assertIn("平台", phone[-1]["text"])
                self.assertNotIn("private-credential", phone[-1]["text"])
                self.assertIn("未提供", phone[-1]["text"])
        phone, _, ending = await self.exercise([{"event": "session.ready"}], app_stop=True)
        self.assertEqual(ending["cause"], "app_stop")
        self.assertEqual(phone[-1]["text"], "观察已停止")

    async def test_first_platform_close_wins_over_phone_stop_during_wss_cleanup(self):
        phone, _, ending = await self.exercise([{"event": "session.ready"},
            {"event": "session.closed", "data": {"code": 410}}], app_stop_on_cloud_exit=True)
        self.assertEqual(ending["cause"], "upstream_closed")
        self.assertEqual(ending["platform_code"], 410)
        self.assertIn("410", phone[-1]["text"])

    async def test_video_timeout_records_origin_before_process_teardown(self):
        client, process, output = Client(), Process(), io.StringIO()
        process.stdout.feed_data(b"frame=1\n")
        async def idle_cloud(*_args):
            await asyncio.Future()
        with ExitStack() as stack, redirect_stdout(output):
            stack.enter_context(mock.patch.object(bridge, "observe_flow", idle_cloud))
            stack.enter_context(mock.patch.object(bridge.asyncio, "create_subprocess_exec",
                                                   mock.AsyncMock(return_value=process)))
            stack.enter_context(mock.patch.object(bridge, "VIDEO_END_SECONDS", 0.015))
            stack.enter_context(mock.patch.object(bridge, "VIDEO_WATCH_INTERVAL", 0.002))
            await asyncio.wait_for(bridge.handle_client(client, config(), asyncio.Lock()), 1)
        lines = [json.loads(line.split(" ", 1)[1]) for line in output.getvalue().splitlines()
                 if line.startswith(("VLX-DFX ", "VLX-CTRL "))]
        ending = next(e for e in lines if e["event"] == "session_ending")
        exit_event = next(e for e in lines if e["event"] == "publisher_exit")
        self.assertEqual(ending["cause"], "media_output_timeout")
        self.assertEqual(ending["session"], exit_event["session"])
        self.assertLess(lines.index(ending), lines.index(exit_event))

    async def test_connection_and_ready_timeouts_identify_the_stage(self):
        for kw, cause in (({"open_failure": TimeoutError()}, "upstream_open_timeout"),
                          ({"ready_timeout": 0.005}, "upstream_ready_timeout")):
            with self.subTest(cause=cause):
                phone, _, ending = await self.exercise([], **kw)
                self.assertEqual(ending["cause"], cause)
                self.assertEqual(phone[-1]["type"], "error")

    async def test_upstream_transport_close_does_not_masquerade_as_an_app_stop(self):
        phone, _, ending = await self.exercise([{"event": "session.ready"},
                                                bridge.ConnectionClosed(None, None)])
        self.assertEqual(ending["cause"], "upstream_ws_closed")
        self.assertNotIn("ws_code", ending)
        self.assertEqual(phone[-1]["type"], "error")


class RecoveryTests(unittest.IsolatedAsyncioTestCase):
    async def test_stopped_phone_observation_finishes_the_one_shot_capture(self):
        with mock.patch.object(sys, "path", [str(ROOT / "tools"), *sys.path]):
            import vlx_stall_capture

        async def idle_cloud(*_):
            await asyncio.Event().wait()

        data = b"".join(b"\x00\x00\x01" + bytes([kind << 1, 1, 128, 42]) for kind in (32, 33, 34, 20))
        client, process = Client(), Process()
        with tempfile.TemporaryDirectory() as directory, ExitStack() as stack, redirect_stdout(io.StringIO()):
            arm = vlx_stall_capture.StallCaptureArm(Path(directory))
            settings = config()
            settings.stall_capture_arm = arm
            stack.enter_context(mock.patch.object(bridge.asyncio, "create_subprocess_exec", mock.AsyncMock(return_value=process)))
            stack.enter_context(mock.patch.object(bridge, "observe_flow", idle_cloud))
            stack.enter_context(mock.patch.object(bridge, "VIDEO_STALL_SECONDS", 0.02))
            stack.enter_context(mock.patch.object(bridge, "VIDEO_WATCH_INTERVAL", 0.005))
            task = asyncio.create_task(bridge.run_session(client, "offline", settings))
            try:
                await client.messages.put(data)
                await until(lambda: process.stdin.writes == [data])
                process.stdout.feed_data(b"frame=1\n")
                await until(lambda: any(e.get("videoState") == "recovering" for e in client.events))
                await client.messages.put('{"type":"stop"}')
                await asyncio.wait_for(task, 3)
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            saved = Path(directory) / "capture"
            manifest = json.loads((saved / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual((saved / "input.hevc").read_bytes(), data)
            self.assertEqual(manifest["finish_reason"], "session_closed")
            self.assertTrue(manifest["preroll"]["keyframe_found"])
            self.assertGreaterEqual(manifest["writes"][0]["queue_ns"], 0)
            self.assertIn("recovery_sent", [e["name"] for e in manifest["events"]])
            self.assertIsNone(arm.new_session())

    async def test_capture_marks_actual_publisher_bytes_local_stall_and_first_advancing_output(self):
        recorder = mock.Mock()
        health = bridge.VideoHealth(capture=recorder)
        client, pipe, frames = Client(), Pipe(), asyncio.Queue()
        payload = b"\x00\x00\x01\x02\x01one\x00\x00\x01\x02\x01two"
        await frames.put(payload)
        writer = asyncio.create_task(bridge.feed_frames(pipe, frames, health))
        try:
            await until(lambda: len(pipe.writes) == 1)
            self.assertEqual(recorder.append.call_args.args[0], payload)
            self.assertIsInstance(recorder.append.call_args.args[1], int)
            health.record_output(1)
            health.record_source_lost()
            with mock.patch.object(bridge, "VIDEO_WATCH_INTERVAL", 0.005), redirect_stdout(io.StringIO()):
                watcher = asyncio.create_task(bridge.watch_video_health(client, health))
                try:
                    await until(lambda: recorder.tick.called)
                    self.assertNotIn("stall", [c.args[0] for c in recorder.event.call_args_list])
                    health.record_source_connected()
                    health.record_output(2)
                    health.last_output_at = time.monotonic() - 4.2
                    last_output_ns = round(health.last_output_at * 1e9)
                    await until(lambda: any(x.get("videoState") == "recovering" for x in client.events))
                    health.record_source_lost()
                    health.record_output(2)
                    self.assertNotIn("resume", [c.args[0] for c in recorder.event.call_args_list])
                    health.record_output(3)
                    calls = recorder.event.call_args_list
                    self.assertEqual([c.args[0] for c in calls if c.args[0] in ("stall", "recovery_sent", "resume")],
                                     ["stall", "recovery_sent", "resume"])
                    stall = next(c for c in calls if c.args[0] == "stall")
                    self.assertEqual(stall.kwargs["onset_ns"], last_output_ns)
                finally:
                    watcher.cancel()
                    await asyncio.gather(watcher, return_exceptions=True)
        finally:
            writer.cancel()
            await asyncio.gather(writer, return_exceptions=True)

    async def test_capture_reference_markers_survive_public_log_limit_without_raw_stderr(self):
        recorder = mock.Mock()
        health = bridge.VideoHealth(capture=recorder)
        pipe = asyncio.StreamReader()
        pipe.feed_data(b"ordinary error\n" * bridge.MAX_STDERR_LOGS +
                       b"missing reference -- private URL and POC 14")
        pipe.feed_eof()
        with redirect_stdout(io.StringIO()):
            await bridge.monitor_stderr(pipe, health)
        self.assertEqual([c.args[0] for c in recorder.event.call_args_list], ["reference_error"])
        self.assertNotIn("private", str(recorder.event.call_args_list))

    async def test_phone_observation_passes_only_leased_flv_address_to_cloud(self):
        base = "https://example.invalid/observation/base.flv"
        leased = "https://example.invalid/observation/one-session.flv"
        settings = bridge.Config("localhost", 8765, "", "", "", base, "1", "rtsp://localhost/input", "ffmpeg")
        events = []

        @asynccontextmanager
        async def session_url(address, on_read_state):
            events.append(("open", address))
            try:
                yield leased
            finally:
                events.append(("closed", address))

        async def observe(client, instruction, config, cloud_read):
            events.append(("observe", config.source_url))
            raise bridge.BridgeError("模拟云端断线")

        with mock.patch.object(bridge, "run_session", side_effect=observe):
            await bridge.handle_client(Client(), settings, asyncio.Lock(), SimpleNamespace(session_url=session_url))
        self.assertEqual(events, [("open", base), ("observe", leased), ("closed", base)])
        self.assertEqual(settings.source_url, base)

    async def test_progress_requires_an_increasing_frame_and_announces_first_live_and_resume(self):
        client, ready, health = Client(), asyncio.Event(), bridge.VideoHealth()
        pipe = asyncio.StreamReader()
        task = asyncio.create_task(bridge.monitor_progress(pipe, ready, health, client))
        try:
            pipe.feed_data(b"frame=0\nframe=1\n")
            await until(lambda: len(client.events) == 1)
            self.assertTrue(ready.is_set())
            self.assertEqual(client.events[0]["videoState"], "live")
            old_time = health.last_output_at = time.monotonic() - 5
            health.start_recovering()
            pipe.feed_data(b"frame=1\nframe=0\n")
            await asyncio.sleep(0.01)
            self.assertEqual(health.last_output_at, old_time, "duplicate progress is not fresh output")
            self.assertEqual(len(client.events), 1)
            pipe.feed_data(b"frame=2\nframe=2\n")
            await until(lambda: len(client.events) == 2)
            self.assertEqual([event["videoState"] for event in client.events], ["live", "live"])
            self.assertFalse(health.recovering)
            self.assertEqual(health.output_frames, 2)
        finally:
            pipe.feed_eof()
            await task

    async def test_watchdog_announces_recovery_once_then_expires_from_the_last_real_frame(self):
        client, health = Client(), bridge.VideoHealth()
        health.record_output(1)
        health.last_output_at = time.monotonic() - 4.1
        with mock.patch.object(bridge, "VIDEO_WATCH_INTERVAL", 0.002):
            task = asyncio.create_task(bridge.watch_video_health(client, health))
            await until(lambda: any(event.get("videoState") == "recovering" for event in client.events))
            await asyncio.sleep(0.01)
            self.assertEqual(len(client.events), 1)
            health.last_output_at = time.monotonic() - 9.1
            with self.assertRaisesRegex(bridge.BridgeError, "中转断流，本轮已结束"):
                await asyncio.wait_for(task, 1)

    async def test_advancing_output_repeats_live_heartbeat_but_duplicate_progress_cannot_clear_phone_recovery(self):
        client, ready, health = Client(), asyncio.Event(), bridge.VideoHealth()
        pipe = asyncio.StreamReader()
        task = asyncio.create_task(bridge.monitor_progress(pipe, ready, health, client))
        try:
            pipe.feed_data(b"frame=1\n")
            await until(lambda: len(client.events) == 1)
            health.last_live_sent_at = time.monotonic() - 2
            pipe.feed_data(b"frame=1\n")
            await asyncio.sleep(0.01)
            self.assertEqual(len(client.events), 1)
            pipe.feed_data(b"frame=2\n")
            await until(lambda: len(client.events) == 2)
            self.assertEqual([event["videoState"] for event in client.events], ["live", "live"])
        finally:
            pipe.feed_eof()
            await task

    async def test_timeout_notifies_before_slow_cloud_cleanup_and_reaps_all_tasks(self):
        client, process = Client(), Process()
        client.messages.put_nowait(b"synthetic-only")
        process.stdout.feed_data(b"frame=1\n")
        cleanup_started, finish_cleanup = asyncio.Event(), asyncio.Event()
        finish_process_cleanup = asyncio.Event()
        original_wait = process.wait

        async def slow_process_wait():
            await finish_process_cleanup.wait()
            return await original_wait()

        process.wait = slow_process_wait

        async def cloud(*_args):
            try:
                await asyncio.Future()
            finally:
                cleanup_started.set()
                await finish_cleanup.wait()

        baseline = set(asyncio.all_tasks())
        with ExitStack() as stack, redirect_stdout(io.StringIO()):
            stack.enter_context(mock.patch.object(bridge.asyncio, "create_subprocess_exec", mock.AsyncMock(return_value=process)))
            stack.enter_context(mock.patch.object(bridge, "observe_flow", cloud))
            stack.enter_context(mock.patch.object(bridge, "VIDEO_STALL_SECONDS", 0.025))
            stack.enter_context(mock.patch.object(bridge, "VIDEO_END_SECONDS", 0.06))
            stack.enter_context(mock.patch.object(bridge, "VIDEO_WATCH_INTERVAL", 0.002))
            task = asyncio.create_task(bridge.handle_client(client, config(), asyncio.Lock()))
            try:
                await until(lambda: any(event["type"] == "error" for event in client.events))
                self.assertFalse(task.done(), "the error must not wait for cloud session.close")
                self.assertEqual(client.events[0].get("acceptFrames"), True)
                self.assertNotIn("videoState", client.events[0])
                self.assertEqual([event.get("videoState") for event in client.events if "videoState" in event],
                                 ["live", "recovering"])
                self.assertEqual([event["text"] for event in client.events if event["type"] == "error"],
                                 ["中转断流，本轮已结束"])
                finish_process_cleanup.set()
                await asyncio.wait_for(cleanup_started.wait(), 1)
            finally:
                finish_process_cleanup.set()
                finish_cleanup.set()
                await asyncio.wait_for(task, 1)
        self.assertTrue(process.terminated)
        self.assertTrue(process.stdin.closed)
        self.assertFalse([task for task in asyncio.all_tasks() - baseline if not task.done()])

    async def test_startup_without_positive_output_keeps_the_existing_first_frame_timeout(self):
        client, process = Client(), Process()
        with ExitStack() as stack, redirect_stdout(io.StringIO()):
            stack.enter_context(mock.patch.object(bridge.asyncio, "create_subprocess_exec", mock.AsyncMock(return_value=process)))
            network = stack.enter_context(mock.patch.object(bridge, "connect", side_effect=AssertionError("no cloud call expected")))
            stack.enter_context(mock.patch.object(bridge, "FIRST_FRAME_TIMEOUT", 0.04))
            stack.enter_context(mock.patch.object(bridge, "VIDEO_STALL_SECONDS", 0.005))
            stack.enter_context(mock.patch.object(bridge, "VIDEO_END_SECONDS", 0.01))
            stack.enter_context(mock.patch.object(bridge, "VIDEO_WATCH_INTERVAL", 0.002))
            await asyncio.wait_for(bridge.handle_client(client, config(), asyncio.Lock()), 1)
            network.assert_not_called()
        self.assertEqual([event["text"] for event in client.events if event["type"] == "error"],
                         ["等待可解码图传超时，请检查无人机画面和 RTSP 服务"])
        self.assertFalse(any("videoState" in event for event in client.events))
        self.assertTrue(process.terminated)

    async def test_direct_or_recorded_source_keeps_its_existing_protocol_without_video_watchdog(self):
        client = Client()

        async def cloud(current, _instruction, _config, ready, health=None, trace=None, cloud_read=None):
            self.assertIsNone(ready)
            self.assertIsNone(health)
            await bridge.send_event(current, "text", "合成录像描述")

        with mock.patch.object(bridge, "observe_flow", cloud), \
             mock.patch.object(bridge.asyncio, "create_subprocess_exec", side_effect=AssertionError("not a publisher")):
            await bridge.run_session(client, "观察录像", config(publish=False))
        self.assertFalse(client.events[0]["acceptFrames"])
        self.assertEqual(client.events[1]["type"], "text")
        self.assertTrue(client.events[-1]["stopped"])
        self.assertFalse(any("videoState" in event for event in client.events))

    async def test_input_and_stderr_diagnostics_record_counts_and_safe_error_categories_only(self):
        client, health, pipe = Client(), bridge.VideoHealth(), Pipe()
        queue = asyncio.Queue()
        client.messages.put_nowait(b"\x00\x01\x02")
        client.messages.put_nowait(json.dumps({"type": "stop"}))
        self.assertTrue(await bridge.read_client(client, queue, health))
        writer = asyncio.create_task(bridge.feed_frames(pipe, queue, health))
        await until(lambda: health.input_messages == 1)
        writer.cancel()
        await asyncio.gather(writer, return_exceptions=True)
        self.assertEqual((health.phone_messages, health.phone_bytes, health.input_messages, health.input_bytes), (1, 3, 1, 3))
        self.assertGreater(health.last_phone_at_ms, 0)
        self.assertGreaterEqual(health.last_input_at_ms, health.last_phone_at_ms)
        stderr = asyncio.StreamReader()
        stderr.feed_data(("Could not find ref with POC 9 rtsp://private.invalid/secret fake-secret-key\n" * 30).encode())
        stderr.feed_eof()
        output = io.StringIO()
        with redirect_stdout(output):
            await bridge.monitor_stderr(stderr, health)
            health.log("test_snapshot")
        self.assertEqual(health.stderr_lines, 30)
        self.assertLessEqual(output.getvalue().count("ffmpeg_stderr"), 8)
        self.assertIn("hevc_reference", output.getvalue())
        self.assertIn('"phone_messages":1', output.getvalue())
        self.assertNotIn("private.invalid", output.getvalue())
        self.assertNotIn("secret", output.getvalue())
        self.assertNotIn("POC 9", output.getvalue())

    async def test_input_write_metadata_is_visible_even_when_ffmpeg_drain_is_blocked(self):
        health, pipe, queue = bridge.VideoHealth(), Pipe(), asyncio.Queue()
        queue.put_nowait(b"synthetic")

        async def blocked_drain():
            await asyncio.Future()

        pipe.drain = blocked_drain
        task = asyncio.create_task(bridge.feed_frames(pipe, queue, health))
        try:
            await until(lambda: len(pipe.writes) == 1)
            self.assertEqual(health.input_messages, 1)
            self.assertEqual(health.input_bytes, 9)
            self.assertGreater(health.last_input_at_ms, 0)
            self.assertEqual(health.drain_calls, 1)
            self.assertEqual(health.drain_completed, 0)
            self.assertIsNotNone(health.drain_started_at)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self.assertIsNone(health.drain_started_at)
        self.assertEqual(health.drain_completed, 0)

    async def test_batched_annex_b_chunks_remain_byte_exact_and_message_counts_are_not_output_frame_counts(self):
        blocks = [b"\x00\x00\x00\x01\x40\x01\x80", b"\x00\x00\x01\x42\x01\x81",
                  b"\x00\x00\x00\x01\x26\x01\x82", b"\x00\x00\x01\x02\x01\x83"]
        client, health, pipe, queue = Client(), bridge.VideoHealth(), Pipe(), asyncio.Queue(maxsize=12)
        batch, following = b"".join(blocks[:3]), blocks[3]
        client.messages.put_nowait(batch)
        client.messages.put_nowait(following)
        client.messages.put_nowait(json.dumps({"type": "stop"}))
        self.assertTrue(await bridge.read_client(client, queue, health))
        writer = asyncio.create_task(bridge.feed_frames(pipe, queue, health))
        try:
            await until(lambda: len(pipe.writes) == 2)
            self.assertEqual(pipe.writes, [batch, following])
            self.assertEqual(b"".join(pipe.writes), b"".join(blocks))
            progress = asyncio.StreamReader()
            progress.feed_data(b"frame=1\nframe=4\nframe=4\n")
            progress.feed_eof()
            with redirect_stdout(io.StringIO()):
                await bridge.monitor_progress(progress, asyncio.Event(), health)
            self.assertEqual((health.phone_messages, health.input_messages, health.output_frames), (2, 2, 4))
            self.assertEqual(health.phone_bytes, len(b"".join(blocks)))
            self.assertEqual(health.input_bytes, health.phone_bytes)
            self.assertEqual(health.queue_peak_messages, 2)
            self.assertEqual(health.queue_peak_bytes, health.phone_bytes)
            self.assertEqual(health.queued_bytes, 0)
            output = io.StringIO()
            with redirect_stdout(output):
                health.log("batch_snapshot")
            metadata = json.loads(output.getvalue().split("VLX-DFX ", 1)[1])
            self.assertEqual((metadata["phone_ws_messages"], metadata["stdin_writes"], metadata["ffmpeg_output_frames"]), (2, 2, 4))
        finally:
            writer.cancel()
            await asyncio.gather(writer, return_exceptions=True)

    async def test_pending_queue_peaks_and_drain_latency_expose_backpressure_without_logging_payloads(self):
        client, health, pipe, queue = Client(), bridge.VideoHealth(), Pipe(), asyncio.Queue(maxsize=12)
        release_drain = asyncio.Event()

        async def blocked_drain():
            await release_drain.wait()

        pipe.drain = blocked_drain
        reader = asyncio.create_task(bridge.read_client(client, queue, health))
        writer = asyncio.create_task(bridge.feed_frames(pipe, queue, health))
        try:
            client.messages.put_nowait(b"private-video-block-1")
            await until(lambda: len(pipe.writes) == 1)
            client.messages.put_nowait(b"second")
            client.messages.put_nowait(b"third")
            await until(lambda: health.phone_messages == 3)
            await asyncio.sleep(0.02)
            self.assertEqual(health.queue_peak_messages, 2)
            self.assertEqual(health.queued_bytes, 11)
            self.assertEqual(health.queue_peak_bytes, 21)
            self.assertEqual((health.drain_calls, health.drain_completed), (1, 0))
            output = io.StringIO()
            with redirect_stdout(output):
                health.log("backpressure_snapshot")
            metadata = json.loads(output.getvalue().split("VLX-DFX ", 1)[1])
            self.assertGreaterEqual(metadata["drain_pending_ms"], 10)
            self.assertNotIn("private-video", output.getvalue())
            release_drain.set()
            await until(lambda: health.drain_completed == 3)
            self.assertEqual((health.drain_calls, health.queued_bytes), (3, 0))
            self.assertGreaterEqual(health.max_drain_ms, 10)
            self.assertGreaterEqual(health.total_drain_ms, health.max_drain_ms)
        finally:
            reader.cancel()
            writer.cancel()
            await asyncio.gather(reader, writer, return_exceptions=True)

    async def test_reports_during_or_spanning_recovery_and_known_old_responses_are_suppressed(self):
        client, health = Client(), bridge.VideoHealth()
        health.record_output(1)
        events = [
            {"event": "session.ready"},
            {"event": "response.text.delta", "data": {"response_id": "old", "text": "partial"}},
            lambda: (health.start_recovering(), {"event": "response.text.done", "data": {"response_id": "old", "text": "stale"}})[1],
            {"event": "response.text.delta", "data": {"response_id": "during", "text": "partial"}},
            lambda: (health.record_output(2), {"event": "response.text.done", "data": {"response_id": "during", "text": "stale after resume"}})[1],
            {"event": "response.text.done", "data": {"response_id": "new", "text": "fresh report"}},
            lambda: (health.start_recovering(), health.record_output(3),
                     {"event": "response.alert", "data": {"text": "crossing report"}})[2],
            {"event": "response.alert", "data": {"response_id": "newer", "text": "fresh alert"}},
            {"event": "session.closed"},
        ]

        class Upstream:
            async def recv(self):
                event = events.pop(0)
                return json.dumps(event() if callable(event) else event)

        with redirect_stdout(io.StringIO()):
            await bridge.read_flow(client, Upstream(), health)
        self.assertEqual([event["text"] for event in client.events if event["type"] in {"text", "alert"}],
                         ["fresh report", "fresh alert"])

    async def test_ffmpeg_natural_exit_has_sanitized_exit_diagnostics_and_existing_error(self):
        client, process = Client(), Process()
        process.returncode = 1
        process.stdout.feed_eof()
        process.stderr.feed_data(b"Invalid data found when processing input https://private.invalid/key\n")
        process.stderr.feed_eof()

        async def cloud(*_args):
            await asyncio.Future()

        output = io.StringIO()
        with mock.patch.object(bridge.asyncio, "create_subprocess_exec", mock.AsyncMock(return_value=process)), \
             mock.patch.object(bridge, "observe_flow", cloud), redirect_stdout(output):
            await bridge.handle_client(client, config(), asyncio.Lock())
        self.assertEqual([event["text"] for event in client.events if event["type"] == "error"],
                         ["ffmpeg 推流已中断，请检查码流与 RTSP 服务"])
        self.assertIn('"returncode":1', output.getvalue())
        self.assertIn("decode_invalid_data", output.getvalue())
        self.assertNotIn("private.invalid", output.getvalue())
        self.assertFalse(process.terminated)

    async def test_explicit_cloud_source_loss_blocks_output_heartbeats_and_reports_until_connected_and_new_output(self):
        client, health, ready = Client(), bridge.VideoHealth(), asyncio.Event()
        health.record_output(1)
        progress = asyncio.StreamReader()
        upstream_events = asyncio.Queue()

        class Upstream:
            async def recv(self):
                return json.dumps(await upstream_events.get())

        def source(status):
            upstream_events.put_nowait({"event": "source.status", "data": {"status": status}})

        def report(identity, text):
            upstream_events.put_nowait({"event": "response.text.done", "data": {"response_id": identity, "text": text}})

        tasks = [asyncio.create_task(bridge.monitor_progress(progress, ready, health, client)),
                 asyncio.create_task(bridge.read_flow(client, Upstream(), health))]
        try:
            with redirect_stdout(io.StringIO()):
                source("lost")
                await until(lambda: any(event.get("videoState") == "recovering" for event in client.events))
                first_loss = health.source_lost_at
                health.last_live_sent_at = time.monotonic() - 2
                progress.feed_data(b"frame=2\n")
                await until(lambda: health.output_frames == 2)
                self.assertTrue(health.recovering)
                self.assertFalse(any(event.get("videoState") == "live" for event in client.events))
                report("lost", "must not trigger while cloud source is lost")
                await until(lambda: health.suppressed_reports == 1)
                source("reconnecting")
                await until(lambda: len(client.events) >= 2)
                self.assertEqual(health.source_lost_at, first_loss, "repeated loss cannot postpone the deadline")
                self.assertEqual(sum(event.get("videoState") == "recovering" for event in client.events), 1)
                source("connected")
                await until(lambda: health.source_lost_at is None)
                self.assertTrue(health.recovering, "connected alone does not prove new output")
                report("before-frame", "must still wait for advancing output")
                await until(lambda: health.suppressed_reports == 2)
                progress.feed_data(b"frame=3\n")
                await until(lambda: any(event.get("videoState") == "live" for event in client.events))
                self.assertFalse(health.recovering)
                source("connected")  # Complete any recv spanning the output epoch change.
                await until(lambda: len(client.events) >= 5)
                report("fresh", "fresh cloud report")
                await until(lambda: any(event["type"] == "text" for event in client.events))
                self.assertEqual([event["text"] for event in client.events if event["type"] == "text"], ["fresh cloud report"])
                upstream_events.put_nowait({"event": "session.closed"})
                await asyncio.wait_for(tasks[1], 1)
        finally:
            progress.feed_eof()
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    async def test_cloud_source_loss_times_out_even_with_fresh_ffmpeg_output(self):
        client, health = Client(), bridge.VideoHealth()
        health.record_output(1)
        health.source_lost_at = time.monotonic() - 9.1
        health.recovering = True
        health.record_output(2)
        with mock.patch.object(bridge, "VIDEO_WATCH_INTERVAL", 0.002), redirect_stdout(io.StringIO()):
            task = asyncio.create_task(bridge.watch_video_health(client, health))
            try:
                with self.assertRaisesRegex(bridge.BridgeError, "中转断流，本轮已结束"):
                    await asyncio.wait_for(task, 0.2)
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        self.assertEqual([event["text"] for event in client.events if event["type"] == "error"], ["中转断流，本轮已结束"])


if __name__ == "__main__":
    unittest.main()
