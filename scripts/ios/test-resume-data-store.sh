#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/streamyfin-resume-data-store.XXXXXX")
server_pid=""
trap '[ -z "$server_pid" ] || kill "$server_pid" 2>/dev/null || true; rm -rf "$test_dir"' EXIT
swiftc -module-cache-path "$test_dir/modules" \
  modules/background-downloader/ios/ResumeDataStore.swift \
  tests/native/ResumeDataStoreTests.swift \
  -o "$test_dir/test"

# Resume data is a private format of the system: only a real transfer shows what is in it.
python3 - "$test_dir/port" <<'PY' &
import http.server, os, sys, time

SIZE = 20_000_000

class Slow(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *args): pass
    def do_GET(self):
        self.send_response(200)
        for name, value in (("Content-Length", SIZE), ("ETag", '"v1"'), ("Accept-Ranges", "bytes")):
            self.send_header(name, str(value))
        self.end_headers()
        try:
            for _ in range(SIZE // 200_000):
                self.wfile.write(bytes(200_000))
                time.sleep(0.05)
        except OSError:
            self.close_connection = True

server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Slow)
server.daemon_threads = True
with open(sys.argv[1] + ".tmp", "w") as port:
    port.write(str(server.server_address[1]))
os.rename(sys.argv[1] + ".tmp", sys.argv[1])
server.serve_forever()
PY
server_pid=$!
disown "$server_pid"
for _ in $(seq 50); do [ -f "$test_dir/port" ] && break; sleep 0.1; done
DOWNLOAD_URL="http://127.0.0.1:$(cat "$test_dir/port")/file" "$test_dir/test"
