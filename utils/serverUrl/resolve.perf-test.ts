import { measureAsyncFunction } from "reassure";
import { resolveServerUrl } from "./resolve";
import type { ServerProbe } from "./types";

// Sign-in resolves the typed address into a working base URL: bare
// hostnames and IPs become https-first candidates, an explicit scheme or a
// reverse-proxy subpath is probed as given, and an https-only network makes
// the http fallback a failed probe rather than a result. The probe below is
// the instant-double the login flow's real one stands in for.

const INPUTS = [
  // Bare hostname: https then http candidates.
  "jellyfin.example.com",
  // IPv4 with a port.
  "192.168.1.10:8096",
  // Explicit https through a reverse-proxy subpath: a single candidate.
  "https://media.example.com/jellyfin",
  // Bare IPv6, no port.
  "[fd00::1]",
  // Explicit http on a port the probe answers.
  "http://nas.local:8096",
  // Subpath with no scheme: https and http variants.
  "sub.domain.net:8920/jellyfin",
];

// Anything reachable over https answers ok; plain http answers only the LAN
// port, the fallback case.
const probe: ServerProbe = async (url) =>
  url.startsWith("https:") || url.includes(":8096")
    ? { status: "ok" }
    : { status: "unreachable" };

const ROUNDS = 25;

test("server URL resolution across input shapes", async () => {
  await measureAsyncFunction(
    async () => {
      for (let round = 0; round < ROUNDS; round++) {
        for (const input of INPUTS) {
          await resolveServerUrl(input, probe);
        }
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});
