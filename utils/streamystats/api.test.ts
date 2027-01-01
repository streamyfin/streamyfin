import axios from "axios";
import { SEARCH_ENGINE_TIMEOUT_MS } from "@/constants/Search";
import { STREAMYSTATS_REQUEST_TIMEOUT_MS } from "@/constants/Streamystats";
import { createStreamystatsApi } from "./api";

jest.mock("axios", () => ({
  __esModule: true,
  default: { get: jest.fn() },
}));

const mockGet = axios.get as jest.Mock;

/** What the configured Streamystats server, or a proxy in front of it, answered with 200. */
const serverAnswers = (body: unknown) =>
  mockGet.mockResolvedValue({ data: body });

const streamystats = () =>
  createStreamystatsApi({
    serverUrl: "https://stats.example.com",
    jellyfinToken: "token",
  });

// Streamystats is a third-party server the user points the app at, so a 200 says
// nothing about the body: another version, an error object, or a proxy's own page
// all arrive here. Sentry REACT-NATIVE-AH and REACT-NATIVE-D5 were the home rows
// reading `data.movies` and `data.series` off a body that had no `data`, and
// REACT-NATIVE-H2 was the search screen doing the same.
const BODIES_WITHOUT_IDS: [string, unknown][] = [
  ["an error object", { error: "Server not found" }],
  ["a proxy's HTML page", "<!DOCTYPE html><html><body>Sign in</body></html>"],
  ["an empty body", ""],
  ["a JSON null", null],
  ["a null data field", { data: null }],
  ["the full format's list", { data: [{ item: { id: "a" } }] }],
];

describe("recommendation ids", () => {
  beforeEach(() => mockGet.mockReset());

  test.each(BODIES_WITHOUT_IDS)(
    "reads %s as no recommendations",
    async (_name, body) => {
      serverAnswers(body);

      const response = await streamystats().getRecommendationIds("server-id");

      expect(response.data).toEqual({ movies: [], series: [], total: 0 });
    },
  );

  test("keeps the ids of a well formed answer", async () => {
    serverAnswers({ data: { movies: ["m1", "m2"], series: ["s1"], total: 3 } });

    const response = await streamystats().getRecommendationIds("server-id");

    expect(response.data).toEqual({
      movies: ["m1", "m2"],
      series: ["s1"],
      total: 3,
    });
  });

  // Asked for one type, the server may leave the other list out altogether.
  test("reads a missing list as empty", async () => {
    serverAnswers({ data: { movies: ["m1"] } });

    const response = await streamystats().getRecommendationIds(
      "server-id",
      "Movie",
    );

    expect(response.data).toEqual({ movies: ["m1"], series: [], total: 1 });
  });

  // The ids go straight into a Jellyfin items request.
  test("drops what is not an id", async () => {
    serverAnswers({ data: { movies: ["m1", null, 7, ""], series: "s1" } });

    const response = await streamystats().getRecommendationIds("server-id");

    expect(response.data).toEqual({ movies: ["m1"], series: [], total: 1 });
  });

  test("keeps the server's error message", async () => {
    serverAnswers({ error: "Server not found" });

    const response = await streamystats().getRecommendationIds("server-id");

    expect(response.error).toBe("Server not found");
  });
});

describe("search ids", () => {
  beforeEach(() => mockGet.mockReset());

  const NO_RESULTS = {
    movies: [],
    series: [],
    episodes: [],
    seasons: [],
    audio: [],
    actors: [],
    directors: [],
    writers: [],
    people: [],
    total: 0,
  };

  test.each(BODIES_WITHOUT_IDS)(
    "reads %s as no results",
    async (_name, body) => {
      serverAnswers(body);

      const response = await streamystats().searchIds("alien");

      expect(response.data).toEqual(NO_RESULTS);
      // So the page can tell it from a search that found nothing.
      expect(response.error).toBeTruthy();
    },
  );

  test("keeps the ids of a well formed answer", async () => {
    serverAnswers({
      data: { movies: ["m1"], episodes: ["e1", "e2"], total: 3 },
    });

    const response = await streamystats().searchIds("alien");

    expect(response.data).toEqual({
      ...NO_RESULTS,
      movies: ["m1"],
      episodes: ["e1", "e2"],
      total: 3,
    });
  });

  test("keeps the order the server gives people", async () => {
    serverAnswers({
      data: { actors: ["a1"], directors: ["d1"], people: ["d1", "a1"] },
    });

    const response = await streamystats().searchIds("nolan", "people");

    expect(response.data).toMatchObject({ people: ["d1", "a1"], total: 2 });
  });

  test("counts people when the server gives no total", async () => {
    serverAnswers({ data: { directors: ["d1"], people: ["d1"] } });

    const response = await streamystats().searchIds("nolan", "people");

    expect(response.data.total).toBe(1);
    expect(response.error).toBeUndefined();
  });

  test("puts people together for a server without that list", async () => {
    serverAnswers({
      data: { actors: ["a1"], directors: ["d1"], writers: ["w1"] },
    });

    const response = await streamystats().searchIds("nolan", "people");

    expect(response.data.people).toEqual(["a1", "d1", "w1"]);
  });

  test("gives up on a server that does not answer", async () => {
    serverAnswers({});

    await streamystats().searchIds("alien");

    expect(mockGet).toHaveBeenCalledWith(
      expect.stringContaining("/api/search?q=alien&format=ids"),
      expect.objectContaining({ timeout: SEARCH_ENGINE_TIMEOUT_MS }),
    );
  });
});

// A Streamystats server that took the connection and never answered kept the
// watchlists tab on its loader for good: no timeout anywhere, on any platform.
describe("watchlists", () => {
  beforeEach(() => mockGet.mockReset());

  test("give up on a server that does not answer, and follow the query's cancel", async () => {
    serverAnswers([]);
    const controller = new AbortController();

    await streamystats().getWatchlists(controller.signal);

    expect(mockGet).toHaveBeenCalledWith(
      "https://stats.example.com/api/watchlists",
      expect.objectContaining({
        timeout: STREAMYSTATS_REQUEST_TIMEOUT_MS,
        signal: controller.signal,
      }),
    );
  });
});
