import http.client
import json
import socket
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from bench import throttle_proxy
from bench.throttle_proxy import (
    BODY_CHUNK_SIZE,
    PROFILES,
    ThrottleProxy,
    image_chunk_delay,
    is_websocket_upgrade,
    redact_path,
    request_delay,
)

IMAGE_SIZE = BODY_CHUNK_SIZE * 2 + 100


class UpstreamHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args):
        pass

    def _handle(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        self.server.received.append(
            {
                "method": self.command,
                "path": self.path,
                "headers": list(self.headers.items()),
                "body": body,
            }
        )

        if self.path == "/Truncated":
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", "20000")
            self.end_headers()
            self.wfile.write(b"a" * 8192)
            self.wfile.flush()
            self.close_connection = True
            return

        if self.path == "/NoContent204":
            self.send_response(204)
            self.end_headers()
            return

        if self.path == "/NotModified304WithLength":
            self.send_response(304)
            self.send_header("ETag", '"abc"')
            self.send_header("Content-Length", "4096")
            self.end_headers()
            return

        if self.path == "/NotModified304NoLength":
            self.send_response(304)
            self.send_header("ETag", '"def"')
            self.end_headers()
            return

        if self.path == "/HeadNoLength":
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            return

        if self.path == "/Items/item-1/Images/Chunked":
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            chunk1 = b"A" * 1024
            self.wfile.write(f"{len(chunk1):x}\r\n".encode("ascii") + chunk1 + b"\r\n")
            self.wfile.flush()
            gate = getattr(self.server, "chunk_gate", None)
            if gate is not None:
                gate.wait(timeout=5)
            chunk2 = b"B" * 1024
            self.wfile.write(
                f"{len(chunk2):x}\r\n".encode("ascii") + chunk2 + b"\r\n0\r\n\r\n"
            )
            self.wfile.flush()
            sent_event = getattr(self.server, "second_chunk_sent", None)
            if sent_event is not None:
                sent_event.set()
            return

        close_delimited = self.path == "/NoLength"
        if "/Images/" in self.path:
            payload = b"x" * IMAGE_SIZE
            content_type = "image/png"
        elif close_delimited:
            payload = b"close-delimited response"
            content_type = "text/plain"
        else:
            payload = json.dumps(
                {
                    "method": self.command,
                    "path": self.path,
                    "body": body.decode("utf-8", errors="replace"),
                }
            ).encode("utf-8")
            content_type = "application/json"

        self.send_response(200)
        self.send_header("Content-Type", content_type)
        if not close_delimited:
            self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(payload)
        if close_delimited:
            self.close_connection = True

    do_GET = _handle
    do_POST = _handle
    do_PUT = _handle
    do_DELETE = _handle
    do_HEAD = _handle
    do_OPTIONS = _handle
    do_PATCH = _handle


def header_value(headers, name):
    for header, value in headers:
        if header.lower() == name.lower():
            return value
    return None


def _wait_until(predicate, timeout=2.0, interval=0.01):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return bool(predicate())


class ThrottleProxyTests(unittest.TestCase):
    def setUp(self):
        self.upstream = ThreadingHTTPServer(("127.0.0.1", 0), UpstreamHandler)
        self.upstream.received = []
        self.upstream_thread = threading.Thread(
            target=self.upstream.serve_forever,
            daemon=True,
        )
        self.upstream_thread.start()

        self.tmp = tempfile.TemporaryDirectory()
        self.log_path = Path(self.tmp.name) / "proxy.jsonl"
        self.proxy = ThrottleProxy(
            ("127.0.0.1", 0),
            ("127.0.0.1", self.upstream.server_port),
            profile="fast",
            log_file=self.log_path,
        ).start()

    def tearDown(self):
        self.proxy.stop()
        self.upstream.shutdown()
        self.upstream.server_close()
        self.upstream_thread.join(timeout=5)
        self.tmp.cleanup()

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection(
            "127.0.0.1",
            self.proxy.listen_port,
            timeout=5,
        )
        connection.request(method, path, body=body, headers=headers or {})
        response = connection.getresponse()
        payload = response.read()
        result = (response.status, response.getheaders(), payload)
        connection.close()
        return result

    def test_profile_control_reads_and_switches_the_mode(self):
        status, _headers, body = self.request("GET", "/__profile")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"mode": "fast"})

        status, _headers, body = self.request("POST", "/__profile?mode=remote-wan")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"mode": "remote-wan"})
        self.assertEqual(self.proxy.mode, "remote-wan")

    def test_profile_control_rejects_an_unknown_mode(self):
        status, _headers, body = self.request("POST", "/__profile?mode=unknown")

        self.assertEqual(status, 400)
        self.assertEqual(json.loads(body), {"error": "unknown mode"})
        self.assertEqual(self.proxy.mode, "fast")

    def test_login_only_blocks_content_and_forwards_auth_and_system_paths(self):
        self.proxy.set_mode("login-only")

        for path in (
            "/UserViews",
            "/UserItems/Resume",
            "/Items/Resume",
            "/Shows/NextUp",
            "/Items/Latest",
            "/Items/Suggestions",
            "/Items?foo=bar",
        ):
            with self.subTest(path=path):
                status, headers, body = self.request("GET", path)
                self.assertEqual(status, 503)
                self.assertEqual(header_value(headers, "Content-Type"), "application/json")
                self.assertIn("blocked", json.loads(body)["error"])

        status, _headers, _body = self.request("GET", "/System/Info/Public")
        self.assertEqual(status, 200)
        status, _headers, _body = self.request(
            "POST",
            "/Users/AuthenticateByName",
            body=b"{}",
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(status, 200)

        self.assertEqual(
            [request["path"] for request in self.upstream.received],
            ["/System/Info/Public", "/Users/AuthenticateByName"],
        )

    def test_fast_forwards_method_headers_and_body_faithfully(self):
        payload = b'{"user":"proof"}'
        status, _headers, body = self.request(
            "POST",
            "/Users/AuthenticateByName",
            body=payload,
            headers={
                "Content-Type": "application/json",
                "X-Proof": "yes",
                "Connection": "keep-alive",
                "Keep-Alive": "timeout=5",
            },
        )

        self.assertEqual(status, 200)
        echoed = json.loads(body)
        self.assertEqual(echoed["method"], "POST")
        self.assertEqual(echoed["path"], "/Users/AuthenticateByName")
        self.assertEqual(echoed["body"], payload.decode())

        self.assertEqual(len(self.upstream.received), 1)
        forwarded = self.upstream.received[0]
        self.assertEqual(forwarded["body"], payload)
        forwarded_headers = {
            name.lower(): value for name, value in forwarded["headers"]
        }
        self.assertEqual(forwarded_headers["x-proof"], "yes")
        self.assertEqual(forwarded_headers["content-length"], str(len(payload)))
        self.assertNotIn("connection", forwarded_headers)
        self.assertNotIn("keep-alive", forwarded_headers)

    def test_a_response_without_length_is_streamed_chunked(self):
        status, headers, body = self.request("GET", "/NoLength")

        self.assertEqual(status, 200)
        self.assertEqual(body, b"close-delimited response")
        self.assertEqual(header_value(headers, "Transfer-Encoding"), "chunked")
        self.assertIsNone(header_value(headers, "Content-Length"))

    def test_stats_group_counts_by_mode_and_category(self):
        self.request("GET", "/System/Info/Public")
        self.proxy.set_mode("login-only")
        self.request("GET", "/Items/Latest")
        self.proxy.set_mode("fast")
        self.request("GET", "/Shows/NextUp")

        self.assertTrue(
            _wait_until(
                lambda: (
                    self.proxy.stats().get("fast", {}).get("other", 0) >= 1
                    and self.proxy.stats().get("login-only", {}).get("content", 0) >= 1
                    and self.proxy.stats().get("fast", {}).get("resume", 0) >= 1
                )
            )
        )

        status, _headers, body = self.request("GET", "/__stats")

        self.assertEqual(status, 200)
        stats = json.loads(body)["requests"]
        self.assertEqual(stats["fast"]["other"], 1)
        self.assertEqual(stats["login-only"]["content"], 1)
        self.assertEqual(stats["fast"]["resume"], 1)

    def test_fast_requests_are_written_to_the_jsonl_log(self):
        self.request("GET", "/System/Info/Public")
        self.request("GET", "/Items/item-1/Images/Primary")

        self.assertTrue(
            _wait_until(
                lambda: self.log_path.exists()
                and len(self.log_path.read_text(encoding="utf-8").splitlines()) >= 2
            )
        )
        entries = [
            json.loads(line)
            for line in self.log_path.read_text(encoding="utf-8").splitlines()
        ]

        self.assertGreaterEqual(len(entries), 2)
        required = {
            "timestamp",
            "mode",
            "method",
            "path",
            "status",
            "bytes",
            "elapsed_ms",
        }
        for entry in entries:
            self.assertTrue(required.issubset(entry))
        by_path = {entry["path"]: entry for entry in entries}
        self.assertEqual(by_path["/System/Info/Public"]["mode"], "fast")
        self.assertEqual(by_path["/System/Info/Public"]["status"], 200)
        self.assertEqual(by_path["/Items/item-1/Images/Primary"]["bytes"], IMAGE_SIZE)

    def test_delay_helpers_describe_slow_and_remote_profiles(self):
        self.assertAlmostEqual(
            request_delay(PROFILES["slow-wifi"], "/System/Info/Public"), 0.25
        )
        self.assertAlmostEqual(
            request_delay(PROFILES["slow-wifi"], "/UserItems/Resume?userId=u"), 0.85
        )
        self.assertAlmostEqual(
            request_delay(PROFILES["slow-wifi"], "/Shows/NextUp?userId=u"), 0.85
        )
        self.assertAlmostEqual(
            request_delay(PROFILES["remote-wan"], "/Items/Resume?userId=u"), 1.70
        )
        self.assertAlmostEqual(
            image_chunk_delay(
                PROFILES["slow-wifi"],
                "/Items/item-1/Images/Primary",
                150 * 1024,
            ),
            1.0,
        )
        self.assertAlmostEqual(
            image_chunk_delay(
                PROFILES["remote-wan"],
                "/Items/item-1/Images/Primary",
                60 * 1024,
            ),
            1.0,
        )
        self.assertEqual(
            image_chunk_delay(
                PROFILES["slow-wifi"], "/System/Info/Public", 150 * 1024
            ),
            0.0,
        )
        self.assertEqual(
            image_chunk_delay(
                PROFILES["fast"], "/Items/item-1/Images/Primary", 150 * 1024
            ),
            0.0,
        )

    def test_image_body_is_paced_and_keeps_an_explicit_content_length(self):
        self.proxy.set_mode("slow-wifi")

        with mock.patch.object(throttle_proxy.time, "sleep") as sleep:
            status, headers, body = self.request(
                "GET", "/Items/item-1/Images/Primary"
            )

        self.assertEqual(status, 200)
        self.assertEqual(body, b"x" * IMAGE_SIZE)
        self.assertEqual(header_value(headers, "Content-Length"), str(IMAGE_SIZE))

        delays = [call.args[0] for call in sleep.call_args_list]
        self.assertIn(0.25, delays)
        chunk_delay = BODY_CHUNK_SIZE / (150 * 1024)
        self.assertEqual(delays.count(chunk_delay), 2)

    def test_credential_query_params_are_redacted_in_jsonl_log(self):
        self.assertEqual(redact_path("/System/Info/Public"), "/System/Info/Public")
        self.assertEqual(
            redact_path("/socket?ApiKey=secret-token&deviceId=abc"),
            "/socket?ApiKey=REDACTED&deviceId=abc",
        )
        self.assertEqual(
            redact_path("/Items?api_key=k1&token=t2&access_token=a3&sort=name&empty="),
            "/Items?api_key=REDACTED&token=REDACTED&access_token=REDACTED&sort=name&empty=",
        )

        status, _headers, _body = self.request(
            "GET", "/socket?ApiKey=secret-token&deviceId=abc"
        )
        self.assertEqual(status, 200)

        self.assertTrue(
            _wait_until(
                lambda: self.log_path.exists()
                and len(self.log_path.read_text(encoding="utf-8").splitlines()) >= 1
            )
        )
        log_text = self.log_path.read_text(encoding="utf-8")
        self.assertNotIn("secret-token", log_text)
        entries = [json.loads(line) for line in log_text.splitlines()]
        self.assertEqual(entries[-1]["path"], "/socket?ApiKey=REDACTED&deviceId=abc")

    def test_incomplete_upstream_response_closes_downstream_without_502_body(self):
        connection = http.client.HTTPConnection(
            "127.0.0.1",
            self.proxy.listen_port,
            timeout=5,
        )
        try:
            connection.request("GET", "/Truncated")
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            self.assertEqual(response.getheader("Content-Length"), "20000")

            with self.assertRaises(http.client.IncompleteRead) as ctx:
                response.read()

            self.assertEqual(ctx.exception.partial, b"a" * 8192)
            self.assertNotIn(b"upstream request failed", ctx.exception.partial)
            self.assertTrue(response.isclosed())
        finally:
            connection.close()

        self.assertTrue(
            _wait_until(
                lambda: self.log_path.exists()
                and len(self.log_path.read_text(encoding="utf-8").splitlines()) >= 1
            )
        )
        entries = [
            json.loads(line)
            for line in self.log_path.read_text(encoding="utf-8").splitlines()
        ]
        self.assertEqual(entries[-1]["path"], "/Truncated")
        self.assertEqual(entries[-1]["status"], 200)
        self.assertEqual(entries[-1]["bytes"], 8192)

    def test_websocket_upgrade_relays_bidirectionally_and_redacts_log(self):
        self.assertTrue(
            is_websocket_upgrade({"Upgrade": "websocket", "Connection": "Upgrade"})
        )
        self.assertTrue(
            is_websocket_upgrade(
                {"Upgrade": "WebSocket", "Connection": "keep-alive, Upgrade"}
            )
        )
        self.assertFalse(
            is_websocket_upgrade({"Upgrade": "h2c", "Connection": "Upgrade"})
        )
        self.assertFalse(is_websocket_upgrade({"Connection": "keep-alive"}))

        upstream_requests = []
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        upstream_port = listener.getsockname()[1]

        def serve_ws_upstream():
            try:
                conn, _addr = listener.accept()
            except OSError:
                return
            with conn:
                conn.settimeout(5)
                buf = bytearray()
                while b"\r\n\r\n" not in buf:
                    chunk = conn.recv(4096)
                    if not chunk:
                        return
                    buf.extend(chunk)
                upstream_requests.append(bytes(buf))
                conn.sendall(
                    b"HTTP/1.1 101 Switching Protocols\r\n"
                    b"Upgrade: websocket\r\n"
                    b"Connection: Upgrade\r\n"
                    b"Sec-WebSocket-Accept: fake-accept\r\n"
                    b"\r\n"
                )
                while True:
                    data = conn.recv(4096)
                    if not data:
                        break
                    conn.sendall(data)

        upstream_thread = threading.Thread(target=serve_ws_upstream, daemon=True)
        upstream_thread.start()

        ws_log_path = Path(self.tmp.name) / "ws-proxy.jsonl"
        ws_proxy = ThrottleProxy(
            ("127.0.0.1", 0),
            ("127.0.0.1", upstream_port),
            profile="fast",
            log_file=ws_log_path,
        ).start()
        try:
            with socket.create_connection(
                ("127.0.0.1", ws_proxy.listen_port), timeout=5
            ) as client:
                client.settimeout(5)
                client.sendall(
                    b"GET /socket?ApiKey=ws-secret-123&deviceId=abc HTTP/1.1\r\n"
                    b"Host: 127.0.0.1\r\n"
                    b"Upgrade: websocket\r\n"
                    b"Connection: Upgrade\r\n"
                    b"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
                    b"Sec-WebSocket-Version: 13\r\n"
                    b"\r\n"
                )
                handshake = bytearray()
                while b"\r\n\r\n" not in handshake:
                    chunk = client.recv(4096)
                    self.assertTrue(chunk)
                    handshake.extend(chunk)
                self.assertIn(b"HTTP/1.1 101 Switching Protocols", handshake)
                self.assertIn(b"Sec-WebSocket-Accept: fake-accept", handshake)

                for payload in (b"ping-from-client", b"second-frame"):
                    client.sendall(payload)
                    echoed = bytearray()
                    while len(echoed) < len(payload):
                        chunk = client.recv(len(payload) - len(echoed))
                        self.assertTrue(chunk)
                        echoed.extend(chunk)
                    self.assertEqual(bytes(echoed), payload)

            self.assertEqual(len(upstream_requests), 1)
            self.assertIn(
                b"GET /socket?ApiKey=ws-secret-123&deviceId=abc HTTP/1.1",
                upstream_requests[0],
            )
            self.assertIn(b"Upgrade: websocket", upstream_requests[0])
            self.assertIn(b"Connection: Upgrade", upstream_requests[0])

            self.assertTrue(
                _wait_until(
                    lambda: ws_log_path.exists()
                    and len(ws_log_path.read_text(encoding="utf-8").splitlines()) >= 1
                )
            )
            log_text = ws_log_path.read_text(encoding="utf-8")
            self.assertNotIn("ws-secret-123", log_text)
            entry = json.loads(log_text.splitlines()[-1])
            self.assertEqual(entry["status"], 101)
            self.assertEqual(entry["path"], "/socket?ApiKey=REDACTED&deviceId=abc")
            self.assertGreaterEqual(
                entry["bytes"],
                (len(b"ping-from-client") + len(b"second-frame")) * 2,
            )
        finally:
            ws_proxy.stop()
            listener.close()
            upstream_thread.join(timeout=5)

    def test_bare_items_path_is_blocked_in_login_only_and_categorized_as_content(self):
        self.proxy.set_mode("login-only")

        status, headers, body = self.request("GET", "/Items")
        self.assertEqual(status, 503)
        self.assertEqual(header_value(headers, "Content-Type"), "application/json")
        self.assertIn("blocked", json.loads(body)["error"])
        self.assertEqual(self.upstream.received, [])

        self.assertTrue(
            _wait_until(
                lambda: self.proxy.stats().get("login-only", {}).get("content", 0) >= 1
            )
        )
        stats_status, _stats_headers, stats_body = self.request("GET", "/__stats")
        self.assertEqual(stats_status, 200)
        self.assertEqual(
            json.loads(stats_body)["requests"]["login-only"]["content"],
            1,
        )

    def test_bodyless_responses_preserve_rfc9110_content_length_semantics(self):
        status, headers, body = self.request("GET", "/NoContent204")
        self.assertEqual(status, 204)
        self.assertEqual(body, b"")
        self.assertIsNone(header_value(headers, "Content-Length"))

        status, headers, body = self.request("GET", "/NotModified304WithLength")
        self.assertEqual(status, 304)
        self.assertEqual(body, b"")
        self.assertEqual(header_value(headers, "Content-Length"), "4096")

        status, headers, body = self.request("GET", "/NotModified304NoLength")
        self.assertEqual(status, 304)
        self.assertEqual(body, b"")
        self.assertIsNone(header_value(headers, "Content-Length"))

        status, headers, body = self.request("HEAD", "/HeadNoLength")
        self.assertEqual(status, 200)
        self.assertEqual(body, b"")
        self.assertIsNone(header_value(headers, "Content-Length"))

    def test_chunked_image_response_streams_progressively(self):
        self.upstream.chunk_gate = threading.Event()
        self.upstream.second_chunk_sent = threading.Event()
        connection = http.client.HTTPConnection(
            "127.0.0.1",
            self.proxy.listen_port,
            timeout=5,
        )
        try:
            connection.request("GET", "/Items/item-1/Images/Chunked")
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            self.assertEqual(response.getheader("Transfer-Encoding"), "chunked")
            self.assertIsNone(response.getheader("Content-Length"))

            received = bytearray()
            while len(received) < 1024:
                piece = response.read1(1024 - len(received))
                self.assertTrue(piece)
                received.extend(piece)

            self.assertEqual(bytes(received), b"A" * 1024)
            self.assertFalse(self.upstream.second_chunk_sent.is_set())

            self.upstream.chunk_gate.set()
            rest = response.read()
            self.assertEqual(rest, b"B" * 1024)
            self.assertTrue(self.upstream.second_chunk_sent.wait(timeout=2))
        finally:
            self.upstream.chunk_gate.set()
            connection.close()

    def test_rejected_websocket_upgrade_forwards_complete_response_body(self):
        error_body = b'{"error":"unauthorized-ws!"}'
        release_upstream = threading.Event()
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        upstream_port = listener.getsockname()[1]

        def serve_rejected_ws():
            try:
                conn, _addr = listener.accept()
            except OSError:
                return
            with conn:
                conn.settimeout(5)
                buf = bytearray()
                while b"\r\n\r\n" not in buf:
                    chunk = conn.recv(4096)
                    if not chunk:
                        return
                    buf.extend(chunk)
                conn.sendall(
                    (
                        "HTTP/1.1 401 Unauthorized\r\n"
                        "Content-Type: application/json\r\n"
                        f"Content-Length: {len(error_body)}\r\n"
                        "\r\n"
                    ).encode("ascii")
                )
                time.sleep(0.05)
                conn.sendall(error_body)
                release_upstream.wait(timeout=5)

        upstream_thread = threading.Thread(target=serve_rejected_ws, daemon=True)
        upstream_thread.start()

        ws_log_path = Path(self.tmp.name) / "ws-rejected.jsonl"
        ws_proxy = ThrottleProxy(
            ("127.0.0.1", 0),
            ("127.0.0.1", upstream_port),
            profile="fast",
            log_file=ws_log_path,
        ).start()
        try:
            with socket.create_connection(
                ("127.0.0.1", ws_proxy.listen_port), timeout=5
            ) as client:
                # Must stay under the fixture's 5s release_upstream fallback:
                # EOF arriving without it proves the proxy does not wait for
                # upstream EOF after the full Content-Length body.
                client.settimeout(1.5)
                client.sendall(
                    b"GET /socket HTTP/1.1\r\n"
                    b"Host: 127.0.0.1\r\n"
                    b"Upgrade: websocket\r\n"
                    b"Connection: Upgrade\r\n"
                    b"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
                    b"Sec-WebSocket-Version: 13\r\n"
                    b"\r\n"
                )
                received = bytearray()
                try:
                    while True:
                        chunk = client.recv(4096)
                        if not chunk:
                            break
                        received.extend(chunk)
                except TimeoutError:
                    self.fail("proxy waited for upstream EOF")

            header_bytes, sep, body_bytes = bytes(received).partition(b"\r\n\r\n")
            self.assertEqual(sep, b"\r\n\r\n")
            self.assertIn(b"HTTP/1.1 401 Unauthorized", header_bytes)
            self.assertEqual(body_bytes, error_body)

            self.assertTrue(
                _wait_until(
                    lambda: ws_log_path.exists()
                    and len(ws_log_path.read_text(encoding="utf-8").splitlines()) >= 1
                )
            )
            entry = json.loads(ws_log_path.read_text(encoding="utf-8").splitlines()[-1])
            self.assertEqual(entry["status"], 401)
            self.assertEqual(entry["bytes"], len(error_body))
        finally:
            release_upstream.set()
            ws_proxy.stop()
            listener.close()
            upstream_thread.join(timeout=5)

    def test_stop_closes_active_websocket_tunnel_promptly(self):
        upstream_closed = threading.Event()
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        upstream_port = listener.getsockname()[1]

        def serve_open_ws():
            try:
                conn, _addr = listener.accept()
            except OSError:
                return
            with conn:
                conn.settimeout(5)
                buf = bytearray()
                while b"\r\n\r\n" not in buf:
                    chunk = conn.recv(4096)
                    if not chunk:
                        return
                    buf.extend(chunk)
                conn.sendall(
                    b"HTTP/1.1 101 Switching Protocols\r\n"
                    b"Upgrade: websocket\r\n"
                    b"Connection: Upgrade\r\n"
                    b"Sec-WebSocket-Accept: fake-accept\r\n"
                    b"\r\n"
                )
                try:
                    while True:
                        data = conn.recv(4096)
                        if not data:
                            break
                        conn.sendall(data)
                except OSError:
                    pass
                finally:
                    upstream_closed.set()

        upstream_thread = threading.Thread(target=serve_open_ws, daemon=True)
        upstream_thread.start()

        ws_log_path = Path(self.tmp.name) / "ws-stop.jsonl"
        ws_proxy = ThrottleProxy(
            ("127.0.0.1", 0),
            ("127.0.0.1", upstream_port),
            profile="fast",
            log_file=ws_log_path,
        ).start()
        try:
            with socket.create_connection(
                ("127.0.0.1", ws_proxy.listen_port), timeout=5
            ) as client:
                client.settimeout(5)
                client.sendall(
                    b"GET /socket HTTP/1.1\r\n"
                    b"Host: 127.0.0.1\r\n"
                    b"Upgrade: websocket\r\n"
                    b"Connection: Upgrade\r\n"
                    b"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
                    b"Sec-WebSocket-Version: 13\r\n"
                    b"\r\n"
                )
                handshake = bytearray()
                while b"\r\n\r\n" not in handshake:
                    chunk = client.recv(4096)
                    self.assertTrue(chunk)
                    handshake.extend(chunk)
                self.assertIn(b"HTTP/1.1 101 Switching Protocols", handshake)

                client.sendall(b"ping")
                self.assertEqual(client.recv(4), b"ping")

                started = time.monotonic()
                ws_proxy.stop()
                elapsed = time.monotonic() - started
                self.assertLess(elapsed, 2.0)

                client.settimeout(2)
                try:
                    tail = client.recv(4096)
                except socket.timeout:
                    self.fail("downstream connection stayed open after stop")
                except (ConnectionResetError, BrokenPipeError):
                    tail = b""
                self.assertEqual(tail, b"")

            self.assertTrue(upstream_closed.wait(timeout=2))
            self.assertTrue(ws_log_path.exists())
            entries = [
                json.loads(line)
                for line in ws_log_path.read_text(encoding="utf-8").splitlines()
            ]
            self.assertEqual(len(entries), 1)
            self.assertEqual(entries[0]["status"], 101)
        finally:
            ws_proxy.stop()
            listener.close()
            upstream_thread.join(timeout=5)


if __name__ == "__main__":
    unittest.main()
