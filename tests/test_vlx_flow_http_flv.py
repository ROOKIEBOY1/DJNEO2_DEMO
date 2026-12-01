"""Offline tests for the read-only HTTP-FLV endpoint."""

import asyncio
from pathlib import Path
import sys
import unittest
from unittest import mock
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import vlx_flow_http_flv as flv


class ConfigurationTests(unittest.TestCase):
    def test_public_path_and_private_input_are_independent(self):
        with mock.patch.dict("os.environ", {
            "VLX_SOURCE_URL": "https://camera.example/opaque/live.flv",
            "VLX_FLV_INPUT_URL": "rtsp://user:pass@media:8554/internal",
        }, clear=True):
            cfg = flv.Config.from_env()
        self.assertEqual((cfg.host, cfg.port, cfg.path), ("127.0.0.1", 8080, "/opaque/live.flv"))
        self.assertEqual(cfg.input_url, "rtsp://user:pass@media:8554/internal")

    def test_no_credentials_queries_or_fragments_in_public_source(self):
        for url in ("https://user:pass@example.org/live.flv", "https://example.org/path.flv?k=value",
                    "https://example.org/live.flv#tag", "rtsp://example.org/live.flv", "https://example.org/"):
            with self.subTest(url=url), mock.patch.dict("os.environ", {
                "VLX_SOURCE_URL": url, "VLX_FLV_INPUT_URL": "rtsp://media/live",
            }, clear=True), self.assertRaises(ValueError):
                flv.Config.from_env()


FLV_HEADER = bytes.fromhex("46 4c 56 01 01 00 00 00 09 00 00 00 00")


class Writer:
    def __init__(self):
        self.data = bytearray()
        self.closed = False
        self.drains = asyncio.Event()

    def write(self, chunk):
        self.data.extend(chunk)

    async def drain(self):
        self.drains.set()

    def close(self):
        self.closed = True

    async def wait_closed(self):
        pass


class ReaderProcess:
    def __init__(self):
        self.returncode = None
        self.stdout = asyncio.StreamReader()
        self.collected = False

    def kill(self):
        self.returncode = -1
        if not self.stdout.at_eof():
            self.stdout.feed_eof()

    async def communicate(self):
        self.collected = True
        return await self.stdout.read(), None


def request(method=b"GET", path=b"/opaque/live.flv"):
    reader = asyncio.StreamReader()
    reader.feed_data(method + b" " + path + b" HTTP/1.1\r\nHost: example.org\r\n\r\n")
    return reader


class EndpointTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.server = flv.FlvServer(flv.Config("127.0.0.1", 8080, "/opaque/live.flv", "rtsp://media/live"))

    async def test_unauthorized_paths_and_probes_never_start_a_process(self):
        for method, path, code in [(b"GET", b"/", b"404"), (b"GET", b"/other.flv?path=/opaque/live.flv", b"404"),
                                   (b"POST", b"/opaque/live.flv", b"405"), (b"HEAD", b"/opaque/live.flv", b"200")]:
            with self.subTest(method=method, path=path), mock.patch.object(flv, "spawn_remuxer") as spawn:
                writer = Writer()
                await self.server.handle(request(method, path), writer)
                self.assertIn(b"HTTP/1.1 " + code + b" ", writer.data)
                self.assertTrue(writer.closed)
                spawn.assert_not_called()

    async def test_streams_bytes_incrementally_then_closes(self):
        process, writer = ReaderProcess(), Writer()
        with mock.patch.object(flv, "spawn_remuxer", return_value=process):
            task = asyncio.create_task(self.server.handle(request(), writer))
            process.stdout.feed_data(FLV_HEADER + b"first")
            await asyncio.wait_for(writer.drains.wait(), 1)
            async def wait_for_body():
                while b"first" not in writer.data:
                    await asyncio.sleep(0)
            await asyncio.wait_for(wait_for_body(), 1)
            self.assertFalse(task.done())
            process.stdout.feed_data(b"second")
            process.stdout.feed_eof()
            await asyncio.wait_for(task, 1)
        headers, body = bytes(writer.data).split(b"\r\n\r\n")
        self.assertIn(b"HTTP/1.1 200 OK", headers)
        self.assertIn(b"Content-Type: video/x-flv", headers)
        self.assertEqual(body, FLV_HEADER + b"firstsecond")
        self.assertTrue(process.collected)

    async def test_invalid_header_fails_before_returning_success(self):
        process, writer = ReaderProcess(), Writer()
        process.stdout.feed_data(b"invalid input")
        process.stdout.feed_eof()
        with mock.patch.object(flv, "spawn_remuxer", return_value=process):
            await self.server.handle(request(), writer)
        self.assertIn(b"502 Bad Gateway", writer.data)
        self.assertTrue(process.collected)

    async def test_stalled_source_releases_reader(self):
        process, writer = ReaderProcess(), Writer()
        process.stdout.feed_data(FLV_HEADER)
        with mock.patch.object(flv, "spawn_remuxer", return_value=process), mock.patch.object(flv, "STALL_TIMEOUT", 0.01):
            await asyncio.wait_for(self.server.handle(request(), writer), 1)
        self.assertTrue(process.collected)
        self.assertTrue(writer.closed)
        self.assertEqual(self.server.readers, 0)

    async def test_timeout_before_first_bytes_returns_bad_gateway(self):
        process, writer = ReaderProcess(), Writer()
        with mock.patch.object(flv, "spawn_remuxer", return_value=process), mock.patch.object(flv, "FIRST_BYTES_TIMEOUT", 0.01):
            await asyncio.wait_for(self.server.handle(request(), writer), 1)
        self.assertIn(b"502 Bad Gateway", writer.data)
        self.assertTrue(process.collected)

    async def test_slow_client_releases_reader(self):
        process, writer = ReaderProcess(), Writer()
        process.stdout.feed_data(FLV_HEADER + b"video")
        writer.drain = asyncio.Event().wait
        with mock.patch.object(flv, "spawn_remuxer", return_value=process), mock.patch.object(flv, "WRITE_TIMEOUT", 0.01):
            await asyncio.wait_for(self.server.handle(request(), writer), 1)
        self.assertTrue(process.collected)
        self.assertTrue(writer.closed)

    async def test_reader_capacity_recovers_when_source_ends(self):
        process, writer, first = ReaderProcess(), Writer(), request()
        spawned = asyncio.Event()

        async def spawn(input_url):
            spawned.set()
            return process

        with mock.patch.object(flv, "spawn_remuxer", side_effect=spawn), mock.patch.object(flv, "MAX_READERS", 1):
            task = asyncio.create_task(self.server.handle(first, writer))
            await asyncio.wait_for(spawned.wait(), 1)
            second_writer = Writer()
            await self.server.handle(request(), second_writer)
            self.assertIn(b"503 Service Unavailable", second_writer.data)
            process.stdout.feed_eof()
            await asyncio.wait_for(task, 1)
        self.assertTrue(process.collected)
        self.assertTrue(writer.closed)
        self.assertEqual(self.server.readers, 0)

    async def test_half_closed_request_receives_a_stream_after_request_eof(self):
        process, writer, reader = ReaderProcess(), Writer(), request()
        reader.feed_eof()  # TCP FIN only in the request direction.
        with mock.patch.object(flv, "spawn_remuxer", return_value=process):
            task = asyncio.create_task(self.server.handle(reader, writer))
            await asyncio.sleep(0.05)
            self.assertFalse(task.done())
            process.stdout.feed_data(FLV_HEADER + b"payload")
            process.stdout.feed_eof()
            await asyncio.wait_for(task, 1)
        self.assertIn(b"HTTP/1.1 200 OK", writer.data)
        self.assertTrue(writer.data.endswith(FLV_HEADER + b"payload"))

    async def test_response_connection_reset_discards_reader(self):
        process, writer = ReaderProcess(), Writer()
        process.stdout.feed_data(FLV_HEADER)
        writer.drain = mock.AsyncMock(side_effect=ConnectionResetError)
        with mock.patch.object(flv, "spawn_remuxer", return_value=process):
            await asyncio.wait_for(self.server.handle(request(), writer), 1)
        self.assertTrue(process.collected)
        self.assertEqual(self.server.readers, 0)

    async def test_shutdown_closes_a_just_accepted_connection(self):
        self.server.listener = mock.Mock(wait_closed=mock.AsyncMock())
        writer = Writer()
        self.server.accept(request(), writer)
        self.server.close()
        await self.server.wait_closed()
        self.assertTrue(writer.closed)

    async def test_session_scoped_urls_expire_and_reap_readers(self):
        server = flv.FlvServer(self.server.config, session_scoped=True)
        base = "https://example.org/opaque/live.flv"
        original = Writer()
        await server.handle(request(), original)
        self.assertIn(b"404 Not Found", original.data)
        process, writer, spawned = ReaderProcess(), Writer(), asyncio.Event()

        async def spawn(_):
            spawned.set()
            return process

        with mock.patch.object(flv, "spawn_remuxer", side_effect=spawn):
            async with server.session_url(base) as first_url:
                path = urlsplit(first_url).path.encode()
                self.assertTrue(path.startswith(b"/opaque/live-"))
                self.assertTrue(path.endswith(b".flv"))
                server.accept(request(path=path), writer)
                await asyncio.wait_for(spawned.wait(), 1)
            self.assertTrue(writer.closed)
            self.assertTrue(process.collected)
            async with server.session_url(base) as next_url:
                self.assertNotEqual(first_url, next_url)
                expired = Writer()
                await server.handle(request(path=path), expired)
                self.assertIn(b"404 Not Found", expired.data)

    async def test_starts_ffmpeg_with_stream_copy_and_flush(self):
        with mock.patch.object(asyncio, "create_subprocess_exec") as start:
            await flv.spawn_remuxer("rtsp://media/live")
        args = start.await_args.args
        for flag, value in (("-c:v", "copy"), ("-flush_packets", "1"), ("-f", "flv"), ("-i", "rtsp://media/live")):
            self.assertEqual(args[args.index(flag) + 1], value)

    async def test_diagnostics_measure_only_the_allowed_stream_without_credentials(self):
        process, writer = ReaderProcess(), Writer()
        process.stdout.feed_data(FLV_HEADER + b"video")
        process.stdout.feed_eof()
        with mock.patch.object(flv, "spawn_remuxer", return_value=process), mock.patch.object(flv, "log_event") as log:
            await self.server.handle(request(path=b"/not-authorized.flv"), Writer())
            log.assert_not_called()
            await self.server.handle(request(path=b"/opaque/live.flv?cache=secret"), writer)
        self.assertEqual([e.args[0] for e in log.call_args_list], ["reader_request", "first_bytes", "reader_closed"])
        self.assertEqual(log.call_args_list[0].kwargs["method"], "GET")
        self.assertIs(log.call_args_list[0].kwargs["has_query"], True)
        self.assertNotIn("secret", str(log.call_args_list))
        self.assertEqual(log.call_args_list[-1].kwargs["total_bytes"], len(FLV_HEADER) + 5)
        self.assertIn("seconds", log.call_args_list[-1].kwargs)
        self.assertNotIn("/opaque/", str(log.call_args_list))
        self.assertNotIn("rtsp://", str(log.call_args_list))

    async def test_head_arrival_is_logged_without_starting_a_reader(self):
        with mock.patch.object(flv, "spawn_remuxer") as spawn, mock.patch.object(flv, "log_event") as log:
            await self.server.handle(request(method=b"HEAD"), Writer())
        spawn.assert_not_called()
        log.assert_called_once_with("reader_request", method="HEAD", has_query=False)


if __name__ == "__main__":
    unittest.main()
