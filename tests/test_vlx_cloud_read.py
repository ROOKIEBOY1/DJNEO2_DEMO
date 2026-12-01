"""Offline FLV delivery and per-observation phone status tests."""
import asyncio
from contextlib import redirect_stdout
import io
import json
import unittest
from unittest import mock
from urllib.parse import urlsplit

from test_vlx_flow_http_flv import flv, FLV_HEADER, ReaderProcess, Writer, request
from test_vlx_flow_recovery import bridge, Client, config, until


def tag(kind, timestamp, payload):
    clock = (timestamp & 0xffffff).to_bytes(3, "big") + bytes([timestamp >> 24])
    body = bytes([kind]) + len(payload).to_bytes(3, "big") + clock + bytes(3) + payload
    return body + len(body).to_bytes(4, "big")


def picture(ts):
    return tag(9, ts, bytes.fromhex("27 01 00 00 00 00 00 00 02 41 80"))


class DeliveryTests(unittest.IsolatedAsyncioTestCase):
    async def test_first_get_requires_successful_body_drain_and_drops_back_if_only_metadata_keeps_flowing(self):
        server = flv.FlvServer(flv.Config("localhost", 8080, "/live.flv", "rtsp://media/live"), session_scoped=True)
        states, blocked, release = [], asyncio.Event(), asyncio.Event()
        class BlockAtLastPicture(Writer):
            async def drain(self):
                if picture(1200) in self.data and not release.is_set():
                    blocked.set()
                    await release.wait()
                await super().drain()
        proc, writer = ReaderProcess(), BlockAtLastPicture()
        with mock.patch.object(flv, "spawn_remuxer", return_value=proc), \
             mock.patch.object(flv, "READ_CONFIRM_SECONDS", .02), mock.patch.object(flv, "READ_MEDIA_GAP_SECONDS", .25):
            async with server.session_url("https://example.invalid/live.flv", states.append) as url:
                task = asyncio.create_task(server.handle(request(path=urlsplit(url).path.encode()), writer))
                proc.stdout.feed_data(FLV_HEADER + picture(1000))
                await until(lambda: picture(1000) in writer.data)
                await asyncio.sleep(.04)
                proc.stdout.feed_data(picture(1100) + picture(1200))
                await asyncio.wait_for(blocked.wait(), 1)
                self.assertEqual(states, [])
                release.set()
                await until(lambda: states == [True])
                proc.stdout.feed_data(tag(18, 2000, b"metadata"))
                await until(lambda: states == [True, False])
                self.assertFalse(task.done())
                proc.stdout.feed_eof()
                await task

    async def test_scoped_delivery_ignores_probes_and_tracks_overlapping_and_reconnecting_readers(self):
        server = flv.FlvServer(flv.Config("localhost", 8080, "/live.flv", "rtsp://media/live"), session_scoped=True)
        states = []
        procs = []
        async def spawn(_):
            proc = ReaderProcess()
            procs.append(proc)
            return proc
        async def get(path, writer=None):
            count = len(procs)
            task = asyncio.create_task(server.handle(request(path=path), writer or Writer()))
            await until(lambda: len(procs) > count)
            return task, procs[-1]
        async def qualify(proc):
            proc.stdout.feed_data(FLV_HEADER + picture(0))
            await asyncio.sleep(.04)
            proc.stdout.feed_data(picture(600) + picture(1200))
        with mock.patch.object(flv, "spawn_remuxer", side_effect=spawn), mock.patch.object(flv, "READ_CONFIRM_SECONDS", .02):
            async with server.session_url("https://example.invalid/live.flv", states.append) as url:
                path = urlsplit(url).path.encode()
                probe, proc = await get(path)
                proc.stdout.feed_data(FLV_HEADER + tag(18, 0, b"metadata") + tag(9, 0, b"\x17\x00config") + picture(0))
                proc.stdout.feed_eof()
                await probe
                await server.handle(request(method=b"HEAD", path=path), Writer())
                await server.handle(request(path=b"/unknown.flv"), Writer())
                self.assertEqual(states, [])
                first, p1 = await get(path)
                await qualify(p1)
                await until(lambda: states == [True])
                second, p2 = await get(path)
                await qualify(p2)
                await asyncio.sleep(.01)
                p1.stdout.feed_eof()
                await first
                self.assertEqual(states, [True])
                p2.stdout.feed_eof()
                await second
                self.assertEqual(states, [True, False])
                third, p3 = await get(path)
                await qualify(p3)
                await until(lambda: states == [True, False, True])
            self.assertTrue(third.done())
            next_states = []
            async with server.session_url("https://example.invalid/live.flv", next_states.append):
                await server.handle(request(path=path), Writer())
                self.assertEqual(next_states, [])

    def test_only_complete_coded_tags_with_advancing_wall_and_media_times_qualify(self):
        tracker = flv.DeliveredVideo()
        self.assertFalse(tracker.feed(tag(18, 0, b"metadat") + tag(9, 2000, b"\x17\x00config"), 0))
        self.assertFalse(tracker.feed(picture(0), 1))
        self.assertFalse(tracker.feed(picture(1200) + picture(1600), 1))
        self.assertFalse(tracker.feed(picture(1600), 2.2))
        self.assertFalse(tracker.feed(picture(1650)[:-1], 2.3))
        self.assertTrue(tracker.feed(picture(1650)[-1:], 2.3))


class Upstream:
    def __init__(self, events):
        self.events = iter(events)

    async def recv(self):
        return json.dumps(next(self.events))


class PlatformTests(unittest.IsolatedAsyncioTestCase):
    async def test_early_read_follows_first_capability_ack_and_closed_sessions_cannot_send(self):
        read = bridge.CloudReadState(local_flv=True)
        read.reader_state(True)
        client = Client()
        async def observe(*args):
            await asyncio.Future()
        with mock.patch.object(bridge, "observe_flow", observe), redirect_stdout(io.StringIO()):
            session = asyncio.create_task(bridge.run_session(client, "合成观察", config(publish=False), read))
            await until(lambda: len(client.events) >= 2)
            self.assertEqual(client.events[0]["acceptFrames"], False)
            self.assertEqual([event.get("cloudReadState") for event in client.events], ["waiting", "reading"])
            await client.messages.put(json.dumps({"type":"stop"}))
            await session
            after_close = list(client.events)
            read.reader_state(False)
            await asyncio.sleep(0)
            self.assertEqual(client.events, after_close)

    async def test_only_nonlocal_sources_use_platform_source_status_before_forwarding_a_report(self):
        for local in (True, False):
            with self.subTest(local=local), redirect_stdout(io.StringIO()):
                session = bridge.CloudReadState(local_flv=local)
                client = Client()
                events = [{"event": "session.ready"}, {"event": "response.created"},
                          {"event": "source.status", "data": {"status": "connected"}},
                          {"event": "response.text.done", "data": {"text": "动作"}},
                          {"event": "source.status", "data": {"status": "lost"}},
                          {"event": "session.closed"}]
                await bridge.read_flow(client, Upstream(events), cloud_read=session)
                states = [m["cloudReadState"] for m in client.events if "cloudReadState" in m]
                self.assertEqual(states, [] if local else ["reading", "waiting"])
                if not local:
                    self.assertLess(next(i for i,x in enumerate(client.events) if x.get("cloudReadState")=="reading"),
                                    next(i for i,x in enumerate(client.events) if x["type"]=="text"))
