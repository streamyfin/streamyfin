import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { PLAY_ROW } from "@/constants/TintedPage";
import { CoverPageTop } from "./CoverPageTop";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock("@/components/music/ArtworkImage", () => ({
  ArtworkImage: () => null,
}));
jest.mock("@/components/music/CoverGradient", () => ({
  CoverGradient: () => null,
}));

const actions = {
  onPlay: jest.fn(),
  onShuffle: jest.fn(),
  onDownload: jest.fn(),
};

const show = (props: Partial<Parameters<typeof CoverPageTop>[0]> = {}) =>
  render(
    <CoverPageTop
      name='Golden Hour'
      details='6 songs'
      imageUrl={null}
      color={null}
      placeholderIcon='disc'
      artworkSize={200}
      paddingTop={0}
      onLayout={() => {}}
      isDownloading={false}
      isDownloaded={false}
      {...actions}
      {...props}
    />,
  );

beforeEach(() => jest.clearAllMocks());

describe("CoverPageTop", () => {
  // Shuffle and download are icons alone: their names are all a reader has.
  test.each([
    ["music.play", "onPlay"],
    ["music.shuffle", "onShuffle"],
    ["music.track_options.download", "onDownload"],
  ] as const)("%s is a button that does it", async (name, action) => {
    await show();
    await fireEvent.press(screen.getByRole("button", { name }));
    expect(actions[action]).toHaveBeenCalledTimes(1);
  });

  test("what is downloaded says so, and is not downloaded again", async () => {
    await show({ isDownloaded: true });
    await fireEvent.press(
      screen.getByRole("button", { name: "music.track_options.downloaded" }),
    );
    expect(actions.onDownload).not.toHaveBeenCalled();
  });

  test("what is downloading says how far it is, and is not started again", async () => {
    await show({ isDownloading: true, downloadPercent: 40 });
    await fireEvent.press(
      screen.getByRole("button", { name: "music.track_options.downloading" }),
    );
    expect(actions.onDownload).not.toHaveBeenCalled();
    expect(
      screen.getByTestId("download-ring").props.accessibilityValue.now,
    ).toBe(40);
  });

  test("without something to play, Shuffle is the button in the middle", async () => {
    await show({ onPlay: undefined, onDownload: undefined });
    expect(screen.getAllByRole("button")).toHaveLength(1);
    await fireEvent.press(
      screen.getByRole("button", { name: "music.shuffle" }),
    );
    expect(actions.onShuffle).toHaveBeenCalledTimes(1);
  });

  // A gap class took the row's top margin with it (#2936).
  test("the buttons keep their distance to the text above", async () => {
    await show();
    const { marginTop } = StyleSheet.flatten(
      screen.getByTestId("cover-buttons").props.style,
    );
    expect(marginTop).toBe(PLAY_ROW.marginTop);
  });

  test("an album says who it is by", async () => {
    await show({ artist: "Mira Sol" });
    expect(screen.getByText("Mira Sol")).toBeOnTheScreen();
    expect(screen.queryByRole("button", { name: "Mira Sol" })).toBeNull();
  });

  test("the artist's name opens the artist", async () => {
    const onArtistPress = jest.fn();
    await show({ artist: "Mira Sol", onArtistPress });
    await fireEvent.press(screen.getByRole("button", { name: "Mira Sol" }));
    expect(onArtistPress).toHaveBeenCalledTimes(1);
  });
});
