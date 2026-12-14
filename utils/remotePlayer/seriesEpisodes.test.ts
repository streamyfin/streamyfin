import { makeApi } from "@/test-utils/jellyfinApi";
import { seriesEpisodes } from "./seriesEpisodes";

describe("seriesEpisodes", () => {
  test("seriesEpisodes asks the server for the series in order, missing ones left out", async () => {
    const api = makeApi();
    api.mock.onGet(/\/Shows\/series-1\/Episodes/).reply(200, {
      Items: [
        { Id: "s1e2", Name: "Second", RunTimeTicks: 13_200_000_000 },
        { Id: "s1e1", Name: null },
        { Name: "No id, never playable" },
      ],
    });

    const episodes = await seriesEpisodes(api, "user-1", "series-1");

    // The server's order is the one its series page and the local player follow.
    expect(episodes.map(({ item: _item, ...episode }) => episode)).toEqual([
      { id: "s1e2", name: "Second", runTimeTicks: 13_200_000_000 },
      { id: "s1e1", name: null, runTimeTicks: null },
    ]);
    // The server's item stays with it, for the episode list the remote screen shows.
    expect(episodes[0].item).toMatchObject({ Id: "s1e2", Name: "Second" });
    const [request] = api.mock.history.get;
    const query = new URL(request.url ?? "").searchParams;
    expect(query.get("userId")).toBe("user-1");
    expect(query.get("isMissing")).toBe("false");
  });

  // A proxy's sign-in page in a 200 is not a series without episodes: the call fails, so its caller logs it.
  test("seriesEpisodes rejects an answer that is not a query result", async () => {
    const api = makeApi();
    api.mock
      .onGet(/\/Shows\/series-1\/Episodes/)
      .reply(200, "<html>Sign in</html>");

    await expect(seriesEpisodes(api, "user-1", "series-1")).rejects.toThrow(
      "Response has no Items list",
    );
  });

  test("seriesEpisodes keeps a series the server holds no episode file for", async () => {
    const api = makeApi();
    api.mock.onGet(/\/Shows\/series-1\/Episodes/).reply(200, { Items: [] });

    await expect(seriesEpisodes(api, "user-1", "series-1")).resolves.toEqual(
      [],
    );
  });
});
