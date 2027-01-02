import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { StyleSheet } from "react-native";
import type { TestInstance } from "test-renderer";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { TVPosterCard } from "./TVPosterCard";

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);

jest.mock("react-i18next", () => {
  const t = (key: string, options?: { count?: number }) =>
    options?.count === undefined ? key : `${key} ${options.count}`;
  return { useTranslation: () => ({ t }) };
});
jest.mock("@/components/WatchedIndicator", () => ({
  WatchedIndicator: () => null,
}));
jest.mock("@/constants/TVPosterSizes", () => ({
  useScaledTVPosterSizes: () => ({ poster: 200, episode: 300 }),
}));
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ callout: 20, body: 20, heading: 30 }),
}));

// A shelf resolves callout once and hands every card the same number, so the
// card skips the settings hooks and draws that size exactly.
test("a caller-supplied calloutFontSize wins over the scaled typography", async () => {
  const callout = 14;
  await render(
    <TVPosterCard
      item={{ Id: "m1", Name: "Arrival", Type: "Movie" }}
      imageUrlGetter={() =>
        "https://jellyfin.example.com/Items/m1/Images/Primary"
      }
      width={200}
      calloutFontSize={callout}
      onPress={() => {}}
    />,
  );

  const title = screen.getByText("Arrival");
  expect(title).toHaveStyle({ fontSize: callout });
});

// The badge on the episode a page is about read "Now Playing" in English
// whatever the language (seen in French on an Android TV, 2026-11-03).
test("the badge of the current item speaks the user's language", async () => {
  await render(
    <TVPosterCard
      item={{ Id: "e1", Name: "Pilot", Type: "Episode" }}
      orientation='horizontal'
      imageUrlGetter={() =>
        "https://jellyfin.example.com/Items/e1/Images/Primary"
      }
      isCurrent
      onPress={() => {}}
    />,
  );

  expect(screen.getByText("player.now_playing")).toBeTruthy();
  expect(screen.queryByText("Now Playing")).toBeNull();
});

describe("the artwork a card requests", () => {
  beforeEach(() => {
    getDefaultStore().set(apiAtom, makeApi());
  });

  const images = () => screen.queryAllByTestId(/^image /);

  // The placeholder read the episode's own Primary hash whatever the card
  // drew, so a series Thumb faded in over the blur of an unrelated still.
  test("the placeholder is the blurhash of the image the card draws", async () => {
    await render(
      <TVPosterCard
        item={{
          Id: "e1",
          Name: "Pilot",
          Type: "Episode",
          ParentThumbItemId: "series-1",
          ParentThumbImageTag: "thumb-tag",
          ImageTags: { Primary: "ep-tag" },
          ImageBlurHashes: {
            Primary: { "ep-tag": "still-hash" },
            Thumb: { "thumb-tag": "thumb-hash" },
          },
        }}
        orientation='horizontal'
        onPress={() => {}}
      />,
    );

    const [image] = images();
    expect(image.props.testID).toContain("/Items/series-1/Images/Thumb?");
    expect(image.props.placeholder).toEqual({ blurhash: "thumb-hash" });
  });

  // An episode of a series that has no Thumb used to fall through to a request
  // for the series' Thumb without a tag, which the server answers with a 404.
  test("a horizontal episode without a parent Thumb shows the series backdrop", async () => {
    await render(
      <TVPosterCard
        item={{
          Id: "e1",
          Name: "Pilot",
          Type: "Episode",
          ParentBackdropItemId: "series-1",
          ParentBackdropImageTags: ["bd-tag"],
          ImageTags: { Primary: "ep-tag" },
        }}
        orientation='horizontal'
        onPress={() => {}}
      />,
    );

    const [image] = images();
    expect(image.props.testID).toContain("/Items/series-1/Images/Backdrop?");
    expect(image.props.testID).toContain("tag=bd-tag");
    expect(image.props.testID).toContain("fillWidth=600&fillHeight=400&");
  });

  test("a horizontal episode that prefers its own image shows its still", async () => {
    await render(
      <TVPosterCard
        item={{
          Id: "e1",
          Name: "Pilot",
          Type: "Episode",
          ParentThumbItemId: "series-1",
          ParentThumbImageTag: "thumb-tag",
          ImageTags: { Primary: "ep-tag" },
        }}
        orientation='horizontal'
        preferEpisodeImage
        onPress={() => {}}
      />,
    );

    const [image] = images();
    expect(image.props.testID).toContain("/Items/e1/Images/Primary?");
    expect(image.props.testID).toContain("fillWidth=600&fillHeight=400&");
  });

  test.each(["horizontal", "vertical"] as const)(
    "an item without image tags draws the placeholder and requests nothing (%s)",
    async (orientation) => {
      await render(
        <TVPosterCard
          item={{ Id: "m1", Name: "Film", Type: "Movie", ImageTags: {} }}
          orientation={orientation}
          onPress={() => {}}
        />,
      );

      expect(images()).toHaveLength(0);
      expect(screen.getByText("Film")).toBeTruthy();
    },
  );
});

// Seerr cards pass showProgress={false}, but only the retired glass path read
// it: the progress bar showed on them regardless.
test("showProgress={false} hides the progress bar", async () => {
  const item = {
    Id: "m1",
    Name: "Film",
    Type: "Movie",
    UserData: { Key: "m1", ItemId: "m1", PlayedPercentage: 50 },
  } satisfies BaseItemDto;
  const bars = (root: TestInstance) =>
    root.queryAll(
      (node) => StyleSheet.flatten(node.props.style)?.width === "50%",
    );

  const shown = await render(
    <TVPosterCard
      item={item}
      imageUrlGetter={() =>
        "https://jellyfin.example.com/Items/m1/Images/Primary"
      }
      onPress={() => {}}
    />,
  );
  expect(bars(shown.root!)).not.toHaveLength(0);
  await shown.unmount();

  const hidden = await render(
    <TVPosterCard
      item={item}
      imageUrlGetter={() =>
        "https://jellyfin.example.com/Items/m1/Images/Primary"
      }
      showProgress={false}
      onPress={() => {}}
    />,
  );
  expect(bars(hidden.root!)).toHaveLength(0);
});

// The number was left out for an episode of a "Season Unknown", which has no
// season number, and read "Snull:E1100" when the server sent null.
describe("the episode number of a card", () => {
  const renderEpisode = (
    ParentIndexNumber: number | null | undefined,
    IndexNumber: number | null | undefined,
  ) =>
    render(
      <TVPosterCard
        item={{
          Id: "e1",
          Name: "Pilot",
          Type: "Episode",
          ParentIndexNumber,
          IndexNumber,
        }}
        orientation='horizontal'
        onPress={() => {}}
      />,
    );

  test.each([
    ["both numbers", 1, 2, "S1:E2"],
    ["a special", 0, 2, "S0:E2"],
    ["no season", undefined, 1100, "E1100"],
    ["a null season", null, 1100, "E1100"],
  ])("with %s", async (_name, season, episode, expected) => {
    await renderEpisode(season, episode);

    expect(screen.getByText(expected)).toBeTruthy();
  });

  test.each([
    ["no episode", 1, undefined],
    ["a null episode", 1, null],
    ["neither", undefined, undefined],
  ])("is left out with %s", async (_name, season, episode) => {
    await renderEpisode(season, episode);

    expect(screen.getByText("Pilot")).toBeTruthy();
    expect(screen.queryByText(/^S/)).toBeNull();
    expect(screen.queryByText(/E\d/)).toBeNull();
    expect(screen.queryByText(/null|undefined/)).toBeNull();
  });
});

// With no number before it, the bullet led the line: "• 1m".
describe("the bullet between the episode number and the text after it", () => {
  const renderEpisode = (
    IndexNumber: number | null,
    displayShowName: boolean,
  ) =>
    render(
      <TVPosterCard
        item={{
          Id: "e1",
          Name: "Pilot",
          SeriesName: "One Piece",
          Type: "Episode",
          ParentIndexNumber: 1,
          IndexNumber,
          RunTimeTicks: 600_000_000,
        }}
        orientation='horizontal'
        displayShowName={displayShowName}
        onPress={() => {}}
      />,
    );

  test.each([
    ["duration", false, "1m"],
    ["episode name", true, "Pilot"],
  ])(
    "is left out before the %s without a number",
    async (_name, displayShowName, trailing) => {
      await renderEpisode(null, displayShowName);

      expect(screen.getByText(trailing)).toBeTruthy();
      expect(screen.queryByText("•")).toBeNull();
    },
  );

  test.each([
    ["duration", false, "1m"],
    ["episode name", true, "Pilot"],
  ])(
    "stays between the number and the %s",
    async (_name, displayShowName, trailing) => {
      await renderEpisode(2, displayShowName);

      expect(screen.getByText("S1:E2")).toBeTruthy();
      expect(screen.getByText("•")).toBeTruthy();
      expect(screen.getByText(trailing)).toBeTruthy();
    },
  );
});

// The end-to-end flows open a film by the id of its card.
test("the card carries the id of its item", async () => {
  const onPress = jest.fn();
  await render(
    <TVPosterCard
      item={{ Id: "m1", Name: "Arrival", Type: "Movie" }}
      imageUrlGetter={() => undefined}
      onPress={onPress}
    />,
  );

  await fireEvent.press(screen.getByTestId("tv-poster-m1"));
  expect(onPress).toHaveBeenCalledTimes(1);
});

test("a playlist counts its tracks in the user's language", async () => {
  await render(
    <TVPosterCard
      item={{ Id: "p1", Name: "Road trip", Type: "Playlist", ChildCount: 3 }}
      orientation='vertical'
      imageUrlGetter={() => undefined}
      width={200}
      onPress={() => {}}
    />,
  );

  expect(screen.getByText("music.track_count 3")).toBeTruthy();
});
