import axios from "axios";
import MockAdapter from "axios-mock-adapter";
import { makeApi } from "@/test-utils/jellyfinApi";
import { getPasswordResetUrl } from "./getPasswordResetUrl";

const jellyfin = "https://media.example.com/jellyfin";
const seerr = "https://requests.example.com";
const settingsPath = `${seerr}/api/v1/settings/public`;
const reset = "https://accounts.example.com/reset?lang=fr#help";

let transport: MockAdapter;
beforeEach(() => {
  transport = new MockAdapter(axios, { onNoMatch: "throwException" });
});
afterEach(() => transport.restore());

const setupJellyfin = () => {
  const api = makeApi({ Version: "10.10.7" });
  api.update({ basePath: jellyfin });
  return api;
};

test("keeps the custom URL intact and compares default ports and base paths", async () => {
  transport.onGet(settingsPath).reply(200, {
    jellyfinExternalHost: "https://MEDIA.example.com:443/jellyfin/",
    jellyfinForgotPasswordUrl: ` ${reset} `,
  });

  expect(await getPasswordResetUrl(setupJellyfin(), seerr)).toBe(reset);
});

test.each([
  ["another server", "https://other.example.com/jellyfin", reset],
  [
    "another base path on the same host",
    "https://media.example.com/other",
    reset,
  ],
  ["no declared Jellyfin address", "", reset],
  ["an empty reset URL", jellyfin, ""],
  ["a script URL", jellyfin, "javascript:alert(1)"],
  [
    "an address with embedded credentials",
    jellyfin,
    "https://user:pass@accounts.example.com/reset",
  ],
  ["a malformed web address", jellyfin, "https:///reset"],
])("falls back to Jellyfin for %s", async (_case, host, url) => {
  transport.onGet(settingsPath).reply(200, {
    jellyfinExternalHost: host,
    jellyfinForgotPasswordUrl: url,
  });

  expect(await getPasswordResetUrl(setupJellyfin(), seerr)).toBe(
    `${jellyfin}/web/#/forgotpassword.html`,
  );
  expect(transport.history.get).toHaveLength(1);
});

test("falls back when Seerr times out", async () => {
  transport.onGet(settingsPath).timeout();
  expect(await getPasswordResetUrl(setupJellyfin(), seerr)).toBe(
    `${jellyfin}/web/#/forgotpassword.html`,
  );
  expect(transport.history.get[0].timeout).toBeGreaterThan(0);
});
