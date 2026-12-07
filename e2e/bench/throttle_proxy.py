#!/usr/bin/env python3
"""Throttling reverse proxy for loopback Jellyfin fixtures.

OS packet shapers do not cover loopback traffic, so loading-proof runs point the app at
this proxy instead of at the fixture server directly. The proxy can change profile while
it runs and records enough request metadata to prove that a run really fetched cold.
"""

from __future__ import annotations

import argparse
import http.client
import json
import selectors
import signal
import socket
import threading
import time
import urllib.parse
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BODY_CHUNK_SIZE = 8192

LOGIN_ONLY_CONTENT_PATHS = (
    "/UserViews",
    "/UserItems/Resume",
    "/Items/Resume",
    "/Shows/NextUp",
    "/Items/Latest",
    "/Items/Suggestions",
    "/Items?",
)
RESUME_PATHS = (
    "/UserItems/Resume",
    "/Items/Resume",
    "/Shows/NextUp",
)
HOP_BY_HOP_HEADERS = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "trailers",
    "transfer-encoding",
    "upgrade",
}
REDACTED_QUERY_PARAMS = {"apikey", "api_key", "token", "access_token"}

PROFILES = {
    "fast": {
        "base_delay": 0.0,
        "resume_extra_delay": 0.0,
        "image_bps": None,
    },
    "login-only": {
        "base_delay": 0.0,
        "resume_extra_delay": 0.0,
        "image_bps": None,
    },
    "slow-wifi": {
        "base_delay": 0.25,
        "resume_extra_delay": 0.60,
        "image_bps": 150 * 1024,
    },
    "remote-wan": {
        "base_delay": 0.50,
        "resume_extra_delay": 1.20,
        "image_bps": 60 * 1024,
    },
}


def is_resume_path(path: str) -> bool:
    return any(part in path for part in RESUME_PATHS)


def is_image_path(path: str) -> bool:
    return "/Images/" in path


def is_login_only_content_path(path: str) -> bool:
    route = urllib.parse.urlsplit(path).path.rstrip("/") or "/"
    if route.lower() == "/items":
        return True
    return any(part in path for part in LOGIN_ONLY_CONTENT_PATHS)


def request_delay(profile: dict, path: str) -> float:
    """The latency to apply before forwarding a request under `profile`."""
    delay = float(profile.get("base_delay", 0.0))
    if is_resume_path(path):
        delay += float(profile.get("resume_extra_delay", 0.0))
    return delay


def image_chunk_delay(profile: dict, path: str, chunk_size: int) -> float:
    """How long a chunk of an image body takes at the profile's image bandwidth."""
    bytes_per_second = profile.get("image_bps")
    if not bytes_per_second or chunk_size <= 0 or not is_image_path(path):
        return 0.0
    return chunk_size / float(bytes_per_second)


def categorize_request(path: str) -> str:
    """The proof category a request belongs to in the `/__stats` counts."""
    if urllib.parse.urlsplit(path).path.startswith("/__"):
        return "control"
    if is_resume_path(path):
        return "resume"
    if is_image_path(path):
        return "image"
    if is_login_only_content_path(path):
        return "content"
    return "other"


def redact_path(path: str) -> str:
    """Replace credential query parameter values with REDACTED while preserving order."""
    parts = urllib.parse.urlsplit(path)
    if not parts.query:
        return path
    params = [
        (key, "REDACTED" if key.lower() in REDACTED_QUERY_PARAMS else value)
        for key, value in urllib.parse.parse_qsl(parts.query, keep_blank_values=True)
    ]
    return urllib.parse.urlunsplit(
        parts._replace(query=urllib.parse.urlencode(params))
    )


def is_websocket_upgrade(headers) -> bool:
    """Return True when headers request an HTTP/1.1 WebSocket upgrade."""
    upgrade = (headers.get("Upgrade") or "").strip().lower()
    if upgrade != "websocket":
        return False
    if hasattr(headers, "get_all"):
        connection = ",".join(headers.get_all("Connection") or [])
    else:
        connection = headers.get("Connection") or ""
    tokens = {
        token.strip().lower() for token in connection.split(",") if token.strip()
    }
    return "upgrade" in tokens


def strip_hop_by_hop(headers: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """Remove hop-by-hop headers, including ones named by the Connection header."""
    connection_tokens = set()
    for name, value in headers:
        if name.lower() == "connection":
            connection_tokens.update(
                token.strip().lower()
                for token in value.split(",")
                if token.strip()
            )
    excluded = HOP_BY_HOP_HEADERS | connection_tokens
    return [
        (name, value) for name, value in headers if name.lower() not in excluded
    ]


def response_content_length(headers: list[tuple[str, str]]) -> int | None:
    values = [value for name, value in headers if name.lower() == "content-length"]
    if not values:
        return None
    try:
        length = int(values[-1])
    except ValueError:
        return None
    return length if length >= 0 else None


class BadRequestError(ValueError):
    pass


class IncompleteUpstreamResponseError(OSError):
    pass


class ThrottleProxy:
    """A running-loopback reverse proxy with a switchable throttling profile."""

    def __init__(
        self,
        listen: tuple[str, int],
        upstream: tuple[str, int],
        profile: str = "slow-wifi",
        log_file: str | Path | None = None,
        profiles: dict | None = None,
    ):
        self.profiles = {
            name: dict(values) for name, values in (profiles or PROFILES).items()
        }
        if profile not in self.profiles:
            raise ValueError(f"unknown throttle profile: {profile}")
        self.listen_host, self.listen_port = listen
        self.upstream_host, self.upstream_port = upstream
        self.log_file = Path(log_file) if log_file is not None else None
        self._mode = profile
        self._stats: dict[str, dict[str, int]] = {}
        self._lock = threading.Lock()
        self._handlers_done = threading.Condition(self._lock)
        self._active_handlers = 0
        self._active_sockets: set[socket.socket] = set()
        self._active_connections: set[http.client.HTTPConnection] = set()
        self._stopping = False
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self._log_handle = None

    @property
    def mode(self) -> str:
        with self._lock:
            return self._mode

    def set_mode(self, mode: str) -> None:
        if mode not in self.profiles:
            raise ValueError(f"unknown throttle profile: {mode}")
        with self._lock:
            self._mode = mode

    def stats(self) -> dict[str, dict[str, int]]:
        with self._lock:
            return {mode: dict(counts) for mode, counts in self._stats.items()}

    def stats_snapshot(self) -> tuple[str, dict[str, dict[str, int]]]:
        with self._lock:
            return (
                self._mode,
                {mode: dict(counts) for mode, counts in self._stats.items()},
            )

    def start(self) -> ThrottleProxy:
        if self._server is not None:
            return self
        with self._lock:
            self._stopping = False
        if self.log_file is not None:
            self.log_file.parent.mkdir(parents=True, exist_ok=True)
            self._log_handle = self.log_file.open("a", encoding="utf-8")

        server = ThreadingHTTPServer(
            (self.listen_host, self.listen_port), ThrottleProxyRequestHandler
        )
        server.daemon_threads = True
        server.throttle_proxy = self
        self._server = server
        self.listen_port = int(server.server_address[1])
        self._thread = threading.Thread(
            target=server.serve_forever,
            name="throttle-proxy",
            daemon=True,
        )
        self._thread.start()
        return self

    def enter_handler(self) -> None:
        with self._lock:
            self._active_handlers += 1

    def exit_handler(self) -> None:
        with self._handlers_done:
            self._active_handlers -= 1
            if self._active_handlers == 0:
                self._handlers_done.notify_all()

    def register_socket(self, sock: socket.socket) -> bool:
        with self._lock:
            if self._stopping:
                return False
            self._active_sockets.add(sock)
            return True

    def unregister_socket(self, sock: socket.socket) -> None:
        with self._lock:
            self._active_sockets.discard(sock)

    def stop(self) -> None:
        with self._lock:
            self._stopping = True
            server = self._server
            thread = self._thread
            self._server = None
            self._thread = None
        if server is not None:
            server.shutdown()
            server.server_close()
        if thread is not None:
            thread.join(timeout=5)
        with self._lock:
            sockets = list(self._active_sockets)
            connections = list(self._active_connections)
        for connection in connections:
            try:
                connection.close()
            except OSError:
                pass
        for sock in sockets:
            try:
                sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                sock.close()
            except OSError:
                pass
        deadline = time.monotonic() + 5.0
        with self._handlers_done:
            while self._active_handlers > 0:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                self._handlers_done.wait(timeout=remaining)
            if self._log_handle is not None:
                self._log_handle.close()
                self._log_handle = None

    def __enter__(self) -> ThrottleProxy:
        return self.start()

    def __exit__(self, _exc_type, _exc, _traceback) -> None:
        self.stop()

    def record_request(
        self,
        *,
        mode: str,
        method: str,
        path: str,
        status: int,
        byte_count: int,
        elapsed_ms: float,
    ) -> None:
        safe_path = redact_path(path)
        category = categorize_request(safe_path)
        with self._lock:
            mode_stats = self._stats.setdefault(mode, {})
            mode_stats[category] = mode_stats.get(category, 0) + 1
            if self._log_handle is not None:
                entry = {
                    "timestamp": datetime.now(timezone.utc)
                    .isoformat()
                    .replace("+00:00", "Z"),
                    "mode": mode,
                    "method": method,
                    "path": safe_path,
                    "status": status,
                    "bytes": byte_count,
                    "elapsed_ms": round(elapsed_ms, 3),
                }
                self._log_handle.write(json.dumps(entry, separators=(",", ":")) + "\n")
                self._log_handle.flush()


class ThrottleProxyRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args) -> None:
        pass

    @property
    def proxy(self) -> ThrottleProxy:
        return self.server.throttle_proxy

    def _handle(self) -> None:
        self.proxy.enter_handler()
        try:
            mode = self.proxy.mode
            start = time.monotonic()
            status = 0
            byte_count = 0
            try:
                status, byte_count = self._dispatch(mode)
            except BadRequestError as error:
                status, byte_count = self._send_json(400, {"error": str(error)})
            except (BrokenPipeError, ConnectionResetError):
                status = 0
            except Exception:
                try:
                    status, byte_count = self._send_json(500, {"error": "proxy error"})
                except (BrokenPipeError, ConnectionResetError):
                    status = 0
            finally:
                elapsed_ms = (time.monotonic() - start) * 1000
                self.proxy.record_request(
                    mode=mode,
                    method=self.command,
                    path=self.path,
                    status=status,
                    byte_count=byte_count,
                    elapsed_ms=elapsed_ms,
                )
        finally:
            self.proxy.exit_handler()

    def _dispatch(self, mode: str) -> tuple[int, int]:
        path = urllib.parse.urlsplit(self.path).path
        if path == "/__profile":
            return self._handle_profile_control()
        if path == "/__stats":
            return self._handle_stats_control()

        profile = self.proxy.profiles[mode]
        if is_websocket_upgrade(self.headers):
            return self._handle_websocket_upgrade(profile)
        if mode == "login-only" and is_login_only_content_path(self.path):
            self._read_request_body()
            return self._send_json(503, {"error": "content blocked in login-only mode"})

        return self._forward_upstream(profile)

    def _handle_profile_control(self) -> tuple[int, int]:
        self._read_request_body()
        if self.command == "GET":
            return self._send_json(200, {"mode": self.proxy.mode})
        if self.command != "POST":
            return self._send_json(405, {"error": "method not allowed"})

        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        mode = query.get("mode", [""])[0]
        if mode not in self.proxy.profiles:
            return self._send_json(400, {"error": "unknown mode"})
        self.proxy.set_mode(mode)
        return self._send_json(200, {"mode": mode})

    def _handle_stats_control(self) -> tuple[int, int]:
        self._read_request_body()
        if self.command != "GET":
            return self._send_json(405, {"error": "method not allowed"})
        mode, requests = self.proxy.stats_snapshot()
        return self._send_json(200, {"mode": mode, "requests": requests})

    def _send_json(self, status: int, payload: dict) -> tuple[int, int]:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)
            return status, len(body)
        return status, 0

    def _read_request_body(self) -> tuple[bytes, bool]:
        transfer_encoding = self.headers.get("Transfer-Encoding", "").lower()
        if "chunked" in transfer_encoding:
            return self._read_chunked_request_body(), True

        lengths = self.headers.get_all("Content-Length", [])
        if not lengths:
            return b"", False
        if len(set(lengths)) != 1:
            raise BadRequestError("conflicting Content-Length headers")
        try:
            length = int(lengths[0])
        except ValueError as error:
            raise BadRequestError("invalid Content-Length header") from error
        if length < 0:
            raise BadRequestError("invalid Content-Length header")
        body = self.rfile.read(length)
        if len(body) != length:
            raise BadRequestError("truncated request body")
        return body, True

    def _read_chunked_request_body(self) -> bytes:
        body = bytearray()
        while True:
            line = self.rfile.readline(65536)
            if not line:
                raise BadRequestError("truncated chunked request body")
            try:
                size = int(line.split(b";", 1)[0].strip(), 16)
            except ValueError as error:
                raise BadRequestError("invalid chunk size") from error
            if size == 0:
                while True:
                    trailer = self.rfile.readline(65536)
                    if trailer in (b"", b"\n", b"\r\n"):
                        break
                return bytes(body)
            chunk = self.rfile.read(size)
            if len(chunk) != size:
                raise BadRequestError("truncated chunk")
            body.extend(chunk)
            if self.rfile.read(2) != b"\r\n":
                raise BadRequestError("invalid chunk terminator")

    def _handle_websocket_upgrade(self, profile: dict) -> tuple[int, int]:
        delay = request_delay(profile, self.path)
        if delay:
            time.sleep(delay)

        upstream_sock: socket.socket | None = None
        client_registered = False
        upstream_registered = False
        handshake_sent = False
        status = 0
        relayed_bytes = 0
        try:
            if not self.proxy.register_socket(self.connection):
                self.close_connection = True
                return 0, 0
            client_registered = True

            upstream_sock = socket.create_connection(
                (self.proxy.upstream_host, self.proxy.upstream_port),
                timeout=120,
            )
            if not self.proxy.register_socket(upstream_sock):
                self.close_connection = True
                return 0, 0
            upstream_registered = True

            lines = [
                f"{self.command} {self.path} HTTP/1.1",
                f"Host: {self.proxy.upstream_host}:{self.proxy.upstream_port}",
            ]
            for name, value in self.headers.items():
                if name.lower() == "host":
                    continue
                lines.append(f"{name}: {value}")
            request_bytes = ("\r\n".join(lines) + "\r\n\r\n").encode("latin-1")
            upstream_sock.sendall(request_bytes)

            response_buf = bytearray()
            header_end = -1
            while header_end == -1:
                chunk = upstream_sock.recv(BODY_CHUNK_SIZE)
                if not chunk:
                    break
                response_buf.extend(chunk)
                header_end = response_buf.find(b"\r\n\r\n")
                if len(response_buf) > 65536 and header_end == -1:
                    raise OSError("upstream websocket handshake headers too large")
            if header_end == -1:
                raise OSError("incomplete upstream websocket handshake")

            header_lines = bytes(response_buf[:header_end]).split(b"\r\n")
            status_line = header_lines[0].decode("latin-1", errors="replace")
            parts = status_line.split(" ", 2)
            try:
                status = int(parts[1]) if len(parts) >= 2 else 0
            except ValueError:
                status = 0

            resp_headers: list[tuple[str, str]] = []
            for raw_line in header_lines[1:]:
                line = raw_line.decode("latin-1", errors="replace")
                if ":" in line:
                    name, value = line.split(":", 1)
                    resp_headers.append((name.strip(), value.strip()))

            initial_body = bytes(response_buf[header_end + 4 :])
            self.close_connection = True
            self.connection.sendall(response_buf)
            handshake_sent = True
            relayed_bytes = len(initial_body)

            if status == 101:
                relayed_bytes += self._relay_sockets(self.connection, upstream_sock)
            elif not (
                self.command == "HEAD"
                or 100 <= status < 200
                or status in (204, 304)
            ):
                relayed_bytes += self._forward_rejected_upgrade_body(
                    upstream_sock, resp_headers, initial_body
                )
            return status, relayed_bytes
        except OSError:
            self.close_connection = True
            if handshake_sent:
                return status, relayed_bytes
            return self._send_json(502, {"error": "upstream request failed"})
        finally:
            if upstream_sock is not None:
                if upstream_registered:
                    self.proxy.unregister_socket(upstream_sock)
                upstream_sock.close()
            if client_registered:
                self.proxy.unregister_socket(self.connection)

    def _forward_rejected_upgrade_body(
        self,
        upstream_sock: socket.socket,
        resp_headers: list[tuple[str, str]],
        initial_body: bytes,
    ) -> int:
        is_chunked = any(
            name.lower() == "transfer-encoding" and "chunked" in value.lower()
            for name, value in resp_headers
        )
        if is_chunked:
            return self._forward_chunked_raw_body(upstream_sock, initial_body)

        content_length = response_content_length(resp_headers)
        if content_length is not None:
            remaining = max(0, content_length - len(initial_body))
            extra = 0
            while remaining > 0:
                chunk = upstream_sock.recv(min(BODY_CHUNK_SIZE, remaining))
                if not chunk:
                    break
                self.connection.sendall(chunk)
                extra += len(chunk)
                remaining -= len(chunk)
            return extra

        extra = 0
        while True:
            chunk = upstream_sock.recv(BODY_CHUNK_SIZE)
            if not chunk:
                break
            self.connection.sendall(chunk)
            extra += len(chunk)
        return extra

    def _forward_chunked_raw_body(
        self,
        upstream_sock: socket.socket,
        initial_body: bytes,
    ) -> int:
        buf = bytearray(initial_body)
        pos = 0
        extra = 0

        def read_more() -> bool:
            nonlocal extra
            data = upstream_sock.recv(BODY_CHUNK_SIZE)
            if not data:
                return False
            self.connection.sendall(data)
            extra += len(data)
            buf.extend(data)
            return True

        while True:
            while True:
                crlf = buf.find(b"\r\n", pos)
                if crlf != -1:
                    break
                if not read_more():
                    return extra
            try:
                size = int(buf[pos:crlf].split(b";", 1)[0].strip(), 16)
            except ValueError:
                return extra
            pos = crlf + 2
            if size == 0:
                while True:
                    while True:
                        crlf = buf.find(b"\r\n", pos)
                        if crlf != -1:
                            break
                        if not read_more():
                            return extra
                    if crlf == pos:
                        return extra
                    pos = crlf + 2
            while len(buf) - pos < size + 2:
                if not read_more():
                    return extra
            pos += size + 2
            del buf[:pos]
            pos = 0

    @staticmethod
    def _relay_sockets(
        client_sock: socket.socket,
        upstream_sock: socket.socket,
    ) -> int:
        total = 0
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(client_sock, selectors.EVENT_READ, upstream_sock)
                selector.register(upstream_sock, selectors.EVENT_READ, client_sock)
                while True:
                    events = selector.select(timeout=120)
                    if not events:
                        break
                    for key, _mask in events:
                        src = key.fileobj
                        dst = key.data
                        try:
                            data = src.recv(BODY_CHUNK_SIZE)
                        except OSError:
                            return total
                        if not data:
                            return total
                        try:
                            dst.sendall(data)
                        except OSError:
                            return total
                        total += len(data)
        except (OSError, ValueError):
            return total
        return total

    def _forward_upstream(self, profile: dict) -> tuple[int, int]:
        request_body, has_request_body = self._read_request_body()
        delay = request_delay(profile, self.path)
        if delay:
            time.sleep(delay)

        connection = http.client.HTTPConnection(
            self.proxy.upstream_host,
            self.proxy.upstream_port,
            timeout=120,
        )
        with self.proxy._lock:
            if self.proxy._stopping:
                connection.close()
                return self._send_json(503, {"error": "proxy is stopping"})
            self.proxy._active_connections.add(connection)
        state = {"headers_sent": False, "status": 0, "bytes_written": 0}
        try:
            connection.putrequest(
                self.command,
                self.path,
                skip_host=True,
                skip_accept_encoding=True,
            )
            connection.putheader(
                "Host", f"{self.proxy.upstream_host}:{self.proxy.upstream_port}"
            )
            for name, value in strip_hop_by_hop(self.headers.items()):
                if name.lower() in ("host", "content-length"):
                    continue
                connection.putheader(name, value)
            if has_request_body:
                connection.putheader("Content-Length", str(len(request_body)))
            connection.endheaders(request_body if has_request_body else None)

            response = connection.getresponse()
            return self._send_upstream_response(response, profile, state)
        except (OSError, http.client.HTTPException):
            if state["headers_sent"]:
                self.close_connection = True
                return state["status"], state["bytes_written"]
            return self._send_json(502, {"error": "upstream request failed"})
        finally:
            with self.proxy._lock:
                self.proxy._active_connections.discard(connection)
            connection.close()

    def _send_upstream_response(
        self,
        response: http.client.HTTPResponse,
        profile: dict,
        state: dict | None = None,
    ) -> tuple[int, int]:
        status = response.status
        headers = response.getheaders()
        upstream_length = response_content_length(headers)
        forbid_content_length = 100 <= status < 200 or status == 204
        no_body = (
            forbid_content_length
            or self.command == "HEAD"
            or status == 304
        )
        stream_chunked = not no_body and upstream_length is None

        if state is not None:
            state["status"] = status
        self.send_response_only(status, response.reason)
        for name, value in strip_hop_by_hop(headers):
            if name.lower() == "content-length":
                continue
            self.send_header(name, value)
        if forbid_content_length:
            pass
        elif no_body:
            if upstream_length is not None:
                self.send_header("Content-Length", str(upstream_length))
        elif stream_chunked:
            self.send_header("Transfer-Encoding", "chunked")
        else:
            self.send_header("Content-Length", str(upstream_length))
        self.end_headers()
        if state is not None:
            state["headers_sent"] = True

        if no_body:
            return status, 0
        if stream_chunked:
            return status, self._write_chunked_response(response, profile, state)
        assert upstream_length is not None
        return status, self._write_paced_chunks(
            self._read_chunks(response, upstream_length),
            upstream_length,
            profile,
            state,
        )

    def _write_chunked_response(
        self,
        response: http.client.HTTPResponse,
        profile: dict,
        state: dict | None = None,
    ) -> int:
        total = 0
        while True:
            chunk = response.read1(BODY_CHUNK_SIZE)
            if not chunk:
                break
            self.wfile.write(f"{len(chunk):x}\r\n".encode("ascii") + chunk + b"\r\n")
            self.wfile.flush()
            total += len(chunk)
            if state is not None:
                state["bytes_written"] = total
            delay = image_chunk_delay(profile, self.path, len(chunk))
            if delay:
                time.sleep(delay)
        self.wfile.write(b"0\r\n\r\n")
        self.wfile.flush()
        return total

    @staticmethod
    def _read_chunks(response: http.client.HTTPResponse, content_length: int):
        remaining = content_length
        while remaining > 0:
            chunk = response.read(min(BODY_CHUNK_SIZE, remaining))
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk

    def _write_paced_chunks(
        self, chunks, total_length: int, profile: dict, state: dict | None = None
    ) -> int:
        paced = image_chunk_delay(profile, self.path, BODY_CHUNK_SIZE) > 0
        total = 0
        for chunk in chunks:
            self.wfile.write(chunk)
            if paced:
                self.wfile.flush()
            total += len(chunk)
            if state is not None:
                state["bytes_written"] = total
            if total < total_length:
                delay = image_chunk_delay(profile, self.path, len(chunk))
                if delay:
                    time.sleep(delay)
        if total_length > 0 and total < total_length:
            raise IncompleteUpstreamResponseError(
                f"upstream truncated response: got {total} of {total_length} bytes"
            )
        return total

    do_GET = _handle
    do_POST = _handle
    do_PUT = _handle
    do_DELETE = _handle
    do_HEAD = _handle
    do_OPTIONS = _handle
    do_PATCH = _handle


def parse_endpoint(value: str) -> tuple[str, int]:
    host, separator, port_text = value.rpartition(":")
    if not separator or not host:
        raise argparse.ArgumentTypeError("expected HOST:PORT")
    try:
        port = int(port_text)
    except ValueError as error:
        raise argparse.ArgumentTypeError("expected HOST:PORT") from error
    if not 0 < port < 65536:
        raise argparse.ArgumentTypeError("port must be between 1 and 65535")
    return host, port


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Throttle a loopback Jellyfin fixture through a reverse proxy."
    )
    parser.add_argument(
        "--listen",
        type=parse_endpoint,
        default=("127.0.0.1", 18296),
        metavar="HOST:PORT",
        help="address the app connects to (default: 127.0.0.1:18296)",
    )
    parser.add_argument(
        "--upstream",
        type=parse_endpoint,
        default=("127.0.0.1", 18196),
        metavar="HOST:PORT",
        help="fixture server to forward to (default: 127.0.0.1:18196)",
    )
    parser.add_argument(
        "--profile",
        choices=tuple(PROFILES),
        default="slow-wifi",
        help="initial throttling profile (default: slow-wifi)",
    )
    parser.add_argument(
        "--log-file",
        type=Path,
        help="append every request to this structured JSONL file",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    stop = threading.Event()

    def request_stop(_signum, _frame) -> None:
        stop.set()

    signal.signal(signal.SIGINT, request_stop)
    signal.signal(signal.SIGTERM, request_stop)

    with ThrottleProxy(
        args.listen,
        args.upstream,
        profile=args.profile,
        log_file=args.log_file,
    ) as proxy:
        print(
            "throttle proxy listening on "
            f"{proxy.listen_host}:{proxy.listen_port} -> "
            f"{proxy.upstream_host}:{proxy.upstream_port} "
            f"({proxy.mode})",
            flush=True,
        )
        while not stop.wait(0.2):
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
