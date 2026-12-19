import { useLocalSearchParams } from "expo-router";
import { renderRouter, screen } from "expo-router/testing-library";
import { createElement } from "react";
import { Text } from "react-native";
import { toDirectPlayerQuery } from "./playRequest";

// The unit config maps expo-router to a stub; the saved file is read here
// through the real router, as the player page reads it.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));

/** The player page's read of the saved file, and nothing else. */
function PlayerPageStandIn() {
  const { subtitlePath } = useLocalSearchParams<{ subtitlePath?: string }>();
  return createElement(Text, null, subtitlePath ?? "none");
}

const position = (query: string) =>
  new URLSearchParams(query).get("playbackPosition");

describe("toDirectPlayerQuery", () => {
  // A top shelf play link and a remote Play command carry an item id and no
  // position. The route treats a position of 0 as "start at the beginning",
  // so writing one for them made the JS player ignore the item's resume
  // point, and the stop report that followed cleared it on the server.
  test("leaves the position out for a request that has none, so the player resumes", () => {
    expect(position(toDirectPlayerQuery({ itemId: "a", offline: false }))).toBe(
      "",
    );
  });

  test("keeps an explicit 0, which is how play from the beginning is asked for", () => {
    expect(
      position(
        toDirectPlayerQuery({
          itemId: "a",
          offline: false,
          playbackPositionTicks: 0,
        }),
      ),
    ).toBe("0");
  });

  test("passes a resume position through", () => {
    expect(
      position(
        toDirectPlayerQuery({
          itemId: "a",
          offline: false,
          playbackPositionTicks: 11_580_000_000,
        }),
      ),
    ).toBe("11580000000");
  });

  // A subtitle saved on the TV is passed by its file as well as its row: the
  // row's position shifts when another saved file goes away. The player page
  // reads it through the router, which decodes the parsed query once more
  // (useLocalSearchParams): a literal "%20" in the name came out as a space,
  // and the player found no saved file under that name.
  test.each([
    ["a plain name", "file:///cache/streamyfin-subtitles/a_de.srt"],
    [
      'a name with a literal "%20"',
      "file:///cache/streamyfin-subtitles/a_Elephants%2520Dream%2520[2006].srt",
    ],
  ])(
    "hands the player page the saved file of %s as the item page showed it",
    async (_, path) => {
      const query = toDirectPlayerQuery({
        itemId: "a",
        offline: false,
        subtitleIndex: -101,
        subtitlePath: path,
      });

      await renderRouter(
        { player: PlayerPageStandIn },
        { initialUrl: `/player?${query}` },
      );

      expect(await screen.findByText(path)).toBeTruthy();
    },
  );

  test("leaves the file out for a request that names none", () => {
    expect(
      new URLSearchParams(
        toDirectPlayerQuery({ itemId: "a", offline: false }),
      ).has("subtitlePath"),
    ).toBe(false);
  });
});
