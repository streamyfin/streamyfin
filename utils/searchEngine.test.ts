import { searchEngineInUse, streamystatsAnswersSearch } from "./searchEngine";

describe("whether Streamystats answers the searches", () => {
  test("is what the search engine is set to", () => {
    expect(streamystatsAnswersSearch({ searchEngine: "Streamystats" })).toBe(
      true,
    );
    expect(streamystatsAnswersSearch({ searchEngine: "Marlin" })).toBe(false);
  });

  // An administrator can set Streamystats up for its other pages and keep
  // Jellyfin search: the address being known no longer picks the engine.
  test("is not that a Streamystats address is set", () => {
    expect(
      streamystatsAnswersSearch({
        searchEngine: "Jellyfin",
        streamyStatsServerUrl: "https://stats.example",
      } as never),
    ).toBe(false);
  });

  test("is no before the settings are read", () => {
    expect(streamystatsAnswersSearch(null)).toBe(false);
    expect(streamystatsAnswersSearch(undefined)).toBe(false);
  });
});

// The engine is the device's, its address the account's: an account without
// one got no result at all.
describe("the engine that answers", () => {
  const STATS = { streamyStatsServerUrl: "https://stats.example" };
  const MARLIN = { marlinServerUrl: "https://marlin.example" };

  test.each([
    ["Streamystats", STATS, "Streamystats"],
    ["Streamystats", MARLIN, "Jellyfin"],
    ["Marlin", MARLIN, "Marlin"],
    ["Marlin", { ...STATS, marlinServerUrl: "" }, "Jellyfin"],
    ["Jellyfin", { ...STATS, ...MARLIN }, "Jellyfin"],
    [undefined, STATS, "Jellyfin"],
  ] as const)("picked %s with %j: %s", (searchEngine, addresses, answers) => {
    expect(searchEngineInUse({ ...addresses, searchEngine } as never)).toBe(
      answers,
    );
  });

  test("is Jellyfin before the settings are read", () => {
    expect(searchEngineInUse(null)).toBe("Jellyfin");
  });
});
