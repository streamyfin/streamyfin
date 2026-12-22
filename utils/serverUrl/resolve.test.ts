import { resolveServerUrl } from "./resolve";
import type { ServerProbe } from "./types";

// Candidate preference is observable even with an instant probe.
const probe: ServerProbe = async (url) =>
  url === "https://192.0.2.10:8096"
    ? { status: "unreachable" }
    : { status: "ok" };

test.each([
  ["jellyfin.example.com", "https://jellyfin.example.com"],
  ["192.0.2.10:8096", "http://192.0.2.10:8096"],
  ["https://media.example.com/jellyfin", "https://media.example.com/jellyfin"],
  ["http://nas.example.com:8096", "http://nas.example.com:8096"],
  [
    "media.example.com:8920/jellyfin",
    "https://media.example.com:8920/jellyfin",
  ],
])("resolves %s to %s", async (input, url) => {
  await expect(resolveServerUrl(input, probe)).resolves.toMatchObject({
    ok: true,
    url,
  });
});

test("rejects a bracketed IPv6 address before probing", async () => {
  const recordProbe = jest.fn(probe);
  await expect(resolveServerUrl("[2001:db8::1]", recordProbe)).resolves.toEqual(
    {
      ok: false,
      reason: "invalid",
    },
  );
  expect(recordProbe).not.toHaveBeenCalled();
});
