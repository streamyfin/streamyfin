import { clearMmkv } from "@/test-utils/mmkv";
import { clearSecureStore } from "@/test-utils/secureStore";
import { storage } from "@/utils/mmkv";
import { updateServerCustomHeaders } from "@/utils/secureCredentials";
import {
  acceptOrigin,
  getIntegrationHeaders,
  heldBackOrigin,
  originToAskAbout,
  updateIntegrationHeaderConfig,
} from ".";

const STATS = "https://stats.example";
const HEADERS = { "X-Gate": "s3cret" };
const configure = (address: string | undefined, value = "s3cret") =>
  updateIntegrationHeaderConfig(
    "streamystats",
    {
      source: "custom",
      customHeaders: [{ key: "X-Gate", value, enabled: true }],
    },
    address,
  );
const sentTo = (url: string) => getIntegrationHeaders("streamystats", url);

beforeEach(() => {
  clearMmkv();
  clearSecureStore();
});

describe("the custom headers of an integration", () => {
  test.each([
    [STATS, true],
    [`${STATS}:443/base/`, true],
    ["https://STATS.example/api", true],
    // The same host in clear text is another origin.
    ["http://stats.example", false],
    [`${STATS}:8443`, false],
    [`${STATS}.other.example`, false],
    // What comes before the @ is a user, not the host asked.
    ["https://stats.example@other.example", false],
    // Read as either host, by one parser or another.
    ["https://stats.example\\@other.example", false],
    ["https://stats.ex\nample", false],
    ["stats.example", false],
    ["", false],
  ])("set for https://stats.example, go to %j: %s", (url, sent) => {
    configure(STATS);
    expect(sentTo(url)).toEqual(sent ? HEADERS : {});
  });

  test("go nowhere when set with no address in force", () => {
    configure(undefined);
    expect(sentTo(STATS)).toEqual({});
  });

  test("go to each origin accepted, and to that integration alone", () => {
    configure(STATS);
    acceptOrigin("streamystats", "https://other.example/base");

    expect(sentTo(STATS)).toEqual(HEADERS);
    expect(sentTo("https://other.example")).toEqual(HEADERS);
    updateIntegrationHeaderConfig(
      "marlin",
      { source: "custom", customHeaders: [] },
      undefined,
    );
    expect(getIntegrationHeaders("marlin", STATS)).toEqual({});
  });

  // A new secret was agreed to for the address it was typed over, no other.
  test("go to the address in force alone once edited", () => {
    configure(STATS);
    configure("https://other.example", "new");

    expect(sentTo(STATS)).toEqual({});
    expect(sentTo("https://other.example")).toEqual({ "X-Gate": "new" });
  });
});

// "Use the Jellyfin headers" sends those of the server connected, which changes
// with the account.
test.each([
  ["another host", "https://home.example", "https://work.example"],
  [
    "another path of its host",
    "https://me.example/home",
    "https://me.example/work",
  ],
])(
  "the Jellyfin headers go where they were agreed to from that server, not from %s",
  (_, HOME, WORK) => {
    for (const server of [HOME, WORK]) {
      updateServerCustomHeaders(server, [
        { key: "X-Gate", value: server, enabled: true },
      ]);
    }
    storage.set("serverUrl", HOME);
    updateIntegrationHeaderConfig(
      "streamystats",
      { source: "jellyfin", customHeaders: [] },
      STATS,
    );
    expect(sentTo(STATS)).toEqual({ "X-Gate": HOME });

    storage.set("serverUrl", WORK);
    expect(sentTo(STATS)).toEqual({});
    expect(heldBackOrigin("streamystats", STATS)).toBe(STATS);
    acceptOrigin("streamystats", STATS);
    expect(sentTo(STATS)).toEqual({ "X-Gate": WORK });

    storage.set("serverUrl", HOME);
    expect(sentTo(STATS)).toEqual({ "X-Gate": HOME });
  },
);

describe("the origin to ask about before an address typed is tried", () => {
  beforeEach(() => configure(STATS));

  test.each([
    ["https://other.example/base", "https://other.example"],
    // https is tried first, and http gets no header without a yes of its own.
    ["other.example", "https://other.example"],
    ["http://stats.example", "http://stats.example"],
    ["https://stats.example@other.example", "https://other.example"],
    ["stats.example", null],
    [`${STATS}/base`, null],
    ["not an address", null],
    ["", null],
  ])("%j: %j", (typed, origin) => {
    expect(originToAskAbout("streamystats", typed)).toBe(origin);
  });

  test("is none without a header to send", () => {
    updateIntegrationHeaderConfig(
      "streamystats",
      { source: "none", customHeaders: [] },
      STATS,
    );
    expect(originToAskAbout("streamystats", "https://other.example")).toBe(
      null,
    );
    expect(heldBackOrigin("streamystats", "https://other.example")).toBe(null);
  });
});

test("the address in force is named while its headers are held back", () => {
  configure(STATS);
  expect(heldBackOrigin("streamystats", STATS)).toBe(null);
  expect(heldBackOrigin("streamystats", undefined)).toBe(null);
  expect(heldBackOrigin("streamystats", "http://stats.example/a")).toBe(
    "http://stats.example",
  );
});
