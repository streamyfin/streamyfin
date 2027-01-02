import { searchEngineInUse } from "./searchEngine";

// The engine is the device's, its address the account's: an account without
// one got no result at all.
describe("the engine that answers", () => {
  const STATS = { streamyStatsServerUrl: "https://stats.example" };

  test.each([
    ["Streamystats", STATS, "Streamystats"],
    ["Streamystats", {}, "Jellyfin"],
    ["Streamystats", { streamyStatsServerUrl: "" }, "Jellyfin"],
    // An administrator can set Streamystats up for its other pages and keep
    // Jellyfin search: the address being known does not pick the engine.
    ["Jellyfin", STATS, "Jellyfin"],
    [undefined, STATS, "Jellyfin"],
  ] as const)("picked %s with %j: %s", (searchEngine, addresses, answers) => {
    expect(searchEngineInUse({ ...addresses, searchEngine } as never)).toBe(
      answers,
    );
  });

  test("is Jellyfin before the settings are read", () => {
    expect(searchEngineInUse(null)).toBe("Jellyfin");
    expect(searchEngineInUse(undefined)).toBe("Jellyfin");
  });
});
