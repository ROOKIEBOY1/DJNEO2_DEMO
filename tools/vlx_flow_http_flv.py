"""Serve one RTSP source as a continuous, video-only HTTP-FLV response."""

import asyncio
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
import hmac
from http import HTTPStatus
import json
import os
import secrets
import time
from urllib.parse import urlsplit


MAX_READERS = 3
HEADER_LIMIT = 8192
FIRST_BYTES_TIMEOUT = 15
STALL_TIMEOUT = 12
WRITE_TIMEOUT = 5
READ_CONFIRM_SECONDS = 1.0
READ_MEDIA_GAP_SECONDS = 3.0


class DeliveredVideo:
    """Inspect complete FFmpeg AVC/FLV tags after the response writer drains."""

    def __init__(self):
        self.pending = bytearray()
        self.nal_length_bytes = 4
        self.first_at = self.last_at = None
        self.last_dts = None
        self.elapsed_ms = self.pictures = 0
        self.invalid = False

    def _picture(self, start, end):
        data = self.pending
        if end - start < 6 or data[start] & 15 != 7:
            return False
        if data[start + 1] == 0 and end - start >= 10 and data[start + 5] == 1:
            self.nal_length_bytes = 1 + (data[start + 9] & 3)
        if data[start] >> 4 not in (1, 2) or data[start + 1] != 1:
            return False
        pos = start + 5
        picture = False
        while pos + self.nal_length_bytes < end:
            size = int.from_bytes(data[pos:pos + self.nal_length_bytes], "big")
            pos += self.nal_length_bytes
            if not size or size > end - pos:
                return False
            picture |= 1 <= (data[pos] & 31) <= 5 and not data[pos] & 128
            pos += size
        return picture and pos == end

    def _advance(self, dts, now):
        delta = (dts - self.last_dts) & 0xffffffff if self.last_dts is not None else 0
        if self.last_at is None or now - self.last_at >= READ_MEDIA_GAP_SECONDS or delta > 1000 * READ_MEDIA_GAP_SECONDS:
            self.first_at, self.pictures, self.elapsed_ms = now, 0, 0
        elif not delta:
            return False
        else:
            self.elapsed_ms += delta
        self.last_at, self.last_dts = now, dts
        self.pictures += 1
        return self.pictures >= 3 and now - self.first_at >= READ_CONFIRM_SECONDS and self.elapsed_ms >= 1000 * READ_CONFIRM_SECONDS

    def feed(self, chunk, now):
        if self.invalid:
            return False
        self.pending.extend(chunk)
        pos = 0
        qualified = False
        while len(self.pending) - pos >= 11:
            size = int.from_bytes(self.pending[pos + 1:pos + 4], "big")
            end = pos + 11 + size
            if len(self.pending) < end + 4:
                break  # FLV's 24-bit length bounds a partially received tag.
            if int.from_bytes(self.pending[end:end + 4], "big") != 11 + size:
                self.pending.clear()
                self.invalid = True
                return False
            if self.pending[pos] == 9 and self.pending[pos + 8:pos + 11] == bytes(3) and self._picture(pos + 11, end):
                dts = int.from_bytes(self.pending[pos + 4:pos + 7], "big") | self.pending[pos + 7] << 24
                qualified |= self._advance(dts, now)
            pos = end + 4
        if pos:
            del self.pending[:pos]
        return qualified


def log_event(event, **fields):
    record = {"component": "http_flv", "event": event, "time_ms": time.time_ns() // 1_000_000, **fields}
    print(json.dumps(record), flush=True)


@dataclass(frozen=True, repr=False)
class Config:
    host: str
    port: int
    path: str
    input_url: str

    @classmethod
    def from_env(cls):
        host = os.getenv("VLX_FLV_HOST", "127.0.0.1").strip()
        try:
            port = int(os.getenv("VLX_FLV_PORT", "8080"))
            source = urlsplit(os.environ.get("VLX_SOURCE_URL", "").strip())
            input_url = os.environ.get("VLX_FLV_INPUT_URL", "").strip()
            video = urlsplit(input_url)
            # Reading .port validates an optional port before serving any requests.
            _ = source.port, video.port
        except ValueError:
            raise ValueError("Invalid HTTP-FLV endpoint or port") from None
        if not host or not 1 <= port <= 65535:
            raise ValueError("Invalid VLX_FLV_HOST or VLX_FLV_PORT")
        if (source.scheme not in {"http", "https"} or not source.hostname or
                source.username is not None or source.query or source.fragment or
                not source.path.isascii() or not source.path.startswith("/") or
                not source.path.endswith(".flv") or any(ord(c) <= 32 or ord(c) == 127 for c in source.path)):
            raise ValueError("VLX_SOURCE_URL requires an HTTP(S) .flv path without credentials or query")
        if video.scheme not in {"rtsp", "rtsps"} or not video.hostname:
            raise ValueError("VLX_FLV_INPUT_URL requires an RTSP(S) source")
        return cls(host, port, source.path, input_url)


async def spawn_remuxer(input_url):
    return await asyncio.create_subprocess_exec(
        "ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error",
        "-rtsp_transport", "tcp", "-i", input_url, "-map", "0:v:0", "-an",
        "-c:v", "copy", "-f", "flv", "-flvflags", "no_duration_filesize",
        "-flush_packets", "1", "pipe:1",
        stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )


async def respond(writer, status, extra=b""):
    line = f"HTTP/1.1 {status.value} {status.phrase}\r\n".encode("ascii")
    writer.write(line + b"Connection: close\r\nCache-Control: no-store\r\n" + extra + b"\r\n")
    await asyncio.wait_for(writer.drain(), WRITE_TIMEOUT)


async def stream_video(writer, process, reader_id, started, on_read_state=None):
    try:
        header = await asyncio.wait_for(process.stdout.readexactly(13), FIRST_BYTES_TIMEOUT)
    except (asyncio.TimeoutError, asyncio.IncompleteReadError):
        header = b""
    if not header.startswith(b"FLV\x01") or header[5:9] != b"\x00\x00\x00\x09":
        log_event("reader_error", reader=reader_id, status=502)
        await respond(writer, HTTPStatus.BAD_GATEWAY)
        return
    await respond(writer, HTTPStatus.OK, b"Content-Type: video/x-flv\r\nX-Accel-Buffering: no\r\n")
    total = 0
    evidence = DeliveredVideo() if on_read_state else None
    expiry = None
    last_qualified = None
    loop = asyncio.get_running_loop()

    def check_expiry():
        nonlocal expiry
        remaining = last_qualified + READ_MEDIA_GAP_SECONDS - loop.time()
        if remaining <= 0:
            expiry = None
            on_read_state(False)
        else:
            expiry = loop.call_later(remaining, check_expiry)

    try:
        writer.write(header)
        await asyncio.wait_for(writer.drain(), WRITE_TIMEOUT)
        total += len(header)
        log_event("first_bytes", reader=reader_id, seconds=round(time.monotonic() - started, 3))
        while data := await asyncio.wait_for(process.stdout.read(65536), STALL_TIMEOUT):
            writer.write(data)
            await asyncio.wait_for(writer.drain(), WRITE_TIMEOUT)
            total += len(data)
            if evidence is not None and evidence.feed(data, loop.time()):
                last_qualified = loop.time()
                if expiry is None:
                    on_read_state(True)
                    expiry = loop.call_later(READ_MEDIA_GAP_SECONDS, check_expiry)
    finally:
        if expiry is not None:
            expiry.cancel()
            on_read_state(False)
        log_event("reader_closed", reader=reader_id, total_bytes=total, seconds=round(time.monotonic() - started, 3))


class FlvServer:
    def __init__(self, config, session_scoped=False):
        self.config = config
        self.session_scoped = session_scoped
        self.allowed_path = None if session_scoped else config.path.encode("ascii")
        self.clients = {}
        self.media_tasks = {}
        self.listener = None
        self.closing = False
        self.read_state_listener = None
        self.reading = set()

    async def start(self):
        self.listener = await asyncio.start_server(self.accept, self.config.host, self.config.port,
                                                   limit=HEADER_LIMIT)
        return self

    def accept(self, reader, writer):
        if self.closing or len(self.clients) >= 32:
            writer.close()
            return
        task = asyncio.create_task(self.handle(reader, writer))
        self.clients[task] = writer
        task.add_done_callback(self.clients.pop)

    @property
    def readers(self):
        return len(self.media_tasks)

    @asynccontextmanager
    async def session_url(self, base_public_url, on_read_state=None):
        source = urlsplit(base_public_url)
        if not self.session_scoped or self.allowed_path is not None or source.path != self.config.path:
            raise ValueError("HTTP-FLV session URL cannot be activated")
        path = source.path[:-4] + "-" + secrets.token_hex(16) + ".flv"
        active = path.encode("ascii")
        self.allowed_path = active
        self.read_state_listener = on_read_state
        try:
            yield source._replace(path=path).geturl()
        finally:
            self.allowed_path = None
            self.read_state_listener = None
            self.reading.clear()
            ending = [task for task, path in self.media_tasks.items() if path == active]
            for task in ending:
                if not task.cancelling():
                    task.cancel()
            await asyncio.gather(*ending, return_exceptions=True)

    async def handle(self, reader, writer):
        try:
            try:
                request = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), WRITE_TIMEOUT)
                method, target, version = request.split(b"\r\n", 1)[0].split(b" ")
            except (ValueError, asyncio.LimitOverrunError, asyncio.IncompleteReadError):
                await respond(writer, HTTPStatus.BAD_REQUEST)
                return
            path, query_marker, _ = target.partition(b"?")
            if (version not in (b"HTTP/1.0", b"HTTP/1.1") or b"#" in target or
                    any(char < 33 or char > 126 for char in target)):
                await respond(writer, HTTPStatus.BAD_REQUEST)
                return
            if self.allowed_path is None or not hmac.compare_digest(path, self.allowed_path):
                await respond(writer, HTTPStatus.NOT_FOUND)
                return
            if method not in (b"HEAD", b"GET"):
                await respond(writer, HTTPStatus.METHOD_NOT_ALLOWED, b"Allow: GET, HEAD\r\n")
                return
            log_event("reader_request", method=method.decode("ascii"), has_query=bool(query_marker))
            if method == b"HEAD":
                await respond(writer, HTTPStatus.OK, b"Content-Type: video/x-flv\r\n")
            elif self.readers >= MAX_READERS:
                log_event("reader_error", status=503)
                await respond(writer, HTTPStatus.SERVICE_UNAVAILABLE, b"Retry-After: 2\r\n")
            else:
                task = asyncio.current_task()
                self.media_tasks[task] = path
                try:
                    await self.serve_reader(writer, path)
                finally:
                    self.media_tasks.pop(task)
        except (OSError, asyncio.TimeoutError):
            pass
        finally:
            writer.close()
            with suppress(OSError, asyncio.TimeoutError):
                await asyncio.wait_for(writer.wait_closed(), WRITE_TIMEOUT)

    async def serve_reader(self, writer, path):
        reader_id = secrets.token_hex(4)
        started = time.monotonic()
        spawning = asyncio.create_task(spawn_remuxer(self.config.input_url))
        try:
            process = await asyncio.shield(spawning)
        except asyncio.CancelledError:
            # Process creation can already have succeeded in the OS before the await resumes.
            with suppress(OSError):
                await self.reap(await spawning)
            raise
        except OSError:
            log_event("reader_error", reader=reader_id, status=502)
            await respond(writer, HTTPStatus.BAD_GATEWAY)
            return
        try:
            # Request EOF may be a TCP half-close; the response side can still receive video.
            reader_key = asyncio.current_task()
            def reading(active):
                if path != self.allowed_path or self.read_state_listener is None:
                    return
                was_reading = bool(self.reading)
                if active:
                    self.reading.add(reader_key)
                else:
                    self.reading.discard(reader_key)
                if bool(self.reading) != was_reading:
                    self.read_state_listener(bool(self.reading))
            await stream_video(writer, process, reader_id, started, reading if self.read_state_listener else None)
        finally:
            await self.reap(process)

    @staticmethod
    async def reap(process):
        if process.returncode is None:
            with suppress(ProcessLookupError):
                process.kill()
        # Discard the remaining bounded pipe buffer after killing the reader.
        await process.communicate()

    async def serve_forever(self):
        await self.listener.serve_forever()

    def close(self):
        self.closing = True
        self.listener.close()
        for task, writer in self.clients.items():
            writer.close()
            if not task.cancelling():
                task.cancel()

    async def wait_closed(self):
        await asyncio.gather(*self.clients, return_exceptions=True)
        await self.listener.wait_closed()

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        self.close()
        await self.wait_closed()


async def start_server_from_env(session_scoped=False):
    return await FlvServer(Config.from_env(), session_scoped=session_scoped).start()


async def main():
    async with await start_server_from_env() as server:
        print("HTTP-FLV listener ready", flush=True)
        await server.serve_forever()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except (ValueError, OSError):
        raise SystemExit("HTTP-FLV listener startup failed; check endpoint settings and listening port") from None
    except KeyboardInterrupt:
        pass
