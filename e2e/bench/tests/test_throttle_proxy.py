import http.client
import json
import tempfile
import threading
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

    def test_a_response_without_length_is_buffered_and_sent_with_one(self):
        status, headers, body = self.request("GET", "/NoLength")

        self.assertEqual(status, 200)
        self.assertEqual(body, b"close-delimited response")
        self.assertEqual(
            header_value(headers, "Content-Length"),
            str(len(b"close-delimited response")),
        )

    def test_stats_group_counts_by_mode_and_category(self):
        self.request("GET", "/System/Info/Public")
        self.proxy.set_mode("login-only")
        self.request("GET", "/Items/Latest")
        self.proxy.set_mode("fast")
        self.request("GET", "/Shows/NextUp")

        status, _headers, body = self.request("GET", "/__stats")

        self.assertEqual(status, 200)
        stats = json.loads(body)["requests"]
        self.assertEqual(stats["fast"]["other"], 1)
        self.assertEqual(stats["login-only"]["content"], 1)
        self.assertEqual(stats["fast"]["resume"], 1)

    def test_fast_requests_are_written_to_the_jsonl_log(self):
        self.request("GET", "/System/Info/Public")
        self.request("GET", "/Items/item-1/Images/Primary")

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


if __name__ == "__main__":
    unittest.main()
